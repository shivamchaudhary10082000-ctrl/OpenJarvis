package com.neo.client

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NeoSessionControllerTest {
    @Test fun successObtainsFreshTokenAndMarksReady() = runBlocking {
        var calls = 0
        val controller = NeoSessionController(NeoFreshIdentityTokenSource {
            calls++
            "fresh-token-$calls"
        })
        assertEquals("fresh-token-1", controller.freshToken())
        assertEquals(NeoSessionState.READY, controller.state)
        assertEquals("fresh-token-2", controller.tokenProvider().invoke())
        assertEquals(2, calls)
    }

    @Test fun failureMarksSessionUnavailableAndDoesNotReusePreviousToken() = runBlocking {
        var fail = false
        val controller = NeoSessionController(NeoFreshIdentityTokenSource {
            if (fail) throw IllegalStateException("credential unavailable")
            "fresh-token"
        })
        assertEquals("fresh-token", controller.freshToken())
        fail = true
        try {
            controller.freshToken()
            throw AssertionError("credential failure must propagate")
        } catch (expected: IllegalStateException) {
            assertTrue(expected.message!!.contains("unavailable"))
        }
        assertEquals(NeoSessionState.TOKEN_UNAVAILABLE, controller.state)
    }

    @Test fun blankTokenFailsClosedAndSignOutResetsState() = runBlocking {
        val controller = NeoSessionController(NeoFreshIdentityTokenSource { " " })
        try {
            controller.freshToken()
            throw AssertionError("blank token must fail")
        } catch (expected: IllegalArgumentException) {
            assertTrue(expected.message!!.contains("empty"))
        }
        assertEquals(NeoSessionState.TOKEN_UNAVAILABLE, controller.state)
        controller.signOut()
        assertEquals(NeoSessionState.SIGNED_OUT, controller.state)
    }
}
