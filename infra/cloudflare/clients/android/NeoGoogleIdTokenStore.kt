package com.neo.client

import android.util.Base64
import org.json.JSONObject

class NeoIdentityReauthenticationRequiredException :
    IllegalStateException("Google identity token is expired or unavailable; sign in again through Credential Manager")

/**
 * Keeps a Google ID token only in process memory and refuses to return it near
 * expiry. JWT exp is only a freshness hint; the Worker verifies the token.
 */
class NeoGoogleIdTokenStore(
    private val nowEpochSeconds: () -> Long = { System.currentTimeMillis() / 1000 }
) {
    @Volatile private var token: String? = null
    @Volatile private var expiresAt: Long = 0

    @Synchronized
    fun replace(idToken: String) {
        clear()
        val parts = idToken.split(".")
        require(parts.size == 3) { "Credential Manager returned a malformed Google ID token" }
        val payload = try {
            val decoded = Base64.decode(parts[1], Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
            JSONObject(String(decoded, Charsets.UTF_8))
        } catch (error: Exception) {
            throw IllegalArgumentException("Credential Manager returned an unreadable Google ID token", error)
        }
        val expiry = payload.optLong("exp", 0L)
        require(expiry > nowEpochSeconds() + EXPIRY_SAFETY_WINDOW_SECONDS) {
            "Google ID token is already expired or too close to expiry"
        }
        token = idToken
        expiresAt = expiry
    }

    @Synchronized
    fun requireUsableToken(): String {
        val current = token ?: throw NeoIdentityReauthenticationRequiredException()
        if (expiresAt <= nowEpochSeconds() + EXPIRY_SAFETY_WINDOW_SECONDS) {
            clear()
            throw NeoIdentityReauthenticationRequiredException()
        }
        return current
    }

    @Synchronized
    fun clear() {
        token = null
        expiresAt = 0L
    }

    companion object {
        private const val EXPIRY_SAFETY_WINDOW_SECONDS = 60L
    }
}
