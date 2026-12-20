package com.neo.client

import android.util.Base64
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class NeoGoogleIdTokenStoreTest {
    @Test fun returnsOnlyAnUnexpiredToken() {
        var now = 1_000L
        val store = NeoGoogleIdTokenStore { now }
        val token = tokenWithExpiry(1_200L)
        store.replace(token)
        assertEquals(token, store.requireUsableToken())
        now = 1_141L
        assertThrows(NeoIdentityReauthenticationRequiredException::class.java) {
            store.requireUsableToken()
        }
    }

    @Test fun refusesTokensInsideTheSixtySecondSafetyWindow() {
        val store = NeoGoogleIdTokenStore { 1_000L }
        assertThrows(IllegalArgumentException::class.java) {
            store.replace(tokenWithExpiry(1_060L))
        }
        assertThrows(NeoIdentityReauthenticationRequiredException::class.java) {
            store.requireUsableToken()
        }
    }

    @Test fun clearingTheStoreRequiresInteractiveReauthentication() {
        val store = NeoGoogleIdTokenStore { 1_000L }
        store.replace(tokenWithExpiry(1_200L))
        store.clear()
        assertThrows(NeoIdentityReauthenticationRequiredException::class.java) {
            store.requireUsableToken()
        }
    }

    @Test fun invalidReplacementCannotLeaveAnOlderTokenUsable() {
        val store = NeoGoogleIdTokenStore { 1_000L }
        val valid = tokenWithExpiry(1_200L)
        store.replace(valid)
        assertThrows(IllegalArgumentException::class.java) { store.replace("invalid") }
        assertThrows(NeoIdentityReauthenticationRequiredException::class.java) {
            store.requireUsableToken()
        }
    }

    @Test fun rejectsMalformedTokensWithoutRetainingThem() {
        val store = NeoGoogleIdTokenStore { 1_000L }
        assertThrows(IllegalArgumentException::class.java) { store.replace("not-a-jwt") }
        assertThrows(NeoIdentityReauthenticationRequiredException::class.java) {
            store.requireUsableToken()
        }
    }

    private fun tokenWithExpiry(exp: Long): String {
        val payload = Base64.encodeToString(
            JSONObject().put("exp", exp).toString().toByteArray(Charsets.UTF_8),
            Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
        )
        return "header.$payload.signature"
    }
}
