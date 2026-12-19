package com.xiaofei.liveagent.mobile

import java.net.URI
import java.net.URISyntaxException

/** What to do with a top-level navigation started inside the WebView. */
enum class NavigationAction { ALLOW, EXTERNAL, BLOCK }

/** [origin] is the app's own Gateway, `http://127.0.0.1:<port>`. */
fun decideNavigation(origin: String, url: String): NavigationAction {
    val uri = try {
        URI(url)
    } catch (_: URISyntaxException) {
        return NavigationAction.BLOCK
    }
    return when (uri.scheme?.lowercase()) {
        "http", "https" -> when {
            !isSameOrigin(origin, url) -> NavigationAction.EXTERNAL
            // Tunnels publish arbitrary sites under the Gateway origin; keep
            // them away from the page that holds the access token.
            uri.rawPath.orEmpty().startsWith("/t/") -> NavigationAction.EXTERNAL
            else -> NavigationAction.ALLOW
        }
        "mailto", "tel" -> NavigationAction.EXTERNAL
        else -> NavigationAction.BLOCK
    }
}

fun isSameOrigin(origin: String, url: String): Boolean =
    url == origin || (url.startsWith(origin) && url[origin.length] in "/?#")
