package com.xiaofei.liveagent.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NavigationTest {
    private val origin = "http://127.0.0.1:2100"

    @Test
    fun onlyTheLocalWebUiStaysInTheApp() {
        val expected = mapOf(
            "http://127.0.0.1:2100/" to NavigationAction.ALLOW,
            "http://127.0.0.1:2100/share/a?b#c" to NavigationAction.ALLOW,
            "http://127.0.0.1:2100/t/demo/" to NavigationAction.EXTERNAL,
            "http://127.0.0.1:21000/" to NavigationAction.EXTERNAL,
            "http://127.0.0.1:2100@evil.example/" to NavigationAction.EXTERNAL,
            "https://github.com/" to NavigationAction.EXTERNAL,
            "mailto:a@b.example" to NavigationAction.EXTERNAL,
            "intent://x#Intent;end" to NavigationAction.BLOCK,
            "javascript:alert(1)" to NavigationAction.BLOCK,
            "file:///data/data/x" to NavigationAction.BLOCK,
            "http://[broken" to NavigationAction.BLOCK,
        )
        assertEquals(expected, expected.mapValues { decideNavigation(origin, it.key) })
    }

    @Test
    fun originsMatchOnlyAsAWhole() {
        assertTrue(isSameOrigin(origin, origin))
        assertTrue(isSameOrigin(origin, "$origin/"))
        assertFalse(isSameOrigin(origin, "${origin}0/"))
    }
}
