package com.neo.client

import org.junit.Assert.assertEquals
import org.junit.Test

class NeoDeviceApprovalStateTest {
    @Test fun mapsServerStatesAndFailsClosedForUnknown() {
        assertEquals(NeoDeviceApprovalState.PENDING, parseNeoDeviceApprovalState("pending"))
        assertEquals(NeoDeviceApprovalState.APPROVED, parseNeoDeviceApprovalState("approved"))
        assertEquals(NeoDeviceApprovalState.APPROVED, parseNeoDeviceApprovalState("enrolled"))
        assertEquals(NeoDeviceApprovalState.REJECTED, parseNeoDeviceApprovalState("rejected"))
        assertEquals(NeoDeviceApprovalState.REVOKED, parseNeoDeviceApprovalState("revoked"))
        assertEquals(NeoDeviceApprovalState.UNKNOWN, parseNeoDeviceApprovalState("unexpected"))
        assertEquals(NeoDeviceApprovalState.UNKNOWN, parseNeoDeviceApprovalState(null))
    }

    @Test fun eachStateHasExplicitUiMessage() {
        listOf(
            NeoDeviceApprovalState.PENDING,
            NeoDeviceApprovalState.APPROVED,
            NeoDeviceApprovalState.REJECTED,
            NeoDeviceApprovalState.REVOKED,
            NeoDeviceApprovalState.UNKNOWN
        ).forEach { state ->
            assertEquals(true, approvalMessage(state).isNotBlank())
        }
        assertEquals(true, approvalMessage(NeoDeviceApprovalState.PENDING).contains("cannot access"))
        assertEquals(true, approvalMessage(NeoDeviceApprovalState.UNKNOWN).contains("Fail closed"))
    }
}
