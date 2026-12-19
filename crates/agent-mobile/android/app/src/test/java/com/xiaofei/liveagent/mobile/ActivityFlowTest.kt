package com.xiaofei.liveagent.mobile

import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.widget.Button
import android.widget.TextView
import androidx.core.net.toUri
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

/** Robolectric's WebView has none of the androidx.webkit features; record the calls instead. */
@Implements(WebViewFeature::class)
class FakeWebViewFeature {
    companion object {
        var supported = true

        @JvmStatic
        @Implementation
        fun isFeatureSupported(@Suppress("UNUSED_PARAMETER") feature: String): Boolean = supported
    }
}

@Implements(WebViewCompat::class)
class FakeWebViewCompat {
    companion object {
        val scripts = mutableListOf<Pair<String, Set<String>>>()

        @JvmStatic
        @Implementation
        @Suppress("UNUSED_PARAMETER")
        fun addWebMessageListener(
            view: WebView,
            name: String,
            origins: Set<String>,
            listener: WebViewCompat.WebMessageListener,
        ) = Unit

        @JvmStatic
        @Implementation
        fun addDocumentStartJavaScript(
            @Suppress("UNUSED_PARAMETER") view: WebView,
            script: String,
            origins: Set<String>,
        ): ScriptHandler {
            scripts += script to origins
            return ScriptHandler {}
        }
    }
}

/** Starts the real activity and walks it through the states of the local backend. */
@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [26, 36],
    shadows = [FakeWebViewFeature::class, FakeWebViewCompat::class],
    instrumentedPackages = ["androidx.webkit"],
)
class ActivityFlowTest {
    private val ready = BackendState.Ready("http://127.0.0.1:21000", "abc123")

    @Before
    @After
    fun reset() {
        BackendService.observer = null
        BackendService.update(BackendState.Stopped)
        FakeWebViewFeature.supported = true
        FakeWebViewCompat.scripts.clear()
    }

    private fun launch(): ActivityController<MainActivity> = Robolectric.buildActivity(MainActivity::class.java).setup()

    private fun launchReady(): MainActivity = launch().get().also { BackendService.update(ready) }

    private fun startedService(): Intent? = shadowOf(RuntimeEnvironment.getApplication()).nextStartedService

    private fun webViewOf(activity: MainActivity): WebView? =
        activity.findViewById<ViewGroup>(R.id.web_container).getChildAt(0) as WebView?

    private fun isShown(activity: MainActivity, id: Int) = activity.findViewById<View>(id).visibility == View.VISIBLE

    private fun text(activity: MainActivity, id: Int) = activity.findViewById<TextView>(id).text.toString()

    private fun mainFrame(url: String) = object : WebResourceRequest {
        override fun getUrl() = url.toUri()
        override fun isForMainFrame() = true
        override fun isRedirect() = false
        override fun hasGesture() = true
        override fun getMethod() = "GET"
        override fun getRequestHeaders() = emptyMap<String, String>()
    }

    @Test
    fun openingTheAppStartsTheBackendWithoutAskingAnything() {
        val activity = launch().get()
        assertEquals(BackendService::class.java.name, startedService()?.component?.className)
        assertTrue(isShown(activity, R.id.progress))
        assertNull(webViewOf(activity))

        BackendService.update(ready)
        val view = webViewOf(activity)!!
        assertEquals("http://127.0.0.1:21000/", shadowOf(view).lastLoadedUrl)
        assertTrue(view.settings.userAgentString.contains(" LiveAgentStandalone/"))
        val signIn = FakeWebViewCompat.scripts.single { "abc123" in it.first }
        assertEquals(setOf("http://127.0.0.1:21000"), signIn.second)
    }

    @Test
    fun aRunningPageSurvivesReturningAndBackendRestarts() {
        val controller = launch()
        BackendService.update(ready)
        val view = webViewOf(controller.get())

        controller.pause().stop().start().resume()
        BackendService.update(ready.copy())
        assertSame(view, webViewOf(controller.get()))

        BackendService.update(ready.copy(origin = "http://127.0.0.1:22000"))
        assertEquals("http://127.0.0.1:22000/", shadowOf(webViewOf(controller.get())).lastLoadedUrl)
    }

    @Test
    fun aFailedStartShowsTheReasonAndCanBeRetried() {
        val activity = launch().get()
        startedService()
        BackendService.update(BackendState.Failed("K-brain exited with code 3"))
        assertTrue(isShown(activity, R.id.error_view))
        assertEquals("K-brain exited with code 3", text(activity, R.id.error_detail))

        activity.findViewById<Button>(R.id.retry).performClick()
        assertEquals(BackendService::class.java.name, startedService()?.component?.className)
    }

    @Test
    fun aFailedPageIsReloadedOnRetry() {
        val activity = launchReady()
        val view = webViewOf(activity)!!
        val response = WebResourceResponse("text/html", "utf-8", 502, "Bad Gateway", emptyMap(), null)
        shadowOf(view).webViewClient.onReceivedHttpError(view, mainFrame("${ready.origin}/"), response)
        assertTrue("502" in text(activity, R.id.error_detail))

        activity.findViewById<Button>(R.id.retry).performClick()
        assertFalse(isShown(activity, R.id.error_view))
        assertNotSame(view, webViewOf(activity))
    }

    @Test
    fun anOutdatedWebViewIsExplained() {
        FakeWebViewFeature.supported = false
        val activity = launchReady()
        assertNull(webViewOf(activity))
        assertEquals(activity.getString(R.string.error_webview_outdated), text(activity, R.id.error_detail))
    }

    @Test
    fun linksLeaveTheAppThroughTheBrowser() {
        val activity = launchReady()
        shadowOf(activity).nextStartedActivity // The notification permission prompt on Android 13+.
        val view = webViewOf(activity)!!
        val client = shadowOf(view).webViewClient
        assertFalse(client.shouldOverrideUrlLoading(view, mainFrame("${ready.origin}/share/a")))
        assertTrue(client.shouldOverrideUrlLoading(view, mainFrame("https://github.com/")))
        assertEquals("https://github.com/", shadowOf(activity).nextStartedActivity.dataString)
        assertTrue(client.shouldOverrideUrlLoading(view, mainFrame("intent://x#Intent;end")))
        assertNull(shadowOf(activity).nextStartedActivity)
    }

    @Test
    fun stoppingFromTheNotificationClosesTheApp() {
        val activity = launchReady()
        BackendService.update(BackendState.Stopped)
        assertTrue(activity.isFinishing)
    }
}
