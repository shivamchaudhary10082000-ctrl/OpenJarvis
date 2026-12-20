package com.neo.client

import kotlinx.coroutines.CancellationException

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
    @Volatile private var active = false
    @Volatile private var signedOutPermanently = false

    /**
     * Obtain a fresh credential for each authenticated transport request.
     * Failed acquisition marks the session unavailable; callers must not reuse
     * an earlier cached token as a fallback. Sign-out permanently gates this
     * controller instance until a new controller is created after reauthentication.
     */
    suspend fun freshToken(): String {
        check(active) { "Session is signed out; reauthenticate" }
        val stateBeforeRefresh = state
        state = NeoSessionState.TOKEN_REFRESHING
        try {
            val token = source.acquireFreshToken()
            check(active) { "Session ended during credential acquisition" }
            require(token.isNotBlank()) { "Identity token source returned an empty token" }
            state = NeoSessionState.READY
            return token
        } catch (cancelled: CancellationException) {
            // Coroutine cancellation is not an authentication failure. Preserve
            // the active session state while still propagating structured cancellation.
            state = if (active) stateBeforeRefresh else NeoSessionState.SIGNED_OUT
            throw cancelled
        } catch (error: Exception) {
            state = if (active) NeoSessionState.TOKEN_UNAVAILABLE else NeoSessionState.SIGNED_OUT
            throw error
        }
    }

    /** Enable after the host completes credential acquisition; freshToken still re-acquires. */
    fun activate() {
        check(!active && !signedOutPermanently) { "Session controller cannot be reactivated after sign-out; create a new controller after reauthentication" }
        active = true
        state = NeoSessionState.READY
    }

    fun signOut() {
        active = false
        signedOutPermanently = true
        state = NeoSessionState.SIGNED_OUT
    }

    /** Safe callback for NeoAndroidClient; no token caching or persistence. */
    fun tokenProvider(): suspend () -> String = { freshToken() }
}
