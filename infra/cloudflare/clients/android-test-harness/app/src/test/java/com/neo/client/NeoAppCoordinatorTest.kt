package com.neo.client

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NeoAppCoordinatorTest {
    @Test fun protectedAccessRequiresActiveSessionAndApprovedDevice() = runBlocking {
        val session = NeoSessionController(NeoFreshIdentityTokenSource { "fresh" })
        val repository = FakeRepository()
        val coordinator = NeoAppCoordinator(session, NeoDeviceLifecycleController(repository))
        var invoked = false

        try {
            coordinator.withProtectedAccess("chat") { invoked = true }
            throw AssertionError("signed-out access must fail")
        } catch (expected: IllegalStateException) {
            assertTrue(expected.message!!.contains("active session"))
        }
        assertFalse(invoked)

        session.activate()
        assertEquals(NeoDeviceLifecycleState.PENDING, coordinator.enroll("test"))
        try {
            coordinator.withProtectedAccess("chat") { invoked = true }
            throw AssertionError("pending device access must fail")
        } catch (_: IllegalStateException) { }
        assertFalse(invoked)

        repository.approval = NeoDeviceApprovalState.APPROVED
        assertEquals(NeoDeviceLifecycleState.APPROVED, coordinator.refresh("test"))
        assertTrue(coordinator.state.value.canUseProtectedFeatures)
        assertEquals("allowed", coordinator.withProtectedAccess("chat") { invoked = true; "allowed" })
        assertTrue(invoked)
    }

    @Test fun signOutImmediatelyClosesAppLayerGateAndInvalidatesDevice() = runBlocking {
        val session = NeoSessionController(NeoFreshIdentityTokenSource { "fresh" })
        session.activate()
        val repository = FakeRepository().apply { approval = NeoDeviceApprovalState.APPROVED }
        val coordinator = NeoAppCoordinator(session, NeoDeviceLifecycleController(repository))
        coordinator.enroll("test")
        coordinator.refresh("test")
        assertTrue(coordinator.state.value.canUseProtectedFeatures)

        coordinator.signOut()

        assertEquals(NeoSessionState.SIGNED_OUT, coordinator.state.value.session)
        assertEquals(NeoDeviceApprovalState.UNKNOWN, coordinator.state.value.approval)
        assertFalse(coordinator.state.value.canUseProtectedFeatures)
        try {
            coordinator.withProtectedAccess("chat") { "must not run" }
            throw AssertionError("signed-out protected operation must fail")
        } catch (_: IllegalStateException) { }
    }

    @Test fun cancellationIsPropagatedAndDoesNotBecomeAUsableState() = runBlocking {
        val session = NeoSessionController(NeoFreshIdentityTokenSource { "fresh" })
        session.activate()
        val repository = FakeRepository().apply { approval = NeoDeviceApprovalState.APPROVED }
        val coordinator = NeoAppCoordinator(session, NeoDeviceLifecycleController(repository))
        coordinator.enroll("test")
        coordinator.refresh("test")
        assertTrue(coordinator.state.value.canUseProtectedFeatures)
        repository.cancelRefresh = true
        try {
            coordinator.refresh("test")
            throw AssertionError("cancellation must propagate")
        } catch (_: CancellationException) { }
        assertTrue(coordinator.state.value.canUseProtectedFeatures)
    }

    private class FakeRepository : NeoDeviceRepository {
        var approval = NeoDeviceApprovalState.PENDING
        var cancelRefresh = false
        override suspend fun enroll(label: String, capabilities: List<String>) = approval
        override suspend fun refresh(label: String, capabilities: List<String>): NeoDeviceApprovalState {
            if (cancelRefresh) {
                cancelRefresh = false
                throw CancellationException("cancelled refresh")
            }
            return approval
        }
        override suspend fun heartbeat() = approval == NeoDeviceApprovalState.APPROVED
        override fun currentApprovalState() = approval
        override fun invalidateApproval() { approval = NeoDeviceApprovalState.UNKNOWN }
    }
}
