package com.ideafactory.mixingstudio

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : Activity() {

    companion object {
        private const val TAG = "HerculesMain"
        private const val WEB_TAG = "HerculesWeb"
        private const val SERVER_PORT = 3377
        private const val STUDIO_URL = "http://127.0.0.1:$SERVER_PORT/?mode=studio&android=1"
        private const val PERM_REQ_CODE = 4401
        private const val MINI_TAB_REQUEST = 4412
        private const val MAX_LOAD_RETRIES = 6
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val destroyed = AtomicBoolean(false)

    private lateinit var rootLayout: FrameLayout
    private lateinit var webView: WebView
    private lateinit var midiBridge: HerculesAndroidMidiBridge
    private lateinit var studioServer: LocalStudioServer

    private val serverStarted = AtomicBoolean(false)
    private var loadRetryCount = 0
    private var lastBackPressMs = 0L
    private var customFullscreenView: View? = null
    private var customFullscreenCallback: WebChromeClient.CustomViewCallback? = null

    // Live references for the native Bluetooth / USB MIDI picker dialog
    private var pickerDialog: AlertDialog? = null
    private var pickerStatusView: TextView? = null
    private var pickerHexView: TextView? = null
    private var pickerStorageRow: LinearLayout? = null
    private var pickerAdapter: CandidateListAdapter? = null
    private var lastHexUpdateMs = 0L
    private var latestHexLine = "대기 중..."
    private var hexFlushScheduled = false

    override fun onCreate(savedInstanceState: Bundle?) {
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        super.onCreate(savedInstanceState)

        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
        volumeControlStream = AudioManager.STREAM_MUSIC
        configureWindowChrome()

        rootLayout = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#070a12"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        webView = createStudioWebView()
        rootLayout.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(rootLayout)
        applyImmersiveFullscreen()

        initMidiAndServer()
        requestRuntimePermissions()
        startBackendAndLoadStudio()
    }

    private fun configureWindowChrome() {
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        @Suppress("DEPRECATION")
        window.statusBarColor = Color.parseColor("#070a12")
        @Suppress("DEPRECATION")
        window.navigationBarColor = Color.parseColor("#070a12")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
    }

    private fun applyImmersiveFullscreen() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.let { controller ->
                controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                controller.systemBarsBehavior =
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    or View.SYSTEM_UI_FLAG_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                )
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            applyImmersiveFullscreen()
        }
    }

    override fun onResume() {
        super.onResume()
        applyImmersiveFullscreen()
        webView.onResume()
        refreshStorageRowVisibility()
    }

    override fun onPause() {
        val keepAliveMultiWindow =
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInMultiWindowMode
        if (!keepAliveMultiWindow && !miniTabOpen) {
            webView.onPause()
        }
        super.onPause()
    }

    private fun exitCustomFullscreenView() {
        val view = customFullscreenView
        val cb = customFullscreenCallback
        customFullscreenView = null
        customFullscreenCallback = null
        if (view != null) {
            try {
                rootLayout.removeView(view)
            } catch (_: Exception) {
            }
        }
        try {
            cb?.onCustomViewHidden()
        } catch (_: Exception) {
        }
        applyImmersiveFullscreen()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyImmersiveFullscreen()
        mainHandler.postDelayed({
            if (!destroyed.get()) pushViewportMetricsToWeb()
        }, 120L)
    }

    private fun createStudioWebView(): WebView {
        WebView.setWebContentsDebuggingEnabled(true)
        return WebView(this).apply {
            setBackgroundColor(Color.parseColor("#070a12"))
            setLayerType(View.LAYER_TYPE_HARDWARE, null)
            overScrollMode = View.OVER_SCROLL_NEVER
            isHorizontalScrollBarEnabled = false
            isVerticalScrollBarEnabled = false

            try {
                val cookieManager = CookieManager.getInstance()
                cookieManager.setAcceptCookie(true)
                cookieManager.setAcceptThirdPartyCookies(this, true)
            } catch (e: Exception) {
                Log.w(TAG, "CookieManager setup warning: ${e.message}")
            }

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                allowFileAccess = true
                allowContentAccess = true
                useWideViewPort = true
                loadWithOverviewMode = true
                builtInZoomControls = false
                displayZoomControls = false
                setSupportZoom(false)
                textZoom = 100
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                cacheMode = WebSettings.LOAD_DEFAULT
            }

            addJavascriptInterface(AndroidBridge(), "herculesAndroid")

            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    if (view == null) {
                        callback?.onCustomViewHidden()
                        return
                    }
                    mainHandler.post {
                        if (destroyed.get()) {
                            callback?.onCustomViewHidden()
                            return@post
                        }
                        if (customFullscreenView != null) {
                            exitCustomFullscreenView()
                        }
                        customFullscreenView = view
                        customFullscreenCallback = callback
                        view.setBackgroundColor(Color.BLACK)
                        rootLayout.addView(
                            view,
                            FrameLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT
                            )
                        )
                        applyImmersiveFullscreen()
                    }
                }

                override fun onHideCustomView() {
                    mainHandler.post {
                        exitCustomFullscreenView()
                    }
                }

                override fun onPermissionRequest(request: PermissionRequest?) {
                    if (request == null) return
                    mainHandler.post {
                        try {
                            val allowed = request.resources.filter {
                                it == PermissionRequest.RESOURCE_AUDIO_CAPTURE ||
                                    it == PermissionRequest.RESOURCE_MIDI_SYSEX
                            }.toTypedArray()
                            if (allowed.isNotEmpty()) {
                                request.grant(allowed)
                            } else {
                                request.deny()
                            }
                        } catch (e: Exception) {
                            Log.w(TAG, "WebChromeClient permission grant error: ${e.message}")
                        }
                    }
                }

                override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                    if (consoleMessage != null) {
                        Log.d(
                            WEB_TAG,
                            "[${consoleMessage.messageLevel()}] ${consoleMessage.message()} " +
                                "(${consoleMessage.sourceId()}:${consoleMessage.lineNumber()})"
                        )
                    }
                    return true
                }

                override fun onJsAlert(
                    view: WebView?,
                    url: String?,
                    message: String?,
                    result: JsResult?
                ): Boolean {
                    if (!message.isNullOrBlank()) {
                        Toast.makeText(this@MainActivity, message, Toast.LENGTH_SHORT).show()
                    }
                    result?.confirm()
                    return true
                }

                override fun onJsConfirm(
                    view: WebView?,
                    url: String?,
                    message: String?,
                    result: JsResult?
                ): Boolean {
                    result?.confirm()
                    return true
                }
            }

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    if (request?.isForMainFrame == false) return false
                    val uri = request?.url ?: return false
                    val host = uri.host ?: ""
                    if (host == "127.0.0.1" || host == "localhost") {
                        return false
                    }
                    return try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                        true
                    } catch (_: Exception) {
                        false
                    }
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    loadRetryCount = 0
                    pushViewportMetricsToWeb()
                    // Re-push current MIDI status once frontend WebSocket/UI settles
                    mainHandler.postDelayed({
                        if (!destroyed.get() && ::studioServer.isInitialized && ::midiBridge.isInitialized) {
                            try {
                                studioServer.broadcastMidiStatus(midiBridge.getStatusJson())
                            } catch (_: Exception) {
                            }
                        }
                    }, 700L)
                }

                override fun onReceivedError(
                    view: WebView?,
                    request: WebResourceRequest?,
                    error: WebResourceError?
                ) {
                    super.onReceivedError(view, request, error)
                    if (request?.isForMainFrame == true && loadRetryCount < MAX_LOAD_RETRIES) {
                        loadRetryCount++
                        Log.w(
                            TAG,
                            "Main frame load error (${error?.errorCode}): retry $loadRetryCount/$MAX_LOAD_RETRIES"
                        )
                        mainHandler.postDelayed({
                            if (!destroyed.get()) {
                                webView.loadUrl(STUDIO_URL)
                            }
                        }, 450L)
                    }
                }
            }
        }
    }

    private fun initMidiAndServer() {
        midiBridge = HerculesAndroidMidiBridge(
            context = applicationContext,
            onMidiIn = { s, d1, d2 ->
                if (serverStarted.get() && ::studioServer.isInitialized) {
                    studioServer.broadcastMidiIn(s, d1, d2)
                }
            },
            onStatusChanged = { statusObj ->
                if (serverStarted.get() && ::studioServer.isInitialized) {
                    studioServer.broadcastMidiStatus(statusObj)
                }
                mainHandler.post {
                    updatePickerStatusView(statusObj)
                }
            },
            onDevicesUpdated = { list ->
                mainHandler.post {
                    pickerAdapter?.submit(list)
                }
            },
            onRawHex = { hex ->
                latestHexLine = hex
                scheduleHexViewUpdate()
            }
        )

        studioServer = LocalStudioServer(
            context = applicationContext,
            port = SERVER_PORT,
            onMidiOut = { s, d1, d2 ->
                if (::midiBridge.isInitialized) {
                    midiBridge.sendMidiOut(s, d1, d2)
                }
            },
            onMidiReconnectRequest = {
                mainHandler.post {
                    if (!destroyed.get()) {
                        showBluetoothPickerDialog()
                    }
                }
            },
            getMidiStatusJson = {
                if (::midiBridge.isInitialized) midiBridge.getStatusJson() else JSONObject()
            },
            onOpenBtPickerRequest = {
                mainHandler.post {
                    if (!destroyed.get()) {
                        showBluetoothPickerDialog()
                    }
                }
            }
        )
    }

    private fun startBackendAndLoadStudio() {
        Thread({
            try {
                studioServer.start()
                serverStarted.set(true)
                Log.i(TAG, "LocalStudioServer started on port $SERVER_PORT")
            } catch (e: Exception) {
                Log.e(TAG, "LocalStudioServer start failed: ${e.message}", e)
            }

            mainHandler.post {
                if (destroyed.get()) return@post
                try {
                    midiBridge.start()
                } catch (e: Exception) {
                    Log.w(TAG, "MIDI bridge start warning: ${e.message}")
                }
                webView.loadUrl(STUDIO_URL)
            }
        }, "HerculesServerBoot").start()
    }

    private fun requestRuntimePermissions() {
        val needed = mutableListOf<String>()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            needed += Manifest.permission.BLUETOOTH_SCAN
            needed += Manifest.permission.BLUETOOTH_CONNECT
        }
        needed += Manifest.permission.ACCESS_FINE_LOCATION
        needed += Manifest.permission.ACCESS_COARSE_LOCATION

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            needed += Manifest.permission.READ_MEDIA_AUDIO
            needed += Manifest.permission.READ_MEDIA_VIDEO
        } else {
            needed += Manifest.permission.READ_EXTERNAL_STORAGE
        }

        val missing = needed.filter {
            checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            try {
                requestPermissions(missing.toTypedArray(), PERM_REQ_CODE)
            } catch (e: Exception) {
                Log.w(TAG, "Permission request skipped: ${e.message}")
            }
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == PERM_REQ_CODE && !destroyed.get()) {
            try {
                midiBridge.start()
                if (pickerDialog?.isShowing == true) {
                    midiBridge.startScan()
                }
            } catch (e: Exception) {
                Log.w(TAG, "Post-permission MIDI refresh warning: ${e.message}")
            }
        }
    }

    private fun hasAllFilesAccess(): Boolean {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.R || Environment.isExternalStorageManager()
    }

    private fun openAllFilesAccessSettings() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        try {
            val intent = Intent(
                Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                Uri.parse("package:$packageName")
            )
            startActivity(intent)
        } catch (_: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
            } catch (e: Exception) {
                Toast.makeText(
                    this,
                    "설정에서 전체 파일 접근 권한을 허용해 주세요.",
                    Toast.LENGTH_LONG
                ).show()
                Log.w(TAG, "Could not open storage settings: ${e.message}")
            }
        }
    }

    private fun getCurrentViewportDpJson(): String {
        val dm = resources.displayMetrics
        val density = if (dm.density > 0f) dm.density else 1f
        val pxW = if (webView.width > 0) webView.width else dm.widthPixels
        val pxH = if (webView.height > 0) webView.height else dm.heightPixels
        val dpW = (pxW / density).toInt().coerceAtLeast(320)
        val dpH = (pxH / density).toInt().coerceAtLeast(320)
        return JSONObject().apply {
            put("w", dpW)
            put("h", dpH)
            put("density", density.toDouble())
            put("landscape", dpW >= dpH)
        }.toString()
    }

    private fun pushViewportMetricsToWeb() {
        if (destroyed.get() || !::webView.isInitialized) return
        val dm = resources.displayMetrics
        val density = if (dm.density > 0f) dm.density else 1f
        val pxW = if (webView.width > 0) webView.width else dm.widthPixels
        val pxH = if (webView.height > 0) webView.height else dm.heightPixels
        val dpW = (pxW / density).toInt().coerceAtLeast(320)
        val dpH = (pxH / density).toInt().coerceAtLeast(320)
        // Landscape uses 1080px Pro Studio target (~486px CSS height on 20:9 Galaxy S21 Ultra so 4+ track rows always show);
        // Portrait uses native device-width 1.0 scale.
        val js = """
            (function() {
              if (window.__syncAndroidViewport) {
                window.__syncAndroidViewport($dpW, $dpH);
                return;
              }
              var vp = document.querySelector('meta[name="viewport"]');
              if (!vp) return;
              if ($dpW >= $dpH) {
                var targetW = Math.max(1080, $dpW);
                var sc = Math.min(1, Math.max(0.5, Number(($dpW / targetW).toFixed(4))));
                vp.setAttribute('content', 'width=' + targetW + ', initial-scale=' + sc + ', minimum-scale=' + sc + ', maximum-scale=1.5, viewport-fit=cover');
              } else {
                vp.setAttribute('content', 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover');
              }
            })();
        """.trimIndent()
        webView.evaluateJavascript(js, null)
    }

    private fun scheduleHexViewUpdate() {
        if (pickerHexView == null) return
        val now = SystemClock.uptimeMillis()
        val elapsed = now - lastHexUpdateMs
        if (elapsed >= 35L) {
            lastHexUpdateMs = now
            mainHandler.post { flushHexView() }
        } else if (!hexFlushScheduled) {
            hexFlushScheduled = true
            mainHandler.postDelayed({
                hexFlushScheduled = false
                lastHexUpdateMs = SystemClock.uptimeMillis()
                flushHexView()
            }, 35L - elapsed)
        }
    }

    private fun flushHexView() {
        val tv = pickerHexView ?: return
        val count = try {
            midiBridge.getStatusJson().optInt("inCount", 0)
        } catch (_: Exception) {
            0
        }
        tv.text = if (count > 0) {
            "MIDI 신호: $latestHexLine (수신 ${count}건)"
        } else {
            "MIDI 신호: $latestHexLine"
        }
    }

    private fun updatePickerStatusView(statusObj: JSONObject) {
        val tv = pickerStatusView ?: return
        val connected = statusObj.optBoolean("connected", false)
        val devName = statusObj.optString("deviceName", "Hercules Universal DJ")
        val transport = statusObj.optString("transport", "Android")
        val error = statusObj.optString("error", "")
        if (connected) {
            tv.text = "[연결됨] $devName ($transport)"
            tv.setTextColor(Color.parseColor("#22c55e"))
        } else if (error.isNotBlank()) {
            tv.text = "[미연결] $error"
            tv.setTextColor(Color.parseColor("#f87171"))
        } else {
            tv.text = "[미연결] 아래 목록에서 콘솔을 선택하세요"
            tv.setTextColor(Color.parseColor("#f59e0b"))
        }
        pickerAdapter?.submit(midiBridge.getCandidates())
    }

    private fun refreshStorageRowVisibility() {
        pickerStorageRow?.visibility = if (hasAllFilesAccess()) View.GONE else View.VISIBLE
    }

    private fun showBluetoothPickerDialog() {
        if (isFinishing || destroyed.get()) return
        if (pickerDialog?.isShowing == true) {
            updatePickerStatusView(midiBridge.getStatusJson())
            refreshStorageRowVisibility()
            midiBridge.startScan()
            return
        }

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(12))
            background = roundedBg("#0b101d", "#24324a", 12)
        }

        val titleView = TextView(this).apply {
            text = "Hercules 콘솔 연결 (Bluetooth / USB)"
            setTextColor(Color.parseColor("#f8fafc"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = Typeface.DEFAULT_BOLD
        }
        container.addView(titleView)

        val statusView = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, dp(6), 0, dp(4))
        }
        pickerStatusView = statusView
        container.addView(statusView)

        val hexView = TextView(this).apply {
            text = "MIDI 신호: $latestHexLine"
            setTextColor(Color.parseColor("#38bdf8"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.MONOSPACE
            setPadding(dp(10), dp(6), dp(10), dp(6))
            background = roundedBg("#060911", "#1e293b", 6)
        }
        pickerHexView = hexView
        container.addView(
            hexView,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(2); bottomMargin = dp(6) }
        )

        val guideView = TextView(this).apply {
            text = "허큘리스 콘솔 뒷면 스위치를 Tablet/BT 모드로 두고 전원을 켠 뒤 선택하세요."
            setTextColor(Color.parseColor("#94a3b8"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            setPadding(0, dp(2), 0, dp(8))
        }
        container.addView(guideView)

        val storageRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(6), dp(10), dp(6))
            background = roundedBg("#2b1908", "#b45309", 6)
            visibility = if (hasAllFilesAccess()) View.GONE else View.VISIBLE
        }
        val storageText = TextView(this).apply {
            text = "음악 폴더 접근을 위해 전체 파일 권한이 필요합니다."
            setTextColor(Color.parseColor("#fde68a"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
        }
        storageRow.addView(
            storageText,
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        )
        val storageBtn = makeDialogButton("권한 허용", "#d97706", "#ffffff").apply {
            setOnClickListener { openAllFilesAccessSettings() }
        }
        storageRow.addView(
            storageBtn,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                dp(32)
            ).apply { leftMargin = dp(8) }
        )
        pickerStorageRow = storageRow
        container.addView(
            storageRow,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
        )

        val actionRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val btnScan = makeDialogButton("스캔 / 새로고침", "#0284c7", "#ffffff").apply {
            setOnClickListener {
                statusView.text = "[검색 중] 주변 블루투스/USB 장치를 찾는 중..."
                statusView.setTextColor(Color.parseColor("#38bdf8"))
                midiBridge.startScan()
                pickerAdapter?.submit(midiBridge.getCandidates())
            }
        }
        val btnDisconnect = makeDialogButton("연결 해제", "#991b1b", "#fee2e2").apply {
            setOnClickListener {
                midiBridge.disconnect()
                Toast.makeText(this@MainActivity, "콘솔 연결을 해제했습니다.", Toast.LENGTH_SHORT).show()
            }
        }
        val btnClose = makeDialogButton("닫기", "#334155", "#f8fafc").apply {
            setOnClickListener { pickerDialog?.dismiss() }
        }

        val buttons = listOf(btnScan, btnDisconnect, btnClose)
        buttons.forEachIndexed { idx, btn ->
            actionRow.addView(
                btn,
                LinearLayout.LayoutParams(0, dp(36), 1f).apply {
                    if (idx > 0) leftMargin = dp(6)
                }
            )
        }
        container.addView(
            actionRow,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
        )

        val adapter = CandidateListAdapter()
        pickerAdapter = adapter
        val listView = ListView(this).apply {
            this.adapter = adapter
            divider = GradientDrawable().apply {
                setColor(Color.parseColor("#1e293b"))
                setSize(ViewGroup.LayoutParams.MATCH_PARENT, dp(1))
            }
            dividerHeight = dp(1)
            setBackgroundColor(Color.parseColor("#070b14"))
            setOnItemClickListener { _, _, position, _ ->
                val item = adapter.getCandidateAt(position) ?: return@setOnItemClickListener
                midiBridge.stopScan()
                statusView.text = "[연결 중] ${item.name}..."
                statusView.setTextColor(Color.parseColor("#38bdf8"))
                Toast.makeText(
                    this@MainActivity,
                    "연결 시도 중: ${item.name}",
                    Toast.LENGTH_SHORT
                ).show()
                midiBridge.connectCandidate(item.id)
            }
        }

        val dm = resources.displayMetrics
        val listHeight = (dm.heightPixels * 0.36f).toInt().coerceIn(dp(120), dp(260))
        container.addView(
            listView,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                listHeight
            )
        )

        val dialog = AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar)
            .setView(container)
            .setCancelable(true)
            .create()

        dialog.setOnDismissListener {
            try {
                midiBridge.stopScan()
            } catch (_: Exception) {
            }
            pickerDialog = null
            pickerStatusView = null
            pickerHexView = null
            pickerStorageRow = null
            pickerAdapter = null
            applyImmersiveFullscreen()
        }

        pickerDialog = dialog
        updatePickerStatusView(midiBridge.getStatusJson())
        flushHexView()
        adapter.submit(midiBridge.getCandidates())
        dialog.show()

        dialog.window?.let { w ->
            w.setBackgroundDrawableResource(android.R.color.transparent)
            val widthPx = (dm.widthPixels * 0.86f).toInt().coerceAtMost(dp(640))
            w.setLayout(widthPx, WindowManager.LayoutParams.WRAP_CONTENT)
        }

        try {
            midiBridge.startScan()
        } catch (e: Exception) {
            Log.w(TAG, "MIDI scan start warning: ${e.message}")
        }
    }

    private fun makeDialogButton(label: String, bgHex: String, fgHex: String): Button {
        return Button(this).apply {
            text = label
            isAllCaps = false
            setTextColor(Color.parseColor(fgHex))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(8), 0, dp(8), 0)
            minHeight = 0
            minimumHeight = 0
            background = roundedBg(bgHex, "#334155", 6)
        }
    }

    private fun roundedBg(fillHex: String, strokeHex: String, radiusDp: Int): GradientDrawable {
        return GradientDrawable().apply {
            setColor(Color.parseColor(fillHex))
            setStroke(dp(1), Color.parseColor(strokeHex))
            cornerRadius = dp(radiusDp).toFloat()
        }
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    private inner class CandidateListAdapter : BaseAdapter() {
        private var items: List<MidiDeviceCandidate> = emptyList()

        fun submit(newItems: List<MidiDeviceCandidate>) {
            items = newItems
            notifyDataSetChanged()
        }

        fun getCandidateAt(position: Int): MidiDeviceCandidate? {
            return if (items.isEmpty() || position !in items.indices) null else items[position]
        }

        override fun getCount(): Int = if (items.isEmpty()) 1 else items.size

        override fun getItem(position: Int): Any =
            if (items.isEmpty()) "EMPTY" else items[position]

        override fun getItemId(position: Int): Long = position.toLong()

        override fun getView(position: Int, convertView: View?, parent: ViewGroup?): View {
            if (items.isEmpty()) {
                return TextView(this@MainActivity).apply {
                    text = "검색된 장치가 없습니다. [스캔 / 새로고침]을 눌러주세요."
                    setTextColor(Color.parseColor("#64748b"))
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
                    setPadding(dp(12), dp(18), dp(12), dp(18))
                    gravity = Gravity.CENTER
                }
            }

            val item = items[position]
            val row = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(10), dp(8), dp(10), dp(8))
                setBackgroundColor(
                    if (item.connected) Color.parseColor("#0c2438") else Color.parseColor("#0b1120")
                )
            }

            val tags = buildString {
                when (item.transport) {
                    "USB" -> append("[USB] ")
                    "BT_CLASSIC" -> append("[BT] ")
                    "BLE_MIDI" -> append("[BLE] ")
                    "BT_DUAL" -> append("[BT+BLE] ")
                    else -> append("[${item.transport}] ")
                }
                if (item.isHercules) append("[추천] ")
                if (item.connected) append("[연결됨] ")
                else if (item.paired) append("[페어링됨] ")
            }

            val title = TextView(this@MainActivity).apply {
                text = "$tags${item.name}"
                setTextColor(
                    when {
                        item.connected -> Color.parseColor("#22d3ee")
                        item.isHercules -> Color.parseColor("#fde68a")
                        else -> Color.parseColor("#f1f5f9")
                    }
                )
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                typeface = Typeface.DEFAULT_BOLD
            }
            row.addView(title)

            val sub = TextView(this@MainActivity).apply {
                text = item.id
                setTextColor(Color.parseColor("#94a3b8"))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
                typeface = Typeface.MONOSPACE
                setPadding(0, dp(2), 0, 0)
            }
            row.addView(sub)

            return row
        }
    }

    // The browser owns its Google session. Never load its pages into the
    // studio WebView, which has the local file and MIDI JavascriptInterface.
    private var miniTabOpen = false

    @Suppress("DEPRECATION")
    private fun showYouTubeMini(search: String, video: String, live: Boolean) {
        if (destroyed.get() || isFinishing || miniTabOpen || !hasWindowFocus()) return
        val url = if (!live && video.matches(Regex("^[A-Za-z0-9_-]{11}$"))) Uri.parse("https://m.youtube.com/watch?v=$video")
            else if (search.isBlank()) Uri.parse("https://m.youtube.com/")
            else Uri.parse("https://m.youtube.com/results").buildUpon()
                .appendQueryParameter("search_query", search).build()
        val chrome = "com.android.chrome"
        val version = runCatching {
            packageManager.getPackageInfo(chrome, 0).versionName?.substringBefore('.')?.toIntOrNull()
        }.getOrNull() ?: 0
        if (version < 120) {
            Toast.makeText(this, "미니 창을 쓰려면 Chrome을 설치하거나 업데이트해 주세요.", Toast.LENGTH_LONG).show()
            return
        }

        val dm = resources.displayMetrics
        val w = webView.width.takeIf { it > 0 } ?: dm.widthPixels
        val h = webView.height.takeIf { it > 0 } ?: dm.heightPixels
        val prefix = "androidx.browser.customtabs.extra."
        val tab = Intent(Intent.ACTION_VIEW, url).apply {
            setPackage(chrome)
            putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
            putExtra("android.support.customtabs.extra.TOOLBAR_COLOR", Color.parseColor("#101c2d"))
            putExtra("android.support.customtabs.extra.TITLE_VISIBILITY", 1)
            putExtra(prefix + "INITIAL_ACTIVITY_WIDTH_PX", (w * 0.45f).toInt())
            putExtra(prefix + "INITIAL_ACTIVITY_HEIGHT_PX", (h * 0.56f).toInt())
            putExtra(prefix + "ACTIVITY_SIDE_SHEET_BREAKPOINT_DP", 600)
            putExtra(prefix + "ACTIVITY_SIDE_SHEET_POSITION", 2)
            putExtra(prefix + "DISABLE_BACKGROUND_INTERACTION", false)
        }
        try {
            MiniDeckReceiver.attach(this, tab)
            if (live) Toast.makeText(this, "영상 링크 길게 누르기 → 덱 선택 · 웹 재생은 덱 소리를 끊을 수 있습니다.", Toast.LENGTH_LONG).show()
            miniTabOpen = true
            startActivityForResult(tab, MINI_TAB_REQUEST)
        } catch (_: RuntimeException) {
            miniTabOpen = false
            MiniDeckReceiver.release(this)
            Toast.makeText(this, "Chrome 미니 창을 열 수 없습니다. Chrome 설정을 확인해 주세요.", Toast.LENGTH_LONG).show()
        }
    }

    @Suppress("DEPRECATION")
    internal fun loadFromMiniTab(side: String, video: String, list: String) {
        if (!miniTabOpen || isFinishing || destroyed.get() || !::webView.isInitialized) return
        if (webView.url?.startsWith("http://127.0.0.1:$SERVER_PORT/") != true) return
        if (side !in listOf("A","B") || !video.matches(Regex("[A-Za-z0-9_-]{11}"))) return
        val playlist = list.takeIf { it.matches(Regex("[A-Za-z0-9_-]{10,90}")) }.orEmpty()
        val script = "Boolean(window.loadMiniDeck && window.loadMiniDeck('$side','$video','$playlist'))"
        webView.evaluateJavascript(script) { ok ->
            if (destroyed.get() || !miniTabOpen) return@evaluateJavascript
            if (ok == "true") {
                MiniDeckReceiver.release(this)
                finishActivity(MINI_TAB_REQUEST)
                Toast.makeText(this, "$side 덱에 로드 · PLAY로 시작", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "덱이 재생 중이거나 잠겨 있습니다. 반대편을 확인해 주세요.", Toast.LENGTH_SHORT).show()
            }
        }
    }

    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == MINI_TAB_REQUEST) {
            MiniDeckReceiver.release(this)
            miniTabOpen = false
            if (!destroyed.get() && !isFinishing) applyImmersiveFullscreen()
        }
    }

    private inner class AndroidBridge {
        @JavascriptInterface
        fun isAndroid(): Boolean = true

        @JavascriptInterface
        fun openBluetoothPicker() {
            mainHandler.post {
                if (!destroyed.get()) {
                    showBluetoothPickerDialog()
                }
            }
        }

        @JavascriptInterface
        fun requestStorageAccess() {
            mainHandler.post {
                if (!destroyed.get()) {
                    openAllFilesAccessSettings()
                }
            }
        }

        @JavascriptInterface
        fun hasAllFilesAccess(): Boolean = this@MainActivity.hasAllFilesAccess()

        @JavascriptInterface
        fun getViewportDp(): String = getCurrentViewportDpJson()

        @JavascriptInterface
        fun getMidiStatus(): String {
            return try {
                if (::midiBridge.isInitialized) midiBridge.getStatusJson().toString() else "{}"
            } catch (_: Exception) {
                "{}"
            }
        }

        @JavascriptInterface
        fun openYouTubeMini(query: String?, videoId: String?, live: Boolean): Boolean {
            if (destroyed.get()) return false
            val search = query.orEmpty().trim().take(160)
            return mainHandler.post {
                if (::webView.isInitialized && webView.url?.startsWith("http://127.0.0.1:$SERVER_PORT/") == true) {
                    showYouTubeMini(search, videoId.orEmpty(), live)
                }
            }
        }

        @JavascriptInterface
        fun openYouTubeApp(videoId: String?, query: String?): Boolean {
            if (destroyed.get()) return false
            val cleanId = videoId?.trim() ?: ""
            val cleanQuery = query?.trim() ?: ""
            val validId = Regex("^[A-Za-z0-9_-]{11}$").matches(cleanId)
            val ytPkg = "com.google.android.youtube"
            return try {
                mainHandler.post {
                    if (destroyed.get()) return@post
                    try {
                        if (validId) {
                            val appIntent = Intent(
                                Intent.ACTION_VIEW,
                                Uri.parse("vnd.youtube:$cleanId")
                            ).apply {
                                setPackage(ytPkg)
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            try {
                                startActivity(appIntent)
                                return@post
                            } catch (_: Exception) {
                            }
                            val webFallback = Intent(
                                Intent.ACTION_VIEW,
                                Uri.parse("https://www.youtube.com/watch?v=$cleanId")
                            ).apply {
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            startActivity(webFallback)
                        } else if (cleanQuery.isNotEmpty()) {
                            val searchUri = Uri.parse(
                                "https://www.youtube.com/results?search_query=${Uri.encode(cleanQuery)}"
                            )
                            val appIntent = Intent(Intent.ACTION_VIEW, searchUri).apply {
                                setPackage(ytPkg)
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            try {
                                startActivity(appIntent)
                                return@post
                            } catch (_: Exception) {
                            }
                            val genericIntent = Intent(Intent.ACTION_VIEW, searchUri).apply {
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            startActivity(genericIntent)
                        } else {
                            val launchIntent = packageManager.getLaunchIntentForPackage(ytPkg)?.apply {
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            if (launchIntent != null) {
                                startActivity(launchIntent)
                            } else {
                                val homeFallback = Intent(
                                    Intent.ACTION_VIEW,
                                    Uri.parse("https://m.youtube.com")
                                ).apply {
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                startActivity(homeFallback)
                            }
                        }
                    } catch (e: Exception) {
                        Log.w(TAG, "openYouTubeApp failed: ${e.message}")
                    }
                }
                true
            } catch (e: Exception) {
                Log.w(TAG, "openYouTubeApp post failed: ${e.message}")
                false
            }
        }

        @JavascriptInterface
        fun openYouTubeMusicApp(query: String?): Boolean {
            if (destroyed.get()) return false
            val cleanQuery = query?.trim() ?: ""
            val ytmPkg = "com.google.android.apps.youtube.music"
            return try {
                mainHandler.post {
                    if (destroyed.get()) return@post
                    try {
                        if (cleanQuery.isNotEmpty()) {
                            val searchUri = Uri.parse(
                                "https://music.youtube.com/search?q=${Uri.encode(cleanQuery)}"
                            )
                            val appIntent = Intent(Intent.ACTION_VIEW, searchUri).apply {
                                setPackage(ytmPkg)
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            try {
                                startActivity(appIntent)
                                return@post
                            } catch (_: Exception) {
                            }
                            val genericIntent = Intent(Intent.ACTION_VIEW, searchUri).apply {
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            startActivity(genericIntent)
                        } else {
                            val launchIntent = packageManager.getLaunchIntentForPackage(ytmPkg)?.apply {
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            if (launchIntent != null) {
                                startActivity(launchIntent)
                            } else {
                                val homeFallback = Intent(
                                    Intent.ACTION_VIEW,
                                    Uri.parse("https://music.youtube.com")
                                ).apply {
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                startActivity(homeFallback)
                            }
                        }
                    } catch (e: Exception) {
                        Log.w(TAG, "openYouTubeMusicApp failed: ${e.message}")
                    }
                }
                true
            } catch (e: Exception) {
                Log.w(TAG, "openYouTubeMusicApp post failed: ${e.message}")
                false
            }
        }

        @JavascriptInterface
        fun isInMultiWindow(): Boolean {
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && this@MainActivity.isInMultiWindowMode
        }

        @JavascriptInterface
        fun openExternalUrl(rawUrl: String?): Boolean {
            if (destroyed.get()) return false
            val trimmed = rawUrl?.trim().orEmpty()
            if (trimmed.isEmpty() || trimmed.length > 512) return false
            val uri = try {
                Uri.parse(trimmed)
            } catch (_: Exception) {
                return false
            }
            if (!"https".equals(uri.scheme, ignoreCase = true)) return false
            if (uri.port != -1 || !uri.userInfo.isNullOrEmpty()) return false
            val host = uri.host?.lowercase(java.util.Locale.ROOT).orEmpty()
            val path = uri.path.orEmpty()
            val allowed = host == "www.idea-factory.co.kr" ||
                host == "idea-factory.co.kr" ||
                host == "pf.kakao.com" ||
                (host == "github.com" && Regex("^/ideafactory86(?:/|$)", RegexOption.IGNORE_CASE).containsMatchIn(path))
            if (!allowed) return false
            return try {
                mainHandler.post {
                    if (destroyed.get()) return@post
                    try {
                        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(intent)
                    } catch (e: Exception) {
                        Log.w(TAG, "openExternalUrl failed: ${e.message}")
                    }
                }
                true
            } catch (e: Exception) {
                Log.w(TAG, "openExternalUrl post failed: ${e.message}")
                false
            }
        }
    }

    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
    override fun onBackPressed() {
        if (customFullscreenView != null) {
            exitCustomFullscreenView()
            return
        }
        if (pickerDialog?.isShowing == true) {
            pickerDialog?.dismiss()
            return
        }
        // Let the studio close its foreground sheet before counting exit presses.
        if (::webView.isInitialized && !destroyed.get()) {
            webView.evaluateJavascript("Boolean(window.dismissStudioSheet && window.dismissStudioSheet())") { handled ->
                if (destroyed.get() || isFinishing) return@evaluateJavascript
                if (handled == "true") lastBackPressMs = 0L else confirmBackExit()
            }
            return
        }
        confirmBackExit()
    }

    private fun confirmBackExit() {
        val now = SystemClock.uptimeMillis()
        if (now - lastBackPressMs <= 2000L) {
            finish()
        } else {
            lastBackPressMs = now
            Toast.makeText(this, "한 번 더 누르면 종료됩니다", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onDestroy() {
        MiniDeckReceiver.release(this)
        destroyed.set(true)
        mainHandler.removeCallbacksAndMessages(null)
        try {
            exitCustomFullscreenView()
        } catch (_: Exception) {
        }
        try {
            pickerDialog?.dismiss()
        } catch (_: Exception) {
        }
        pickerDialog = null
        try {
            if (::midiBridge.isInitialized) midiBridge.stop()
        } catch (e: Exception) {
            Log.w(TAG, "MIDI bridge stop error: ${e.message}")
        }
        try {
            if (::studioServer.isInitialized) studioServer.stop()
        } catch (e: Exception) {
            Log.w(TAG, "Studio server stop error: ${e.message}")
        }
        try {
            webView.stopLoading()
            webView.removeJavascriptInterface("herculesAndroid")
            rootLayout.removeView(webView)
            webView.removeAllViews()
            webView.destroy()
        } catch (_: Exception) {
        }
        super.onDestroy()
    }
}
