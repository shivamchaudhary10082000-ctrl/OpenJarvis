package com.neo.client

import android.util.Base64
import java.security.GeneralSecurityException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class NeoAndroidRecoveryFlowTest {
    private val flow = NeoAndroidRecoveryFlow()

    @Test fun offlineRecoveryPreviewVerifiesWithoutNetworkOrPersistence() {
        val preview = flow.prepare("google:android-offline-test", 1)
        assertTrue(preview.toString().contains("recoveryKey=[REDACTED]"))
        assertTrue(flow.verifySavedKey(preview, preview.recoveryKeyForDisplay()))
        assertThrows(GeneralSecurityException::class.java) {
            flow.verifySavedKey(preview, "A".repeat(43))
        }
    }

    @Test fun rejectsPairingPayloadWithExtraFieldsOrMalformedChallenge() {
        val challenge = Base64.encodeToString(ByteArray(32) { it.toByte() }, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        val valid = """{"protocol":"neo-device-pairing/v1","device_id":"0123456789abcdef0123456789abcdef","challenge_id":"abcdefghijklmnop","challenge":"$challenge"}"""
        val parsed = flow.parsePairingPayload(valid)
        assertEquals("neo-device-pairing/v1", parsed.protocol)
        assertEquals("0123456789abcdef0123456789abcdef", parsed.deviceId)
        assertEquals("abcdefghijklmnop", parsed.challengeId)
        assertTrue(parsed.toString().contains("challenge=[REDACTED]"))
        assertThrows(IllegalArgumentException::class.java) {
            flow.parsePairingPayload("""{"protocol":"neo-device-pairing/v1","device_id":"0123456789abcdef","challenge_id":"abcdefghijklmnop","challenge":"$challenge","extra":"x"}""")
        }
        assertThrows(IllegalArgumentException::class.java) {
            flow.parsePairingPayload("""{"protocol":"neo-device-pairing/v1","device_id":"0123456789abcdef","challenge_id":"abcdefghijklmnop","challenge":"short"}""")
        }
        assertThrows(IllegalArgumentException::class.java) {
            flow.parsePairingPayload("""{"protocol":"neo-device-pairing/v2","device_id":"0123456789abcdef0123456789abcdef","challenge_id":"abcdefghijklmnop","challenge":"$challenge"}""")
        }
        assertThrows(IllegalArgumentException::class.java) {
            flow.parsePairingPayload("""{"device_id":"0123456789abcdef0123456789abcdef","challenge_id":"abcdefghijklmnop","challenge":"$challenge"}""")
        }
    }

    @Test fun rejectsMalformedJsonAndOversizedPayload() {
        assertThrows(Exception::class.java) { flow.parsePairingPayload("not-json") }
        assertThrows(IllegalArgumentException::class.java) { flow.parsePairingPayload("x".repeat(4097)) }
    }
}
