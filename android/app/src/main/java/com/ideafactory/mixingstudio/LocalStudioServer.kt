package com.ideafactory.mixingstudio

import android.content.Context
import android.media.MediaMetadataRetriever
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.text.Collator
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.Random
import java.util.zip.GZIPInputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Pure-Kotlin embedded HTTP/1.1 + RFC 6455 WebSocket server for Android standalone mode.
 * Provides full API parity with HerculesDJ/server.js using only Android SDK + Kotlin stdlib.
 */
class LocalStudioServer(
    private val context: Context,
    val port: Int = 3377,
    private val onMidiOut: (status: Int, d1: Int, d2: Int) -> Unit = { _, _, _ -> },
    private val onMidiReconnectRequest: () -> Unit = {},
    private val getMidiStatusJson: () -> JSONObject = { JSONObject() },
    private val onOpenBtPickerRequest: () -> Unit = {}
) {
    companion object {
        private const val TAG = "LocalStudioServer"
        private const val WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        private const val MUSIC_DIR = "/storage/emulated/0/Music"
        private const val DOWNLOAD_DIR = "/storage/emulated/0/Download"
        private const val STORAGE_ROOT = "/storage/emulated/0"

        private const val QUICK_SLOT_COUNT = 8
        private const val QUICK_FAVORITES_MAX = 200
        private const val SETLIST_MAX_SESSIONS = 30
        private const val SETLIST_MAX_ITEMS = 300
        private const val SETLIST_DEDUP_MS = 30_000L
        private const val GUEST_REQUEST_MAX = 50
        private const val GUEST_RATE_LIMIT_MS = 4_000L
        private const val COVER_CACHE_MAX = 200
        private const val MAX_SCAN_TRACKS = 5000
        private const val MAX_WS_FRAME_BYTES = 8 * 1024 * 1024
        private const val MAX_UPLOAD_BYTES = 120 * 1024 * 1024

        private val ALLOWED_WS_ROLES = setOf("host", "remote", "hud", "guest")
        private val VIDEO_EXTS = setOf(".mp4", ".mov", ".m4v")
        private val AUDIO_EXTS = setOf(
            ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".webm", ".opus", ".mp4", ".mov", ".m4v"
        )

        private val MIME_TYPES = mapOf(
            ".html" to "text/html; charset=utf-8",
            ".css" to "text/css; charset=utf-8",
            ".js" to "application/javascript; charset=utf-8",
            ".mjs" to "application/javascript; charset=utf-8",
            ".json" to "application/json; charset=utf-8",
            ".webmanifest" to "application/manifest+json; charset=utf-8",
            ".svg" to "image/svg+xml",
            ".png" to "image/png",
            ".webp" to "image/webp",
            ".jpg" to "image/jpeg",
            ".jpeg" to "image/jpeg",
            ".gif" to "image/gif",
            ".ico" to "image/x-icon",
            ".mp3" to "audio/mpeg",
            ".wav" to "audio/wav",
            ".m4a" to "audio/mp4",
            ".aac" to "audio/aac",
            ".ogg" to "audio/ogg",
            ".flac" to "audio/flac",
            ".webm" to "video/webm",
            ".opus" to "audio/opus",
            ".mp4" to "video/mp4",
            ".mov" to "video/quicktime",
            ".m4v" to "video/mp4"
        )

        private data class SeedSlot(val label: String, val path: String)

        private val QUICK_SEED_SLOTS: List<SeedSlot> = emptyList()

        private val TOAST_SEED_SLOTS: List<SeedSlot> = emptyList()

        private fun formatDuration(sec: Int): String {
            val s = maxOf(0, sec)
            return String.format(Locale.US, "%02d:%02d", s / 60, s % 60)
        }
    }

    private data class TrackRec(
        val id: String,
        val name: String,
        val title: String,
        @Volatile var artist: String,
        @Volatile var album: String,
        @Volatile var genre: String,
        @Volatile var bpm: Double,
        @Volatile var key: String,
        @Volatile var duration: Int,
        @Volatile var note: String,
        @Volatile var playedCount: Int,
        @Volatile var autoCue1: Boolean,
        @Volatile var tags: List<String>,
        @Volatile var hasCover: Boolean,
        val hasVideo: Boolean,
        val ext: String,
        val folder: String,
        val folderPath: String,
        val fullPath: String,
        val size: Long,
        val mtimeMs: Long,
        val source: String = "local"
    ) {
        fun toPublicJson(includeFullPath: Boolean = false): JSONObject {
            val durText = if (duration > 0) formatDuration(duration) else "--:--"
            val sizeText = if (size >= 1048576L) {
                String.format(Locale.US, "%.1f MB", size / 1048576.0)
            } else {
                "${maxOf(1L, Math.round(size / 1024.0))} KB"
            }
            val coverUrl = if (hasCover) "/api/cover/$id" else ""
            val tagsArr = JSONArray()
            for (t in tags) tagsArr.put(t)
            return JSONObject().apply {
                put("id", id)
                put("name", name)
                put("title", title)
                put("artist", artist)
                put("album", album)
                put("genre", genre)
                put("bpm", bpm)
                put("key", key)
                put("duration", duration)
                put("durationText", durText)
                put("note", note)
                put("playedCount", playedCount)
                put("autoCue1", autoCue1)
                put("tags", tagsArr)
                put("hasCover", hasCover)
                put("hasVideo", hasVideo)
                put("coverUrl", coverUrl)
                put("thumbnail", coverUrl)
                put("ext", ext)
                put("folder", folder)
                put("folderPath", folderPath)
                if (includeFullPath) put("fullPath", fullPath)
                put("size", size)
                put("sizeText", sizeText)
                put("mtimeMs", mtimeMs)
                put("source", source)
                put("url", "/api/stream/$id")
            }
        }
    }

    private data class DirCountEntry(val audioCount: Int, val dirCount: Int, val ts: Long)
    private data class CoverCacheEntry(val sig: String, val found: Boolean, val mime: String, val data: ByteArray?)

    private data class QuickSlotEntry(
        val slot: Int,
        val label: String,
        val path: String,
        val startSec: Double
    )

    private data class QuickFavEntry(
        val path: String,
        val label: String,
        val addedAt: Long
    )

    private class WsClient(
        val socket: Socket,
        private val out: OutputStream
    ) {
        @Volatile var role: String = "unknown"
        @Volatile var open: Boolean = true
        private val writeLock = Any()

        fun sendText(text: String) {
            if (!open) return
            val payload = text.toByteArray(Charsets.UTF_8)
            sendFrame(0x1, payload)
        }

        fun sendPong(payload: ByteArray) {
            if (!open) return
            sendFrame(0xA, payload)
        }

        fun sendClose() {
            if (!open) return
            sendFrame(0x8, ByteArray(0))
            closeQuietly()
        }

        private fun sendFrame(opcode: Int, payload: ByteArray) {
            synchronized(writeLock) {
                if (!open) return
                try {
                    val len = payload.size
                    val header = ByteArrayOutputStream(10)
                    header.write(0x80 or (opcode and 0x0F))
                    when {
                        len < 126 -> header.write(len)
                        len <= 65535 -> {
                            header.write(126)
                            header.write((len ushr 8) and 0xFF)
                            header.write(len and 0xFF)
                        }
                        else -> {
                            header.write(127)
                            val longLen = len.toLong()
                            for (shift in 56 downTo 0 step 8) {
                                header.write(((longLen ushr shift) and 0xFFL).toInt())
                            }
                        }
                    }
                    out.write(header.toByteArray())
                    if (len > 0) out.write(payload)
                    out.flush()
                } catch (_: IOException) {
                    open = false
                    try { socket.close() } catch (_: Exception) {}
                }
            }
        }

        fun closeQuietly() {
            open = false
            try { socket.close() } catch (_: Exception) {}
        }
    }

    // Directories & persistence files
    private val configDir = File(context.filesDir, "config")
    private val localTracksDir = File(context.filesDir, "tracks")
    private val settingsFile = File(configDir, "settings.json")
    private val cuesFile = File(configDir, "cues.json")
    private val trackMetaFile = File(configDir, "track-meta.json")
    private val setlistFile = File(configDir, "setlist-history.json")
    private val quickTracksFile = File(configDir, "quick-tracks.json")

    // Lifecycle & concurrency
    private val running = AtomicBoolean(false)
    private val threadCounter = AtomicInteger(1)
    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private var workerPool: ExecutorService? = null
    private var flushScheduler: ScheduledExecutorService? = null

    // Locks & state
    private val settingsLock = Any()
    private val metaLock = Any()
    private val setlistLock = Any()
    private val quickLock = Any()
    private val guestLock = Any()
    private val libraryLock = Any()

    private var settingsJson: JSONObject = JSONObject()
    private var cuesJson: JSONObject = JSONObject()
    private var trackMetaJson: JSONObject = JSONObject()
    private var setlistSessions: JSONArray = JSONArray()
    private var quickSlots: MutableList<QuickSlotEntry> = mutableListOf()
    private var toastSlots: MutableList<QuickSlotEntry> = mutableListOf()
    private var quickFavorites: MutableList<QuickFavEntry> = mutableListOf()
    private var quickUserEdited: Boolean = false

    private val trackMap = ConcurrentHashMap<String, TrackRec>()
    @Volatile private var trackList: List<TrackRec> = emptyList()
    private val libraryInitialized = AtomicBoolean(false)
    private val dirCountCache = ConcurrentHashMap<String, DirCountEntry>()

    private val coverCacheLock = Any()
    private val coverCache = object : LinkedHashMap<String, CoverCacheEntry>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CoverCacheEntry>?): Boolean {
            return size > COVER_CACHE_MAX
        }
    }

    // Flush timers
    private var metaDirty = false
    private var metaFlushFuture: ScheduledFuture<*>? = null
    private var setlistDirty = false
    private var setlistFlushFuture: ScheduledFuture<*>? = null

    // WebSocket Hub & Guest Request Board
    private val wsClients = CopyOnWriteArraySet<WsClient>()
    @Volatile private var lastHostState: Any? = null
    @Volatile private var lastHudState: JSONObject? = null
    @Volatile private var lastVjState: JSONObject? = null
    @Volatile private var lastPartyState: JSONObject? = null
    private val guestRequests = mutableListOf<JSONObject>()
    private val guestRateLimit = ConcurrentHashMap<String, Long>()
    private val random = Random()

    fun start() {
        if (!running.compareAndSet(false, true)) return

        configDir.mkdirs()
        localTracksDir.mkdirs()
        loadAllPersistedState()

        val pool = Executors.newCachedThreadPool { r ->
            Thread(r, "StudioHttp-${threadCounter.getAndIncrement()}").apply { isDaemon = true }
        }
        workerPool = pool
        flushScheduler = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "StudioFlush").apply { isDaemon = true }
        }

        val boundLatch = CountDownLatch(1)
        var bindError: Exception? = null

        val thread = Thread({
            try {
                val ss = ServerSocket().apply {
                    reuseAddress = true
                    bind(InetSocketAddress("0.0.0.0", port), 64)
                }
                serverSocket = ss
                Log.i(TAG, "LocalStudioServer listening on 0.0.0.0:$port")
                boundLatch.countDown()

                // Warm local track index asynchronously so boot stays non-blocking
                pool.execute {
                    try {
                        rebuildLibrary()
                    } catch (e: Exception) {
                        Log.w(TAG, "Initial library scan error: ${e.message}")
                    }
                }

                while (running.get() && !ss.isClosed) {
                    val client = try {
                        ss.accept()
                    } catch (_: SocketException) {
                        break
                    } catch (e: IOException) {
                        if (!running.get()) break
                        Log.w(TAG, "Accept IO error: ${e.message}")
                        continue
                    }
                    pool.execute { handleClientSocket(client) }
                }
            } catch (e: Exception) {
                bindError = e
                Log.e(TAG, "Failed to start server on port $port: ${e.message}")
                boundLatch.countDown()
            }
        }, "StudioAccept").apply { isDaemon = true }

        acceptThread = thread
        thread.start()

        try {
            boundLatch.await(2500, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        if (bindError != null) {
            running.set(false)
            throw RuntimeException("LocalStudioServer bind failed on port $port", bindError)
        }
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        flushMetaCacheSync()
        flushSetlistSync()

        try { serverSocket?.close() } catch (_: Exception) {}
        serverSocket = null

        for (c in wsClients) {
            c.closeQuietly()
        }
        wsClients.clear()

        try { flushScheduler?.shutdownNow() } catch (_: Exception) {}
        flushScheduler = null

        try { workerPool?.shutdownNow() } catch (_: Exception) {}
        workerPool = null

        try { acceptThread?.interrupt() } catch (_: Exception) {}
        acceptThread = null
        Log.i(TAG, "LocalStudioServer stopped")
    }

    fun broadcastMidiIn(status: Int, d1: Int, d2: Int) {
        val s = status and 0xFF
        val b1 = d1 and 0xFF
        val b2 = d2 and 0xFF
        val payload = "{\"type\":\"midi_in\",\"s\":$s,\"d1\":$b1,\"d2\":$b2}"
        for (client in wsClients) {
            if (client.open && client.role == "host") {
                client.sendText(payload)
            }
        }
    }

    fun broadcastMidiStatus(statusObj: JSONObject) {
        val copy = cloneJsonObject(statusObj)
        copy.put("type", "midi_status")
        broadcastJson(copy) { role -> role == "host" }
    }

    fun broadcastJson(obj: JSONObject, roleFilter: ((String) -> Boolean)? = null) {
        val payload = obj.toString()
        for (client in wsClients) {
            if (!client.open) continue
            if (roleFilter != null && !roleFilter(client.role)) continue
            client.sendText(payload)
        }
    }

    // ==================== PERSISTENCE & DEFAULTS ====================

    private fun buildDefaultSettings(): JSONObject {
        val defaultFolders = JSONArray()
        if (File(MUSIC_DIR).let { it.exists() && it.isDirectory }) {
            defaultFolders.put(MUSIC_DIR)
        }
        if (File(DOWNLOAD_DIR).let { it.exists() && it.isDirectory }) {
            defaultFolders.put(DOWNLOAD_DIR)
        }
        if (defaultFolders.length() == 0) {
            defaultFolders.put(MUSIC_DIR)
            defaultFolders.put(DOWNLOAD_DIR)
        }

        val recentFolders = JSONArray()

        val encDefaults = JSONObject().apply {
            put("enabled", true)
            put("debounceMs", 55)
            put("reverseLockMs", 150)
            put("reverseConfirmTicks", 2)
            put("clampStep", 1)
            put("disableBrowseKnob", false)
            put("invertBrowseDirection", false)
            put("remapBrowseTo", "none")
        }

        val jogDefaults = JSONObject().apply {
            put("enabled", true)
            put("sensitivity", 1.0)
            put("scratchSensitivity", 1.0)
            put("invertDirection", false)
        }

        val autoNextDefaults = JSONObject().apply {
            put("enabled", false)
            put("mode", "mix")
            put("leadSec", 12)
            put("order", "sequential")
            put("loopList", true)
        }

        val scoreboardDefaults = JSONArray().apply {
            put(JSONObject().apply { put("name", "A팀"); put("score", 0) })
            put(JSONObject().apply { put("name", "B팀"); put("score", 0) })
        }

        return JSONObject().apply {
            put("musicFolders", defaultFolders)
            put("customFolders", JSONArray())
            put("recentFolders", recentFolders)
            put("crossfaderCurve", "smooth")
            put("pitchRange", 0.08)
            put("quantize", true)
            put("keyLock", false)
            put("softTakeover", true)
            put("easyBeatmatchHud", true)
            put("encoderFilter", cloneJsonObject(encDefaults))
            put("encoder", cloneJsonObject(encDefaults))
            put("jogFilter", cloneJsonObject(jogDefaults))
            put("jog", cloneJsonObject(jogDefaults))
            put("uiScale", 1.0)
            put("autoSwitchDeckOnLoad", true)
            put("browsePushMode", "load")
            put("youtubeWithVideo", true)
            put("autoMixStyle", "smooth")
            put("autoNext", autoNextDefaults)
            put("customMappings", JSONObject())
            put("loadLock", false)
            put("trueSlipMode", false)
            put("ledOutputEnabled", false)
            put("hardwareProfile", "dj")
            put("edgeGlow", true)
            put("bigTouchHud", true)
            put("harmonicHighlight", false)
            put("renderFps", 60)
            put("cuesheets", JSONArray())
            put("customPads", JSONObject())
            put("soundboardBank", "basic")
            put("rouletteRange", JSONObject().apply { put("min", 1); put("max", 50) })
            put("rouletteNames", JSONArray())
            put("scoreboard", scoreboardDefaults)
            put("visualFx", "lite")
            put("samplerVolume", 1.25)
            put("cueDialControlsSampler", true)
            put("beatVolume", 1.0)
            put("beatAutoFill", true)
            put("beatSyncMode", "auto")
            put("beatIntensity", "hook")
            put("leftSamplerQuickSongs", true)
            put("quickDeckTarget", "A")
            put("quizFolder", "")
        }
    }

    private fun loadAllPersistedState() {
        synchronized(settingsLock) {
            val defaults = buildDefaultSettings()
            val disk = readJsonObjectSafe(settingsFile)
            settingsJson = sanitizeSettings(mergeJsonObjects(defaults, disk), defaults)
            writeJsonSafe(settingsFile, settingsJson.toString(2))
            cuesJson = readJsonObjectSafe(cuesFile)
        }
        synchronized(metaLock) {
            trackMetaJson = readJsonObjectSafe(trackMetaFile)
        }
        synchronized(setlistLock) {
            setlistSessions = readJsonArraySafe(setlistFile)
        }
        synchronized(quickLock) {
            loadOrSeedQuickTracksLocked()
        }
    }

    private fun sanitizeSettings(merged: JSONObject, defaults: JSONObject): JSONObject {
        val out = cloneJsonObject(merged)

        // Synchronize encoder / encoderFilter and jog / jogFilter aliases
        val encBase = defaults.optJSONObject("encoderFilter") ?: JSONObject()
        val encMerged = mergeJsonObjects(
            mergeJsonObjects(encBase, out.optJSONObject("encoder") ?: JSONObject()),
            out.optJSONObject("encoderFilter") ?: JSONObject()
        )
        out.put("encoderFilter", cloneJsonObject(encMerged))
        out.put("encoder", cloneJsonObject(encMerged))

        val jogBase = defaults.optJSONObject("jogFilter") ?: JSONObject()
        val jogMerged = mergeJsonObjects(
            mergeJsonObjects(jogBase, out.optJSONObject("jog") ?: JSONObject()),
            out.optJSONObject("jogFilter") ?: JSONObject()
        )
        out.put("jogFilter", cloneJsonObject(jogMerged))
        out.put("jog", cloneJsonObject(jogMerged))

        val autoBase = defaults.optJSONObject("autoNext") ?: JSONObject()
        out.put("autoNext", mergeJsonObjects(autoBase, out.optJSONObject("autoNext") ?: JSONObject()))

        val rlBase = defaults.optJSONObject("rouletteRange") ?: JSONObject()
        out.put("rouletteRange", mergeJsonObjects(rlBase, out.optJSONObject("rouletteRange") ?: JSONObject()))

        if (out.optJSONArray("rouletteNames") == null) out.put("rouletteNames", JSONArray())
        val sb = out.optJSONArray("scoreboard")
        if (sb == null || sb.length() == 0) out.put("scoreboard", defaults.optJSONArray("scoreboard") ?: JSONArray())

        val vfx = out.optString("visualFx", "lite")
        if (vfx != "off" && vfx != "lite" && vfx != "full") out.put("visualFx", "lite")

        val sv = out.optDouble("samplerVolume", 1.25)
        val clampedSv = if (sv.isFinite()) Math.round(sv.coerceIn(0.0, 2.5) * 100.0) / 100.0 else 1.25
        out.put("samplerVolume", clampedSv)

        if (out.opt("cueDialControlsSampler") !is Boolean) out.put("cueDialControlsSampler", true)

        val bv = out.optDouble("beatVolume", 1.0)
        val clampedBv = if (bv.isFinite()) Math.round(bv.coerceIn(0.0, 2.0) * 100.0) / 100.0 else 1.0
        out.put("beatVolume", clampedBv)

        if (out.opt("beatAutoFill") !is Boolean) out.put("beatAutoFill", true)

        val bSync = out.optString("beatSyncMode", "auto")
        if (bSync != "auto" && bSync != "free") out.put("beatSyncMode", "auto")

        val bInt = out.optString("beatIntensity", "hook")
        if (bInt != "verse" && bInt != "hook") out.put("beatIntensity", "hook")

        if (out.opt("leftSamplerQuickSongs") !is Boolean) out.put("leftSamplerQuickSongs", true)
        val qdt = out.optString("quickDeckTarget", "A")
        if (qdt != "A" && qdt != "B" && qdt != "auto") out.put("quickDeckTarget", "A")
        val rawQuizFolder = if (out.opt("quizFolder") is String) out.optString("quizFolder", "") else ""
        out.put("quizFolder", sanitizeSingleLine(rawQuizFolder, 500))
        if (out.opt("ledOutputEnabled") !is Boolean) out.put("ledOutputEnabled", false)

        if (out.optJSONArray("cuesheets") == null) out.put("cuesheets", JSONArray())
        if (out.optJSONObject("customPads") == null) out.put("customPads", JSONObject())
        if (out.optJSONObject("customMappings") == null) out.put("customMappings", JSONObject())
        if (out.optJSONArray("customFolders") == null) out.put("customFolders", JSONArray())

        val mf = out.optJSONArray("musicFolders")
        if (mf == null || mf.length() == 0) {
            out.put("musicFolders", defaults.optJSONArray("musicFolders") ?: JSONArray().put(MUSIC_DIR).put(DOWNLOAD_DIR))
        }
        val rf = out.optJSONArray("recentFolders")
        if (rf == null) {
            out.put("recentFolders", JSONArray())
        }
        return out
    }

    private fun buildSeededSlotList(seeds: List<SeedSlot>): Pair<MutableList<QuickSlotEntry>, Boolean> {
        val out = mutableListOf<QuickSlotEntry>()
        var foundAny = false
        for (i in 0 until QUICK_SLOT_COUNT) {
            val seed = seeds.getOrNull(i)
            val f = if (seed != null) File(seed.path) else null
            if (seed != null && f != null && f.exists() && f.isFile) {
                foundAny = true
                val resolved = normalizePath(f.absolutePath)
                val label = sanitizeSingleLine(seed.label, 28).ifEmpty { defaultQuickLabelFromPath(resolved) }
                out.add(QuickSlotEntry(i, label, resolved, 0.0))
            } else {
                out.add(QuickSlotEntry(i, "", "", 0.0))
            }
        }
        return Pair(out, foundAny)
    }

    private fun loadOrSeedQuickTracksLocked() {
        if (!quickTracksFile.exists()) {
            seedQuickTracksLocked(persistEvenIfEmpty = true)
            return
        }
        val raw = readJsonObjectSafe(quickTracksFile)
        quickUserEdited = raw.optBoolean("userEdited", false)
        quickSlots = normalizeQuickSlotsArray(raw.optJSONArray("slots"))
        toastSlots = normalizeQuickSlotsArray(raw.optJSONArray("toastSlots"))
        quickFavorites = normalizeQuickFavoritesArray(raw.optJSONArray("favorites"))
    }

    private fun seedQuickTracksLocked(persistEvenIfEmpty: Boolean) {
        val (slots, foundQuick) = buildSeededSlotList(QUICK_SEED_SLOTS)
        val (tSlots, foundToast) = buildSeededSlotList(TOAST_SEED_SLOTS)
        quickSlots = slots
        toastSlots = tSlots
        quickFavorites = mutableListOf()
        if (foundQuick || foundToast || persistEvenIfEmpty) {
            persistQuickTracksLocked()
        }
    }

    private fun serializeSlotList(list: List<QuickSlotEntry>): JSONArray {
        val arr = JSONArray()
        for (i in 0 until QUICK_SLOT_COUNT) {
            val s = list.getOrNull(i) ?: QuickSlotEntry(i, "", "", 0.0)
            arr.put(JSONObject().apply {
                put("slot", i)
                put("label", s.label)
                put("path", s.path)
                put("startSec", s.startSec)
            })
        }
        return arr
    }

    private fun persistQuickTracksLocked() {
        val slotsArr = serializeSlotList(quickSlots)
        val toastArr = serializeSlotList(toastSlots)
        val favsArr = JSONArray()
        for (f in quickFavorites) {
            favsArr.put(JSONObject().apply {
                put("path", f.path)
                put("label", f.label)
                put("addedAt", f.addedAt)
            })
        }
        val root = JSONObject().apply {
            put("userEdited", quickUserEdited)
            put("slots", slotsArr)
            put("toastSlots", toastArr)
            put("favorites", favsArr)
        }
        writeJsonSafe(quickTracksFile, root.toString(2))
    }

    private fun flushMetaCacheSync() {
        synchronized(metaLock) {
            metaFlushFuture?.cancel(false)
            metaFlushFuture = null
            if (!metaDirty) return
            metaDirty = false
            writeJsonSafe(trackMetaFile, trackMetaJson.toString(2))
        }
    }

    private fun flushMetaCacheSoon() {
        synchronized(metaLock) {
            if (!metaDirty || metaFlushFuture != null) return
            val sched = flushScheduler ?: return
            metaFlushFuture = sched.schedule({
                synchronized(metaLock) {
                    metaFlushFuture = null
                    if (!metaDirty) return@schedule
                    metaDirty = false
                    writeJsonSafe(trackMetaFile, trackMetaJson.toString(2))
                }
            }, 200, TimeUnit.MILLISECONDS)
        }
    }

    private fun flushSetlistSync() {
        synchronized(setlistLock) {
            setlistFlushFuture?.cancel(false)
            setlistFlushFuture = null
            if (!setlistDirty) return
            setlistDirty = false
            writeJsonSafe(setlistFile, setlistSessions.toString(2))
        }
    }

    private fun flushSetlistSoon() {
        synchronized(setlistLock) {
            if (!setlistDirty || setlistFlushFuture != null) return
            val sched = flushScheduler ?: return
            setlistFlushFuture = sched.schedule({
                synchronized(setlistLock) {
                    setlistFlushFuture = null
                    if (!setlistDirty) return@schedule
                    setlistDirty = false
                    writeJsonSafe(setlistFile, setlistSessions.toString(2))
                }
            }, 200, TimeUnit.MILLISECONDS)
        }
    }

    // ==================== TRACK REGISTRY & LIBRARY ====================

    private fun buildTrackRecord(file: File): TrackRec {
        val fullPath = normalizePath(file.absolutePath)
        val name = file.name
        val dot = name.lastIndexOf('.')
        val ext = if (dot > 0) name.substring(dot).lowercase(Locale.US) else ""
        val baseTitle = if (dot > 0) name.substring(0, dot) else name
        val id = hashId(fullPath)
        val size = file.length()
        val mtimeMs = file.lastModified()
        val sig = "v2_${size}_${mtimeMs}"

        val cached: JSONObject
        synchronized(metaLock) {
            val prev = trackMetaJson.optJSONObject(id)
            if (prev != null && prev.optString("sig") == sig) {
                cached = prev
            } else {
                val (parsedArtist, parsedTitle) = parseTitleArtist(name)
                val next = JSONObject().apply {
                    put("sig", sig)
                    put("title", prev?.optString("title")?.takeIf { it.isNotEmpty() } ?: parsedTitle)
                    put("artist", prev?.optString("artist")?.takeIf { it.isNotEmpty() } ?: parsedArtist)
                    put("album", prev?.optString("album") ?: "")
                    put("genre", prev?.optString("genre") ?: "")
                    put("bpm", prev?.optDouble("bpm", 0.0) ?: 0.0)
                    put("key", prev?.optString("key") ?: "")
                    put("duration", prev?.optInt("duration", 0) ?: 0)
                    put("hasCover", prev?.optBoolean("hasCover", false) ?: false)
                    put("note", prev?.optString("note") ?: "")
                    put("playedCount", prev?.optInt("playedCount", 0) ?: 0)
                    put("autoCue1", prev?.optBoolean("autoCue1", false) ?: false)
                    put("tags", prev?.optJSONArray("tags") ?: JSONArray())
                }
                trackMetaJson.put(id, next)
                metaDirty = true
                cached = next
            }
        }

        val tags = mutableListOf<String>()
        val tagsArr = cached.optJSONArray("tags")
        if (tagsArr != null) {
            for (i in 0 until tagsArr.length()) {
                val t = tagsArr.optString(i).trim()
                if (t.isNotEmpty()) tags.add(t)
            }
        }

        val existing = trackMap[id]
        if (existing != null && existing.fullPath == fullPath && existing.size == size && existing.mtimeMs == mtimeMs) {
            existing.bpm = cached.optDouble("bpm", 0.0)
            existing.key = cached.optString("key", "")
            existing.duration = cached.optInt("duration", 0)
            existing.note = cached.optString("note", "")
            existing.playedCount = cached.optInt("playedCount", 0)
            existing.autoCue1 = cached.optBoolean("autoCue1", false)
            existing.tags = tags
            existing.hasCover = cached.optBoolean("hasCover", false)
            return existing
        }

        val parentFile = file.parentFile
        val rec = TrackRec(
            id = id,
            name = name,
            title = baseTitle.ifEmpty { name },
            artist = cached.optString("artist", ""),
            album = cached.optString("album", ""),
            genre = cached.optString("genre", ""),
            bpm = cached.optDouble("bpm", 0.0),
            key = cached.optString("key", ""),
            duration = cached.optInt("duration", 0),
            note = cached.optString("note", ""),
            playedCount = cached.optInt("playedCount", 0),
            autoCue1 = cached.optBoolean("autoCue1", false),
            tags = tags,
            hasCover = cached.optBoolean("hasCover", false),
            hasVideo = VIDEO_EXTS.contains(ext),
            ext = if (ext.startsWith(".")) ext.substring(1).uppercase(Locale.US) else "",
            folder = parentFile?.name ?: "",
            folderPath = parentFile?.absolutePath ?: "",
            fullPath = fullPath,
            size = size,
            mtimeMs = mtimeMs
        )
        trackMap[id] = rec
        return rec
    }

    private fun registerTrackFile(rawPath: String?): TrackRec? {
        val trimmed = rawPath?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        val file = File(normalizePath(trimmed))
        if (!file.exists() || !file.isFile) return null
        if (file.name.startsWith(".")) return null
        val ext = fileExtLower(file.name)
        if (!AUDIO_EXTS.contains(ext) && !VIDEO_EXTS.contains(ext)) return null
        return try {
            buildTrackRecord(file)
        } catch (_: Exception) {
            null
        }
    }

    private fun getMusicFoldersList(): List<String> {
        val out = mutableListOf<String>()
        synchronized(settingsLock) {
            val arr = settingsJson.optJSONArray("musicFolders")
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val p = arr.optString(i).trim()
                    if (p.isNotEmpty()) out.add(normalizePath(p))
                }
            }
        }
        if (out.isEmpty()) {
            out.add(MUSIC_DIR)
            out.add(DOWNLOAD_DIR)
        }
        return out
    }

    private fun rebuildLibrary(): List<TrackRec> {
        synchronized(libraryLock) {
            val seen = HashSet<String>()
            val found = mutableListOf<TrackRec>()
            val folders = getMusicFoldersList()

            for (folder in folders) {
                val dir = File(folder)
                if (dir.exists() && dir.isDirectory) {
                    scanFolderRecursive(dir, 0, 5, seen, found)
                }
            }
            if (localTracksDir.exists() && localTracksDir.isDirectory) {
                scanFolderRecursive(localTracksDir, 0, 2, seen, found)
            }

            found.sortByDescending { it.mtimeMs }
            for (rec in found) {
                trackMap[rec.id] = rec
            }
            trackList = found
            libraryInitialized.set(true)

            synchronized(quickLock) {
                for (s in quickSlots) if (s.path.isNotEmpty()) registerTrackFile(s.path)
                for (s in toastSlots) if (s.path.isNotEmpty()) registerTrackFile(s.path)
                for (f in quickFavorites) if (f.path.isNotEmpty()) registerTrackFile(f.path)
            }
            flushMetaCacheSoon()
            Log.i(TAG, "Library indexed: ${found.size} tracks")
            return found
        }
    }

    private fun scanFolderRecursive(
        dir: File,
        depth: Int,
        maxDepth: Int,
        seen: MutableSet<String>,
        out: MutableList<TrackRec>
    ) {
        if (depth > maxDepth || out.size >= MAX_SCAN_TRACKS) return
        val entries = dir.listFiles() ?: return
        for (ent in entries) {
            if (out.size >= MAX_SCAN_TRACKS) return
            val name = ent.name
            if (name.startsWith(".") || name == "Android") continue
            if (ent.isDirectory) {
                scanFolderRecursive(ent, depth + 1, maxDepth, seen, out)
            } else if (ent.isFile) {
                val ext = fileExtLower(name)
                if (!AUDIO_EXTS.contains(ext)) continue
                val norm = normalizePath(ent.absolutePath)
                if (!seen.add(norm)) continue
                try {
                    out.add(buildTrackRecord(ent))
                } catch (_: Exception) {
                    // skip unreadable file
                }
            }
        }
    }

    private fun countAudioQuick(dir: File): DirCountEntry {
        val key = normalizePath(dir.absolutePath)
        val now = System.currentTimeMillis()
        val cached = dirCountCache[key]
        if (cached != null && now - cached.ts < 60_000L) return cached

        var audioCount = 0
        var dirCount = 0
        val entries = try { dir.listFiles() } catch (_: Exception) { null }
        if (entries != null) {
            val limit = minOf(entries.size, 180)
            for (i in 0 until limit) {
                val e = entries[i]
                val n = e.name
                if (n.startsWith(".")) continue
                if (e.isDirectory) dirCount += 1
                else if (e.isFile && AUDIO_EXTS.contains(fileExtLower(n))) audioCount += 1
            }
        }
        if (dirCountCache.size > 400) dirCountCache.clear()
        val entry = DirCountEntry(audioCount, dirCount, now)
        dirCountCache[key] = entry
        return entry
    }

    private fun buildFolderRootsJson(): JSONObject {
        val pinned = JSONArray()
        val drives = JSONArray()
        val roots = JSONArray()
        val seenPinned = HashSet<String>()

        fun addPin(label: String, pathStr: String, kind: String, requireExists: Boolean = true) {
            val norm = normalizePath(pathStr)
            if (!seenPinned.add(norm)) return
            val dir = File(norm)
            if (requireExists && (!dir.exists() || !dir.isDirectory)) return
            val c = if (dir.exists() && dir.isDirectory) countAudioQuick(dir) else DirCountEntry(0, 0, 0L)
            val obj = JSONObject().apply {
                put("name", label)
                put("path", norm)
                put("kind", kind)
                put("audioCount", c.audioCount)
                put("dirCount", c.dirCount)
            }
            pinned.put(obj)
            roots.put(cloneJsonObject(obj))
        }

        addPin("내 음악 (Music)", MUSIC_DIR, "folder", requireExists = false)
        addPin("다운로드 (Download)", DOWNLOAD_DIR, "folder", requireExists = false)

        for (f in getMusicFoldersList()) {
            val label = File(f).name.ifEmpty { f }
            addPin(label, f, "favorite", requireExists = true)
        }

        val internalDrive = JSONObject().apply {
            put("name", "내부 저장소")
            put("path", STORAGE_ROOT)
            put("kind", "drive")
        }
        drives.put(internalDrive)
        roots.put(cloneJsonObject(internalDrive))

        return JSONObject().apply {
            put("ok", true)
            put("pinned", pinned)
            put("drives", drives)
            put("roots", roots)
        }
    }

    private fun browseDirectoryJson(rawDir: String?): JSONObject {
        val targetPath = if (rawDir.isNullOrBlank()) {
            when {
                File(MUSIC_DIR).let { it.exists() && it.isDirectory } -> MUSIC_DIR
                File(DOWNLOAD_DIR).let { it.exists() && it.isDirectory } -> DOWNLOAD_DIR
                else -> STORAGE_ROOT
            }
        } else {
            normalizePath(rawDir)
        }

        val dirFile = File(targetPath)
        if (!dirFile.exists() || !dirFile.isDirectory) {
            throw IOException("존재하지 않거나 접근할 수 없는 폴더입니다.")
        }

        val resolved = normalizePath(dirFile.absolutePath)
        val entries = dirFile.listFiles() ?: emptyArray()
        val collator = Collator.getInstance(Locale.KOREAN).apply { strength = Collator.PRIMARY }

        data class SubDirItem(val name: String, val path: String, val audioCount: Int, val dirCount: Int)
        val subList = mutableListOf<SubDirItem>()
        val trackRecs = mutableListOf<TrackRec>()
        var counted = 0

        for (ent in entries) {
            val n = ent.name
            if (n.startsWith(".")) continue
            if (ent.isDirectory) {
                val stats = if (counted < 24) {
                    counted += 1
                    countAudioQuick(ent)
                } else {
                    DirCountEntry(0, 0, 0L)
                }
                subList.add(SubDirItem(n, normalizePath(ent.absolutePath), stats.audioCount, stats.dirCount))
            } else if (ent.isFile) {
                val ext = fileExtLower(n)
                if (!AUDIO_EXTS.contains(ext)) continue
                try {
                    trackRecs.add(buildTrackRecord(ent))
                } catch (_: Exception) {
                    // skip unreadable file
                }
            }
        }

        subList.sortWith { a, b ->
            val aHas = if (a.audioCount > 0) 1 else 0
            val bHas = if (b.audioCount > 0) 1 else 0
            if (bHas != aHas) bHas - aHas else collator.compare(a.name, b.name)
        }
        trackRecs.sortWith { a, b -> collator.compare(a.title, b.title) }
        flushMetaCacheSoon()

        val subfoldersArr = JSONArray()
        for (s in subList) {
            subfoldersArr.put(JSONObject().apply {
                put("name", s.name)
                put("path", s.path)
                put("audioCount", s.audioCount)
                put("dirCount", s.dirCount)
            })
        }

        val tracksArr = JSONArray()
        for (t in trackRecs) {
            tracksArr.put(t.toPublicJson(includeFullPath = false))
        }

        val parentFile = dirFile.parentFile
        val parentPath: String? = when {
            resolved == STORAGE_ROOT -> null
            parentFile != null && normalizePath(parentFile.absolutePath) != resolved -> {
                val pNorm = normalizePath(parentFile.absolutePath)
                if (pNorm.length < STORAGE_ROOT.length && resolved.startsWith(STORAGE_ROOT)) null else pNorm
            }
            else -> null
        }

        val breadcrumbs = JSONArray()
        if (resolved == STORAGE_ROOT || resolved.startsWith("$STORAGE_ROOT/")) {
            breadcrumbs.put(JSONObject().apply {
                put("name", "내부 저장소")
                put("path", STORAGE_ROOT)
            })
            val rel = resolved.removePrefix(STORAGE_ROOT).trimStart('/')
            if (rel.isNotEmpty()) {
                var acc = STORAGE_ROOT
                for (seg in rel.split('/')) {
                    if (seg.isEmpty()) continue
                    acc = "$acc/$seg"
                    breadcrumbs.put(JSONObject().apply {
                        put("name", seg)
                        put("path", acc)
                    })
                }
            }
        } else {
            var acc = ""
            for (seg in resolved.split('/').filter { it.isNotEmpty() }) {
                acc = "$acc/$seg"
                breadcrumbs.put(JSONObject().apply {
                    put("name", seg)
                    put("path", acc)
                })
            }
        }

        return JSONObject().apply {
            put("ok", true)
            put("dir", resolved)
            put("parent", parentPath ?: JSONObject.NULL)
            put("parentDir", parentPath ?: JSONObject.NULL)
            put("breadcrumbs", breadcrumbs)
            put("subfolders", subfoldersArr)
            put("folders", subfoldersArr)
            put("tracks", tracksArr)
        }
    }

    // ==================== QUICK TRACKS HYDRATION ====================

    private fun resolveQuickTrackPath(rawPath: String?, rawTrackId: String?): String {
        val p = rawPath?.trim().orEmpty()
        if (p.isNotEmpty()) return normalizePath(p)
        val tid = rawTrackId?.trim().orEmpty()
        if (tid.isNotEmpty()) {
            val rec = trackMap[tid]
            if (rec != null && rec.fullPath.isNotEmpty()) return normalizePath(rec.fullPath)
        }
        return ""
    }

    private fun normalizeQuickSlotsArray(rawSlots: JSONArray?): MutableList<QuickSlotEntry> {
        val byIdx = HashMap<Int, JSONObject>()
        if (rawSlots != null) {
            for (i in 0 until rawSlots.length()) {
                val item = rawSlots.optJSONObject(i) ?: continue
                val slotVal = item.optInt("slot", i)
                val idx = if (slotVal in 0 until QUICK_SLOT_COUNT) slotVal else i
                if (idx in 0 until QUICK_SLOT_COUNT && !byIdx.containsKey(idx)) {
                    byIdx[idx] = item
                }
            }
        }
        val out = mutableListOf<QuickSlotEntry>()
        for (i in 0 until QUICK_SLOT_COUNT) {
            val item = byIdx[i]
            val resolved = if (item != null) {
                resolveQuickTrackPath(item.optString("path", ""), item.optString("trackId", ""))
            } else ""
            if (resolved.isEmpty()) {
                out.add(QuickSlotEntry(i, "", "", 0.0))
            } else {
                val lbl = sanitizeSingleLine(item?.optString("label", "") ?: "", 28)
                    .ifEmpty { defaultQuickLabelFromPath(resolved) }
                val startSec = sanitizeQuickStartSec(item?.optDouble("startSec", 0.0) ?: 0.0)
                out.add(QuickSlotEntry(i, lbl, resolved, startSec))
            }
        }
        return out
    }

    private fun normalizeQuickFavoritesArray(rawFavs: JSONArray?): MutableList<QuickFavEntry> {
        val out = mutableListOf<QuickFavEntry>()
        val seen = HashSet<String>()
        if (rawFavs == null) return out
        for (i in 0 until rawFavs.length()) {
            val item = rawFavs.optJSONObject(i) ?: continue
            val resolved = resolveQuickTrackPath(item.optString("path", ""), item.optString("trackId", ""))
            if (resolved.isEmpty() || !seen.add(resolved)) continue
            val lbl = sanitizeSingleLine(item.optString("label", "") ?: "", 28)
                .ifEmpty { defaultQuickLabelFromPath(resolved) }
            val ts = item.optLong("addedAt", System.currentTimeMillis()).let { if (it > 0L) it else System.currentTimeMillis() }
            out.add(QuickFavEntry(resolved, lbl, ts))
            if (out.size >= QUICK_FAVORITES_MAX) break
        }
        return out
    }

    private fun resolveQuickTrackPortable(rawPath: String): TrackRec? {
        val p = rawPath.trim()
        if (p.isEmpty()) return null
        val direct = registerTrackFile(p)
        if (direct != null) return direct
        // Portable cross-platform remap for /music, /download, or /tracks relative paths
        val m = Regex("(?:^|[\\\\/])(music|download|downloads|tracks)[\\\\/](.+)$", RegexOption.IGNORE_CASE).find(p)
        if (m != null) {
            val tail = m.groupValues[2].replace('\\', '/').trimStart('/')
            if (tail.isNotEmpty()) {
                val mappedMusic = registerTrackFile("$MUSIC_DIR/$tail")
                if (mappedMusic != null) return mappedMusic
                val mappedDownload = registerTrackFile("$DOWNLOAD_DIR/$tail")
                if (mappedDownload != null) return mappedDownload
            }
        }
        val base = File(p.replace('\\', '/')).name.lowercase(Locale.ROOT)
        if (base.isNotEmpty()) {
            val found = trackList.firstOrNull { it.name.lowercase(Locale.ROOT) == base }
            if (found != null) return found
        }
        return null
    }

    private fun hydrateSlotListLocked(slotEntries: List<QuickSlotEntry>): JSONArray {
        val arr = JSONArray()
        for (i in 0 until QUICK_SLOT_COUNT) {
            val s = slotEntries.getOrNull(i) ?: QuickSlotEntry(i, "", "", 0.0)
            if (s.path.isEmpty()) {
                arr.put(JSONObject().apply {
                    put("slot", i)
                    put("label", "")
                    put("path", "")
                    put("startSec", 0)
                    put("missing", false)
                    put("track", JSONObject.NULL)
                })
                continue
            }
            val rec = resolveQuickTrackPortable(s.path)
            if (rec != null) {
                arr.put(JSONObject().apply {
                    put("slot", i)
                    put("label", s.label.ifEmpty { sanitizeSingleLine(rec.title, 28) })
                    put("path", rec.fullPath)
                    put("startSec", sanitizeQuickStartSec(s.startSec))
                    put("missing", false)
                    put("track", rec.toPublicJson(includeFullPath = true))
                })
            } else {
                arr.put(JSONObject().apply {
                    put("slot", i)
                    put("label", s.label.ifEmpty { defaultQuickLabelFromPath(s.path) })
                    put("path", s.path)
                    put("startSec", sanitizeQuickStartSec(s.startSec))
                    put("missing", true)
                    put("track", JSONObject.NULL)
                })
            }
        }
        return arr
    }

    private fun hydrateQuickTracksLocked(): JSONObject {
        val slotsArr = hydrateSlotListLocked(quickSlots)
        val toastArr = hydrateSlotListLocked(toastSlots)

        val favsArr = JSONArray()
        for (f in quickFavorites) {
            val rec = resolveQuickTrackPortable(f.path)
            if (rec != null) {
                favsArr.put(JSONObject().apply {
                    put("path", rec.fullPath)
                    put("label", f.label.ifEmpty { sanitizeSingleLine(rec.title, 28) })
                    put("addedAt", f.addedAt)
                    put("missing", false)
                    put("track", rec.toPublicJson(includeFullPath = true))
                })
            } else {
                favsArr.put(JSONObject().apply {
                    put("path", f.path)
                    put("label", f.label.ifEmpty { defaultQuickLabelFromPath(f.path) })
                    put("addedAt", f.addedAt)
                    put("missing", true)
                    put("track", JSONObject.NULL)
                })
            }
        }

        flushMetaCacheSoon()
        return JSONObject().apply {
            put("slots", slotsArr)
            put("toastSlots", toastArr)
            put("favorites", favsArr)
        }
    }

    // ==================== COVER ART EXTRACTION (200-ENTRY LRU) ====================

    private fun getOrExtractCover(track: TrackRec): CoverCacheEntry {
        val sig = "${track.size}_${track.mtimeMs}"
        synchronized(coverCacheLock) {
            val hit = coverCache[track.id]
            if (hit != null && hit.sig == sig) return hit
        }

        var picBytes: ByteArray? = null
        val mmr = MediaMetadataRetriever()
        try {
            mmr.setDataSource(track.fullPath)
            picBytes = mmr.embeddedPicture
        } catch (_: Exception) {
            picBytes = null
        } finally {
            try { mmr.release() } catch (_: Exception) {}
        }

        val entry = if (picBytes != null && picBytes.isNotEmpty()) {
            val isPng = picBytes.size >= 4 &&
                (picBytes[0].toInt() and 0xFF) == 0x89 &&
                (picBytes[1].toInt() and 0xFF) == 0x50 &&
                (picBytes[2].toInt() and 0xFF) == 0x4E &&
                (picBytes[3].toInt() and 0xFF) == 0x47
            CoverCacheEntry(sig, true, if (isPng) "image/png" else "image/jpeg", picBytes)
        } else {
            CoverCacheEntry(sig, false, "", null)
        }

        synchronized(coverCacheLock) {
            coverCache[track.id] = entry
        }
        return entry
    }

    // ==================== NETWORK / CLIENT HELPERS ====================

    private fun getNetworkUrls(): Pair<JSONArray, JSONArray> {
        val urlsArr = JSONArray()
        val ipsArr = JSONArray()
        val entries = mutableListOf<Triple<String, String, String>>() // iface, ip, kind

        try {
            val ifaces = NetworkInterface.getNetworkInterfaces()
            while (ifaces != null && ifaces.hasMoreElements()) {
                val nif = ifaces.nextElement()
                if (!nif.isUp || nif.isLoopback) continue
                val ifaceName = nif.name ?: "net"
                if (ifaceName.contains("dummy", ignoreCase = true) || ifaceName.contains("rmnet", ignoreCase = true)) continue
                val addrs = nif.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        val ip = addr.hostAddress ?: continue
                        if (ip.startsWith("169.254.")) continue
                        val kind = if (ip.startsWith("100.")) "tailscale" else "lan"
                        entries.add(Triple(ifaceName, ip, kind))
                    }
                }
            }
        } catch (_: Exception) {
            // ignore network enumeration error
        }

        entries.sortBy { if (it.third == "lan") 0 else 1 }
        for ((iface, ip, kind) in entries) {
            ipsArr.put(ip)
            urlsArr.put(JSONObject().apply {
                put("iface", iface)
                put("ip", ip)
                put("url", "http://$ip:$port")
                put("kind", kind)
            })
        }
        return Pair(urlsArr, ipsArr)
    }

    private fun countClientsByRoleJson(): JSONObject {
        var hosts = 0
        var remotes = 0
        var huds = 0
        var guests = 0
        for (c in wsClients) {
            if (!c.open) continue
            when (c.role) {
                "host" -> hosts++
                "remote" -> remotes++
                "hud" -> huds++
                "guest" -> guests++
            }
        }
        return JSONObject().apply {
            put("hosts", hosts)
            put("remotes", remotes)
            put("huds", huds)
            put("guests", guests)
        }
    }

    private fun broadcastClientCounts() {
        val counts = countClientsByRoleJson()
        counts.put("type", "clients")
        broadcastJson(counts)
    }

    private fun guestRequestsJsonArray(): JSONArray {
        val arr = JSONArray()
        synchronized(guestLock) {
            for (it in guestRequests) arr.put(cloneJsonObject(it))
        }
        return arr
    }

    private fun broadcastGuestRequests() {
        val msg = JSONObject().apply {
            put("type", "guest_requests")
            put("items", guestRequestsJsonArray())
        }
        broadcastJson(msg) { role -> role == "host" || role == "remote" }
    }

    // ==================== HTTP SOCKET HANDLER ====================

    private fun handleClientSocket(socket: Socket) {
        var keepOpenForWs = false
        try {
            socket.tcpNoDelay = true
            socket.soTimeout = 30_000
            val input = BufferedInputStream(socket.getInputStream(), 16384)
            val output = BufferedOutputStream(socket.getOutputStream(), 65536)

            val reqLine = readHttpLine(input) ?: return
            val parts = reqLine.split(' ')
            if (parts.size < 2) {
                sendSimpleText(output, 400, "Bad Request", "Bad Request")
                return
            }
            val method = parts[0].uppercase(Locale.US)
            val rawTarget = parts[1]

            val headers = HashMap<String, String>()
            while (true) {
                val line = readHttpLine(input) ?: return
                if (line.isEmpty()) break
                val idx = line.indexOf(':')
                if (idx > 0) {
                    val key = line.substring(0, idx).trim().lowercase(Locale.US)
                    val value = line.substring(idx + 1).trim()
                    headers[key] = value
                }
            }

            val qIdx = rawTarget.indexOf('?')
            val pathname = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
            val queryStr = if (qIdx >= 0) rawTarget.substring(qIdx + 1) else ""

            // WebSocket Upgrade on /ws
            if (method == "GET" && pathname == "/ws" &&
                headers["upgrade"].equals("websocket", ignoreCase = true) &&
                !headers["sec-websocket-key"].isNullOrBlank()
            ) {
                keepOpenForWs = true
                handleWebSocketUpgrade(socket, input, output, headers["sec-websocket-key"]!!)
                return
            }

            if (method == "OPTIONS") {
                sendRawHeaders(output, 204, "No Content", mapOf(
                    "Access-Control-Allow-Origin" to "*",
                    "Access-Control-Allow-Methods" to "GET, POST, PATCH, DELETE, OPTIONS",
                    "Access-Control-Allow-Headers" to "Content-Type, Range, X-Filename",
                    "Content-Length" to "0"
                ))
                output.flush()
                return
            }

            val params = parseQueryParams(queryStr)
            val remoteIp = socket.inetAddress?.hostAddress ?: "127.0.0.1"

            routeHttpRequest(method, pathname, params, headers, input, output, remoteIp)
            output.flush()
        } catch (_: SocketTimeoutException) {
            // normal idle timeout
        } catch (_: IOException) {
            // broken pipe / client abort (normal during audio range seeking)
        } catch (e: Exception) {
            Log.w(TAG, "HTTP handler error: ${e.message}")
        } finally {
            if (!keepOpenForWs) {
                try { socket.close() } catch (_: Exception) {}
            }
        }
    }

    private fun routeHttpRequest(
        method: String,
        pathname: String,
        params: Map<String, String>,
        headers: Map<String, String>,
        input: InputStream,
        output: OutputStream,
        remoteIp: String
    ) {
        try {
            // 1. /api/info
            if (method == "GET" && pathname == "/api/info") {
                val (urls, hostIps) = getNetworkUrls()
                val primaryUrl = if (urls.length() > 0) urls.getJSONObject(0).getString("url") else "http://127.0.0.1:$port"
                val mfCopy = JSONArray()
                for (f in getMusicFoldersList()) mfCopy.put(f)
                val info = JSONObject().apply {
                    put("ok", true)
                    put("isAndroid", true)
                    put("isDesktopApp", true)
                    put("port", port)
                    put("hostIps", hostIps)
                    put("primaryUrl", primaryUrl)
                    put("remoteUrl", "$primaryUrl/?mode=remote")
                    put("hudUrl", "$primaryUrl/?mode=hud")
                    put("guestUrl", "$primaryUrl/?mode=guest")
                    put("urls", urls)
                    put("qrSvg", "")
                    put("guestQrSvg", "")
                    put("tracksDir", MUSIC_DIR)
                    put("onlineCacheDir", "")
                    put("musicFolders", mfCopy)
                    put("clients", countClientsByRoleJson())
                    put("ytDlpAvailable", false)
                    put("ffmpegAvailable", false)
                    put("midi", safeGetMidiStatus())
                }
                sendJson(output, 200, info)
                return
            }

            // 2. /api/library & /api/library/rescan
            if (method == "GET" && pathname == "/api/library") {
                val rescan = params["rescan"] == "1"
                if (rescan || !libraryInitialized.get()) rebuildLibrary()
                val q = (params["q"] ?: "").trim().lowercase(Locale.ROOT)
                val tag = sanitizeSingleLine((params["tag"] ?: "").removePrefix("#"), 24).lowercase(Locale.ROOT)
                var items = trackList
                if (tag.isNotEmpty()) {
                    items = items.filter { tr -> tr.tags.any { it.lowercase(Locale.ROOT) == tag } }
                }
                if (q.isNotEmpty()) {
                    items = items.filter { tr ->
                        tr.title.lowercase(Locale.ROOT).contains(q) ||
                            tr.artist.lowercase(Locale.ROOT).contains(q) ||
                            tr.album.lowercase(Locale.ROOT).contains(q) ||
                            tr.genre.lowercase(Locale.ROOT).contains(q) ||
                            tr.note.lowercase(Locale.ROOT).contains(q) ||
                            tr.name.lowercase(Locale.ROOT).contains(q) ||
                            tr.folder.lowercase(Locale.ROOT).contains(q) ||
                            tr.tags.any { it.lowercase(Locale.ROOT).contains(q) }
                    }
                }
                val tracksArr = JSONArray()
                for (tr in items) tracksArr.put(tr.toPublicJson(includeFullPath = false))
                val foldersArr = JSONArray()
                for (f in getMusicFoldersList()) foldersArr.put(f)
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("count", items.size)
                    put("tracks", tracksArr)
                    put("folders", foldersArr)
                    put("tracksDir", MUSIC_DIR)
                })
                return
            }

            if (method == "POST" && pathname == "/api/library/rescan") {
                readBodyBytes(input, headers, 64 * 1024)
                val items = rebuildLibrary()
                val tracksArr = JSONArray()
                for (tr in items) tracksArr.put(tr.toPublicJson(includeFullPath = false))
                val foldersArr = JSONArray()
                for (f in getMusicFoldersList()) foldersArr.put(f)
                broadcastJson(JSONObject().apply {
                    put("type", "library_updated")
                    put("count", items.size)
                })
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("count", items.size)
                    put("tracks", tracksArr)
                    put("folders", foldersArr)
                    put("tracksDir", MUSIC_DIR)
                })
                return
            }

            // 3. /api/fs/roots & /api/fs/browse
            if (method == "GET" && pathname == "/api/fs/roots") {
                sendJson(output, 200, buildFolderRootsJson())
                return
            }

            if (method == "GET" && pathname == "/api/fs/browse") {
                try {
                    sendJson(output, 200, browseDirectoryJson(params["dir"]))
                } catch (e: IOException) {
                    sendJson(output, 400, JSONObject().apply {
                        put("ok", false)
                        put("error", e.message ?: "폴더를 열 수 없습니다.")
                    })
                }
                return
            }

            // 4. /api/stream/:id (HTTP 206 Range Streaming)
            if ((method == "GET" || method == "HEAD") && pathname.startsWith("/api/stream/")) {
                val id = safeDecodePathSegment(pathname.removePrefix("/api/stream/"))
                val track = trackMap[id]
                if (track == null) {
                    sendSimpleText(output, 404, "Not Found", "Track not found")
                    return
                }
                serveAudioStream(method == "HEAD", headers, output, track)
                return
            }

            // 5. /api/cover/:id
            if (method == "GET" && pathname.startsWith("/api/cover/")) {
                val id = safeDecodePathSegment(pathname.removePrefix("/api/cover/"))
                val track = trackMap[id]
                if (track == null) {
                    sendSimpleText(output, 404, "Not Found", "")
                    return
                }
                val sig = "${track.size}_${track.mtimeMs}"
                val etag = "\"cover-$id-$sig\""
                if (headers["if-none-match"] == etag) {
                    sendRawHeaders(output, 304, "Not Modified", mapOf(
                        "ETag" to etag,
                        "Cache-Control" to "public, max-age=86400",
                        "Content-Length" to "0"
                    ))
                    return
                }
                val entry = getOrExtractCover(track)
                if (!entry.found || entry.data == null) {
                    sendRawHeaders(output, 404, "Not Found", mapOf(
                        "Cache-Control" to "public, max-age=300",
                        "Content-Length" to "0"
                    ))
                    return
                }
                sendRawHeaders(output, 200, "OK", mapOf(
                    "Content-Type" to entry.mime,
                    "Content-Length" to entry.data.size.toString(),
                    "Cache-Control" to "public, max-age=86400",
                    "ETag" to etag
                ))
                output.write(entry.data)
                return
            }

            // 6. /api/config
            if (method == "GET" && pathname == "/api/config") {
                val resp = synchronized(settingsLock) {
                    JSONObject().apply {
                        put("settings", cloneJsonObject(settingsJson))
                        put("cues", cloneJsonObject(cuesJson))
                    }
                }
                sendJson(output, 200, resp)
                return
            }

            if (method == "POST" && pathname == "/api/config") {
                val raw = readBodyBytes(input, headers, 2 * 1024 * 1024).toString(Charsets.UTF_8)
                val body = parseJsonObjectSafe(raw)
                var updatedSettings: JSONObject? = null
                synchronized(settingsLock) {
                    val patch = body.optJSONObject("settings")
                    if (patch != null) {
                        val merged = mergeJsonObjects(settingsJson, patch)
                        // Special fields where full object/array replacement applies
                        if (patch.has("customMappings") && patch.optJSONObject("customMappings") != null) {
                            merged.put("customMappings", cloneJsonObject(patch.getJSONObject("customMappings")))
                        }
                        if (patch.has("customPads") && patch.optJSONObject("customPads") != null) {
                            merged.put("customPads", cloneJsonObject(patch.getJSONObject("customPads")))
                        }
                        if (patch.has("cuesheets") && patch.optJSONArray("cuesheets") != null) {
                            merged.put("cuesheets", sliceJsonArray(patch.getJSONArray("cuesheets"), 200))
                        }
                        if (patch.has("rouletteNames") && patch.optJSONArray("rouletteNames") != null) {
                            val cleanNames = JSONArray()
                            val src = patch.getJSONArray("rouletteNames")
                            for (i in 0 until minOf(src.length(), 500)) {
                                val n = sanitizeSingleLine(src.optString(i), 40)
                                if (n.isNotEmpty()) cleanNames.put(n)
                            }
                            merged.put("rouletteNames", cleanNames)
                        }
                        if (patch.has("scoreboard") && patch.optJSONArray("scoreboard") != null) {
                            val cleanSb = JSONArray()
                            val src = patch.getJSONArray("scoreboard")
                            for (i in 0 until minOf(src.length(), 8)) {
                                val team = src.optJSONObject(i) ?: continue
                                val nm = sanitizeSingleLine(team.optString("name"), 24).ifEmpty { "Team ${i + 1}" }
                                val sc = team.optInt("score", 0)
                                cleanSb.put(JSONObject().apply { put("name", nm); put("score", sc) })
                            }
                            merged.put("scoreboard", cleanSb)
                        }
                        if (patch.has("encoderFilter") && patch.optJSONObject("encoderFilter") != null) {
                            val cur = settingsJson.optJSONObject("encoderFilter") ?: JSONObject()
                            val next = mergeJsonObjects(cur, patch.getJSONObject("encoderFilter"))
                            merged.put("encoderFilter", cloneJsonObject(next))
                            merged.put("encoder", cloneJsonObject(next))
                        } else if (patch.has("encoder") && patch.optJSONObject("encoder") != null) {
                            val cur = settingsJson.optJSONObject("encoderFilter") ?: JSONObject()
                            val next = mergeJsonObjects(cur, patch.getJSONObject("encoder"))
                            merged.put("encoderFilter", cloneJsonObject(next))
                            merged.put("encoder", cloneJsonObject(next))
                        }
                        if (patch.has("jogFilter") && patch.optJSONObject("jogFilter") != null) {
                            val cur = settingsJson.optJSONObject("jogFilter") ?: JSONObject()
                            val next = mergeJsonObjects(cur, patch.getJSONObject("jogFilter"))
                            merged.put("jogFilter", cloneJsonObject(next))
                            merged.put("jog", cloneJsonObject(next))
                        } else if (patch.has("jog") && patch.optJSONObject("jog") != null) {
                            val cur = settingsJson.optJSONObject("jogFilter") ?: JSONObject()
                            val next = mergeJsonObjects(cur, patch.getJSONObject("jog"))
                            merged.put("jogFilter", cloneJsonObject(next))
                            merged.put("jog", cloneJsonObject(next))
                        }
                        if (patch.has("autoNext") && patch.optJSONObject("autoNext") != null) {
                            val cur = settingsJson.optJSONObject("autoNext") ?: JSONObject()
                            merged.put("autoNext", mergeJsonObjects(cur, patch.getJSONObject("autoNext")))
                        }
                        if (patch.has("rouletteRange") && patch.optJSONObject("rouletteRange") != null) {
                            val cur = settingsJson.optJSONObject("rouletteRange") ?: JSONObject()
                            merged.put("rouletteRange", mergeJsonObjects(cur, patch.getJSONObject("rouletteRange")))
                        }

                        settingsJson = sanitizeSettings(merged, buildDefaultSettings())
                        writeJsonSafe(settingsFile, settingsJson.toString(2))
                        updatedSettings = cloneJsonObject(settingsJson)
                    }
                    val cuesPatch = body.optJSONObject("cues")
                    if (cuesPatch != null) {
                        cuesJson = mergeJsonObjects(cuesJson, cuesPatch)
                        writeJsonSafe(cuesFile, cuesJson.toString(2))
                    }
                }
                if (updatedSettings != null) {
                    broadcastJson(JSONObject().apply {
                        put("type", "config_updated")
                        put("settings", updatedSettings)
                    })
                }
                val respSettings = synchronized(settingsLock) { cloneJsonObject(settingsJson) }
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("settings", respSettings)
                })
                return
            }

            // 7. /api/track-meta
            if (method == "GET" && pathname == "/api/track-meta") {
                val id = params["id"]?.trim().orEmpty()
                val resp = synchronized(metaLock) {
                    if (id.isNotEmpty()) {
                        JSONObject().apply {
                            put("ok", true)
                            put("meta", trackMetaJson.optJSONObject(id)?.let { cloneJsonObject(it) } ?: JSONObject.NULL)
                        }
                    } else {
                        JSONObject().apply {
                            put("ok", true)
                            put("meta", cloneJsonObject(trackMetaJson))
                        }
                    }
                }
                sendJson(output, 200, resp)
                return
            }

            if (method == "POST" && pathname == "/api/track-meta") {
                val raw = readBodyBytes(input, headers, 256 * 1024).toString(Charsets.UTF_8)
                val body = parseJsonObjectSafe(raw)
                val id = body.optString("id", "").trim()
                var savedMeta: JSONObject? = null
                if (id.isNotEmpty()) {
                    synchronized(metaLock) {
                        val prev = trackMetaJson.optJSONObject(id) ?: JSONObject()
                        val next = cloneJsonObject(prev)
                        if (body.has("bpm")) {
                            val b = body.optDouble("bpm", 0.0)
                            if (b.isFinite() && b > 0) next.put("bpm", Math.round(b * 10.0) / 10.0)
                        }
                        if (body.has("key")) {
                            val k = body.optString("key", "")
                            if (k.isNotEmpty()) next.put("key", k)
                        }
                        if (body.has("duration")) {
                            val d = body.optDouble("duration", 0.0)
                            if (d.isFinite() && d > 0) next.put("duration", Math.round(d).toInt())
                        }
                        if (body.has("note") && body.opt("note") is String) {
                            next.put("note", sanitizeSingleLine(body.optString("note", ""), 140))
                        }
                        val nextPlayed = when {
                            body.has("playedCount") && !body.isNull("playedCount") -> maxOf(0, body.optInt("playedCount", 0))
                            body.optBoolean("incrementPlayed", false) -> prev.optInt("playedCount", 0) + 1
                            else -> prev.optInt("playedCount", 0)
                        }
                        next.put("playedCount", nextPlayed)
                        if (body.opt("autoCue1") is Boolean) {
                            next.put("autoCue1", body.getBoolean("autoCue1"))
                        }
                        val rawTags = body.optJSONArray("tags")
                        if (rawTags != null) {
                            next.put("tags", sanitizeTags(rawTags))
                        }
                        trackMetaJson.put(id, next)
                        metaDirty = true
                        savedMeta = cloneJsonObject(next)
                    }
                    flushMetaCacheSoon()

                    val rec = trackMap[id]
                    val meta = savedMeta
                    if (rec != null && meta != null) {
                        rec.bpm = meta.optDouble("bpm", rec.bpm)
                        rec.key = meta.optString("key", rec.key)
                        rec.duration = meta.optInt("duration", rec.duration)
                        rec.note = meta.optString("note", rec.note)
                        rec.playedCount = meta.optInt("playedCount", rec.playedCount)
                        rec.autoCue1 = meta.optBoolean("autoCue1", rec.autoCue1)
                        val tArr = meta.optJSONArray("tags")
                        if (tArr != null) {
                            val list = mutableListOf<String>()
                            for (i in 0 until tArr.length()) list.add(tArr.optString(i))
                            rec.tags = list
                        }
                    }
                }
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("meta", savedMeta ?: JSONObject.NULL)
                })
                return
            }

            // 8. /api/quick-tracks
            if (method == "GET" && pathname == "/api/quick-tracks") {
                val hydrated = synchronized(quickLock) { hydrateQuickTracksLocked() }
                hydrated.put("ok", true)
                sendJson(output, 200, hydrated)
                return
            }

            if (method == "POST" && pathname == "/api/quick-tracks") {
                val raw = readBodyBytes(input, headers, 512 * 1024).toString(Charsets.UTF_8)
                val body = try {
                    JSONObject(raw.ifBlank { "{}" })
                } catch (_: Exception) {
                    sendJson(output, 400, JSONObject().apply {
                        put("ok", false)
                        put("error", "올바른 요청 형식이 아닙니다.")
                    })
                    return
                }

                var errorMsg: String? = null
                var extraFavorited: Boolean? = null
                val hydrated = synchronized(quickLock) {
                    val action = body.optString("action", "")
                    when (action) {
                        "setSlot", "setToastSlot" -> {
                            val slotIdx = body.optInt("slot", -1)
                            if (slotIdx !in 0 until QUICK_SLOT_COUNT) {
                                errorMsg = "슬롯 번호는 0~7 사이여야 합니다."
                            } else {
                                val targetList = if (action == "setToastSlot") {
                                    if (toastSlots.size < QUICK_SLOT_COUNT) toastSlots = normalizeQuickSlotsArray(null)
                                    toastSlots
                                } else {
                                    if (quickSlots.size < QUICK_SLOT_COUNT) quickSlots = normalizeQuickSlotsArray(null)
                                    quickSlots
                                }
                                val prev = targetList.getOrNull(slotIdx) ?: QuickSlotEntry(slotIdx, "", "", 0.0)
                                val hasExplicit = body.has("path") || body.has("trackId")
                                val nextPath = if (hasExplicit) {
                                    resolveQuickTrackPath(
                                        if (body.isNull("path")) "" else body.optString("path", ""),
                                        if (body.isNull("trackId")) "" else body.optString("trackId", "")
                                    )
                                } else prev.path
                                if (nextPath.isEmpty()) {
                                    targetList[slotIdx] = QuickSlotEntry(slotIdx, "", "", 0.0)
                                } else {
                                    val changed = prev.path.isEmpty() || prev.path != nextPath
                                    val nextLabel = if (body.has("label") && body.opt("label") is String) {
                                        sanitizeSingleLine(body.optString("label", ""), 28)
                                            .ifEmpty { defaultQuickLabelFromPath(nextPath) }
                                    } else if (changed) {
                                        defaultQuickLabelFromPath(nextPath)
                                    } else {
                                        prev.label.ifEmpty { defaultQuickLabelFromPath(nextPath) }
                                    }
                                    val nextStart = if (body.has("startSec") && !body.isNull("startSec")) {
                                        sanitizeQuickStartSec(body.optDouble("startSec", 0.0))
                                    } else if (changed) {
                                        0.0
                                    } else {
                                        sanitizeQuickStartSec(prev.startSec)
                                    }
                                    targetList[slotIdx] = QuickSlotEntry(slotIdx, nextLabel, nextPath, nextStart)
                                }
                                quickUserEdited = true
                            }
                        }
                        "clearSlot", "clearToastSlot" -> {
                            val slotIdx = body.optInt("slot", -1)
                            if (slotIdx !in 0 until QUICK_SLOT_COUNT) {
                                errorMsg = "슬롯 번호는 0~7 사이여야 합니다."
                            } else {
                                val targetList = if (action == "clearToastSlot") {
                                    if (toastSlots.size < QUICK_SLOT_COUNT) toastSlots = normalizeQuickSlotsArray(null)
                                    toastSlots
                                } else {
                                    if (quickSlots.size < QUICK_SLOT_COUNT) quickSlots = normalizeQuickSlotsArray(null)
                                    quickSlots
                                }
                                targetList[slotIdx] = QuickSlotEntry(slotIdx, "", "", 0.0)
                                quickUserEdited = true
                            }
                        }
                        "toggleFavorite" -> {
                            val targetPath = resolveQuickTrackPath(
                                if (body.isNull("path")) "" else body.optString("path", ""),
                                if (body.isNull("trackId")) "" else body.optString("trackId", "")
                            )
                            if (targetPath.isEmpty()) {
                                errorMsg = "유효한 트랙 경로 또는 ID가 필요합니다."
                            } else {
                                val idx = quickFavorites.indexOfFirst { it.path == targetPath }
                                if (idx >= 0) {
                                    quickFavorites.removeAt(idx)
                                    extraFavorited = false
                                } else {
                                    val lbl = sanitizeSingleLine(body.optString("label", ""), 28)
                                        .ifEmpty { defaultQuickLabelFromPath(targetPath) }
                                    quickFavorites.add(0, QuickFavEntry(targetPath, lbl, System.currentTimeMillis()))
                                    while (quickFavorites.size > QUICK_FAVORITES_MAX) {
                                        quickFavorites.removeAt(quickFavorites.size - 1)
                                    }
                                    extraFavorited = true
                                }
                                quickUserEdited = true
                            }
                        }
                        else -> {
                            if (body.optJSONArray("slots") != null) {
                                quickSlots = normalizeQuickSlotsArray(body.getJSONArray("slots"))
                                quickUserEdited = true
                            }
                            if (body.optJSONArray("toastSlots") != null) {
                                toastSlots = normalizeQuickSlotsArray(body.getJSONArray("toastSlots"))
                                quickUserEdited = true
                            }
                            if (body.optJSONArray("favorites") != null) {
                                quickFavorites = normalizeQuickFavoritesArray(body.getJSONArray("favorites"))
                                quickUserEdited = true
                            }
                        }
                    }
                    if (errorMsg == null) {
                        persistQuickTracksLocked()
                        hydrateQuickTracksLocked()
                    } else null
                }

                if (errorMsg != null || hydrated == null) {
                    sendJson(output, 400, JSONObject().apply {
                        put("ok", false)
                        put("error", errorMsg ?: "잘못된 요청입니다.")
                    })
                    return
                }
                hydrated.put("ok", true)
                if (extraFavorited != null) hydrated.put("favorited", extraFavorited)
                broadcastJson(JSONObject().apply { put("type", "quick_tracks_updated") })
                sendJson(output, 200, hydrated)
                return
            }

            // 9. /api/setlist*
            if (method == "GET" && pathname == "/api/setlist") {
                val copy = synchronized(setlistLock) { JSONArray(setlistSessions.toString()) }
                sendJson(output, 200, JSONObject().apply { put("sessions", copy) })
                return
            }

            if (method == "POST" && pathname == "/api/setlist/log") {
                val raw = readBodyBytes(input, headers, 64 * 1024).toString(Charsets.UTF_8)
                val body = try {
                    JSONObject(raw.ifBlank { "{}" })
                } catch (_: Exception) {
                    sendJson(output, 400, JSONObject().apply {
                        put("ok", false)
                        put("error", "올바른 요청 형식이 아닙니다.")
                    })
                    return
                }
                val result = logSetlistEntry(body)
                val status = if (result.has("error")) 400 else 200
                sendJson(output, status, result)
                return
            }

            if (method == "GET" && pathname == "/api/setlist/export") {
                val reqDate = sanitizeSingleLine(params["date"] ?: "", 16)
                val session: JSONObject? = synchronized(setlistLock) {
                    if (reqDate.isNotEmpty()) {
                        findSetlistSessionLocked(reqDate)
                    } else {
                        val today = formatLocalDate(System.currentTimeMillis())
                        findSetlistSessionLocked(today)
                            ?: (if (setlistSessions.length() > 0) setlistSessions.optJSONObject(0) else null)
                            ?: JSONObject().apply { put("date", today); put("items", JSONArray()) }
                    }
                }
                if (session == null) {
                    sendJson(output, 404, JSONObject().apply {
                        put("ok", false)
                        put("error", "해당 날짜의 셋리스트 기록이 없습니다.")
                    })
                    return
                }
                val safeDate = session.optString("date", formatLocalDate(System.currentTimeMillis()))
                    .replace(Regex("[^0-9-]"), "")
                    .ifEmpty { "setlist" }
                val bodyBytes = formatSetlistExportText(session).toByteArray(Charsets.UTF_8)
                sendRawHeaders(output, 200, "OK", mapOf(
                    "Content-Type" to "text/plain; charset=utf-8",
                    "Content-Disposition" to "attachment; filename=\"setlist-$safeDate.txt\"",
                    "Cache-Control" to "no-store",
                    "Content-Length" to bodyBytes.size.toString()
                ))
                output.write(bodyBytes)
                return
            }

            if (method == "DELETE" && (pathname == "/api/setlist" || pathname == "/api/setlist/")) {
                val copy = synchronized(setlistLock) {
                    val today = formatLocalDate(System.currentTimeMillis())
                    val next = JSONArray()
                    var removed = false
                    for (i in 0 until setlistSessions.length()) {
                        val s = setlistSessions.optJSONObject(i) ?: continue
                        if (!removed && s.optString("date") == today) {
                            removed = true
                            continue
                        }
                        next.put(s)
                    }
                    if (!removed && next.length() > 0) {
                        val trimmed = JSONArray()
                        for (i in 1 until next.length()) trimmed.put(next.get(i))
                        setlistSessions = trimmed
                    } else {
                        setlistSessions = next
                    }
                    setlistDirty = true
                    JSONArray(setlistSessions.toString())
                }
                flushSetlistSoon()
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("sessions", copy)
                })
                return
            }

            if (method == "DELETE" && pathname.startsWith("/api/setlist/")) {
                val targetDate = safeDecodePathSegment(pathname.removePrefix("/api/setlist/")).trim()
                val copy = synchronized(setlistLock) {
                    val next = JSONArray()
                    for (i in 0 until setlistSessions.length()) {
                        val s = setlistSessions.optJSONObject(i) ?: continue
                        if (s.optString("date") != targetDate) next.put(s)
                    }
                    setlistSessions = next
                    setlistDirty = true
                    JSONArray(setlistSessions.toString())
                }
                flushSetlistSoon()
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("sessions", copy)
                })
                return
            }

            // 10. /api/guest/requests*
            if (method == "GET" && pathname == "/api/guest/requests") {
                sendJson(output, 200, JSONObject().apply { put("items", guestRequestsJsonArray()) })
                return
            }

            if (method == "POST" && pathname == "/api/guest/requests") {
                val now = System.currentTimeMillis()
                val prevTs = guestRateLimit[remoteIp] ?: 0L
                if (now - prevTs < GUEST_RATE_LIMIT_MS) {
                    sendJson(output, 429, JSONObject().apply {
                        put("error", "잠시 후 다시 보내주세요. (4초 간격)")
                        put("retryAfterMs", GUEST_RATE_LIMIT_MS - (now - prevTs))
                    })
                    return
                }
                val raw = readBodyBytes(input, headers, 32 * 1024).toString(Charsets.UTF_8)
                val body = try {
                    JSONObject(raw.ifBlank { "{}" })
                } catch (_: Exception) {
                    sendJson(output, 400, JSONObject().apply { put("error", "올바른 요청 형식이 아닙니다.") })
                    return
                }
                val name = sanitizeSingleLine(body.optString("name", ""), 30).ifEmpty { "익명 관객" }
                val song = sanitizeSingleLine(body.optString("song", ""), 100)
                val cheer = sanitizeSingleLine(body.optString("cheer", ""), 120)
                if (song.isEmpty() && cheer.isEmpty()) {
                    sendJson(output, 400, JSONObject().apply { put("error", "신청곡 또는 응원 메시지를 입력해 주세요.") })
                    return
                }
                if (guestRateLimit.size > 500) {
                    guestRateLimit.entries.removeIf { now - it.value > GUEST_RATE_LIMIT_MS * 10 }
                }
                guestRateLimit[remoteIp] = now

                val randHex = String.format(Locale.US, "%06x", random.nextInt(0x1000000))
                val item = JSONObject().apply {
                    put("id", "req_${now.toString(36)}_$randHex")
                    put("name", name)
                    put("song", song)
                    put("cheer", cheer)
                    put("ts", now)
                    put("status", "pending")
                }
                synchronized(guestLock) {
                    guestRequests.add(0, item)
                    while (guestRequests.size > GUEST_REQUEST_MAX) {
                        guestRequests.removeAt(guestRequests.size - 1)
                    }
                }
                broadcastGuestRequests()
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("item", cloneJsonObject(item))
                    put("items", guestRequestsJsonArray())
                })
                return
            }

            if (method == "PATCH" && pathname.startsWith("/api/guest/requests/")) {
                val id = safeDecodePathSegment(pathname.removePrefix("/api/guest/requests/"))
                val raw = readBodyBytes(input, headers, 16 * 1024).toString(Charsets.UTF_8)
                val body = parseJsonObjectSafe(raw)
                val updated: JSONObject? = synchronized(guestLock) {
                    val target = guestRequests.find { it.optString("id") == id }
                    if (target != null) {
                        val st = body.optString("status", "")
                        if (st == "approved" || st == "pending") target.put("status", st)
                        cloneJsonObject(target)
                    } else null
                }
                if (updated == null) {
                    sendJson(output, 404, JSONObject().apply { put("error", "요청 항목을 찾을 수 없습니다.") })
                    return
                }
                broadcastGuestRequests()
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("item", updated)
                    put("items", guestRequestsJsonArray())
                })
                return
            }

            if (method == "DELETE" && (pathname == "/api/guest/requests" || pathname == "/api/guest/requests/")) {
                synchronized(guestLock) { guestRequests.clear() }
                broadcastGuestRequests()
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("items", JSONArray())
                })
                return
            }

            if (method == "DELETE" && pathname.startsWith("/api/guest/requests/")) {
                val id = safeDecodePathSegment(pathname.removePrefix("/api/guest/requests/"))
                val removed = synchronized(guestLock) {
                    val before = guestRequests.size
                    guestRequests.removeAll { it.optString("id") == id }
                    guestRequests.size < before
                }
                broadcastGuestRequests()
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("removed", removed)
                    put("items", guestRequestsJsonArray())
                })
                return
            }

            // 11. /api/folders & /api/folders/pick
            if (method == "POST" && pathname == "/api/folders") {
                val raw = readBodyBytes(input, headers, 256 * 1024).toString(Charsets.UTF_8)
                val body = parseJsonObjectSafe(raw)
                val action = body.optString("action", "")
                val pathArg = body.optString("path", "").trim()
                if (action == "add" && pathArg.isNotEmpty()) {
                    val target = File(normalizePath(pathArg))
                    if (!target.exists() || !target.isDirectory) {
                        sendJson(output, 400, JSONObject().apply { put("error", "유효한 폴더 경로가 아닙니다.") })
                        return
                    }
                    val norm = normalizePath(target.absolutePath)
                    synchronized(settingsLock) {
                        val arr = settingsJson.optJSONArray("musicFolders") ?: JSONArray()
                        var exists = false
                        for (i in 0 until arr.length()) {
                            if (normalizePath(arr.optString(i)) == norm) { exists = true; break }
                        }
                        if (!exists) {
                            arr.put(norm)
                            settingsJson.put("musicFolders", arr)
                            writeJsonSafe(settingsFile, settingsJson.toString(2))
                        }
                    }
                } else if (action == "remove" && pathArg.isNotEmpty()) {
                    val norm = normalizePath(pathArg)
                    synchronized(settingsLock) {
                        val arr = settingsJson.optJSONArray("musicFolders") ?: JSONArray()
                        val next = JSONArray()
                        for (i in 0 until arr.length()) {
                            val v = arr.optString(i)
                            if (normalizePath(v) != norm) next.put(v)
                        }
                        settingsJson.put("musicFolders", next)
                        writeJsonSafe(settingsFile, settingsJson.toString(2))
                    }
                }
                val items = rebuildLibrary()
                val tracksArr = JSONArray()
                for (tr in items) tracksArr.put(tr.toPublicJson(includeFullPath = false))
                val foldersArr = JSONArray()
                for (f in getMusicFoldersList()) foldersArr.put(f)
                broadcastJson(JSONObject().apply {
                    put("type", "library_updated")
                    put("count", items.size)
                })
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("folders", foldersArr)
                    put("count", items.size)
                    put("tracks", tracksArr)
                })
                return
            }

            if (method == "POST" && pathname == "/api/folders/pick") {
                readBodyBytes(input, headers, 16 * 1024)
                sendJson(output, 200, JSONObject().apply {
                    put("canceled", true)
                    put("error", "안드로이드에서는 좌측 폴더 탐색기에서 폴더를 선택해 주세요.")
                })
                return
            }

            // 12. /api/midi/status, /api/midi/reconnect, /api/midi/picker
            if (method == "GET" && pathname == "/api/midi/status") {
                sendJson(output, 200, safeGetMidiStatus())
                return
            }

            if (method == "POST" && pathname == "/api/midi/reconnect") {
                readBodyBytes(input, headers, 16 * 1024)
                try { onMidiReconnectRequest() } catch (_: Exception) {}
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("midi", safeGetMidiStatus())
                })
                return
            }

            if (method == "POST" && pathname == "/api/midi/picker") {
                readBodyBytes(input, headers, 16 * 1024)
                try { onOpenBtPickerRequest() } catch (_: Exception) {}
                sendJson(output, 200, JSONObject().apply { put("ok", true) })
                return
            }

            // 13. /api/online/* clean Android stubs (0 HTTP errors for UI startup)
            if (method == "GET" && pathname == "/api/online/cached") {
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("items", JSONArray())
                })
                return
            }

            if (method == "DELETE" && pathname.startsWith("/api/online/cached/")) {
                sendJson(output, 200, JSONObject().apply { put("ok", true) })
                return
            }

            if (method == "GET" && pathname == "/api/online/search") {
                val q = (params["q"] ?: "").trim()
                sendJson(output, 200, searchYouTubeLive(q))
                return
            }

            if (method == "GET" && pathname == "/api/online/playlist") {
                val listId = params["list"]
                if (listId != null) {
                    sendJson(output, 200, publicYouTubePlaylist(listId))
                    return
                }
                sendJson(output, 400, JSONObject().apply {
                    put("ok", false)
                    put("error", "안드로이드 단독 앱에서는 기기 로컬 음악 폴더를 이용해 주세요.")
                })
                return
            }

            if (method == "POST" && (pathname == "/api/online/resolve" || pathname == "/api/online/load")) {
                readBodyBytes(input, headers, 256 * 1024)
                sendJson(output, 400, JSONObject().apply {
                    put("ok", false)
                    put("error", "안드로이드 단독 앱에서는 기기 로컬 음악 파일을 재생합니다.")
                })
                return
            }

            // 14. /api/upload
            if (method == "POST" && pathname == "/api/upload") {
                val rawHeader = headers["x-filename"] ?: "uploaded-track.mp3"
                val decoded = safeDecodePathSegment(rawHeader)
                val baseName = File(decoded).name.replace(Regex("[<>:\"/\\\\|?*\\x00-\\x1F]"), "_")
                val ext = fileExtLower(baseName)
                if (!AUDIO_EXTS.contains(ext)) {
                    sendJson(output, 400, JSONObject().apply {
                        put("error", "지원하는 오디오 파일 형식(MP3, WAV, M4A, FLAC, OGG 등)이 아닙니다.")
                    })
                    return
                }
                val data = readBodyBytes(input, headers, MAX_UPLOAD_BYTES)
                localTracksDir.mkdirs()
                val dest = File(localTracksDir, baseName)
                dest.writeBytes(data)
                val rec = buildTrackRecord(dest)
                val items = rebuildLibrary()
                broadcastJson(JSONObject().apply {
                    put("type", "library_updated")
                    put("count", items.size)
                })
                sendJson(output, 200, JSONObject().apply {
                    put("ok", true)
                    put("track", rec.toPublicJson(includeFullPath = false))
                    put("count", items.size)
                })
                return
            }

            // 15. Static assets from APK assets/public/
            if (method == "GET" || method == "HEAD") {
                serveAssetFile(method == "HEAD", pathname, output)
                return
            }

            sendSimpleText(output, 405, "Method Not Allowed", "Method Not Allowed")
        } catch (e: Exception) {
            Log.w(TAG, "Route error [$method $pathname]: ${e.message}")
            sendJson(output, 500, JSONObject().apply {
                put("ok", false)
                put("error", e.message ?: "Internal Server Error")
            })
        }
    }

    // ==================== STATIC ASSETS & RANGE AUDIO STREAMING ====================

    private fun serveAssetFile(headOnly: Boolean, pathname: String, output: OutputStream) {
        val rawRel = if (pathname == "/" || pathname.isEmpty()) "index.html" else pathname.trimStart('/')
        val decoded = try {
            URLDecoder.decode(rawRel, "UTF-8")
        } catch (_: Exception) {
            sendSimpleText(output, 400, "Bad Request", "Bad Request")
            return
        }
        if (decoded.contains("..") || decoded.contains('\u0000') || decoded.contains('\\')) {
            sendSimpleText(output, 403, "Forbidden", "Forbidden")
            return
        }
        val assetPath = "public/$decoded"
        val assetStream = try {
            context.assets.open(assetPath)
        } catch (_: IOException) {
            sendSimpleText(output, 404, "Not Found", "Not Found")
            return
        }

        val ext = fileExtLower(decoded)
        val mime = MIME_TYPES[ext] ?: "application/octet-stream"
        val cacheCtrl = if (ext == ".html" || ext == ".js" || ext == ".mjs" || ext == ".css" || ext == ".json" || ext == ".webmanifest") {
            "no-cache"
        } else {
            "public, max-age=3600"
        }

        assetStream.use { stream ->
            val bytes = stream.readBytes()
            sendRawHeaders(output, 200, "OK", mapOf(
                "Content-Type" to mime,
                "Content-Length" to bytes.size.toString(),
                "Cache-Control" to cacheCtrl
            ))
            if (!headOnly && bytes.isNotEmpty()) {
                output.write(bytes)
            }
        }
    }

    private fun serveAudioStream(
        headOnly: Boolean,
        headers: Map<String, String>,
        output: OutputStream,
        track: TrackRec
    ) {
        val file = File(track.fullPath)
        if (!file.exists() || !file.isFile) {
            sendSimpleText(output, 404, "Not Found", "File not found")
            return
        }
        val fileSize = file.length()
        val ext = fileExtLower(file.name)
        val mime = MIME_TYPES[ext] ?: "application/octet-stream"
        val rangeHeader = headers["range"]

        if (!rangeHeader.isNullOrBlank()) {
            val match = Regex("^bytes=(\\d*)-(\\d*)$").matchEntire(rangeHeader.trim())
            if (match == null || fileSize <= 0L) {
                sendRawHeaders(output, 416, "Range Not Satisfiable", mapOf(
                    "Content-Range" to "bytes */$fileSize",
                    "Content-Length" to "0"
                ))
                return
            }
            val startStr = match.groupValues[1]
            val endStr = match.groupValues[2]
            val start: Long
            val end: Long
            if (startStr.isEmpty() && endStr.isNotEmpty()) {
                val suffix = endStr.toLongOrNull() ?: 0L
                start = maxOf(0L, fileSize - suffix)
                end = fileSize - 1L
            } else {
                start = startStr.toLongOrNull() ?: 0L
                end = minOf(endStr.toLongOrNull() ?: (fileSize - 1L), fileSize - 1L)
            }
            if (start < 0L || start >= fileSize || start > end) {
                sendRawHeaders(output, 416, "Range Not Satisfiable", mapOf(
                    "Content-Range" to "bytes */$fileSize",
                    "Content-Length" to "0"
                ))
                return
            }
            val contentLen = end - start + 1L
            sendRawHeaders(output, 206, "Partial Content", mapOf(
                "Content-Range" to "bytes $start-$end/$fileSize",
                "Accept-Ranges" to "bytes",
                "Content-Length" to contentLen.toString(),
                "Content-Type" to mime,
                "Cache-Control" to "no-cache"
            ))
            if (!headOnly) {
                streamFileRange(file, start, contentLen, output)
            }
        } else {
            sendRawHeaders(output, 200, "OK", mapOf(
                "Content-Length" to fileSize.toString(),
                "Accept-Ranges" to "bytes",
                "Content-Type" to mime,
                "Cache-Control" to "no-cache"
            ))
            if (!headOnly) {
                streamFileRange(file, 0L, fileSize, output)
            }
        }
    }

    private fun streamFileRange(file: File, start: Long, length: Long, output: OutputStream) {
        RandomAccessFile(file, "r").use { raf ->
            raf.seek(start)
            val buf = ByteArray(65536)
            var remaining = length
            while (remaining > 0L) {
                val toRead = minOf(buf.size.toLong(), remaining).toInt()
                val read = raf.read(buf, 0, toRead)
                if (read <= 0) break
                output.write(buf, 0, read)
                remaining -= read.toLong()
            }
            output.flush()
        }
    }

    // ==================== RFC 6455 WEBSOCKET ENGINE ====================

    private fun handleWebSocketUpgrade(
        socket: Socket,
        input: InputStream,
        output: OutputStream,
        wsKey: String
    ) {
        val acceptBytes = MessageDigest.getInstance("SHA-1")
            .digest((wsKey.trim() + WS_GUID).toByteArray(Charsets.US_ASCII))
        val acceptKey = Base64.encodeToString(acceptBytes, Base64.NO_WRAP)

        val handshake = StringBuilder()
            .append("HTTP/1.1 101 Switching Protocols\r\n")
            .append("Upgrade: websocket\r\n")
            .append("Connection: Upgrade\r\n")
            .append("Sec-WebSocket-Accept: ").append(acceptKey).append("\r\n")
            .append("\r\n")
            .toString()
        output.write(handshake.toByteArray(Charsets.US_ASCII))
        output.flush()

        socket.soTimeout = 0
        socket.tcpNoDelay = true

        val client = WsClient(socket, output)
        wsClients.add(client)

        try {
            var fragOpcode = -1
            val fragBuf = ByteArrayOutputStream()

            while (running.get() && client.open) {
                val b0 = input.read()
                if (b0 == -1) break
                val b1 = input.read()
                if (b1 == -1) break

                val fin = (b0 and 0x80) != 0
                val opcode = b0 and 0x0F
                val masked = (b1 and 0x80) != 0
                var payloadLen = (b1 and 0x7F).toLong()

                if (payloadLen == 126L) {
                    val hi = input.read()
                    val lo = input.read()
                    if (hi == -1 || lo == -1) break
                    payloadLen = ((hi shl 8) or lo).toLong()
                } else if (payloadLen == 127L) {
                    var v = 0L
                    for (i in 0 until 8) {
                        val b = input.read()
                        if (b == -1) return
                        v = (v shl 8) or (b.toLong() and 0xFFL)
                    }
                    payloadLen = v
                }

                if (payloadLen < 0L || payloadLen > MAX_WS_FRAME_BYTES) {
                    client.sendClose()
                    break
                }

                val maskKey = if (masked) {
                    val m = ByteArray(4)
                    if (!readExact(input, m, 0, 4)) break
                    m
                } else null

                val payload = ByteArray(payloadLen.toInt())
                if (payload.isNotEmpty() && !readExact(input, payload, 0, payload.size)) break
                if (maskKey != null) {
                    for (i in payload.indices) {
                        payload[i] = (payload[i].toInt() xor maskKey[i and 3].toInt()).toByte()
                    }
                }

                when (opcode) {
                    0x8 -> { // Close
                        client.sendClose()
                        break
                    }
                    0x9 -> { // Ping
                        client.sendPong(payload)
                    }
                    0xA -> { // Pong
                        // ignore
                    }
                    0x1, 0x2 -> { // Text / Binary
                        if (fin) {
                            if (opcode == 0x1) handleWsTextMessage(client, String(payload, Charsets.UTF_8))
                        } else {
                            fragOpcode = opcode
                            fragBuf.reset()
                            fragBuf.write(payload)
                        }
                    }
                    0x0 -> { // Continuation
                        if (fragOpcode != -1) {
                            if (fragBuf.size() + payload.size > MAX_WS_FRAME_BYTES) {
                                client.sendClose()
                                break
                            }
                            fragBuf.write(payload)
                            if (fin) {
                                val full = fragBuf.toByteArray()
                                val op = fragOpcode
                                fragOpcode = -1
                                fragBuf.reset()
                                if (op == 0x1) handleWsTextMessage(client, String(full, Charsets.UTF_8))
                            }
                        }
                    }
                }
            }
        } catch (_: IOException) {
            // normal disconnect
        } catch (e: Exception) {
            Log.w(TAG, "WS loop error: ${e.message}")
        } finally {
            wsClients.remove(client)
            client.closeQuietly()
            broadcastClientCounts()
        }
    }

    private fun handleWsTextMessage(client: WsClient, text: String) {
        val msg = try {
            JSONObject(text)
        } catch (_: Exception) {
            return
        }
        val type = msg.optString("type", "")
        when (type) {
            "hello" -> {
                val requested = msg.optString("role", "remote")
                client.role = if (ALLOWED_WS_ROLES.contains(requested)) requested else "remote"
                broadcastClientCounts()
                when (client.role) {
                    "host" -> {
                        val st = safeGetMidiStatus()
                        st.put("type", "midi_status")
                        client.sendText(st.toString())
                        client.sendText(JSONObject().apply {
                            put("type", "guest_requests")
                            put("items", guestRequestsJsonArray())
                        }.toString())
                    }
                    "remote" -> {
                        lastHostState?.let {
                            client.sendText(JSONObject().apply { put("type", "state"); put("state", it) }.toString())
                        }
                        lastVjState?.let { client.sendText(it.toString()) }
                        lastPartyState?.let { client.sendText(it.toString()) }
                        client.sendText(JSONObject().apply {
                            put("type", "guest_requests")
                            put("items", guestRequestsJsonArray())
                        }.toString())
                    }
                    "hud" -> {
                        lastHostState?.let {
                            client.sendText(JSONObject().apply { put("type", "state"); put("state", it) }.toString())
                        }
                        lastHudState?.let { client.sendText(it.toString()) }
                        lastPartyState?.let { client.sendText(it.toString()) }
                    }
                    "guest" -> {
                        lastVjState?.let { client.sendText(it.toString()) }
                        lastPartyState?.let { client.sendText(it.toString()) }
                    }
                }
            }
            "midi_out" -> {
                if (client.role != "host") return
                val msgs = msg.optJSONArray("msgs")
                if (msgs != null) {
                    for (i in 0 until msgs.length()) {
                        val arr = msgs.optJSONArray(i) ?: continue
                        if (arr.length() >= 3) {
                            val s = arr.optInt(0, 0) and 0xFF
                            val d1 = arr.optInt(1, 0) and 0xFF
                            val d2 = arr.optInt(2, 0) and 0xFF
                            try { onMidiOut(s, d1, d2) } catch (_: Exception) {}
                        }
                    }
                } else if (msg.has("s") || msg.has("status")) {
                    val s = (if (msg.has("s")) msg.optInt("s", 0) else msg.optInt("status", 0)) and 0xFF
                    val d1 = msg.optInt("d1", 0) and 0xFF
                    val d2 = msg.optInt("d2", 0) and 0xFF
                    try { onMidiOut(s, d1, d2) } catch (_: Exception) {}
                }
            }
            "midi_reconnect" -> {
                if (client.role == "host") {
                    try { onMidiReconnectRequest() } catch (_: Exception) {}
                }
            }
            "midi_open_picker", "open_bt_picker" -> {
                if (client.role == "host") {
                    try { onOpenBtPickerRequest() } catch (_: Exception) {}
                }
            }
            "midi_sync_controls" -> {
                if (client.role == "host") {
                    val st = safeGetMidiStatus()
                    st.put("type", "midi_status")
                    client.sendText(st.toString())
                }
            }
            "ping" -> {
                client.sendText("{\"type\":\"pong\",\"ts\":${System.currentTimeMillis()}}")
            }
            "state" -> {
                if (client.role != "host") return
                val st = msg.opt("state") ?: return
                lastHostState = st
                broadcastJson(JSONObject().apply {
                    put("type", "state")
                    put("state", st)
                }) { role -> role == "remote" || role == "hud" }
            }
            "hud_state" -> {
                if (client.role != "host") return
                val copy = cloneJsonObject(msg).apply { put("type", "hud_state") }
                lastHudState = copy
                broadcastJson(copy) { role -> role == "hud" }
            }
            "vj_state" -> {
                if (client.role != "host") return
                val copy = cloneJsonObject(msg).apply { put("type", "vj_state") }
                lastVjState = copy
                broadcastJson(copy) { role -> role == "remote" || role == "guest" }
            }
            "party_state" -> {
                if (client.role != "host") return
                val copy = cloneJsonObject(msg).apply { put("type", "party_state") }
                lastPartyState = copy
                broadcastJson(copy) { role -> role == "remote" || role == "hud" || role == "guest" }
            }
            "cmd" -> {
                if (client.role != "remote" && client.role != "hud") return
                val out = JSONObject().apply {
                    put("type", "cmd")
                    put("cmd", msg.optString("cmd", ""))
                    put("payload", msg.optJSONObject("payload") ?: JSONObject())
                    put("from", client.role)
                }
                broadcastJson(out) { role -> role == "host" }
            }
        }
    }

    // ==================== SETLIST LOGIC ====================

    private fun findSetlistSessionLocked(date: String): JSONObject? {
        for (i in 0 until setlistSessions.length()) {
            val s = setlistSessions.optJSONObject(i) ?: continue
            if (s.optString("date") == date) return s
        }
        return null
    }

    private fun logSetlistEntry(raw: JSONObject): JSONObject {
        val id = sanitizeSingleLine(raw.optString("id", ""), 80)
        val title = sanitizeSingleLine(raw.optString("title", ""), 180).ifEmpty { id }
        if (title.isEmpty()) {
            return JSONObject().apply {
                put("ok", false)
                put("error", "트랙 제목 또는 ID가 필요합니다.")
            }
        }
        val artist = sanitizeSingleLine(raw.optString("artist", ""), 120)
        val bpmRaw = raw.optDouble("bpm", 0.0)
        val bpm = if (bpmRaw.isFinite() && bpmRaw > 0.0) Math.round(bpmRaw * 10.0) / 10.0 else 0.0
        val key = sanitizeSingleLine(raw.optString("key", ""), 24)
        val deck = sanitizeSingleLine(raw.optString("deck", ""), 16)
        val tsRaw = raw.optLong("playedAt", 0L)
        val playedAt = if (tsRaw > 0L) tsRaw else System.currentTimeMillis()
        val date = formatLocalDate(playedAt)

        val result = synchronized(setlistLock) {
            var session = findSetlistSessionLocked(date)
            if (session == null) {
                session = JSONObject().apply {
                    put("date", date)
                    put("items", JSONArray())
                }
                val list = mutableListOf<JSONObject>()
                list.add(session)
                for (i in 0 until setlistSessions.length()) {
                    setlistSessions.optJSONObject(i)?.let { list.add(it) }
                }
                list.sortByDescending { it.optString("date", "") }
                val next = JSONArray()
                for (i in 0 until minOf(list.size, SETLIST_MAX_SESSIONS)) next.put(list[i])
                setlistSessions = next
            }
            var items = session.optJSONArray("items")
            if (items == null) {
                items = JSONArray()
                session.put("items", items)
            }

            // Dedup within 30s
            for (i in 0 until items.length()) {
                val it = items.optJSONObject(i) ?: continue
                val sameTrack = if (id.isNotEmpty()) it.optString("id") == id else it.optString("title") == title
                if (sameTrack && kotlin.math.abs(playedAt - it.optLong("playedAt", 0L)) < SETLIST_DEDUP_MS) {
                    return@synchronized JSONObject().apply {
                        put("ok", true)
                        put("deduplicated", true)
                        put("entry", cloneJsonObject(it))
                        put("session", cloneJsonObject(session))
                    }
                }
            }

            val firstTs = if (items.length() > 0) items.optJSONObject(0)?.optLong("playedAt", playedAt) ?: playedAt else playedAt
            val offsetSec = maxOf(0L, (playedAt - firstTs) / 1000L).toInt()
            val entry = JSONObject().apply {
                put("id", id)
                put("title", title)
                put("artist", artist)
                put("bpm", bpm)
                put("key", key)
                put("deck", deck)
                put("playedAt", playedAt)
                put("offsetLabel", formatOffsetLabel(offsetSec))
            }
            items.put(entry)
            if (items.length() > SETLIST_MAX_ITEMS) {
                val trimmed = JSONArray()
                val drop = items.length() - SETLIST_MAX_ITEMS
                for (i in drop until items.length()) trimmed.put(items.get(i))
                session.put("items", trimmed)
            }
            setlistDirty = true
            JSONObject().apply {
                put("ok", true)
                put("deduplicated", false)
                put("entry", cloneJsonObject(entry))
                put("session", cloneJsonObject(session))
            }
        }
        flushSetlistSoon()
        return result
    }

    private fun formatSetlistExportText(session: JSONObject): String {
        val dateStr = session.optString("date", formatLocalDate(System.currentTimeMillis()))
        val items = session.optJSONArray("items") ?: JSONArray()
        val sb = StringBuilder()
        sb.append("# IdeaFactory Mixing Studio Setlist - ").append(dateStr)
            .append(" (").append(items.length()).append(" tracks)\r\n\r\n")
        for (i in 0 until items.length()) {
            val it = items.optJSONObject(i) ?: continue
            val ts = it.optLong("playedAt", System.currentTimeMillis())
            val timeTag = "[${formatLocalTime(ts)}]"
            val artist = it.optString("artist", "")
            val title = it.optString("title", "Untitled")
            val namePart = if (artist.isNotEmpty()) "$artist - $title" else title
            val bpm = it.optDouble("bpm", 0.0)
            val bpmPart = if (bpm > 0.0) "$bpm BPM" else "-- BPM"
            val keyPart = it.optString("key", "").ifEmpty { "--" }
            sb.append(timeTag).append(' ').append(namePart)
                .append(" (").append(bpmPart).append(" / ").append(keyPart).append(")\r\n")
        }
        if (items.length() == 0) sb.append("(No played tracks recorded)\r\n")
        sb.append("\r\n")
        return sb.toString()
    }

    // ==================== LOW-LEVEL HTTP & UTIL HELPERS ====================

    private fun safeGetMidiStatus(): JSONObject {
        return try {
            cloneJsonObject(getMidiStatusJson())
        } catch (_: Exception) {
            JSONObject().apply {
                put("connected", false)
                put("deviceName", "")
                put("hasOutput", false)
                put("reason", "unknown")
                put("transport", "Android")
            }
        }
    }

    private fun sendJson(output: OutputStream, status: Int, data: JSONObject) {
        val body = data.toString().toByteArray(Charsets.UTF_8)
        sendRawHeaders(output, status, httpStatusText(status), mapOf(
            "Content-Type" to "application/json; charset=utf-8",
            "Cache-Control" to "no-store",
            "Content-Length" to body.size.toString()
        ))
        output.write(body)
    }

    private fun sendSimpleText(output: OutputStream, status: Int, statusText: String, text: String) {
        val body = text.toByteArray(Charsets.UTF_8)
        sendRawHeaders(output, status, statusText, mapOf(
            "Content-Type" to "text/plain; charset=utf-8",
            "Content-Length" to body.size.toString()
        ))
        if (body.isNotEmpty()) output.write(body)
    }

    private fun sendRawHeaders(
        output: OutputStream,
        status: Int,
        statusText: String,
        headers: Map<String, String>
    ) {
        val sb = StringBuilder(256)
        sb.append("HTTP/1.1 ").append(status).append(' ').append(statusText).append("\r\n")
        for ((k, v) in headers) {
            sb.append(k).append(": ").append(v).append("\r\n")
        }
        sb.append("Connection: close\r\n\r\n")
        output.write(sb.toString().toByteArray(Charsets.US_ASCII))
    }

    private fun httpStatusText(code: Int): String = when (code) {
        200 -> "OK"
        204 -> "No Content"
        206 -> "Partial Content"
        304 -> "Not Modified"
        400 -> "Bad Request"
        403 -> "Forbidden"
        404 -> "Not Found"
        405 -> "Method Not Allowed"
        416 -> "Range Not Satisfiable"
        429 -> "Too Many Requests"
        else -> "Internal Server Error"
    }

    private fun readHttpLine(input: InputStream): String? {
        val buf = ByteArrayOutputStream(128)
        var prev = -1
        while (true) {
            val b = input.read()
            if (b == -1) {
                return if (buf.size() == 0) null else buf.toString("UTF-8")
            }
            if (b == '\n'.code) {
                val raw = buf.toByteArray()
                val len = if (prev == '\r'.code && raw.isNotEmpty()) raw.size - 1 else raw.size
                return String(raw, 0, len, Charsets.UTF_8)
            }
            buf.write(b)
            prev = b
            if (buf.size() > 16384) throw IOException("Header line too long")
        }
    }

    private fun readBodyBytes(input: InputStream, headers: Map<String, String>, maxBytes: Int): ByteArray {
        val contentLen = headers["content-length"]?.toIntOrNull() ?: 0
        if (contentLen <= 0) return ByteArray(0)
        if (contentLen > maxBytes) throw IOException("Payload too large")
        val data = ByteArray(contentLen)
        if (!readExact(input, data, 0, contentLen)) {
            throw IOException("Unexpected EOF reading request body")
        }
        return data
    }

    private fun readExact(input: InputStream, buf: ByteArray, offset: Int, len: Int): Boolean {
        var pos = offset
        var rem = len
        while (rem > 0) {
            val r = input.read(buf, pos, rem)
            if (r == -1) return false
            pos += r
            rem -= r
        }
        return true
    }

    private fun parseQueryParams(query: String): Map<String, String> {
        if (query.isEmpty()) return emptyMap()
        val map = LinkedHashMap<String, String>()
        for (pair in query.split('&')) {
            if (pair.isEmpty()) continue
            val eq = pair.indexOf('=')
            val k = if (eq >= 0) safeDecodeQuery(pair.substring(0, eq)) else safeDecodeQuery(pair)
            val v = if (eq >= 0) safeDecodeQuery(pair.substring(eq + 1)) else ""
            map[k] = v
        }
        return map
    }

    private fun safeDecodeQuery(s: String): String {
        return try {
            URLDecoder.decode(s, "UTF-8")
        } catch (_: Exception) {
            s
        }
    }

    private fun safeDecodePathSegment(s: String): String {
        return try {
            URLDecoder.decode(s.replace("+", "%2B"), "UTF-8")
        } catch (_: Exception) {
            s
        }
    }

    private fun normalizePath(raw: String): String {
        var s = raw.trim().replace('\\', '/')
        if (s == "/sdcard" || s.startsWith("/sdcard/")) {
            s = STORAGE_ROOT + s.removePrefix("/sdcard")
        }
        while (s.length > 1 && s.endsWith("/")) {
            s = s.dropLast(1)
        }
        return s
    }

    private fun fileExtLower(name: String): String {
        val dot = name.lastIndexOf('.')
        return if (dot > 0) name.substring(dot).lowercase(Locale.US) else ""
    }

    private fun hashId(pathStr: String): String {
        val digest = MessageDigest.getInstance("SHA-1")
            .digest(pathStr.lowercase(Locale.ROOT).toByteArray(Charsets.UTF_8))
        val sb = StringBuilder(16)
        for (i in 0 until 8) {
            sb.append(String.format(Locale.US, "%02x", digest[i].toInt() and 0xFF))
        }
        return sb.toString()
    }

    private fun parseTitleArtist(fileName: String): Pair<String, String> {
        val dot = fileName.lastIndexOf('.')
        val base = if (dot > 0) fileName.substring(0, dot) else fileName
        val sep = base.indexOf(" - ")
        return if (sep > 0) {
            Pair(base.substring(0, sep).trim(), base.substring(sep + 3).trim())
        } else {
            Pair("", base.trim())
        }
    }

    private fun sanitizeSingleLine(value: String?, maxLen: Int): String {
        val clean = (value ?: "")
            .replace(Regex("[\\x00-\\x1F\\x7F]+"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
        return if (clean.length > maxLen) clean.substring(0, maxLen) else clean
    }

    private fun sanitizeTags(rawTags: JSONArray): JSONArray {
        val out = JSONArray()
        val seen = HashSet<String>()
        for (i in 0 until rawTags.length()) {
            val clean = sanitizeSingleLine(rawTags.optString(i, "").removePrefix("#"), 20)
            if (clean.isEmpty()) continue
            if (seen.add(clean.lowercase(Locale.ROOT))) {
                out.put(clean)
                if (out.length() >= 8) break
            }
        }
        return out
    }

    private fun sanitizeQuickStartSec(valNum: Double): Double {
        if (!valNum.isFinite() || valNum < 0.0) return 0.0
        return Math.round(valNum * 100.0) / 100.0
    }

    private fun defaultQuickLabelFromPath(filePath: String): String {
        val name = File(filePath).name
        val dot = name.lastIndexOf('.')
        val base = if (dot > 0) name.substring(0, dot) else name
        return sanitizeSingleLine(base, 28)
    }

    private fun formatOffsetLabel(sec: Int): String {
        val s = maxOf(0, sec)
        val h = s / 3600
        val m = (s % 3600) / 60
        val rem = s % 60
        return if (h > 0) {
            String.format(Locale.US, "%02d:%02d:%02d", h, m, rem)
        } else {
            String.format(Locale.US, "%02d:%02d", m, rem)
        }
    }

    private fun formatLocalDate(ts: Long): String {
        return SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(ts))
    }

    private fun formatLocalTime(ts: Long): String {
        return SimpleDateFormat("HH:mm:ss", Locale.US).format(Date(ts))
    }

    private fun readJsonObjectSafe(file: File): JSONObject {
        return try {
            if (!file.exists()) JSONObject() else JSONObject(file.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun readJsonArraySafe(file: File): JSONArray {
        return try {
            if (!file.exists()) JSONArray() else JSONArray(file.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            JSONArray()
        }
    }

    private fun parseJsonObjectSafe(raw: String): JSONObject {
        return try {
            if (raw.isBlank()) JSONObject() else JSONObject(raw)
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun writeJsonSafe(file: File, content: String) {
        try {
            file.parentFile?.mkdirs()
            val tmp = File(file.parentFile, "${file.name}.tmp")
            tmp.writeText(content, Charsets.UTF_8)
            if (!tmp.renameTo(file)) {
                file.writeText(content, Charsets.UTF_8)
                tmp.delete()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed writing ${file.name}: ${e.message}")
        }
    }

    private fun cloneJsonObject(obj: JSONObject): JSONObject {
        return try {
            JSONObject(obj.toString())
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun mergeJsonObjects(base: JSONObject, overlay: JSONObject): JSONObject {
        val out = cloneJsonObject(base)
        val keys = overlay.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            out.put(k, overlay.get(k))
        }
        return out
    }

    private fun sliceJsonArray(arr: JSONArray, max: Int): JSONArray {
        val out = JSONArray()
        for (i in 0 until minOf(arr.length(), max)) out.put(arr.get(i))
        return out
    }

    // =========================================================================
    // Live YouTube Search (pure HttpURLConnection, zero external dependencies)
    // =========================================================================

    // Only public playlist entries, in displayed order. Never include related video shelves.
    private fun publicYouTubePlaylist(listId: String): JSONObject {
        val items = JSONArray()
        val result = JSONObject().put("ok", true).put("items", items)
        if (!Regex("(?:PL|UU|RD|OLAK5uy_)[A-Za-z0-9_-]{10,72}").matches(listId)) return result
        try {
            val url = "https://www.youtube.com/playlist?list=$listId&hl=ko&gl=KR"
            val html = httpGetText(url, 5000, 3 * 1024 * 1024, publicPlaylist = true)
            val data = extractYtInitialDataJson(html) ?: return result
            val contents = JSONObject(data).optJSONObject("contents") ?: return result
            collectVideoRenderers(contents, items, LinkedHashSet<String>(), 50, "playlistVideoRenderer")
        } catch (_: Exception) {
            // An unavailable list must not block the deck's fallback queue.
        }
        return result
    }

    private fun searchYouTubeLive(rawQuery: String): JSONObject {
        val q = rawQuery.trim()
        if (q.isEmpty()) {
            return JSONObject().apply {
                put("ok", true)
                put("items", JSONArray())
            }
        }

        return try {
            val direct = extractDirectYouTubeId(q)
            if (direct != null) {
                val (videoId, isExplicitUrl) = direct
                val oembed = fetchYouTubeOembed(videoId)
                if (oembed != null || isExplicitUrl) {
                    val title = oembed?.optString("title", "")?.trim().orEmpty()
                        .ifBlank { "YouTube 영상 ($videoId)" }
                    val artist = oembed?.optString("author_name", "")?.trim().orEmpty()
                    val item = buildYouTubeItem(videoId, title, artist, 0, "")
                    return JSONObject().apply {
                        put("ok", true)
                        put("items", JSONArray().apply { put(item) })
                    }
                }
                // Bare 11-char keyword failed oEmbed (e.g. "celebration"): fall through to search
            }

            val encoded = URLEncoder.encode(q, "UTF-8")
            val searchUrl = "https://www.youtube.com/results?search_query=$encoded&hl=ko&gl=KR"
            val html = httpGetText(searchUrl, 6000, 3 * 1024 * 1024)
            val dataStr = extractYtInitialDataJson(html)
            val items = JSONArray()
            if (!dataStr.isNullOrEmpty()) {
                val root = JSONObject(dataStr)
                val seen = LinkedHashSet<String>()
                collectVideoRenderers(root, items, seen, 15)
            }
            JSONObject().apply {
                put("ok", true)
                put("items", items)
            }
        } catch (e: Exception) {
            Log.w(TAG, "YouTube search failed for '$q': ${e.message}")
            JSONObject().apply {
                put("ok", true)
                put("offline", true)
                put("items", JSONArray())
                put("error", "인터넷 연결을 확인해 주세요.")
            }
        }
    }

    private fun extractDirectYouTubeId(q: String): Pair<String, Boolean>? {
        val urlPatterns = listOf(
            Regex("(?:https?://)?(?:www\\.|m\\.|music\\.)?youtube\\.com/watch\\?(?:[^#\\s]*&)?v=([A-Za-z0-9_-]{11})(?:[&#\\s]|$)"),
            Regex("(?:https?://)?youtu\\.be/([A-Za-z0-9_-]{11})(?:[?&#/\\s]|$)"),
            Regex("(?:https?://)?(?:www\\.|m\\.)?youtube\\.com/(?:shorts|live|embed)/([A-Za-z0-9_-]{11})(?:[?&#/\\s]|$)")
        )
        for (rx in urlPatterns) {
            val m = rx.find(q)
            if (m != null) return Pair(m.groupValues[1], true)
        }
        if (Regex("^[A-Za-z0-9_-]{11}$").matches(q)) {
            return Pair(q, false)
        }
        return null
    }

    private fun fetchYouTubeOembed(videoId: String): JSONObject? {
        return try {
            val target = "https://www.youtube.com/oembed?url=" +
                URLEncoder.encode("https://www.youtube.com/watch?v=$videoId", "UTF-8") +
                "&format=json"
            val text = httpGetText(target, 6000, 128 * 1024)
            JSONObject(text)
        } catch (_: Exception) {
            null
        }
    }

    private fun httpGetText(urlStr: String, timeoutMs: Int, maxBytes: Int, publicPlaylist: Boolean = false): String {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            instanceFollowRedirects = !publicPlaylist
            setRequestProperty(
                "User-Agent",
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
            )
            setRequestProperty("Accept-Language", "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7")
            setRequestProperty("Accept", "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8")
            setRequestProperty("Accept-Encoding", "gzip")
            if (!publicPlaylist) setRequestProperty("Cookie", "CONSENT=YES+cb.20210328-17-p0.en+FX+417; SOCS=CAI")
        }
        try {
            val code = conn.responseCode
            if (code !in 200..299) {
                throw IOException("HTTP $code from $urlStr")
            }
            val rawStream = conn.inputStream
            val stream: InputStream =
                if ("gzip".equals(conn.contentEncoding, ignoreCase = true)) {
                    GZIPInputStream(rawStream)
                } else {
                    rawStream
                }
            stream.use { ins ->
                val baos = ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                var total = 0
                while (true) {
                    val n = ins.read(buf)
                    if (n <= 0) break
                    val allowed = minOf(n, maxBytes - total)
                    if (allowed > 0) {
                        baos.write(buf, 0, allowed)
                        total += allowed
                    }
                    if (total >= maxBytes) break
                }
                return baos.toString("UTF-8")
            }
        } finally {
            try { conn.disconnect() } catch (_: Exception) {}
        }
    }

    private fun extractYtInitialDataJson(html: String): String? {
        val markers = listOf(
            "var ytInitialData = ",
            "window[\"ytInitialData\"] = ",
            "window['ytInitialData'] = ",
            "ytInitialData = "
        )
        var startIdx = -1
        for (marker in markers) {
            val idx = html.indexOf(marker)
            if (idx >= 0) {
                startIdx = html.indexOf('{', idx + marker.length)
                if (startIdx >= 0) break
            }
        }
        if (startIdx < 0) return null

        var depth = 0
        var inString = false
        var escaped = false
        val len = html.length
        for (i in startIdx until len) {
            val c = html[i]
            if (inString) {
                if (escaped) {
                    escaped = false
                } else if (c == '\\') {
                    escaped = true
                } else if (c == '"') {
                    inString = false
                }
                continue
            }
            when (c) {
                '"' -> inString = true
                '{' -> depth++
                '}' -> {
                    depth--
                    if (depth == 0) {
                        return html.substring(startIdx, i + 1)
                    }
                }
            }
        }
        return null
    }

    private fun collectVideoRenderers(
        node: Any?,
        out: JSONArray,
        seen: MutableSet<String>,
        maxItems: Int,
        renderer: String = "videoRenderer"
    ) {
        if (node == null || out.length() >= maxItems) return
        when (node) {
            is JSONObject -> {
                val vr = node.optJSONObject(renderer)
                if (vr != null) {
                    if (renderer == "playlistVideoRenderer" && !vr.optBoolean("isPlayable", true)) return
                    val videoId = vr.optString("videoId", "").trim()
                    if (Regex("^[A-Za-z0-9_-]{11}$").matches(videoId) && seen.add(videoId)) {
                        val title = extractYtText(vr.optJSONObject("title"))
                        if (title.isNotBlank()) {
                            val artist = extractYtText(vr.optJSONObject("ownerText"))
                                .ifBlank { extractYtText(vr.optJSONObject("longBylineText")) }
                                .ifBlank { extractYtText(vr.optJSONObject("shortBylineText")) }
                            val durationText = extractYtText(vr.optJSONObject("lengthText"))
                            val duration = parseDurationSec(durationText)
                            out.put(buildYouTubeItem(videoId, title, artist, duration, durationText))
                        }
                    }
                    return
                }
                val keys = node.keys()
                while (keys.hasNext() && out.length() < maxItems) {
                    val k = keys.next()
                    collectVideoRenderers(node.opt(k), out, seen, maxItems, renderer)
                }
            }
            is JSONArray -> {
                for (i in 0 until node.length()) {
                    if (out.length() >= maxItems) break
                    collectVideoRenderers(node.opt(i), out, seen, maxItems, renderer)
                }
            }
        }
    }

    private fun extractYtText(obj: JSONObject?): String {
        if (obj == null) return ""
        val simple = obj.optString("simpleText", "").trim()
        if (simple.isNotEmpty()) return simple
        val runs = obj.optJSONArray("runs") ?: return ""
        val sb = StringBuilder()
        for (i in 0 until runs.length()) {
            val part = runs.optJSONObject(i)?.optString("text", "") ?: ""
            sb.append(part)
        }
        return sb.toString().trim()
    }

    private fun parseDurationSec(durationText: String): Int {
        val clean = durationText.trim()
        if (clean.isEmpty()) return 0
        val parts = clean.split(':')
        if (parts.size < 2 || parts.size > 3) return 0
        return try {
            var total = 0
            for (p in parts) {
                total = total * 60 + p.trim().toInt()
            }
            if (total >= 0) total else 0
        } catch (_: Exception) {
            0
        }
    }

    private fun buildYouTubeItem(
        videoId: String,
        title: String,
        artist: String,
        duration: Int,
        durationText: String
    ): JSONObject {
        return JSONObject().apply {
            put("id", "yt_$videoId")
            put("videoId", videoId)
            put("title", title)
            put("artist", artist)
            put("duration", duration)
            put("durationText", durationText)
            put("thumbnail", "https://i.ytimg.com/vi/$videoId/hqdefault.jpg")
            put("url", "https://www.youtube.com/watch?v=$videoId")
            put("source", "youtube")
        }
    }
}
