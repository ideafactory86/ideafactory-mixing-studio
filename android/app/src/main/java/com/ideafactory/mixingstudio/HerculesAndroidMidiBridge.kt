package com.ideafactory.mixingstudio

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothSocket
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.midi.MidiDevice
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiInputPort
import android.media.midi.MidiManager
import android.media.midi.MidiOutputPort
import android.media.midi.MidiReceiver
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.util.Log
import org.json.JSONObject
import java.io.IOException
import java.io.OutputStream
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

data class MidiDeviceCandidate(
    val id: String,          // MAC address or "usb:<midiDeviceId>"
    val name: String,
    val transport: String,   // "USB", "BT_CLASSIC", "BLE_MIDI", "BT_DUAL"
    val paired: Boolean,
    val isHercules: Boolean,
    val connected: Boolean = false
)

class HerculesAndroidMidiBridge(
    private val context: Context,
    private val onMidiIn: (status: Int, d1: Int, d2: Int) -> Unit,
    private val onStatusChanged: (JSONObject) -> Unit,
    private val onDevicesUpdated: (List<MidiDeviceCandidate>) -> Unit = {},
    private val onRawHex: (String) -> Unit = {}
) {
    companion object {
        private const val TAG = "HerculesMidiBridge"
        private const val PREFS_NAME = "hercules_midi"
        private const val KEY_LAST_ADDR = "last_bt_address"
        private const val KEY_LAST_NAME = "last_bt_name"
        private const val KEY_LAST_TRANSPORT = "last_bt_transport"

        private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        private val BLE_MIDI_SERVICE_UUID: UUID = UUID.fromString("03B80E5A-EDE8-4B33-A751-6CE34EC4C700")
        private val BLE_MIDI_CHAR_UUID: UUID = UUID.fromString("7772E5DB-3868-4112-A1A9-F2669D106BF3")
        private val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805F9B34FB")

        private val HERCULES_PATTERN = Regex("hercules|universal|djcontrol|djhercules|midi|\\bdj\\b", RegexOption.IGNORE_CASE)
        private const val SCAN_DURATION_MS = 12_000L
        private const val BLE_DISCOVERY_TIMEOUT_MS = 5_000L
    }

    private data class InternalCandidate(
        val id: String,
        val name: String,
        val transport: String,
        val paired: Boolean,
        val isHercules: Boolean,
        val btDevice: BluetoothDevice? = null,
        val usbInfo: MidiDeviceInfo? = null
    )

    // MIDI 1.0 streaming byte parser supporting running status, 2/3-byte channel voice,
    // interleaved real-time messages (0xF8..0xFF), system common, and SysEx skipping.
    private class MidiStreamParser(
        private val emit: (status: Int, d1: Int, d2: Int) -> Unit
    ) {
        private var runningStatus: Int = 0
        private var expectedData: Int = 0
        private var dataCount: Int = 0
        private var d1: Int = 0
        private var inSysEx: Boolean = false
        private var skipCommonBytes: Int = 0

        fun reset() {
            runningStatus = 0
            expectedData = 0
            dataCount = 0
            d1 = 0
            inSysEx = false
            skipCommonBytes = 0
        }

        fun feed(bytes: ByteArray, offset: Int, length: Int) {
            val end = (offset + length).coerceAtMost(bytes.size)
            var i = offset.coerceAtLeast(0)
            while (i < end) {
                feedByte(bytes[i].toInt() and 0xFF)
                i++
            }
        }

        private fun feedByte(b: Int) {
            // System Real-Time (0xF8..0xFF) can appear anywhere without altering running status.
            if (b >= 0xF8) return

            if (b >= 0x80) {
                if (b == 0xF0) {
                    inSysEx = true
                    runningStatus = 0
                    expectedData = 0
                    dataCount = 0
                    skipCommonBytes = 0
                    return
                }
                if (b == 0xF7) {
                    inSysEx = false
                    runningStatus = 0
                    expectedData = 0
                    dataCount = 0
                    skipCommonBytes = 0
                    return
                }
                // Any non-realtime status byte terminates SysEx cleanly.
                inSysEx = false
                if (b >= 0xF1) {
                    runningStatus = 0
                    expectedData = 0
                    dataCount = 0
                    skipCommonBytes = when (b) {
                        0xF1, 0xF3 -> 1
                        0xF2 -> 2
                        else -> 0
                    }
                    return
                }
                // Channel voice status (0x80..0xEF).
                skipCommonBytes = 0
                runningStatus = b
                expectedData = dataBytesForStatus(b)
                dataCount = 0
                return
            }

            // Data byte (0x00..0x7F).
            if (inSysEx) return
            if (skipCommonBytes > 0) {
                skipCommonBytes--
                return
            }
            if (runningStatus == 0 || expectedData == 0) return

            if (expectedData == 1) {
                emit(runningStatus, b, 0)
                dataCount = 0
            } else {
                if (dataCount == 0) {
                    d1 = b
                    dataCount = 1
                } else {
                    emit(runningStatus, d1, b)
                    dataCount = 0
                }
            }
        }
    }

    // Official MMA / Apple BLE-MIDI 1.0 packet parser.
    // Strips header byte + timestamp bytes, supports running status (with or without timestamps),
    // multi-message packets, interleaved realtime bytes, and multi-packet SysEx skipping.
    private class BleMidiPacketParser(
        private val emit: (status: Int, d1: Int, d2: Int) -> Unit
    ) {
        private var runningStatus: Int = 0
        private var inSysEx: Boolean = false

        fun reset() {
            runningStatus = 0
            inSysEx = false
        }

        fun parsePacket(packet: ByteArray) {
            val len = packet.size
            if (len < 2) return
            val header = packet[0].toInt() and 0xFF
            if ((header and 0x80) == 0) return

            var i = 1
            while (i < len) {
                if (inSysEx) {
                    var terminated = false
                    while (i < len) {
                        val b = packet[i].toInt() and 0xFF
                        if ((b and 0x80) != 0) {
                            // Inside SysEx, a byte with bit 7 set is a timestamp byte preceding
                            // 0xF7 (EOX), a realtime byte (>= 0xF8), or an aborting status byte.
                            if (i + 1 < len) {
                                val next = packet[i + 1].toInt() and 0xFF
                                if (next == 0xF7) {
                                    inSysEx = false
                                    runningStatus = 0
                                    i += 2
                                    terminated = true
                                    break
                                } else if (next >= 0xF8) {
                                    // Interleaved realtime message inside SysEx.
                                    i += 2
                                    continue
                                } else if ((next and 0x80) != 0) {
                                    // Another status byte aborts SysEx; let outer loop handle timestamp+status.
                                    inSysEx = false
                                    terminated = true
                                    break
                                }
                            }
                            i++
                        } else {
                            // SysEx payload data byte.
                            i++
                        }
                    }
                    if (!terminated) return
                    continue
                }

                val b = packet[i].toInt() and 0xFF
                if ((b and 0x80) != 0) {
                    // Timestamp byte.
                    if (i + 1 >= len) return
                    val next = packet[i + 1].toInt() and 0xFF
                    if ((next and 0x80) != 0) {
                        // Timestamp followed by full Status byte.
                        i += 2
                        if (next >= 0xF8) {
                            // System Real-Time (1 byte), does not alter running status.
                            continue
                        }
                        if (next == 0xF0) {
                            inSysEx = true
                            runningStatus = 0
                            continue
                        }
                        if (next == 0xF7) {
                            inSysEx = false
                            runningStatus = 0
                            continue
                        }
                        if (next in 0xF1..0xF6) {
                            runningStatus = 0
                            val skip = when (next) {
                                0xF1, 0xF3 -> 1
                                0xF2 -> 2
                                else -> 0
                            }
                            var s = 0
                            while (s < skip && i < len && (packet[i].toInt() and 0x80) == 0) {
                                i++
                                s++
                            }
                            continue
                        }
                        // Channel Voice status (0x80..0xEF).
                        runningStatus = next
                        i = consumeChannelData(packet, i, len)
                    } else {
                        // Timestamp followed by data byte -> Running Status.
                        i += 1
                        if (runningStatus in 0x80..0xEF) {
                            i = consumeChannelData(packet, i, len)
                        } else {
                            i++
                        }
                    }
                } else {
                    // Data byte without timestamp -> Running Status with same timestamp.
                    if (runningStatus in 0x80..0xEF) {
                        i = consumeChannelData(packet, i, len)
                    } else {
                        i++
                    }
                }
            }
        }

        private fun consumeChannelData(packet: ByteArray, startIndex: Int, len: Int): Int {
            var idx = startIndex
            val need = dataBytesForStatus(runningStatus)
            if (need == 1) {
                if (idx < len && (packet[idx].toInt() and 0x80) == 0) {
                    val d1 = packet[idx].toInt() and 0x7F
                    idx++
                    emit(runningStatus, d1, 0)
                }
            } else if (need == 2) {
                if (idx + 1 < len &&
                    (packet[idx].toInt() and 0x80) == 0 &&
                    (packet[idx + 1].toInt() and 0x80) == 0
                ) {
                    val d1 = packet[idx].toInt() and 0x7F
                    val d2 = packet[idx + 1].toInt() and 0x7F
                    idx += 2
                    emit(runningStatus, d1, d2)
                } else if (idx < len && (packet[idx].toInt() and 0x80) == 0) {
                    idx++
                }
            }
            return idx
        }
    }

    private val appContext: Context = context.applicationContext
    private val mainHandler = Handler(Looper.getMainLooper())
    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val midiManager: MidiManager? = try {
        appContext.getSystemService(Context.MIDI_SERVICE) as? MidiManager
    } catch (_: Exception) {
        null
    }
    private val bluetoothAdapter: BluetoothAdapter?
        get() = try {
            (appContext.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
        } catch (_: Exception) {
            null
        }

    private val started = AtomicBoolean(false)
    private val scanning = AtomicBoolean(false)
    private val connGen = AtomicInteger(0)
    private val inCount = AtomicLong(0L)
    private val outCount = AtomicLong(0L)

    @Volatile private var connected: Boolean = false
    @Volatile private var activeCandidateId: String = ""
    @Volatile private var activeDeviceName: String = ""
    @Volatile private var activeTransport: String = "Android"
    @Volatile private var activeHasOutput: Boolean = false
    @Volatile private var statusReason: String = "not_plugged"
    @Volatile private var lastError: String = ""

    private val candidates = ConcurrentHashMap<String, InternalCandidate>()
    private val stateLock = Any()

    // Active transport handles (protected by stateLock for teardown).
    private var activeMidiDevice: MidiDevice? = null
    private var activeMidiOutPort: MidiOutputPort? = null
    private var activeMidiInPort: MidiInputPort? = null
    private var activeGatt: BluetoothGatt? = null
    private var activeBleChar: BluetoothGattCharacteristic? = null
    private var activeSppSocket: BluetoothSocket? = null
    private var activeSppOut: OutputStream? = null
    private var sppReaderThread: Thread? = null

    private var outExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "HerculesMidiOut").apply { isDaemon = true }
    }
    private var connectExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "HerculesMidiConnect").apply { isDaemon = true }
    }

    private val usbMidiParser = MidiStreamParser { s, d1, d2 -> dispatchMidiIn(s, d1, d2) }
    private val sppMidiParser = MidiStreamParser { s, d1, d2 -> dispatchMidiIn(s, d1, d2) }
    private val bleMidiParser = BleMidiPacketParser { s, d1, d2 -> dispatchMidiIn(s, d1, d2) }

    private var midiCallbackRegistered = false
    private var btReceiverRegistered = false
    private var activeBleScanner: BluetoothLeScanner? = null
    private var activeBleScanCallback: ScanCallback? = null
    private var bleTimeoutRunnable: Runnable? = null

    private val stopScanRunnable = Runnable { stopScan() }

    private val usbMidiCallback = object : MidiManager.DeviceCallback() {
        override fun onDeviceAdded(device: MidiDeviceInfo) {
            if (!started.get()) return
            addUsbCandidate(device)
            notifyDevicesUpdated()
            if (!connected && isHerculesName(extractUsbName(device))) {
                connectCandidate("usb:${device.id}")
            }
        }

        override fun onDeviceRemoved(device: MidiDeviceInfo) {
            val id = "usb:${device.id}"
            candidates.remove(id)
            if (connected && activeCandidateId == id) {
                val gen = connGen.incrementAndGet()
                closeAllTransportsLocked()
                updateStatus(
                    isConnected = false,
                    candidateId = "",
                    deviceName = "",
                    transport = "Android",
                    hasOutput = false,
                    reason = "disconnected",
                    error = "",
                    gen = gen
                )
            } else {
                notifyDevicesUpdated()
            }
        }
    }

    private val btDiscoveryReceiver = object : BroadcastReceiver() {
        @SuppressLint("MissingPermission")
        override fun onReceive(ctx: Context?, intent: Intent?) {
            if (intent == null) return
            when (intent.action) {
                BluetoothDevice.ACTION_FOUND -> {
                    val device = extractBluetoothDevice(intent) ?: return
                    val addr = safeDeviceAddress(device) ?: return
                    val name = safeDeviceName(device)
                    if (name.isBlank() && !candidates.containsKey(addr)) return
                    upsertBluetoothCandidate(device, name, pairedHint = false, forceBleMidi = false)
                    notifyDevicesUpdated()
                }
                BluetoothAdapter.ACTION_DISCOVERY_FINISHED -> {
                    // BLE scan may still be running until SCAN_DURATION_MS; just refresh list.
                    notifyDevicesUpdated()
                }
                BluetoothDevice.ACTION_ACL_DISCONNECTED -> {
                    val device = extractBluetoothDevice(intent) ?: return
                    val addr = safeDeviceAddress(device) ?: return
                    if (connected && activeCandidateId.equals(addr, ignoreCase = true)) {
                        Log.i(TAG, "Bluetooth ACL disconnected for $addr")
                        disconnectInternal(reason = "disconnected", error = "")
                    }
                }
                BluetoothAdapter.ACTION_STATE_CHANGED -> {
                    val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
                    if (state == BluetoothAdapter.STATE_OFF && connected && !activeCandidateId.startsWith("usb:")) {
                        disconnectInternal(reason = "bt_off", error = "Bluetooth turned off")
                    }
                }
            }
        }
    }

    fun start() {
        if (!started.compareAndSet(false, true)) return
        ensureExecutors()
        registerReceivers()
        refreshUsbCandidates()
        refreshBondedCandidates()
        notifyDevicesUpdated()
        emitStatus()

        // Priority 1: auto-connect attached Hercules USB-OTG MIDI device immediately.
        val usbHercules = candidates.values.firstOrNull { it.transport == "USB" && it.isHercules }
        if (usbHercules != null) {
            connectCandidate(usbHercules.id)
            return
        }

        // Priority 2: gentle background auto-reconnect to last connected bonded BT device.
        val lastAddr = getLastConnectedAddress()
        if (lastAddr.isNotBlank()) {
            mainHandler.postDelayed({
                if (!started.get() || connected) return@postDelayed
                tryAutoReconnectBonded(lastAddr)
            }, 600L)
        }
    }

    fun stop() {
        if (!started.compareAndSet(true, false)) return
        mainHandler.removeCallbacksAndMessages(null)
        stopScan()
        val gen = connGen.incrementAndGet()
        closeAllTransportsLocked()
        unregisterReceivers()
        connected = false
        activeCandidateId = ""
        activeDeviceName = ""
        activeTransport = "Android"
        activeHasOutput = false
        statusReason = "disconnected"
        lastError = ""
        if (gen >= 0) {
            emitStatus()
            notifyDevicesUpdated()
        }
        try {
            outExecutor.shutdownNow()
        } catch (_: Exception) {
        }
        try {
            connectExecutor.shutdownNow()
        } catch (_: Exception) {
        }
    }

    @SuppressLint("MissingPermission")
    fun startScan() {
        if (!started.get()) start()
        mainHandler.removeCallbacks(stopScanRunnable)

        refreshUsbCandidates()
        refreshBondedCandidates()
        notifyDevicesUpdated()

        val adapter = bluetoothAdapter
        if (adapter == null || !isAdapterEnabled(adapter)) {
            if (!connected) {
                statusReason = "bt_off"
                lastError = "블루투스가 꺼져 있습니다."
                emitStatus()
            }
            return
        }

        if (!hasBtScanPermission()) {
            if (!connected) {
                statusReason = "permission_denied"
                lastError = "블루투스 스캔 권한이 필요합니다."
                emitStatus()
            }
            return
        }

        stopScanInternal(emit = false)
        scanning.set(true)

        // Start unfiltered low-latency BLE scan so both BLE MIDI UUID beacons and named Hercules devices appear.
        try {
            val scanner = adapter.bluetoothLeScanner
            if (scanner != null) {
                val cb = object : ScanCallback() {
                    override fun onScanResult(callbackType: Int, result: ScanResult) {
                        handleBleScanResult(result)
                    }

                    override fun onBatchScanResults(results: MutableList<ScanResult>) {
                        for (r in results) handleBleScanResult(r)
                    }

                    override fun onScanFailed(errorCode: Int) {
                        Log.w(TAG, "BLE scan failed: code=$errorCode")
                    }
                }
                val settings = ScanSettings.Builder()
                    .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                    .build()
                scanner.startScan(null, settings, cb)
                activeBleScanner = scanner
                activeBleScanCallback = cb
            }
        } catch (se: SecurityException) {
            Log.w(TAG, "BLE scan SecurityException: ${se.message}")
        } catch (e: Exception) {
            Log.w(TAG, "BLE scan error: ${e.message}")
        }

        // Start Classic Bluetooth discovery for 2014 Hercules Universal DJ BT 3.0 Tablet Mode.
        try {
            if (adapter.isDiscovering) adapter.cancelDiscovery()
            adapter.startDiscovery()
        } catch (se: SecurityException) {
            Log.w(TAG, "Classic discovery SecurityException: ${se.message}")
        } catch (e: Exception) {
            Log.w(TAG, "Classic discovery error: ${e.message}")
        }

        mainHandler.postDelayed(stopScanRunnable, SCAN_DURATION_MS)
        notifyDevicesUpdated()
    }

    fun stopScan() {
        stopScanInternal(emit = true)
    }

    fun getCandidates(): List<MidiDeviceCandidate> {
        val currentId = activeCandidateId
        val isConn = connected
        return candidates.values
            .map { c ->
                MidiDeviceCandidate(
                    id = c.id,
                    name = c.name,
                    transport = c.transport,
                    paired = c.paired,
                    isHercules = c.isHercules,
                    connected = isConn && currentId.equals(c.id, ignoreCase = true)
                )
            }
            .sortedWith(
                compareByDescending<MidiDeviceCandidate> { it.connected }
                    .thenByDescending { it.isHercules }
                    .thenByDescending { it.paired }
                    .thenByDescending { it.transport == "USB" }
                    .thenBy { it.name.lowercase(Locale.US) }
            )
    }

    fun connectCandidate(id: String) {
        val normalizedId = id.trim()
        if (normalizedId.isEmpty()) return
        if (!started.get()) start()
        ensureExecutors()

        // Always stop discovery before connecting RFCOMM/GATT so Android BT stack does not stall.
        stopScanInternal(emit = false)

        var candidate = candidates[normalizedId]
            ?: candidates.values.firstOrNull { it.id.equals(normalizedId, ignoreCase = true) }

        // Allow connecting directly by MAC address even if not currently in scan cache.
        if (candidate == null && !normalizedId.startsWith("usb:")) {
            val adapter = bluetoothAdapter
            if (adapter != null && BluetoothAdapter.checkBluetoothAddress(normalizedId.uppercase(Locale.US))) {
                try {
                    val dev = adapter.getRemoteDevice(normalizedId.uppercase(Locale.US))
                    val name = safeDeviceName(dev).ifBlank { "Bluetooth MIDI (${normalizedId.takeLast(5)})" }
                    val transport = inferBtTransport(dev, forceBleMidi = false)
                    candidate = InternalCandidate(
                        id = normalizedId.uppercase(Locale.US),
                        name = name,
                        transport = transport,
                        paired = isDeviceBonded(dev),
                        isHercules = isHerculesName(name),
                        btDevice = dev
                    )
                    candidates[candidate.id] = candidate
                } catch (e: Exception) {
                    Log.w(TAG, "getRemoteDevice failed for $normalizedId: ${e.message}")
                }
            }
        }

        if (candidate == null) {
            updateStatus(
                isConnected = false,
                candidateId = "",
                deviceName = "",
                transport = "Android",
                hasOutput = false,
                reason = "not_found",
                error = "선택한 MIDI 장치를 찾지 못했습니다.",
                gen = connGen.get()
            )
            return
        }

        val gen = connGen.incrementAndGet()
        closeAllTransportsLocked()

        updateStatus(
            isConnected = false,
            candidateId = candidate.id,
            deviceName = candidate.name,
            transport = candidate.transport,
            hasOutput = false,
            reason = "connecting",
            error = "",
            gen = gen
        )

        if (candidate.transport == "USB" && candidate.usbInfo != null) {
            connectUsbMidi(candidate, gen)
        } else if (candidate.btDevice != null) {
            connectBluetooth(candidate, gen)
        } else {
            updateStatus(
                isConnected = false,
                candidateId = "",
                deviceName = "",
                transport = "Android",
                hasOutput = false,
                reason = "connect_failed",
                error = "장치 핸들을 열 수 없습니다.",
                gen = gen
            )
        }
    }

    fun disconnect() {
        disconnectInternal(reason = "disconnected", error = "")
    }

    fun sendMidiOut(status: Int, d1: Int, d2: Int) {
        if (!connected || !activeHasOutput) return
        val s = status and 0xFF
        val b1 = d1 and 0x7F
        val b2 = d2 and 0x7F
        val isTwoByte = (s and 0xF0) == 0xC0 || (s and 0xF0) == 0xD0
        val rawBytes = if (isTwoByte) byteArrayOf(s.toByte(), b1.toByte()) else byteArrayOf(s.toByte(), b1.toByte(), b2.toByte())

        try {
            outExecutor.execute {
                val transport = activeTransport
                when (transport) {
                    "USB-MIDI" -> {
                        val port = synchronized(stateLock) { activeMidiInPort } ?: return@execute
                        try {
                            port.send(rawBytes, 0, rawBytes.size)
                            outCount.incrementAndGet()
                        } catch (e: Exception) {
                            Log.w(TAG, "USB MIDI send failed: ${e.message}")
                        }
                    }
                    "BT-SPP" -> {
                        val out = synchronized(stateLock) { activeSppOut } ?: return@execute
                        try {
                            out.write(rawBytes)
                            out.flush()
                            outCount.incrementAndGet()
                        } catch (e: Exception) {
                            Log.w(TAG, "BT SPP send failed: ${e.message}")
                        }
                    }
                    "BLE-MIDI" -> {
                        val inPort = synchronized(stateLock) { activeMidiInPort }
                        if (inPort != null) {
                            try {
                                inPort.send(rawBytes, 0, rawBytes.size)
                                outCount.incrementAndGet()
                            } catch (e: Exception) {
                                Log.w(TAG, "System BLE MIDI send failed: ${e.message}")
                            }
                            return@execute
                        }
                        val gatt: BluetoothGatt?
                        val ch: BluetoothGattCharacteristic?
                        synchronized(stateLock) {
                            gatt = activeGatt
                            ch = activeBleChar
                        }
                        if (gatt != null && ch != null) {
                            val packet = buildBleMidiPacket(rawBytes)
                            if (writeBleCharacteristicNoResponse(gatt, ch, packet)) {
                                outCount.incrementAndGet()
                            }
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // Executor shut down during stop().
        }
    }

    fun getStatusJson(): JSONObject {
        return JSONObject().apply {
            put("connected", connected)
            put("deviceName", activeDeviceName)
            put("hasOutput", activeHasOutput)
            put("inCount", inCount.get())
            put("outCount", outCount.get())
            put("reason", statusReason)
            put("transport", activeTransport)
            put("error", lastError)
            put("address", activeCandidateId)
            put("scanning", scanning.get())
        }
    }

    fun getLastConnectedAddress(): String {
        return prefs.getString(KEY_LAST_ADDR, "") ?: ""
    }

    // ==================== TRANSPORT 1: USB-OTG MIDI ====================

    private fun connectUsbMidi(candidate: InternalCandidate, gen: Int) {
        val mgr = midiManager
        val info = candidate.usbInfo
        if (mgr == null || info == null) {
            updateStatus(false, "", "", "Android", false, "connect_failed", "Android MIDI 서비스를 사용할 수 없습니다.", gen)
            return
        }
        try {
            mgr.openDevice(info, { device ->
                if (gen != connGen.get() || !started.get()) {
                    try { device?.close() } catch (_: Exception) {}
                    return@openDevice
                }
                if (device == null) {
                    updateStatus(false, "", "", "Android", false, "connect_failed", "USB MIDI 장치를 열지 못했습니다.", gen)
                    return@openDevice
                }
                attachOpenedMidiDevice(device, info, candidate.id, candidate.name, "USB-MIDI", gen)
            }, mainHandler)
        } catch (e: Exception) {
            updateStatus(false, "", "", "Android", false, "connect_failed", "USB MIDI 연결 오류: ${e.message}", gen)
        }
    }

    private fun attachOpenedMidiDevice(
        device: MidiDevice,
        info: MidiDeviceInfo,
        candidateId: String,
        deviceName: String,
        transportLabel: String,
        gen: Int
    ) {
        try {
            var outPort: MidiOutputPort? = null
            if (info.outputPortCount > 0) {
                outPort = device.openOutputPort(0)
            }
            var inPort: MidiInputPort? = null
            if (info.inputPortCount > 0) {
                inPort = device.openInputPort(0)
            }
            if (outPort == null && inPort == null) {
                try { device.close() } catch (_: Exception) {}
                updateStatus(false, "", "", "Android", false, "connect_failed", "MIDI 포트를 열 수 없습니다.", gen)
                return
            }

            usbMidiParser.reset()
            outPort?.connect(object : MidiReceiver() {
                override fun onSend(msg: ByteArray, offset: Int, count: Int, timestamp: Long) {
                    if (gen != connGen.get()) return
                    usbMidiParser.feed(msg, offset, count)
                }
            })

            synchronized(stateLock) {
                if (gen != connGen.get()) {
                    try { outPort?.close() } catch (_: Exception) {}
                    try { inPort?.close() } catch (_: Exception) {}
                    try { device.close() } catch (_: Exception) {}
                    return
                }
                activeMidiDevice = device
                activeMidiOutPort = outPort
                activeMidiInPort = inPort
            }

            updateStatus(
                isConnected = true,
                candidateId = candidateId,
                deviceName = deviceName,
                transport = transportLabel,
                hasOutput = inPort != null,
                reason = "connected",
                error = "",
                gen = gen
            )
            // Request Hercules Universal DJ initial control state dump if output port is available.
            if (inPort != null) {
                sendMidiOut(0xB0, 0x7F, 0x7F)
            }
        } catch (e: Exception) {
            try { device.close() } catch (_: Exception) {}
            updateStatus(false, "", "", "Android", false, "connect_failed", "MIDI 포트 초기화 실패: ${e.message}", gen)
        }
    }

    // ==================== TRANSPORT 2 & 3: BLUETOOTH (BLE MIDI + CLASSIC SPP) ====================

    @SuppressLint("MissingPermission")
    private fun connectBluetooth(candidate: InternalCandidate, gen: Int) {
        val device = candidate.btDevice ?: return
        if (!hasBtConnectPermission()) {
            updateStatus(false, "", "", "Android", false, "permission_denied", "블루투스 연결 권한이 필요합니다.", gen)
            return
        }

        val devType = try {
            device.type
        } catch (_: SecurityException) {
            BluetoothDevice.DEVICE_TYPE_UNKNOWN
        } catch (_: Exception) {
            BluetoothDevice.DEVICE_TYPE_UNKNOWN
        }

        when {
            candidate.transport == "BT_CLASSIC" || devType == BluetoothDevice.DEVICE_TYPE_CLASSIC -> {
                connectClassicSpp(candidate, device, gen)
            }
            candidate.transport == "BLE_MIDI" || devType == BluetoothDevice.DEVICE_TYPE_LE -> {
                connectBleGatt(candidate, device, gen, fallbackToSpp = false, fallbackToSystemBleMidi = true)
            }
            else -> {
                // DEVICE_TYPE_DUAL or UNKNOWN: probe BLE GATT MIDI service first,
                // then automatically fall back to Classic SPP (2014 Hercules Universal DJ BT 3.0).
                connectBleGatt(candidate, device, gen, fallbackToSpp = true, fallbackToSystemBleMidi = false)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun connectBleGatt(
        candidate: InternalCandidate,
        device: BluetoothDevice,
        gen: Int,
        fallbackToSpp: Boolean,
        fallbackToSystemBleMidi: Boolean
    ) {
        if (!hasBtConnectPermission()) {
            updateStatus(false, "", "", "Android", false, "permission_denied", "블루투스 연결 권한이 필요합니다.", gen)
            return
        }

        val fallbackTriggered = AtomicBoolean(false)
        fun triggerFallback(reasonMsg: String) {
            if (!fallbackTriggered.compareAndSet(false, true)) return
            cancelBleTimeout()
            closeGattLocked()
            if (gen != connGen.get() || !started.get()) return
            when {
                fallbackToSpp -> {
                    Log.i(TAG, "BLE MIDI unavailable ($reasonMsg), falling back to Classic SPP for ${candidate.name}")
                    connectClassicSpp(candidate, device, gen)
                }
                fallbackToSystemBleMidi -> {
                    Log.i(TAG, "Direct BLE GATT unavailable ($reasonMsg), trying Android MidiManager BLE driver for ${candidate.name}")
                    connectSystemBleMidi(candidate, device, gen)
                }
                else -> {
                    updateStatus(false, "", "", "Android", false, "connect_failed", reasonMsg, gen)
                }
            }
        }

        val timeoutTask = Runnable {
            if (gen == connGen.get() && !connected) {
                triggerFallback("BLE MIDI 서비스 검색 시간 초과")
            }
        }
        bleTimeoutRunnable = timeoutTask
        mainHandler.postDelayed(timeoutTask, BLE_DISCOVERY_TIMEOUT_MS)

        val gattCallback = object : BluetoothGattCallback() {
            override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
                if (gen != connGen.get() || !started.get()) {
                    try { gatt.close() } catch (_: Exception) {}
                    return
                }
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    if (connected && activeCandidateId.equals(candidate.id, ignoreCase = true)) {
                        disconnectInternal(reason = "disconnected", error = "BLE 연결이 끊겼습니다 (status=$status)")
                    } else {
                        triggerFallback("BLE GATT 연결 실패 (status=$status)")
                    }
                    return
                }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    try {
                        gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
                    } catch (_: Exception) {}
                    val ok = try {
                        gatt.discoverServices()
                    } catch (e: Exception) {
                        Log.w(TAG, "discoverServices threw: ${e.message}")
                        false
                    }
                    if (!ok) {
                        triggerFallback("BLE 서비스 검색 시작 실패")
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    if (connected && activeCandidateId.equals(candidate.id, ignoreCase = true)) {
                        disconnectInternal(reason = "disconnected", error = "")
                    } else {
                        triggerFallback("BLE 장치 연결 해제됨")
                    }
                }
            }

            override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                if (gen != connGen.get() || !started.get()) return
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    triggerFallback("BLE 서비스 검색 오류 (status=$status)")
                    return
                }
                val service = gatt.getService(BLE_MIDI_SERVICE_UUID)
                val midiChar = service?.getCharacteristic(BLE_MIDI_CHAR_UUID)
                if (service == null || midiChar == null) {
                    triggerFallback("BLE MIDI 서비스(03B80E5A) 미지원")
                    return
                }

                val notifOk = try {
                    gatt.setCharacteristicNotification(midiChar, true)
                } catch (_: Exception) {
                    false
                }
                if (!notifOk) {
                    triggerFallback("BLE MIDI 알림 설정 실패")
                    return
                }

                bleMidiParser.reset()
                synchronized(stateLock) {
                    if (gen != connGen.get()) return
                    activeGatt = gatt
                    activeBleChar = midiChar
                }

                val cccd = midiChar.getDescriptor(CCCD_UUID)
                if (cccd != null) {
                    val wrote = writeBleDescriptor(gatt, cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
                    if (!wrote) {
                        // Retry once after 150ms in case GATT stack is still settling connection priority.
                        mainHandler.postDelayed({
                            if (gen != connGen.get() || !started.get() || connected) return@postDelayed
                            val retryOk = writeBleDescriptor(gatt, cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
                            if (!retryOk) {
                                triggerFallback("BLE MIDI CCCD 쓰기 실패")
                            }
                        }, 150L)
                    }
                } else {
                    markBleConnected(candidate, gen)
                }
            }

            override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
                if (gen != connGen.get() || !started.get()) return
                if (descriptor.uuid == CCCD_UUID) {
                    if (status == BluetoothGatt.GATT_SUCCESS) {
                        markBleConnected(candidate, gen)
                    } else {
                        triggerFallback("BLE MIDI CCCD 활성화 실패 (status=$status)")
                    }
                }
            }

            override fun onCharacteristicChanged(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                value: ByteArray
            ) {
                if (gen != connGen.get()) return
                if (characteristic.uuid == BLE_MIDI_CHAR_UUID) {
                    bleMidiParser.parsePacket(value)
                }
            }

            @Suppress("DEPRECATION")
            @Deprecated("Deprecated in Android API 33")
            override fun onCharacteristicChanged(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic
            ) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return
                if (gen != connGen.get()) return
                if (characteristic.uuid == BLE_MIDI_CHAR_UUID) {
                    val value = characteristic.value ?: return
                    bleMidiParser.parsePacket(value)
                }
            }
        }

        try {
            val gatt = device.connectGatt(appContext, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
            if (gatt == null) {
                triggerFallback("BLE GATT 생성 실패")
                return
            }
            synchronized(stateLock) {
                if (gen != connGen.get()) {
                    try { gatt.close() } catch (_: Exception) {}
                    return
                }
                activeGatt = gatt
            }
        } catch (se: SecurityException) {
            triggerFallback("블루투스 권한 부족: ${se.message}")
        } catch (e: Exception) {
            triggerFallback("BLE 연결 예외: ${e.message}")
        }
    }

    private fun markBleConnected(candidate: InternalCandidate, gen: Int) {
        cancelBleTimeout()
        if (gen != connGen.get() || !started.get()) return
        saveLastConnected(candidate.id, candidate.name, "BLE_MIDI")
        updateStatus(
            isConnected = true,
            candidateId = candidate.id,
            deviceName = candidate.name,
            transport = "BLE-MIDI",
            hasOutput = true,
            reason = "connected",
            error = "",
            gen = gen
        )
        sendMidiOut(0xB0, 0x7F, 0x7F)
    }

    @SuppressLint("MissingPermission")
    private fun connectSystemBleMidi(candidate: InternalCandidate, device: BluetoothDevice, gen: Int) {
        val mgr = midiManager
        if (mgr == null) {
            updateStatus(false, "", "", "Android", false, "connect_failed", "Android BLE MIDI 드라이버를 사용할 수 없습니다.", gen)
            return
        }
        try {
            mgr.openBluetoothDevice(device, { midiDevice ->
                if (gen != connGen.get() || !started.get()) {
                    try { midiDevice?.close() } catch (_: Exception) {}
                    return@openBluetoothDevice
                }
                if (midiDevice == null) {
                    updateStatus(false, "", "", "Android", false, "connect_failed", "BLE MIDI 장치 연결에 실패했습니다.", gen)
                    return@openBluetoothDevice
                }
                saveLastConnected(candidate.id, candidate.name, "BLE_MIDI")
                attachOpenedMidiDevice(midiDevice, midiDevice.info, candidate.id, candidate.name, "BLE-MIDI", gen)
            }, mainHandler)
        } catch (e: Exception) {
            updateStatus(false, "", "", "Android", false, "connect_failed", "BLE MIDI 드라이버 오류: ${e.message}", gen)
        }
    }

    @SuppressLint("MissingPermission")
    private fun connectClassicSpp(candidate: InternalCandidate, device: BluetoothDevice, gen: Int) {
        if (!hasBtConnectPermission()) {
            updateStatus(false, "", "", "Android", false, "permission_denied", "블루투스 연결 권한이 필요합니다.", gen)
            return
        }

        try {
            connectExecutor.execute {
                if (gen != connGen.get() || !started.get()) return@execute
                // Cancel any active discovery right before RFCOMM connect.
                try {
                    val adapter = bluetoothAdapter
                    if (adapter != null && hasBtScanPermission() && adapter.isDiscovering) {
                        adapter.cancelDiscovery()
                    }
                } catch (_: Exception) {}

                var socket: BluetoothSocket? = null
                var connectError = ""

                // Step 1: Secure RFCOMM SPP
                socket = tryOpenRfcommSocket("secure-SPP", gen) {
                    device.createRfcommSocketToServiceRecord(SPP_UUID)
                }

                // Step 2: Insecure RFCOMM SPP fallback
                if (socket == null && gen == connGen.get()) {
                    socket = tryOpenRfcommSocket("insecure-SPP", gen) {
                        device.createInsecureRfcommSocketToServiceRecord(SPP_UUID)
                    }
                }

                // Step 3: Channel 1 reflection fallback for older 2014 BT 3.0 controllers
                if (socket == null && gen == connGen.get()) {
                    socket = tryOpenRfcommSocket("rfcomm-ch1", gen) {
                        val method = device.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType)
                        method.invoke(device, 1) as BluetoothSocket
                    }
                }

                if (gen != connGen.get() || !started.get()) {
                    try { socket?.close() } catch (_: Exception) {}
                    return@execute
                }

                if (socket == null) {
                    connectError = "Bluetooth SPP 연결 실패 (콘솔 Tablet/BT 모드 및 전원 확인)"
                    updateStatus(false, "", "", "Android", false, "connect_failed", connectError, gen)
                    return@execute
                }

                val inStream = try {
                    socket.inputStream
                } catch (e: Exception) {
                    try { socket.close() } catch (_: Exception) {}
                    updateStatus(false, "", "", "Android", false, "connect_failed", "SPP 입력 스트림 오류: ${e.message}", gen)
                    return@execute
                }
                val outStream = try {
                    socket.outputStream
                } catch (_: Exception) {
                    null
                }

                synchronized(stateLock) {
                    if (gen != connGen.get()) {
                        try { socket.close() } catch (_: Exception) {}
                        return@execute
                    }
                    activeSppSocket = socket
                    activeSppOut = outStream
                }

                saveLastConnected(candidate.id, candidate.name, "BT_CLASSIC")
                sppMidiParser.reset()

                updateStatus(
                    isConnected = true,
                    candidateId = candidate.id,
                    deviceName = candidate.name,
                    transport = "BT-SPP",
                    hasOutput = outStream != null,
                    reason = "connected",
                    error = "",
                    gen = gen
                )

                if (outStream != null) {
                    sendMidiOut(0xB0, 0x7F, 0x7F)
                }

                // Dedicated blocking reader thread for low-latency MIDI streaming.
                val reader = Thread({
                    val buf = ByteArray(256)
                    try {
                        while (gen == connGen.get() && started.get()) {
                            val n = inStream.read(buf)
                            if (n < 0) break
                            if (n > 0) {
                                sppMidiParser.feed(buf, 0, n)
                            }
                        }
                    } catch (ioe: IOException) {
                        if (gen == connGen.get() && started.get()) {
                            Log.i(TAG, "BT SPP read closed: ${ioe.message}")
                        }
                    } catch (e: Exception) {
                        if (gen == connGen.get() && started.get()) {
                            Log.w(TAG, "BT SPP read error: ${e.message}")
                        }
                    } finally {
                        if (gen == connGen.get() && started.get()) {
                            disconnectInternal(reason = "disconnected", error = "")
                        }
                    }
                }, "HerculesSppReader-$gen").apply {
                    isDaemon = true
                    priority = Thread.MAX_PRIORITY - 1
                }
                synchronized(stateLock) {
                    if (gen == connGen.get()) {
                        sppReaderThread = reader
                        reader.start()
                    }
                }
            }
        } catch (e: Exception) {
            updateStatus(false, "", "", "Android", false, "connect_failed", "SPP 연결 스케줄 실패: ${e.message}", gen)
        }
    }

    @SuppressLint("MissingPermission")
    private fun tryOpenRfcommSocket(label: String, gen: Int, create: () -> BluetoothSocket): BluetoothSocket? {
        if (gen != connGen.get() || !started.get()) return null
        var sock: BluetoothSocket? = null
        return try {
            sock = create()
            sock.connect()
            Log.i(TAG, "Connected via $label")
            sock
        } catch (e: Exception) {
            Log.d(TAG, "$label connect failed: ${e.message}")
            try { sock?.close() } catch (_: Exception) {}
            null
        }
    }

    // ==================== SCANNING, DISCOVERY & AUTO-RECONNECT ====================

    @SuppressLint("MissingPermission")
    private fun handleBleScanResult(result: ScanResult) {
        val device = result.device ?: return
        val addr = safeDeviceAddress(device) ?: return
        val record = result.scanRecord
        val advertisesBleMidi = record?.serviceUuids?.any { it == ParcelUuid(BLE_MIDI_SERVICE_UUID) } == true
        val advName = record?.deviceName?.trim().orEmpty()
        val devName = safeDeviceName(device)
        val bestName = when {
            devName.isNotBlank() -> devName
            advName.isNotBlank() -> advName
            advertisesBleMidi -> "BLE MIDI (${addr.takeLast(5)})"
            else -> ""
        }
        // Filter out unnamed BLE beacons unless they explicitly advertise the BLE MIDI service.
        if (bestName.isBlank() && !advertisesBleMidi) return
        upsertBluetoothCandidate(device, bestName, pairedHint = false, forceBleMidi = advertisesBleMidi)
        notifyDevicesUpdated()
    }

    private fun refreshUsbCandidates() {
        val mgr = midiManager ?: return
        // Prune stale USB entries first.
        val currentUsbIds = HashSet<String>()
        val devices = getUsbMidiDeviceInfos(mgr)
        for (info in devices) {
            val id = addUsbCandidate(info)
            if (id != null) currentUsbIds.add(id)
        }
        for (key in candidates.keys.toList()) {
            if (key.startsWith("usb:") && !currentUsbIds.contains(key)) {
                candidates.remove(key)
            }
        }
    }

    private fun addUsbCandidate(info: MidiDeviceInfo): String? {
        // Only register real hardware USB MIDI devices with at least one port.
        if (info.type != MidiDeviceInfo.TYPE_USB) return null
        if (info.outputPortCount <= 0 && info.inputPortCount <= 0) return null
        val id = "usb:${info.id}"
        val name = extractUsbName(info)
        candidates[id] = InternalCandidate(
            id = id,
            name = name,
            transport = "USB",
            paired = true,
            isHercules = isHerculesName(name),
            usbInfo = info
        )
        return id
    }

    @SuppressLint("MissingPermission")
    private fun refreshBondedCandidates() {
        val adapter = bluetoothAdapter ?: return
        if (!isAdapterEnabled(adapter) || !hasBtConnectPermission()) return
        val bonded = try {
            adapter.bondedDevices
        } catch (_: SecurityException) {
            null
        } catch (_: Exception) {
            null
        } ?: return

        for (dev in bonded) {
            val name = safeDeviceName(dev)
            upsertBluetoothCandidate(dev, name, pairedHint = true, forceBleMidi = false)
        }
    }

    private fun upsertBluetoothCandidate(
        device: BluetoothDevice,
        nameHint: String,
        pairedHint: Boolean,
        forceBleMidi: Boolean
    ) {
        val addr = safeDeviceAddress(device) ?: return
        val existing = candidates[addr]
        val finalName = when {
            nameHint.isNotBlank() -> nameHint
            existing != null && existing.name.isNotBlank() -> existing.name
            else -> "Bluetooth (${addr.takeLast(5)})"
        }
        val isPaired = pairedHint || existing?.paired == true || isDeviceBonded(device)
        val inferred = inferBtTransport(device, forceBleMidi)
        val transport = when {
            forceBleMidi -> "BLE_MIDI"
            existing?.transport == "BLE_MIDI" -> "BLE_MIDI"
            else -> inferred
        }
        val isHerc = isHerculesName(finalName) || forceBleMidi || existing?.isHercules == true

        candidates[addr] = InternalCandidate(
            id = addr,
            name = finalName,
            transport = transport,
            paired = isPaired,
            isHercules = isHerc,
            btDevice = device
        )
    }

    @SuppressLint("MissingPermission")
    private fun tryAutoReconnectBonded(address: String) {
        val adapter = bluetoothAdapter ?: return
        if (!isAdapterEnabled(adapter) || !hasBtConnectPermission()) return
        val bonded = try {
            adapter.bondedDevices
        } catch (_: Exception) {
            null
        } ?: return
        val target = bonded.firstOrNull { safeDeviceAddress(it).equals(address, ignoreCase = true) } ?: return
        val addr = safeDeviceAddress(target) ?: return
        val savedName = prefs.getString(KEY_LAST_NAME, "") ?: ""
        val name = safeDeviceName(target).ifBlank { savedName.ifBlank { "Hercules Universal DJ" } }
        val savedTransport = prefs.getString(KEY_LAST_TRANSPORT, "") ?: ""
        val transport = if (savedTransport in setOf("BT_CLASSIC", "BLE_MIDI", "BT_DUAL")) {
            savedTransport
        } else {
            inferBtTransport(target, forceBleMidi = false)
        }
        candidates[addr] = InternalCandidate(
            id = addr,
            name = name,
            transport = transport,
            paired = true,
            isHercules = isHerculesName(name),
            btDevice = target
        )
        notifyDevicesUpdated()
        Log.i(TAG, "Auto-reconnecting to last bonded device: $name ($addr, $transport)")
        connectCandidate(addr)
    }

    @SuppressLint("MissingPermission")
    private fun stopScanInternal(emit: Boolean) {
        mainHandler.removeCallbacks(stopScanRunnable)
        val wasScanning = scanning.getAndSet(false)
        try {
            val scanner = activeBleScanner
            val cb = activeBleScanCallback
            if (scanner != null && cb != null && hasBtScanPermission()) {
                scanner.stopScan(cb)
            }
        } catch (_: Exception) {
        } finally {
            activeBleScanner = null
            activeBleScanCallback = null
        }
        try {
            val adapter = bluetoothAdapter
            if (adapter != null && hasBtScanPermission() && adapter.isDiscovering) {
                adapter.cancelDiscovery()
            }
        } catch (_: Exception) {
        }
        if (emit && wasScanning) {
            notifyDevicesUpdated()
        }
    }

    // ==================== LIFECYCLE & CLEANUP HELPERS ====================

    private fun disconnectInternal(reason: String, error: String) {
        val gen = connGen.incrementAndGet()
        closeAllTransportsLocked()
        updateStatus(
            isConnected = false,
            candidateId = "",
            deviceName = "",
            transport = "Android",
            hasOutput = false,
            reason = reason,
            error = error,
            gen = gen
        )
    }

    private fun closeAllTransportsLocked() {
        cancelBleTimeout()
        val midiOut: MidiOutputPort?
        val midiIn: MidiInputPort?
        val midiDev: MidiDevice?
        val gatt: BluetoothGatt?
        val sppSock: BluetoothSocket?
        val sppOut: OutputStream?
        synchronized(stateLock) {
            midiOut = activeMidiOutPort; activeMidiOutPort = null
            midiIn = activeMidiInPort; activeMidiInPort = null
            midiDev = activeMidiDevice; activeMidiDevice = null
            gatt = activeGatt; activeGatt = null
            activeBleChar = null
            sppSock = activeSppSocket; activeSppSocket = null
            sppOut = activeSppOut; activeSppOut = null
            sppReaderThread = null
        }
        try { midiOut?.close() } catch (_: Exception) {}
        try { midiIn?.close() } catch (_: Exception) {}
        try { midiDev?.close() } catch (_: Exception) {}
        try {
            if (gatt != null && hasBtConnectPermission()) {
                gatt.disconnect()
            }
        } catch (_: Exception) {}
        try { gatt?.close() } catch (_: Exception) {}
        try { sppOut?.close() } catch (_: Exception) {}
        try { sppSock?.close() } catch (_: Exception) {}
    }

    @SuppressLint("MissingPermission")
    private fun closeGattLocked() {
        val gatt: BluetoothGatt?
        synchronized(stateLock) {
            gatt = activeGatt
            activeGatt = null
            activeBleChar = null
        }
        try {
            if (gatt != null && hasBtConnectPermission()) gatt.disconnect()
        } catch (_: Exception) {}
        try { gatt?.close() } catch (_: Exception) {}
    }

    private fun cancelBleTimeout() {
        bleTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        bleTimeoutRunnable = null
    }

    private fun registerReceivers() {
        if (!midiCallbackRegistered && midiManager != null) {
            try {
                @Suppress("DEPRECATION")
                midiManager.registerDeviceCallback(usbMidiCallback, mainHandler)
                midiCallbackRegistered = true
            } catch (e: Exception) {
                Log.w(TAG, "Failed to register MidiManager callback: ${e.message}")
            }
        }
        if (!btReceiverRegistered) {
            val filter = IntentFilter().apply {
                addAction(BluetoothDevice.ACTION_FOUND)
                addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED)
                addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED)
                addAction(BluetoothAdapter.ACTION_STATE_CHANGED)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    appContext.registerReceiver(btDiscoveryReceiver, filter, Context.RECEIVER_EXPORTED)
                } else {
                    @Suppress("UnspecifiedRegisterReceiverFlag")
                    appContext.registerReceiver(btDiscoveryReceiver, filter)
                }
                btReceiverRegistered = true
            } catch (e: Exception) {
                Log.w(TAG, "Failed to register BT receiver: ${e.message}")
            }
        }
    }

    private fun unregisterReceivers() {
        if (midiCallbackRegistered && midiManager != null) {
            try {
                midiManager.unregisterDeviceCallback(usbMidiCallback)
            } catch (_: Exception) {}
            midiCallbackRegistered = false
        }
        if (btReceiverRegistered) {
            try {
                appContext.unregisterReceiver(btDiscoveryReceiver)
            } catch (_: Exception) {}
            btReceiverRegistered = false
        }
    }

    private fun ensureExecutors() {
        if (outExecutor.isShutdown) {
            outExecutor = Executors.newSingleThreadExecutor { r ->
                Thread(r, "HerculesMidiOut").apply { isDaemon = true }
            }
        }
        if (connectExecutor.isShutdown) {
            connectExecutor = Executors.newSingleThreadExecutor { r ->
                Thread(r, "HerculesMidiConnect").apply { isDaemon = true }
            }
        }
    }

    // ==================== DISPATCH & UTILITY HELPERS ====================

    private fun dispatchMidiIn(status: Int, d1: Int, d2: Int) {
        inCount.incrementAndGet()
        try {
            onMidiIn(status, d1, d2)
        } catch (e: Exception) {
            Log.w(TAG, "onMidiIn callback error: ${e.message}")
        }
        try {
            onRawHex(String.format(Locale.US, "%02X %02X %02X", status and 0xFF, d1 and 0x7F, d2 and 0x7F))
        } catch (_: Exception) {
        }
    }

    private fun updateStatus(
        isConnected: Boolean,
        candidateId: String,
        deviceName: String,
        transport: String,
        hasOutput: Boolean,
        reason: String,
        error: String,
        gen: Int
    ) {
        if (gen != connGen.get()) return
        connected = isConnected
        activeCandidateId = candidateId
        activeDeviceName = deviceName
        activeTransport = transport
        activeHasOutput = hasOutput
        statusReason = reason
        lastError = error
        emitStatus()
        notifyDevicesUpdated()
    }

    private fun emitStatus() {
        val snap = getStatusJson()
        try {
            onStatusChanged(snap)
        } catch (e: Exception) {
            Log.w(TAG, "onStatusChanged callback error: ${e.message}")
        }
    }

    private fun notifyDevicesUpdated() {
        val list = getCandidates()
        try {
            onDevicesUpdated(list)
        } catch (e: Exception) {
            Log.w(TAG, "onDevicesUpdated callback error: ${e.message}")
        }
    }

    private fun saveLastConnected(address: String, name: String, transport: String) {
        if (address.startsWith("usb:")) return
        prefs.edit()
            .putString(KEY_LAST_ADDR, address.uppercase(Locale.US))
            .putString(KEY_LAST_NAME, name)
            .putString(KEY_LAST_TRANSPORT, transport)
            .apply()
    }

    private fun buildBleMidiPacket(rawMidi: ByteArray): ByteArray {
        val tsMs = (System.currentTimeMillis() and 0x1FFF).toInt()
        val header = (0x80 or ((tsMs shr 7) and 0x3F)).toByte()
        val tsLow = (0x80 or (tsMs and 0x7F)).toByte()
        val out = ByteArray(2 + rawMidi.size)
        out[0] = header
        out[1] = tsLow
        System.arraycopy(rawMidi, 0, out, 2, rawMidi.size)
        return out
    }

    @SuppressLint("MissingPermission")
    private fun writeBleCharacteristicNoResponse(
        gatt: BluetoothGatt,
        ch: BluetoothGattCharacteristic,
        payload: ByteArray
    ): Boolean {
        if (!hasBtConnectPermission()) return false
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                gatt.writeCharacteristic(ch, payload, BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE) == BluetoothStatusCodes.SUCCESS
            } else {
                @Suppress("DEPRECATION")
                ch.writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                @Suppress("DEPRECATION")
                ch.value = payload
                @Suppress("DEPRECATION")
                gatt.writeCharacteristic(ch)
            }
        } catch (e: Exception) {
            Log.w(TAG, "BLE MIDI write error: ${e.message}")
            false
        }
    }

    @SuppressLint("MissingPermission")
    private fun writeBleDescriptor(
        gatt: BluetoothGatt,
        descriptor: BluetoothGattDescriptor,
        value: ByteArray
    ): Boolean {
        if (!hasBtConnectPermission()) return false
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                gatt.writeDescriptor(descriptor, value) == BluetoothStatusCodes.SUCCESS
            } else {
                @Suppress("DEPRECATION")
                descriptor.value = value
                @Suppress("DEPRECATION")
                gatt.writeDescriptor(descriptor)
            }
        } catch (e: Exception) {
            Log.w(TAG, "BLE descriptor write error: ${e.message}")
            false
        }
    }

    private fun getUsbMidiDeviceInfos(mgr: MidiManager): List<MidiDeviceInfo> {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                mgr.getDevicesForTransport(MidiManager.TRANSPORT_MIDI_BYTE_STREAM).toList()
            } else {
                @Suppress("DEPRECATION")
                mgr.devices?.toList() ?: emptyList()
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun extractUsbName(info: MidiDeviceInfo): String {
        val props = info.properties
        val product = props.getString(MidiDeviceInfo.PROPERTY_PRODUCT)?.trim().orEmpty()
        val name = props.getString(MidiDeviceInfo.PROPERTY_NAME)?.trim().orEmpty()
        val mfr = props.getString(MidiDeviceInfo.PROPERTY_MANUFACTURER)?.trim().orEmpty()
        return when {
            name.isNotBlank() -> name
            mfr.isNotBlank() && product.isNotBlank() -> "$mfr $product"
            product.isNotBlank() -> product
            else -> "USB MIDI #${info.id}"
        }
    }

    private fun extractBluetoothDevice(intent: Intent): BluetoothDevice? {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun safeDeviceAddress(device: BluetoothDevice): String? {
        return try {
            device.address?.trim()?.uppercase(Locale.US)?.takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }

    @SuppressLint("MissingPermission")
    private fun safeDeviceName(device: BluetoothDevice): String {
        if (!hasBtConnectPermission()) return ""
        return try {
            device.name?.trim().orEmpty()
        } catch (_: SecurityException) {
            ""
        } catch (_: Exception) {
            ""
        }
    }

    @SuppressLint("MissingPermission")
    private fun isDeviceBonded(device: BluetoothDevice): Boolean {
        if (!hasBtConnectPermission()) return false
        return try {
            device.bondState == BluetoothDevice.BOND_BONDED
        } catch (_: SecurityException) {
            false
        } catch (_: Exception) {
            false
        }
    }

    @SuppressLint("MissingPermission")
    private fun inferBtTransport(device: BluetoothDevice, forceBleMidi: Boolean): String {
        if (forceBleMidi) return "BLE_MIDI"
        if (!hasBtConnectPermission()) return "BT_DUAL"
        return try {
            when (device.type) {
                BluetoothDevice.DEVICE_TYPE_LE -> "BLE_MIDI"
                BluetoothDevice.DEVICE_TYPE_CLASSIC -> "BT_CLASSIC"
                BluetoothDevice.DEVICE_TYPE_DUAL -> "BT_DUAL"
                else -> "BT_DUAL"
            }
        } catch (_: Exception) {
            "BT_DUAL"
        }
    }

    private fun isAdapterEnabled(adapter: BluetoothAdapter): Boolean {
        return try {
            adapter.isEnabled
        } catch (_: Exception) {
            false
        }
    }

    private fun hasBtConnectPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            appContext.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    private fun hasBtScanPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            appContext.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
        } else {
            appContext.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                appContext.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        }
    }

    private fun isHerculesName(name: String): Boolean {
        return HERCULES_PATTERN.containsMatchIn(name)
    }
}

private fun dataBytesForStatus(status: Int): Int {
    return when (status and 0xF0) {
        0xC0, 0xD0 -> 1
        0x80, 0x90, 0xA0, 0xB0, 0xE0 -> 2
        else -> 0
    }
}
