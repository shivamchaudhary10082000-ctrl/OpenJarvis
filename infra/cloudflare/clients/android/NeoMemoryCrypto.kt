package com.neo.client

import android.util.Base64
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.Charset
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

data class NeoEncryptedMemoryRecord(
    val memoryId: String,
    val payloadCiphertext: String,
    val payloadNonce: String,
    val keyVersion: Int,
)

/** AES-256-GCM payload codec interoperable with clients/web/neo-memory-crypto.ts. */
object NeoMemoryCrypto {
    private const val PROTOCOL = "neo-encrypted-memory/v1"
    private const val SCHEMA_VERSION = 1
    private const val MAX_PAYLOAD_BYTES = 64 * 1024
    private val MAGIC = byteArrayOf(0x4e, 0x45, 0x4d, 0x31) // NEM1
    private val utf8: Charset = Charsets.UTF_8

    fun encrypt(
        payloadJson: String,
        accountId: String,
        memoryId: String,
        cryptoRevision: Int,
        keyVersion: Int,
        accountMemoryKey: ByteArray,
    ): NeoEncryptedMemoryRecord {
        validateIdentity(accountId, memoryId, cryptoRevision, keyVersion, accountMemoryKey)
        val plain = payloadJson.toByteArray(utf8)
        val nonce = ByteArray(12).also { SecureRandom().nextBytes(it) }
        var encrypted: ByteArray? = null
        try {
            require(plain.isNotEmpty() && plain.size <= MAX_PAYLOAD_BYTES) { "Memory payload exceeds the 64 KiB limit" }
            val parsed = JSONObject(payloadJson)
            require(parsed.optInt("schema_version", -1) == SCHEMA_VERSION && parsed.optJSONObject("data") != null) {
                "Invalid encrypted memory payload schema"
            }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(accountMemoryKey, "AES"), GCMParameterSpec(128, nonce))
            cipher.updateAAD(aad(accountId, memoryId, cryptoRevision, keyVersion))
            val ciphertext = cipher.doFinal(plain)
            encrypted = ciphertext
            val wire = ByteBuffer.allocate(8 + ciphertext.size).order(ByteOrder.BIG_ENDIAN)
                .put(MAGIC).putInt(cryptoRevision).put(ciphertext).array()
            return NeoEncryptedMemoryRecord(memoryId, encode(wire), encode(nonce), keyVersion)
        } finally {
            plain.fill(0)
            encrypted?.fill(0)
            nonce.fill(0)
        }
    }

    fun decrypt(
        record: NeoEncryptedMemoryRecord,
        accountId: String,
        expectedMemoryId: String,
        expectedKeyVersion: Int,
        accountMemoryKey: ByteArray,
    ): String {
        require(record.memoryId == expectedMemoryId && record.keyVersion == expectedKeyVersion) {
            "Encrypted memory identity mismatch"
        }
        validateIdentity(accountId, expectedMemoryId, 1, expectedKeyVersion, accountMemoryKey)
        val nonce = decode(record.payloadNonce)
        try {
            val wire = decode(record.payloadCiphertext)
            try {
                require(nonce.size == 12 && wire.size in (8 + 16)..(8 + MAX_PAYLOAD_BYTES + 16) &&
                    MAGIC.indices.all { wire[it] == MAGIC[it] }) { "Malformed encrypted memory record" }
                val revision = ByteBuffer.wrap(wire, 4, 4).order(ByteOrder.BIG_ENDIAN).int
                require(revision > 0) { "Malformed encrypted memory revision" }
                val encrypted = wire.copyOfRange(8, wire.size)
                try {
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(accountMemoryKey, "AES"), GCMParameterSpec(128, nonce))
                    cipher.updateAAD(aad(accountId, expectedMemoryId, revision, expectedKeyVersion))
                    val clear = cipher.doFinal(encrypted)
                    try {
                        require(clear.size <= MAX_PAYLOAD_BYTES) { "Decrypted memory payload exceeds the 64 KiB limit" }
                        val text = String(clear, utf8)
                        val parsed = JSONObject(text)
                        require(parsed.optInt("schema_version", -1) == SCHEMA_VERSION && parsed.optJSONObject("data") != null) {
                            "Decrypted memory payload schema is invalid"
                        }
                        return text
                    } finally { clear.fill(0) }
                } finally { encrypted.fill(0) }
            } finally { wire.fill(0) }
        } finally { nonce.fill(0) }
    }

    private fun validateIdentity(accountId: String, memoryId: String, revision: Int, keyVersion: Int, key: ByteArray) {
        require(accountId.isNotBlank() && accountId.length <= 255 &&
            memoryId.matches(Regex("^[A-Za-z0-9_-]{1,128}$")) &&
            revision > 0 && keyVersion > 0 && key.size == 32) { "Invalid encrypted memory identity or key" }
    }

    private fun aad(accountId: String, memoryId: String, revision: Int, keyVersion: Int): ByteArray =
        listOf(PROTOCOL, accountId, memoryId, revision.toString(), keyVersion.toString(), SCHEMA_VERSION.toString())
            .joinToString("\n").toByteArray(utf8)

    private fun encode(bytes: ByteArray): String =
        Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    private fun decode(value: String): ByteArray {
        require(value.matches(Regex("^[A-Za-z0-9_-]+$"))) { "Invalid encrypted memory encoding" }
        val decoded = Base64.decode(value, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        require(encode(decoded) == value) { "Non-canonical encrypted memory encoding" }
        return decoded
    }
}
