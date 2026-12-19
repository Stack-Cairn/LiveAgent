package com.xiaofei.liveagent.mobile

import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * Keeps content clear of the system bars, cutouts and keyboard. Insets are
 * consumed so that WebView does not apply them to the page a second time.
 */
fun View.padForSystemInsets() {
    ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
        val safe = insets.getInsets(
            WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or
                WindowInsetsCompat.Type.ime(),
        )
        view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
        WindowInsetsCompat.CONSUMED
    }
}
