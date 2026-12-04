package com.neo.client

import kotlinx.coroutines.CancellationException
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
        controller.activate()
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
        controller.activate()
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
        controller.activate()
        try {
            controller.freshToken()
            throw AssertionError("blank token must fail")
        } catch (expected: IllegalArgumentException) {
            assertTrue(expected.message!!.contains("empty"))
        }
        assertEquals(NeoSessionState.TOKEN_UNAVAILABLE, controller.state)
        controller.signOut()
        assertEquals(NeoSessionState.SIGNED_OUT, controller.state)
        try {
            controller.freshToken()
            throw AssertionError("signed-out controller must not provide a token")
        } catch (expected: IllegalStateException) {
            assertTrue(expected.message!!.contains("signed out"))
        }
    }

    @Test fun coroutineCancellationRestoresPriorUnavailableState() = runBlocking {
        var fail = true
        var cancel = false
        val controller = NeoSessionController(NeoFreshIdentityTokenSource {
            if (cancel) throw CancellationException("caller cancelled")
            if (fail) throw IllegalStateException("credential unavailable")
            "fresh-token"
        })
        controller.activate()
        try { controller.freshToken(); throw AssertionError("credential failure must propagate") }
        catch (_: IllegalStateException) { }
        assertEquals(NeoSessionState.TOKEN_UNAVAILABLE, controller.state)
        fail = false
        cancel = true
        try {
            controller.freshToken()
            throw AssertionError("cancellation must propagate")
        } catch (expected: CancellationException) {
            assertTrue(expected.message!!.contains("cancelled"))
        }
        assertEquals(NeoSessionState.TOKEN_UNAVAILABLE, controller.state)
    }

    @Test fun coroutineCancellationDoesNotMarkAReadySessionUnavailable() = runBlocking {
        val controller = NeoSessionController(NeoFreshIdentityTokenSource {
            throw CancellationException("caller cancelled")
        })
        controller.activate()
        try {
            controller.freshToken()
            throw AssertionError("cancellation must propagate")
        } catch (expected: CancellationException) {
            assertTrue(expected.message!!.contains("cancelled"))
        }
        assertEquals(NeoSessionState.READY, controller.state)
    }

    @Test fun signedOutControllerCannotBeReactivated() {
        val controller = NeoSessionController(NeoFreshIdentityTokenSource { "fresh-token" })
        controller.activate()
        controller.signOut()
        try {
            controller.activate()
            throw AssertionError("signed-out controller must not be reactivated")
        } catch (expected: IllegalStateException) {
            assertTrue(expected.message!!.contains("new controller"))
        }
        assertEquals(NeoSessionState.SIGNED_OUT, controller.state)
    }

    @Test fun signOutDuringCredentialAcquisitionRejectsReturnedToken() = runBlocking {
        lateinit var controller: NeoSessionController
        controller = NeoSessionController(NeoFreshIdentityTokenSource {
            controller.signOut()
            "late-token"
        })
        controller.activate()
        try {
            controller.freshToken()
            throw AssertionError("late token after sign-out must be rejected")
        } catch (expected: IllegalStateException) {
            assertTrue(expected.message!!.contains("ended"))
        }
        assertEquals(NeoSessionState.SIGNED_OUT, controller.state)
    }
}
