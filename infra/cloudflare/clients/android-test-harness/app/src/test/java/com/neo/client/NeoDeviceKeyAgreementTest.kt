package com.neo.client

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPrivateKeySpec

@RunWith(RobolectricTestRunner::class)
class NeoDeviceKeyAgreementTest {
    private fun fixturePrivateKey(): PrivateKey {
        val params = AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }.getParameterSpec(ECParameterSpec::class.java)
        return KeyFactory.getInstance("EC").generatePrivate(ECPrivateKeySpec(BigInteger.ONE, params))
    }
    private fun fixtureEnvelope() = JSONObject().apply {
        put("protocol", "neo-memory-envelope/v1").put("algorithm", "ECDH-P256/HKDF-SHA256/AES-256-GCM")
        put("account_id", "google:fixture-account").put("recipient_device_id", "device_fixture_0001").put("key_version", 1)
        put("ephemeral_public_key_jwk", JSONObject().put("kty", "EC").put("crv", "P-256")
            .put("x", "fPJ7GI0DT36KUjgDBLUaw8CJaeJ38hs1pgtI_EdmmXg").put("y", "B3dVENuO0EApPZrGn3Qw27p9reY86YIpngS3nSJ4c9E"))
        put("hkdf_salt", "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8").put("nonce", "QEFCQ0RFRkdISUpL")
        put("ciphertext", "JQ2z7PmZJWp01AjhggvGb_bexxGkfvNpCw1LwPjfuC3YjodOue7z6DH0XL8zQiGu")
    }
    @Test fun decryptsTheSharedBrowserInteroperabilityVector() {
        val clear = NeoDeviceKeyAgreement.unwrapWithPrivateKey(fixturePrivateKey(), fixtureEnvelope(), "google:fixture-account", "device_fixture_0001", 1)
        assertArrayEquals(ByteArray(32) { it.toByte() }, clear); clear.fill(0)
    }
    @Test fun rejectsIdentitySubstitutionAndCiphertextTampering() {
        try {
            NeoDeviceKeyAgreement.unwrapWithPrivateKey(fixturePrivateKey(), fixtureEnvelope(), "google:wrong-account", "device_fixture_0001", 1)
            fail("wrong account must be rejected")
        } catch (_: IllegalArgumentException) { }
        val altered = fixtureEnvelope().put("ciphertext", "AQ".repeat(32))
        try {
            NeoDeviceKeyAgreement.unwrapWithPrivateKey(fixturePrivateKey(), altered, "google:fixture-account", "device_fixture_0001", 1)
            fail("modified ciphertext must fail authentication")
        } catch (_: Exception) { }
    }
    @Test fun wrapsAndUnwrapsWithIndependentP256KeyPairs() {
        val generator = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }
        val recipient = generator.generateKeyPair()
        val publicKey = recipient.public as java.security.interfaces.ECPublicKey
        val jwk = JSONObject().put("kty", "EC").put("crv", "P-256")
            .put("x", java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(unsigned32(publicKey.w.affineX)))
            .put("y", java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(unsigned32(publicKey.w.affineY)))
        val accountKey = ByteArray(32) { (it * 3).toByte() }
        val envelope = NeoDeviceKeyAgreement.wrapWithPublicJwk(accountKey, jwk, "google:pairing-test", "device_android_0001", 2)
        val clear = NeoDeviceKeyAgreement.unwrapWithPrivateKey(recipient.private, envelope, "google:pairing-test", "device_android_0001", 2)
        assertArrayEquals(accountKey, clear); clear.fill(0); accountKey.fill(0)
    }
    @Test fun matchesTheBrowserFingerprintEncoding() {
        val jwk = JSONObject().put("kty", "EC").put("crv", "P-256")
            .put("x", "axfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpY")
            .put("y", "T-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU")
        assertEquals("ecdh.p256.77ec6ff4a7a726410b4a3be87397d1deaf41fdf80f3ea8d3", NeoDeviceKeyAgreement.fingerprint(jwk))
    }
    private fun unsigned32(value: BigInteger): ByteArray {
        val raw = value.toByteArray(); val unsigned = if (raw.size > 32) raw.copyOfRange(raw.size - 32, raw.size) else raw
        return ByteArray(32 - unsigned.size) + unsigned
    }
}
