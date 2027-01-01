package com.neo.client

import android.util.Base64
import org.json.JSONObject
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

data class NeoMemoryRecoveryPackage(val recoveryKey: String, val envelope: JSONObject)

object NeoMemoryRecovery {
    const val PROTOCOL = "neo-memory-recovery/v1"
    const val ALGORITHM = "AES-256-GCM"

    fun create(accountMemoryKey: ByteArray, accountId: String, keyVersion: Int): NeoMemoryRecoveryPackage {
        require(accountMemoryKey.size == 32) { "Account Memory Key must be exactly 32 bytes" }
        val aad = aad(accountId, keyVersion)
        val recoveryKey = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val nonce = ByteArray(12).also { SecureRandom().nextBytes(it) }
        var ciphertext: ByteArray? = null
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(recoveryKey, "AES"), GCMParameterSpec(128, nonce))
            cipher.updateAAD(aad)
            val encrypted = cipher.doFinal(accountMemoryKey)
            ciphertext = encrypted
            val recoveryText = encode(recoveryKey)
            return NeoMemoryRecoveryPackage(recoveryText, JSONObject()
                .put("protocol", PROTOCOL).put("algorithm", ALGORITHM)
                .put("account_id", accountId).put("key_version", keyVersion)
                .put("nonce", encode(nonce)).put("ciphertext", encode(encrypted)))
        } finally {
            recoveryKey.fill(0)
            nonce.fill(0)
            ciphertext?.fill(0)
        }
    }

    fun recover(envelope: JSONObject, recoveryKeyText: String, expectedAccountId: String, expectedKeyVersion: Int): ByteArray {
        require(envelope.optString("protocol") == PROTOCOL && envelope.optString("algorithm") == ALGORITHM &&
            envelope.optString("account_id") == expectedAccountId && envelope.optInt("key_version", -1) == expectedKeyVersion) {
            "Memory recovery envelope identity mismatch"
        }
        val recoveryKey = decode(recoveryKeyText, 32)
        try {
            val nonce = decode(envelope.getString("nonce"), 12)
            try {
                val ciphertext = decode(envelope.getString("ciphertext"), 48)
                try {
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(recoveryKey, "AES"), GCMParameterSpec(128, nonce))
                    cipher.updateAAD(aad(expectedAccountId, expectedKeyVersion))
                    val clear = cipher.doFinal(ciphertext)
                    if (clear.size != 32) {
                        clear.fill(0)
                        throw IllegalArgumentException("Recovered Account Memory Key has an invalid length")
                    }
                    return clear
                } finally { ciphertext.fill(0) }
            } finally { nonce.fill(0) }
        } finally { recoveryKey.fill(0) }
    }

    private fun aad(accountId: String, keyVersion: Int): ByteArray {
        require(accountId.isNotBlank() && accountId.length <= 255 && keyVersion > 0) { "Invalid recovery identity" }
        return listOf(PROTOCOL, accountId, keyVersion.toString(), ALGORITHM).joinToString("\n").toByteArray(Charsets.UTF_8)
    }

    private fun encode(bytes: ByteArray): String =
        Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    private fun decode(value: String, expectedLength: Int): ByteArray {
        require(value.matches(Regex("^[A-Za-z0-9_-]+$"))) { "Invalid memory recovery base64url value" }
        val decoded = Base64.decode(value, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        require(decoded.size == expectedLength && encode(decoded) == value) { "Malformed memory recovery value" }
        return decoded
    }
}
