package com.neo.client

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.security.KeyStore
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class NeoDeviceKeyAgreementInstrumentedTest {
    @Test fun ecdhPrivateKeyLivesInAndroidKeystoreAndFingerprintIsStable() {
        val alias = "neo-ecdh-instrumented-" + UUID.randomUUID()
        val identity = NeoDeviceKeyAgreement(alias)
        identity.ensureKey()
        val jwk = identity.publicJwk()
        val fingerprint = identity.fingerprint()
        assertEquals("EC", jwk.getString("kty")); assertEquals("P-256", jwk.getString("crv"))
        assertFalse(jwk.has("d")); assertEquals(43, jwk.getString("x").length); assertEquals(43, jwk.getString("y").length)
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val privateKey = store.getKey(alias, null) as java.security.PrivateKey
        assertNull("Android Keystore private key must not be exportable", privateKey.encoded)
        assertEquals(fingerprint, NeoDeviceKeyAgreement(alias).fingerprint())
        store.deleteEntry(alias)
    }
}
