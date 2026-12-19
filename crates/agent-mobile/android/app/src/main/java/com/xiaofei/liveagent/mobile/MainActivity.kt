package com.xiaofei.liveagent.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.core.content.ContextCompat
import androidx.core.graphics.toColorInt
import androidx.core.net.toUri
import androidx.core.view.WindowCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONException
import org.json.JSONObject

/** Shows the WebUI of the LiveAgent that [BackendService] runs on this device. */
class MainActivity : ComponentActivity() {
    private lateinit var files: FileTransfers
    private lateinit var root: View
    private lateinit var webContainer: FrameLayout
    private lateinit var progress: View
    private lateinit var errorView: View
    private lateinit var errorTitle: TextView
    private lateinit var errorDetail: TextView

    private var webView: WebView? = null
    private var page: BackendState.Ready? = null
    private var loadFailed = false

    private var fullscreenView: View? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    private var microphoneRequest: PermissionRequest? = null

    private val observer: (BackendState) -> Unit = ::show

    private val requestMicrophone = registerForActivityResult(RequestPermission()) { granted ->
        microphoneRequest?.let { answerMicrophone(it, granted) }
        microphoneRequest = null
    }

    // Without it the app works the same, only the notification is hidden.
    private val requestNotifications = registerForActivityResult(RequestPermission()) {}

    private val backCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            if (fullscreenView != null) exitFullscreen() else webView?.goBack()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        files = FileTransfers(this, savedInstanceState)
        root = findViewById(R.id.root)
        webContainer = findViewById(R.id.web_container)
        progress = findViewById(R.id.progress)
        errorView = findViewById(R.id.error_view)
        errorTitle = findViewById(R.id.error_title)
        errorDetail = findViewById(R.id.error_detail)
        root.padForSystemInsets()
        findViewById<Button>(R.id.retry).setOnClickListener { retry() }
        onBackPressedDispatcher.addCallback(this, backCallback)
        BackendService.observer = observer
        if (savedInstanceState == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    override fun onStart() {
        super.onStart()
        when (val state = BackendService.state) {
            BackendState.Stopped -> {
                show(BackendState.Starting)
                BackendService.start(this)
            }
            else -> show(state)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        files.saveState(outState)
    }

    override fun onDestroy() {
        // A recreated activity has registered itself by now.
        if (BackendService.observer == observer) BackendService.observer = null
        files.close()
        destroyWebView()
        super.onDestroy()
    }

    private fun show(state: BackendState) {
        when (state) {
            BackendState.Starting -> showProgress()
            // After a restart behind the same address the page reconnects by itself.
            is BackendState.Ready -> if (webView == null || page != state) open(state)
            is BackendState.Failed -> {
                destroyWebView()
                showError(getString(R.string.error_backend), state.detail)
            }
            // Stopped from the notification.
            BackendState.Stopped -> finishAndRemoveTask()
        }
    }

    private fun retry() {
        val state = BackendService.state
        if (state is BackendState.Ready) open(state) else BackendService.start(this)
    }

    private fun showProgress() {
        errorView.visibility = View.GONE
        progress.visibility = View.VISIBLE
    }

    private fun open(target: BackendState.Ready) {
        page = target
        loadFailed = false
        showProgress()
        destroyWebView()
        // A fresh WebView per address: its scripts are bound to one origin.
        val view = createWebView(target)
        if (!installScripts(view, target)) {
            view.destroy()
            showError(getString(R.string.error_page), getString(R.string.error_webview_outdated))
            return
        }
        webContainer.addView(view)
        webView = view
        view.loadUrl("${target.origin}/")
    }

    private fun destroyWebView() {
        exitFullscreen()
        backCallback.isEnabled = false
        webView?.let {
            webContainer.removeView(it)
            it.destroy()
        }
        webView = null
    }

    @SuppressLint("SetJavaScriptEnabled") // The page ships inside this app.
    private fun createWebView(target: BackendState.Ready): WebView {
        // test/android-smoke.mjs drives the page through this.
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        val view = WebView(this)
        view.layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        view.setBackgroundColor(Color.TRANSPARENT)
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            useWideViewPort = true
            allowFileAccess = false
            setSupportMultipleWindows(true)
            userAgentString = "$userAgentString LiveAgentStandalone/${BuildConfig.VERSION_NAME}"
        }
        view.webViewClient = PageClient(target.origin)
        view.webChromeClient = PageChromeClient(target.origin)
        view.setDownloadListener { url, _, _, _, _ -> openExternal(url) }
        return view
    }

    /** The page cannot sign in without them; false when the device's WebView is too old. */
    private fun installScripts(view: WebView, target: BackendState.Ready): Boolean {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return false
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return false
        val origins = setOf(target.origin)
        WebViewCompat.addWebMessageListener(view, "LiveAgentMobile", origins) { _, message, _, isMainFrame, _ ->
            // Sandboxed previews and tunnels are frames; only the WebUI itself may talk to us.
            if (isMainFrame) message.data?.let(::handleBridgeMessage)
        }
        val script = assets.open("bridge.js").bufferedReader().use { it.readText() }
        WebViewCompat.addDocumentStartJavaScript(view, script, origins)
        // Signs the page in (TOKEN_KEY in web/src/lib/storage.ts). The token is hex, so it needs no escaping.
        val signIn = "if (window.top === window) localStorage.setItem('liveagent.gateway.token', '${target.token}');"
        WebViewCompat.addDocumentStartJavaScript(view, signIn, origins)
        return true
    }

    private fun handleBridgeMessage(text: String) {
        try {
            val message = JSONObject(text)
            when (message.getString("type")) {
                "theme" -> applyTheme(message.getString("color").toColorInt(), message.getBoolean("dark"))
                "download" -> files.saveDownload(
                    message.getString("name"),
                    message.getString("mime"),
                    message.getString("data"),
                )
                "download-failed" -> toast(
                    if (message.optString("reason") == "too-large") {
                        R.string.download_too_large
                    } else {
                        R.string.download_failed
                    },
                )
            }
        } catch (_: JSONException) {
            // Not one of ours.
        } catch (_: IllegalArgumentException) {
            // Unparsable colour.
        }
    }

    private fun applyTheme(color: Int, dark: Boolean) {
        root.setBackgroundColor(color)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    private fun showError(title: String, detail: String) {
        loadFailed = true
        progress.visibility = View.GONE
        errorTitle.text = title
        errorDetail.text = detail
        errorView.visibility = View.VISIBLE
    }

    private fun openExternal(url: String) {
        // Never forward app-private or intent: URLs a page might produce.
        val uri = url.toUri()
        if (uri.scheme?.lowercase() !in EXTERNAL_SCHEMES) return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            toast(R.string.no_app_for_link)
        }
    }

    private fun answerMicrophone(request: PermissionRequest, granted: Boolean) {
        if (granted) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else request.deny()
    }

    private fun exitFullscreen() {
        val view = fullscreenView ?: return
        (view.parent as? ViewGroup)?.removeView(view)
        fullscreenView = null
        fullscreenCallback?.onCustomViewHidden()
        fullscreenCallback = null
        backCallback.isEnabled = webView?.canGoBack() == true
    }

    private fun toast(message: Int) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    }

    private inner class PageClient(private val origin: String) : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val url = request.url.toString()
            when (decideNavigation(origin, url)) {
                NavigationAction.ALLOW -> return false
                NavigationAction.EXTERNAL -> openExternal(url)
                NavigationAction.BLOCK -> Unit
            }
            return true
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            backCallback.isEnabled = fullscreenView != null || view.canGoBack()
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (!loadFailed && view === webView) progress.visibility = View.GONE
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) showPageError(error.description.toString())
        }

        override fun onReceivedHttpError(
            view: WebView,
            request: WebResourceRequest,
            errorResponse: WebResourceResponse,
        ) {
            if (request.isForMainFrame) showPageError("HTTP ${errorResponse.statusCode}")
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (view === webView) page?.let(::open)
            return true
        }

        private fun showPageError(detail: String) = showError(getString(R.string.error_page), detail)
    }

    private inner class PageChromeClient(private val origin: String) : WebChromeClient() {
        override fun onShowFileChooser(
            webView: WebView,
            filePathCallback: ValueCallback<Array<Uri>>,
            fileChooserParams: FileChooserParams,
        ): Boolean = files.chooseFiles(filePathCallback, fileChooserParams)

        override fun onPermissionRequest(request: PermissionRequest) {
            val wantsMicrophone = PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources
            if (!wantsMicrophone || !isSameOrigin(origin, request.origin.toString())) {
                request.deny()
                return
            }
            val status = ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO)
            if (status == PackageManager.PERMISSION_GRANTED) {
                answerMicrophone(request, true)
            } else {
                microphoneRequest?.deny()
                microphoneRequest = request
                requestMicrophone.launch(Manifest.permission.RECORD_AUDIO)
            }
        }

        /** `window.open` and `target="_blank"`: the URL only becomes known once a WebView loads it. */
        override fun onCreateWindow(
            view: WebView,
            isDialog: Boolean,
            isUserGesture: Boolean,
            resultMsg: Message,
        ): Boolean {
            if (!isUserGesture) return false
            val probe = WebView(this@MainActivity)
            probe.webViewClient = PopupClient()
            (resultMsg.obj as WebView.WebViewTransport).webView = probe
            resultMsg.sendToTarget()
            return true
        }

        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            if (fullscreenView != null) {
                callback.onCustomViewHidden()
                return
            }
            view.setBackgroundColor(Color.BLACK)
            fullscreenView = view
            fullscreenCallback = callback
            webContainer.addView(view)
            backCallback.isEnabled = true
        }

        override fun onHideCustomView() = exitFullscreen()
    }

    /** Hands the first real URL of a popup to the system and discards the popup. */
    private inner class PopupClient : WebViewClient() {
        private var done = false

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            forward(view, request.url.toString())
            return true
        }

        // The first load of a popup does not always go through shouldOverrideUrlLoading.
        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            if (url != "about:blank") forward(view, url)
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean = true

        private fun forward(view: WebView, url: String) {
            if (done) return
            done = true
            view.stopLoading()
            openExternal(url)
            view.post { view.destroy() }
        }
    }

    private companion object {
        val EXTERNAL_SCHEMES = setOf("http", "https", "mailto", "tel")
    }
}
