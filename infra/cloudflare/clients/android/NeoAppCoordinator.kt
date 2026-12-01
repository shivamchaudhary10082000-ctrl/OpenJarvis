package com.neo.client

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Immutable UI-facing snapshot. It contains no credential or token material. */
data class NeoAppState(
    val session: NeoSessionState = NeoSessionState.SIGNED_OUT,
    val device: NeoDeviceLifecycleState = NeoDeviceLifecycleState.IDLE,
    val approval: NeoDeviceApprovalState = NeoDeviceApprovalState.UNKNOWN,
    val lastError: String? = null
) {
    val canUseProtectedFeatures: Boolean
        get() = session != NeoSessionState.SIGNED_OUT &&
            session != NeoSessionState.TOKEN_UNAVAILABLE &&
            approval == NeoDeviceApprovalState.APPROVED &&
            device == NeoDeviceLifecycleState.APPROVED
}

/**
 * App-layer coordinator: owns the session/device lifecycle boundary and exposes
 * immutable observable state to Activities or future UI layers. The transport
 * still independently enforces approval on every protected request.
 */
class NeoAppCoordinator(
    private val session: NeoSessionController,
    private val device: NeoDeviceLifecycleController
) {
    private val mutableState = MutableStateFlow(snapshot())
    val state: StateFlow<NeoAppState> = mutableState.asStateFlow()

    private fun snapshot() = NeoAppState(
        session = session.state,
        device = device.state,
        approval = when (device.state) {
            NeoDeviceLifecycleState.PENDING -> NeoDeviceApprovalState.PENDING
            NeoDeviceLifecycleState.APPROVED -> NeoDeviceApprovalState.APPROVED
            NeoDeviceLifecycleState.REJECTED -> NeoDeviceApprovalState.REJECTED
            NeoDeviceLifecycleState.REVOKED -> NeoDeviceApprovalState.REVOKED
            else -> NeoDeviceApprovalState.UNKNOWN
        },
        lastError = device.lastError
    )

    private fun publish() { mutableState.value = snapshot() }

    suspend fun enroll(label: String, capabilities: List<String> = emptyList()): NeoDeviceLifecycleState {
        val result = device.enroll(label, capabilities)
        publish()
        return result
    }

    suspend fun refresh(label: String, capabilities: List<String> = emptyList()): NeoDeviceLifecycleState {
        val result = try {
            device.refresh(label, capabilities)
        } catch (cancelled: CancellationException) {
            publish()
            throw cancelled
        }
        publish()
        return result
    }

    suspend fun heartbeatIfApproved(): Boolean {
        val result = device.heartbeatIfApproved()
        publish()
        return result
    }

    /** Guard app-layer protected work; transport-level checks remain mandatory. */
    suspend fun <T> withProtectedAccess(operation: String, block: suspend () -> T): T {
        publish()
        check(state.value.canUseProtectedFeatures) {
            "$operation blocked: an active session and approved device are required"
        }
        return try {
            block()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            publish()
            throw error
        }
    }

    fun signOut() {
        session.signOut()
        device.invalidateForSignOut()
        publish()
    }
}
