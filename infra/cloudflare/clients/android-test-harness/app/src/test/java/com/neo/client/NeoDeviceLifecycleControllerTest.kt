package com.neo.client

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner\nimport kotlinx.coroutines.runBlocking

@RunWith(RobolectricTestRunner::class)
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

    @Test fun lifecycleControllerPublishesTransitionsAndBlocksHeartbeat() = runBlocking {
        val fake = FakeRepository()
        val controller = NeoDeviceLifecycleController(fake)
        assertEquals(NeoDeviceLifecycleState.PENDING, controller.enroll("test"))
        assertEquals(false, controller.heartbeatIfApproved())
        fake.state = NeoDeviceApprovalState.APPROVED
        assertEquals(NeoDeviceLifecycleState.APPROVED, controller.refresh("test"))
        assertEquals(true, controller.heartbeatIfApproved())
        fake.state = NeoDeviceApprovalState.REJECTED
        assertEquals(NeoDeviceLifecycleState.REJECTED, controller.refresh("test"))
        assertEquals(false, controller.heartbeatIfApproved())
        fake.state = NeoDeviceApprovalState.REVOKED
        assertEquals(NeoDeviceLifecycleState.REVOKED, controller.refresh("test"))
        assertEquals(false, controller.heartbeatIfApproved())
    }

    @Test fun lifecycleErrorsFailClosedAndExposeError() = runBlocking {
        val fake = FakeRepository().apply { failNext = true }
        val controller = NeoDeviceLifecycleController(fake)
        assertEquals(NeoDeviceLifecycleState.FAILED, controller.enroll("test"))
        assertTrue(controller.lastError!!.contains("simulated"))
        assertEquals(false, controller.isApproved())
        assertEquals(false, controller.heartbeatIfApproved())
        fake.failNext = true
        assertEquals(NeoDeviceLifecycleState.FAILED, controller.refresh("test"))
        assertTrue(controller.lastError!!.contains("simulated"))
    }

    private fun assertBlocked(client: NeoAndroidClient, state: String) {
        try {
            client.requireApproved("test protected operation")
            fail("$state device should be blocked")
        } catch (expected: IllegalStateException) {
            assertTrue(expected.message!!.contains(state))
        }
    }

    private class FakeRepository : NeoDeviceRepository {
        var state = NeoDeviceApprovalState.PENDING
        var failNext = false
        override suspend fun enroll(label: String, capabilities: List<String>): NeoDeviceApprovalState {
            if (failNext) { failNext = false; throw IllegalStateException("simulated repository failure") }
            return state
        }
        override suspend fun refresh(label: String, capabilities: List<String>): NeoDeviceApprovalState {
            if (failNext) { failNext = false; throw IllegalStateException("simulated refresh failure") }
            return state
        }
        override suspend fun heartbeat(): Boolean = state == NeoDeviceApprovalState.APPROVED
        override fun currentApprovalState(): NeoDeviceApprovalState = state
    }
}
