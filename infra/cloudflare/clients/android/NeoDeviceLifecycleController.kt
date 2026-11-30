package com.neo.client

import org.json.JSONObject

/** UI-independent lifecycle coordinator for device enrollment and approval. */
enum class NeoDeviceLifecycleState {
    IDLE, ENROLLING, PENDING, APPROVED, REJECTED, REVOKED, UNKNOWN, REFRESHING, FAILED
}

class NeoDeviceLifecycleController(internal val client: NeoAndroidClient) {
    @Volatile var state: NeoDeviceLifecycleState = NeoDeviceLifecycleState.IDLE
        private set
    @Volatile var lastError: String? = null
        private set

    private fun publish(approval: NeoDeviceApprovalState) {
        client.updateApprovalState(approval)
        state = when (approval) {
            NeoDeviceApprovalState.PENDING -> NeoDeviceLifecycleState.PENDING
            NeoDeviceApprovalState.APPROVED -> NeoDeviceLifecycleState.APPROVED
            NeoDeviceApprovalState.REJECTED -> NeoDeviceLifecycleState.REJECTED
            NeoDeviceApprovalState.REVOKED -> NeoDeviceLifecycleState.REVOKED
            NeoDeviceApprovalState.UNKNOWN -> NeoDeviceLifecycleState.UNKNOWN
        }
        lastError = null
    }

    suspend fun enroll(label: String, capabilities: List<String> = emptyList()): NeoDeviceLifecycleState {
        state = NeoDeviceLifecycleState.ENROLLING
        lastError = null
        client.updateApprovalState(NeoDeviceApprovalState.UNKNOWN)
        try {
            client.enrol(label, capabilities).use { response ->
                if (!response.isSuccessful) throw IllegalStateException("Enrollment failed: HTTP ${response.code}")
                val payload = JSONObject(response.body?.string() ?: "{}")
                publish(parseNeoDeviceApprovalState(payload.optString("approval_status", payload.optString("status"))))
            }
        } catch (error: Exception) {
            state = NeoDeviceLifecycleState.FAILED
            lastError = error.message ?: error.javaClass.simpleName
            client.updateApprovalState(NeoDeviceApprovalState.UNKNOWN)
        }
        return state
    }

    suspend fun refresh(label: String, capabilities: List<String> = emptyList()): NeoDeviceLifecycleState {
        state = NeoDeviceLifecycleState.REFRESHING
        lastError = null
        try {
            publish(client.refreshApprovalStatus(label, capabilities))
        } catch (error: Exception) {
            state = NeoDeviceLifecycleState.FAILED
            lastError = error.message ?: error.javaClass.simpleName
            client.updateApprovalState(NeoDeviceApprovalState.UNKNOWN)
        }
        return state
    }

    fun isApproved(): Boolean = state == NeoDeviceLifecycleState.APPROVED
}
