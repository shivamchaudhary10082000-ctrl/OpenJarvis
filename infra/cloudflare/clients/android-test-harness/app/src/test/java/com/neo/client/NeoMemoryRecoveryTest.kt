package com.neo.client

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class NeoMemoryRecoveryTest {
    @Test fun roundTripsUserHeldRecoveryKeyAndEnvelope() {
        val key = ByteArray(32) { it.toByte() }
        val recovery = NeoMemoryRecovery.create(key, "google:android-recovery", 4)
        assert(recovery.recoveryKey.matches(Regex("^[A-Za-z0-9_-]{43}$")))
        val restored = NeoMemoryRecovery.recover(recovery.envelope, recovery.recoveryKey, "google:android-recovery", 4)
        assertArrayEquals(key, restored)
        key.fill(0); restored.fill(0)
    }

    @Test fun rejectsWrongAccountVersionAndRecoverySecret() {
        val key = ByteArray(32) { (it * 3).toByte() }
        val recovery = NeoMemoryRecovery.create(key, "google:android-recovery", 2)
        assertThrows(IllegalArgumentException::class.java) {
            NeoMemoryRecovery.recover(recovery.envelope, recovery.recoveryKey, "google:wrong-account", 2)
        }
        assertThrows(IllegalArgumentException::class.java) {
            NeoMemoryRecovery.recover(recovery.envelope, recovery.recoveryKey, "google:android-recovery", 3)
        }
        assertThrows(Exception::class.java) {
            NeoMemoryRecovery.recover(recovery.envelope, "short", "google:android-recovery", 2)
        }
        key.fill(0)
    }
}
