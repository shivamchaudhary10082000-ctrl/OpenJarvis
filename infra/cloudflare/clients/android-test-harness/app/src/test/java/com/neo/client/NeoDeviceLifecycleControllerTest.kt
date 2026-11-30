package com.neo.client

import android.content.Context
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.Assert.fail
import org.robolectric.Robolectric
import org.robolectric.RuntimeEnvironment

class NeoDeviceLifecycleControllerTest {
    @Test fun protectedRequestsFailClosedUntilApproval() {
        val context = RuntimeEnvironment.getApplication() as Context
        val client = NeoAndroidClient(context, "https://example.invalid", { "test-token" }, "test-account")
        try {
            client.requireApproved("test protected operation")
            fail("Expected protected operation to be blocked")
        } catch (expected: IllegalStateException) {
            assertTrue(expected.message!!.contains("UNKNOWN"))
        }
        client.updateApprovalState(NeoDeviceApprovalState.PENDING)
        try {
            client.requireApproved("test protected operation")
            fail("Pending device should be blocked")
        } catch (expected: IllegalStateException) {
            assertTrue(expected.message!!.contains("PENDING"))
        }
        client.updateApprovalState(NeoDeviceApprovalState.REJECTED)
        assertBlocked(client, "REJECTED")
        client.updateApprovalState(NeoDeviceApprovalState.REVOKED)
        assertBlocked(client, "REVOKED")
        client.updateApprovalState(NeoDeviceApprovalState.APPROVED)
        client.requireApproved("test protected operation")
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
