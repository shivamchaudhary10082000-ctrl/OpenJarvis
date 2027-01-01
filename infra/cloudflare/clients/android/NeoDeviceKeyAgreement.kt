package com.neo.client

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Separate Android Keystore ECDH identity. Never reuse the ECDSA signing key. */
class NeoDeviceKeyAgreement(private val alias: String = "neo-device-ecdh-p256") {
    private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    fun ensureKey() {
        if (store.containsAlias(alias)) return
        check(Build.VERSION.SDK_INT >= 31) { "Android Keystore ECDH requires Android 12 / API 31 or later" }
        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        generator.initialize(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_AGREE_KEY)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setUserAuthenticationRequired(false).build())
        generator.generateKeyPair()
    }

    fun publicJwk(): JSONObject {
        ensureKey()
        return jwk(store.getCertificate(alias).publicKey as ECPublicKey)
    }

    fun fingerprint(): String = fingerprint(publicJwk())

    fun unwrap(envelope: JSONObject, expectedAccountId: String, expectedDeviceId: String, expectedKeyVersion: Int): ByteArray {
        ensureKey()
        return unwrapWithPrivateKey(store.getKey(alias, null) as PrivateKey, envelope, expectedAccountId, expectedDeviceId, expectedKeyVersion)
    }

    companion object {
        const val KEY_AGREEMENT_PROTOCOL = "neo-device-key-agreement/v1"
        const val KEY_ENVELOPE_PROTOCOL = "neo-memory-envelope/v1"
        const val ALGORITHM = "ECDH-P256/HKDF-SHA256/AES-256-GCM"

        fun fingerprint(publicJwk: JSONObject): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(canonicalJwk(publicJwk).toByteArray(Charsets.UTF_8))
            return "ecdh.p256." + digest.take(24).joinToString("") { "%02x".format(it.toInt() and 0xff) }
        }

        fun wrapWithPublicJwk(accountMemoryKey: ByteArray, recipientPublicJwk: JSONObject, accountId: String, recipientDeviceId: String, keyVersion: Int): JSONObject {
            require(accountMemoryKey.size == 32) { "Account Memory Key must be exactly 32 bytes" }
            val recipient = publicKey(recipientPublicJwk)
            val generator = KeyPairGenerator.getInstance("EC")
            generator.initialize(ECGenParameterSpec("secp256r1"))
            val ephemeral = generator.generateKeyPair()
            val ephemeralJwk = jwk(ephemeral.public as ECPublicKey)
            val salt = ByteArray(32).also { SecureRandom().nextBytes(it) }
            val nonce = ByteArray(12).also { SecureRandom().nextBytes(it) }
            var shared: ByteArray? = null
            var wrappingKey: ByteArray? = null
            try {
                val secret = sharedSecret(ephemeral.private, recipient)
                shared = secret
                val derived = hkdf(secret, salt, envelopeInfo(accountId, recipientDeviceId, keyVersion))
                wrappingKey = derived
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(derived, "AES"), GCMParameterSpec(128, nonce))
                cipher.updateAAD(envelopeAad(accountId, recipientDeviceId, keyVersion, ephemeralJwk, encode(salt)))
                return JSONObject()
                    .put("protocol", KEY_ENVELOPE_PROTOCOL).put("algorithm", ALGORITHM)
                    .put("account_id", accountId).put("recipient_device_id", recipientDeviceId).put("key_version", keyVersion)
                    .put("ephemeral_public_key_jwk", ephemeralJwk).put("hkdf_salt", encode(salt))
                    .put("nonce", encode(nonce)).put("ciphertext", encode(cipher.doFinal(accountMemoryKey)))
            } finally {
                shared?.fill(0)
                wrappingKey?.fill(0)
                salt.fill(0)
                nonce.fill(0)
            }
        }

        internal fun unwrapWithPrivateKey(recipientPrivateKey: PrivateKey, envelope: JSONObject, expectedAccountId: String, expectedDeviceId: String, expectedKeyVersion: Int): ByteArray {
            require(envelope.optString("protocol") == KEY_ENVELOPE_PROTOCOL && envelope.optString("algorithm") == ALGORITHM &&
                envelope.optString("account_id") == expectedAccountId && envelope.optString("recipient_device_id") == expectedDeviceId &&
                envelope.optInt("key_version", -1) == expectedKeyVersion) { "Key envelope identity mismatch" }
            val salt = decode(envelope.getString("hkdf_salt"))
            try {
                val nonce = decode(envelope.getString("nonce"))
                try {
                    val ciphertext = decode(envelope.getString("ciphertext"))
                    try {
                        require(salt.size == 32 && nonce.size == 12 && ciphertext.size == 48) { "Malformed account key envelope" }
                        val ephemeralJwk = envelope.getJSONObject("ephemeral_public_key_jwk")
                        val shared = sharedSecret(recipientPrivateKey, publicKey(ephemeralJwk))
                        val wrappingKey = try {
                            hkdf(shared, salt, envelopeInfo(expectedAccountId, expectedDeviceId, expectedKeyVersion))
                        } finally { shared.fill(0) }
                        try {
                            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(wrappingKey, "AES"), GCMParameterSpec(128, nonce))
                            cipher.updateAAD(envelopeAad(expectedAccountId, expectedDeviceId, expectedKeyVersion, ephemeralJwk, envelope.getString("hkdf_salt")))
                            val clear = cipher.doFinal(ciphertext)
                            if (clear.size != 32) {
                                clear.fill(0)
                                throw IllegalArgumentException("Unwrapped account key has an invalid length")
                            }
                            return clear
                        } finally { wrappingKey.fill(0) }
                    } finally { ciphertext.fill(0) }
                } finally { nonce.fill(0) }
            } finally { salt.fill(0) }
        }

        private fun jwk(publicKey: ECPublicKey) = JSONObject()
            .put("kty", "EC").put("crv", "P-256")
            .put("x", encode(unsigned32(publicKey.w.affineX))).put("y", encode(unsigned32(publicKey.w.affineY)))

        private fun canonicalJwk(jwk: JSONObject): String {
            val x = jwk.getString("x"); val y = jwk.getString("y")
            require(jwk.optString("kty") == "EC" && jwk.optString("crv") == "P-256" &&
                x.matches(Regex("^[A-Za-z0-9_-]{43}$")) && y.matches(Regex("^[A-Za-z0-9_-]{43}$")) && !jwk.has("d")) {
                "Invalid P-256 ECDH public key"
            }
            require(decode(x).size == 32 && decode(y).size == 32) { "Invalid P-256 ECDH coordinate length" }
            return JSONObject().put("kty", "EC").put("crv", "P-256").put("x", x).put("y", y).toString()
        }

        private fun publicKey(jwk: JSONObject): PublicKey {
            canonicalJwk(jwk)
            val params = AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }
                .getParameterSpec(ECParameterSpec::class.java)
            val point = ECPoint(BigInteger(1, decode(jwk.getString("x"))), BigInteger(1, decode(jwk.getString("y"))))
            return KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(point, params))
        }

        private fun sharedSecret(privateKey: PrivateKey, peer: PublicKey): ByteArray {
            val agreement = KeyAgreement.getInstance("ECDH")
            agreement.init(privateKey); agreement.doPhase(peer, true)
            return agreement.generateSecret()
        }

        private fun hkdf(secret: ByteArray, salt: ByteArray, info: String): ByteArray {
            val extract = Mac.getInstance("HmacSHA256")
            extract.init(SecretKeySpec(salt, "HmacSHA256"))
            val prk = extract.doFinal(secret)
            try {
                val expand = Mac.getInstance("HmacSHA256")
                expand.init(SecretKeySpec(prk, "HmacSHA256"))
                val input = info.toByteArray(Charsets.UTF_8) + byteArrayOf(0x01)
                return expand.doFinal(input).copyOf(32)
            } finally { prk.fill(0) }
        }

        private fun envelopeInfo(accountId: String, deviceId: String, version: Int): String {
            require(accountId.isNotBlank() && accountId.length <= 255 && deviceId.matches(Regex("^[A-Za-z0-9_-]{16,128}$")) && version > 0) {
                "Invalid key-envelope identity"
            }
            return listOf(KEY_ENVELOPE_PROTOCOL, accountId, deviceId, version.toString(), ALGORITHM).joinToString("\n")
        }

        private fun envelopeAad(accountId: String, deviceId: String, version: Int, ephemeralJwk: JSONObject, salt: String): ByteArray =
            listOf(KEY_ENVELOPE_PROTOCOL, accountId, deviceId, version.toString(), ALGORITHM, canonicalJwk(ephemeralJwk), salt)
                .joinToString("\n").toByteArray(Charsets.UTF_8)

        private fun unsigned32(value: BigInteger): ByteArray {
            val raw = value.toByteArray()
            val unsigned = if (raw.size > 32) raw.copyOfRange(raw.size - 32, raw.size) else raw
            return ByteArray(32 - unsigned.size) + unsigned
        }

        private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        private fun decode(value: String): ByteArray {
            require(value.matches(Regex("^[A-Za-z0-9_-]+$"))) { "Invalid base64url value" }
            return Base64.decode(value, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        }
    }
}
