package com.neo.client

import org.json.JSONObject

enum class NeoDeviceLifecycleState {
    IDLE, ENROLLING, PENDING, APPROVED, REJECTED, REVOKED, UNKNOWN, REFRESHING, FAILED
}

/** Stable app-layer contract; UI is not coupled to HTTP or Android Activity details. */
interface NeoDeviceRepository {
    suspend fun enroll(label: String, capabilities: List<String> = emptyList()): NeoDeviceApprovalState
    suspend fun refresh(label: String, capabilities: List<String> = emptyList()): NeoDeviceApprovalState
    suspend fun heartbeat(): Boolean
    fun currentApprovalState(): NeoDeviceApprovalState
}

/** Adapter around the existing secure transport/client. */
class AndroidNeoDeviceRepository(private val client: NeoAndroidClient) : NeoDeviceRepository {
    override suspend fun enroll(label: String, capabilities: List<String>): NeoDeviceApprovalState {
        client.updateApprovalState(NeoDeviceApprovalState.UNKNOWN)
        client.enrol(label, capabilities).use { response ->
            if (!response.isSuccessful) throw IllegalStateException("Enrollment failed: HTTP ${response.code}")
            val payload = JSONObject(response.body?.string() ?: "{}")
            val state = parseNeoDeviceApprovalState(payload.optString("approval_status", payload.optString("status")))
            client.updateApprovalState(state)
            return state
        }
    }

    override suspend fun refresh(label: String, capabilities: List<String>): NeoDeviceApprovalState =
        client.refreshApprovalStatus(label, capabilities)

    override suspend fun heartbeat(): Boolean = client.heartbeat().use { it.isSuccessful }

    override fun currentApprovalState(): NeoDeviceApprovalState = client.currentApprovalState()
}

class NeoDeviceLifecycleController(private val repository: NeoDeviceRepository) {
    @Volatile var state: NeoDeviceLifecycleState = NeoDeviceLifecycleState.IDLE
        private set
    @Volatile var lastError: String? = null
        private set

    private fun publish(approval: NeoDeviceApprovalState) {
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
        try { publish(repository.enroll(label, capabilities)) }
        catch (error: Exception) {
            state = NeoDeviceLifecycleState.FAILED
            lastError = error.message ?: error.javaClass.simpleName
        }
        return state
    }

    suspend fun refresh(label: String, capabilities: List<String> = emptyList()): NeoDeviceLifecycleState {
        state = NeoDeviceLifecycleState.REFRESHING
        lastError = null
        try { publish(repository.refresh(label, capabilities)) }
        catch (error: Exception) {
            state = NeoDeviceLifecycleState.FAILED
            lastError = error.message ?: error.javaClass.simpleName
        }
        return state
    }

    suspend fun heartbeatIfApproved(): Boolean {
        if (!isApproved()) return false
        return try { repository.heartbeat() }
        catch (error: Exception) {
            lastError = error.message ?: error.javaClass.simpleName
            false
        }
    }

    fun isApproved(): Boolean = state == NeoDeviceLifecycleState.APPROVED
}
