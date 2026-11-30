package com.neo.client

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class NeoDeviceLifecycleControllerTest {
    @Test fun protectedRequestsFailClosedUntilApproval() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val client = NeoAndroidClient(context, "https://example.invalid", { "test-token" }, "test-account")
        assertBlocked(client, "UNKNOWN")
        client.updateApprovalState(NeoDeviceApprovalState.PENDING)
        assertBlocked(client, "PENDING")
        client.updateApprovalState(NeoDeviceApprovalState.REJECTED)
        assertBlocked(client, "REJECTED")
        client.updateApprovalState(NeoDeviceApprovalState.REVOKED)
        assertBlocked(client, "REVOKED")
        client.updateApprovalState(NeoDeviceApprovalState.APPROVED)
        client.requireApproved("test protected operation")
    }

    @Test fun serverApprovalStatusParsingCoversLifecycleStates() {
        assertEquals(NeoDeviceApprovalState.PENDING, parseNeoDeviceApprovalState("pending"))
        assertEquals(NeoDeviceApprovalState.APPROVED, parseNeoDeviceApprovalState("approved"))
        assertEquals(NeoDeviceApprovalState.APPROVED, parseNeoDeviceApprovalState("enrolled"))
        assertEquals(NeoDeviceApprovalState.REJECTED, parseNeoDeviceApprovalState("rejected"))
        assertEquals(NeoDeviceApprovalState.REVOKED, parseNeoDeviceApprovalState("revoked"))
        assertEquals(NeoDeviceApprovalState.UNKNOWN, parseNeoDeviceApprovalState("unexpected"))
        assertEquals(NeoDeviceApprovalState.UNKNOWN, parseNeoDeviceApprovalState(null))
    }

    private fun assertBlocked(client: NeoAndroidClient, state: String) {
        try {
            client.requireApproved("test protected operation")
            fail("$state device should be blocked")
        } catch (expected: IllegalStateException) {
            assertTrue(expected.message!!.contains(state))
        }
    }
}
