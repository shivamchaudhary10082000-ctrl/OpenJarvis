package com.neo.client

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class NeoDeviceLifecycleControllerTest {
    @Test fun approvalGuardBlocksEveryNonApprovedState() {
        for (state in listOf(
            NeoDeviceApprovalState.UNKNOWN,
            NeoDeviceApprovalState.PENDING,
            NeoDeviceApprovalState.REJECTED,
            NeoDeviceApprovalState.REVOKED
        )) {
            try {
                requireNeoDeviceApproved(state, "protected request")
                fail("$state should block protected requests")
            } catch (expected: IllegalStateException) {
                assertTrue(expected.message!!.contains(state.name))
            }
        }
        requireNeoDeviceApproved(NeoDeviceApprovalState.APPROVED, "approved protected operation")
    }

    @Test fun lifecycleTransitionsAndHeartbeatGate() = runBlocking {
        val fake = FakeRepository()
        val controller = NeoDeviceLifecycleController(fake)
        assertEquals(NeoDeviceLifecycleState.PENDING, controller.enroll("test"))
        assertEquals(false, controller.heartbeatIfApproved())
        fake.state = NeoDeviceApprovalState.APPROVED
        assertEquals(NeoDeviceLifecycleState.APPROVED, controller.refresh("test"))
        assertEquals(true, controller.heartbeatIfApproved())
        fake.heartbeatResult = false
        assertEquals(false, controller.heartbeatIfApproved())
        assertEquals(NeoDeviceLifecycleState.FAILED, controller.state)
        assertEquals(NeoDeviceApprovalState.UNKNOWN, fake.state)
        assertTrue(controller.lastError!!.contains("rejected"))
        fake.state = NeoDeviceApprovalState.REJECTED
        assertEquals(NeoDeviceLifecycleState.REJECTED, controller.refresh("test"))
        assertEquals(false, controller.heartbeatIfApproved())
        fake.state = NeoDeviceApprovalState.REVOKED
        assertEquals(NeoDeviceLifecycleState.REVOKED, controller.refresh("test"))
        assertEquals(false, controller.heartbeatIfApproved())
    }

    @Test fun refreshAndEnrollmentFailuresInvalidateRepositoryState() = runBlocking {
        val fake = FakeRepository().apply { state = NeoDeviceApprovalState.APPROVED; failNext = true }
        val controller = NeoDeviceLifecycleController(fake)
        assertEquals(NeoDeviceLifecycleState.FAILED, controller.refresh("test"))
        assertEquals(NeoDeviceApprovalState.UNKNOWN, fake.state)
        assertTrue(controller.lastError!!.contains("simulated"))
        assertEquals(false, controller.isApproved())
        assertEquals(false, controller.heartbeatIfApproved())

        fake.state = NeoDeviceApprovalState.APPROVED
        fake.failNext = true
        assertEquals(NeoDeviceLifecycleState.FAILED, controller.enroll("test"))
        assertEquals(NeoDeviceApprovalState.UNKNOWN, fake.state)
    }

    @Test fun coroutineCancellationPropagatesWithoutInvalidatingApprovedDevice() = runBlocking {
        val fake = FakeRepository().apply { state = NeoDeviceApprovalState.APPROVED; cancelNext = true }
        val controller = NeoDeviceLifecycleController(fake)
        try {
            controller.refresh("test")
            fail("refresh cancellation must propagate")
        } catch (expected: CancellationException) {
            assertTrue(expected.message!!.contains("cancelled"))
        }
        assertEquals(NeoDeviceLifecycleState.APPROVED, controller.state)
        assertEquals(NeoDeviceApprovalState.APPROVED, fake.state)
    }

    private class FakeRepository : NeoDeviceRepository {
        var state = NeoDeviceApprovalState.PENDING
        var failNext = false
        var cancelNext = false
        var heartbeatResult: Boolean? = null
        override suspend fun enroll(label: String, capabilities: List<String>): NeoDeviceApprovalState {
            if (failNext) { failNext = false; throw IllegalStateException("simulated enrollment failure") }
            return state
        }
        override suspend fun refresh(label: String, capabilities: List<String>): NeoDeviceApprovalState {
            if (cancelNext) { cancelNext = false; throw CancellationException("refresh cancelled") }
            if (failNext) { failNext = false; throw IllegalStateException("simulated refresh failure") }
            return state
        }
        override suspend fun heartbeat(): Boolean = heartbeatResult ?: (state == NeoDeviceApprovalState.APPROVED)
        override fun currentApprovalState(): NeoDeviceApprovalState = state
        override fun invalidateApproval() { state = NeoDeviceApprovalState.UNKNOWN }
    }
}
