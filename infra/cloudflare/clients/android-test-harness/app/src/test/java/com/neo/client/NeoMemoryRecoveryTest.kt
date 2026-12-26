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

    @Test fun opensTheSharedBrowserRecoveryFixture() {
        val envelope = org.json.JSONObject()
            .put("protocol", "neo-memory-recovery/v1")
            .put("algorithm", "AES-256-GCM")
            .put("account_id", "google:recovery-cross-platform")
            .put("key_version", 5)
            .put("nonce", "QEFCQ0RFRkdISUpL")
            .put("ciphertext", "wlW_glRzwwxaO1ojiUdffQOfj5DhVbHJdueOG3z30R2OdZSuDOph_7XCvNf_ElqR")
        val restored = NeoMemoryRecovery.recover(
            envelope,
            "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8",
            "google:recovery-cross-platform",
            5,
        )
        assertArrayEquals(ByteArray(32) { it.toByte() }, restored)
        restored.fill(0)
    }

    @Test fun rejectsMalformedNonceAndCiphertextBeforeAttemptingRecovery() {
        val key = ByteArray(32) { (it * 5).toByte() }
        val recovery = NeoMemoryRecovery.create(key, "google:android-recovery", 7)
        val malformedNonce = org.json.JSONObject(recovery.envelope.toString()).put("nonce", "not-base64url!")
        val malformedCiphertext = org.json.JSONObject(recovery.envelope.toString()).put("ciphertext", "not-base64url!")
        assertThrows(IllegalArgumentException::class.java) {
            NeoMemoryRecovery.recover(malformedNonce, recovery.recoveryKey, "google:android-recovery", 7)
        }
        assertThrows(IllegalArgumentException::class.java) {
            NeoMemoryRecovery.recover(malformedCiphertext, recovery.recoveryKey, "google:android-recovery", 7)
        }
        key.fill(0)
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
