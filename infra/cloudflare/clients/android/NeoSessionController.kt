package com.neo.client

/**
 * App-owned identity/session boundary. Google Credential Manager remains the host UI
 * concern; this class deliberately keeps ID tokens transient and never persists them.
 */
fun interface NeoFreshIdentityTokenSource {
    suspend fun acquireFreshToken(): String
}

enum class NeoSessionState { SIGNED_OUT, READY, TOKEN_REFRESHING, TOKEN_UNAVAILABLE }

class NeoSessionController(private val source: NeoFreshIdentityTokenSource) {
    @Volatile var state: NeoSessionState = NeoSessionState.SIGNED_OUT
        private set

    /**
     * Obtain a fresh credential for each authenticated transport request.
     * Failed acquisition marks the session unavailable; callers must not reuse
     * an earlier cached token as a fallback.
     */
    suspend fun freshToken(): String {
        state = NeoSessionState.TOKEN_REFRESHING
        try {
            val token = source.acquireFreshToken()
            require(token.isNotBlank()) { "Identity token source returned an empty token" }
            state = NeoSessionState.READY
            return token
        } catch (error: Exception) {
            state = NeoSessionState.TOKEN_UNAVAILABLE
            throw error
        }
    }

    fun signOut() {
        state = NeoSessionState.SIGNED_OUT
    }

    /** Safe callback for NeoAndroidClient; no token caching or persistence. */
    fun tokenProvider(): suspend () -> String = { freshToken() }
}
