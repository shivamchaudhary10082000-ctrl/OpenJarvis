package com.neo.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class NeoMemoryCryptoTest {
    private val account = "google:memory-cross-platform"
    private val memoryId = "memory_cross_platform_0001"
    private val plaintext = """{"schema_version":1,"data":{"category":"preference","content":"cross-platform memory fixture","count":3}}"""
    private val fixture = NeoEncryptedMemoryRecord(
        memoryId = memoryId,
        payloadCiphertext = "TkVNMQAAAAc8IKV4rYCvetI38vnCgBcDoey2GNIfPghZRd_-PwphxmR3wY7W4yi6BNYai-31TVaNPEKheLXMtEvyRG062deNglO1Cf6hSgBoMsUcgq9jjVXluxtWBToQiYjsqVrcm-6kjTeShnv7Z-NfC92o5Lb7M3X4nMwoL_AS",
        payloadNonce = "AAECAwQFBgcICQoL",
        keyVersion = 2,
    )

    @Test fun decryptsTheBrowserWebCryptoInteroperabilityFixture() {
        val key = ByteArray(32) { it.toByte() }
        assertEquals(plaintext, NeoMemoryCrypto.decrypt(fixture, account, memoryId, 2, key))
        key.fill(0)
    }

    @Test fun roundTripsFreshMemoryPayloadsWithUniqueNonces() {
        val key = ByteArray(32) { (it * 7).toByte() }
        val first = NeoMemoryCrypto.encrypt(plaintext, account, memoryId, 1, 4, key)
        val second = NeoMemoryCrypto.encrypt(plaintext, account, memoryId, 2, 4, key)
        assertNotEquals(first.payloadNonce, second.payloadNonce)
        assertEquals(plaintext, NeoMemoryCrypto.decrypt(first, account, memoryId, 4, key))
        key.fill(0)
    }

    @Test fun rejectsWrongIdentityKeyAndCiphertextTampering() {
        val key = ByteArray(32) { it.toByte() }
        assertThrows(IllegalArgumentException::class.java) {
            NeoMemoryCrypto.decrypt(fixture, "google:wrong-account", memoryId, 2, key)
        }
        assertThrows(IllegalArgumentException::class.java) {
            NeoMemoryCrypto.decrypt(fixture, account, memoryId, 3, key)
        }
        val altered = fixture.copy(payloadCiphertext = "A" + fixture.payloadCiphertext.substring(1))
        assertThrows(Exception::class.java) {
            NeoMemoryCrypto.decrypt(altered, account, memoryId, 2, key)
        }
        key.fill(0)
    }
}
