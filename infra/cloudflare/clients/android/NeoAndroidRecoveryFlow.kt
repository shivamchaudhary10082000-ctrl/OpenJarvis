package com.neo.client

import android.util.Base64
import org.json.JSONObject
import java.security.SecureRandom

/**
 * Offline Android recovery/pairing UX helpers.
 * Performs no network requests and persists no key material.
 */
class NeoAndroidRecoveryFlow {
    companion object {
        const val PAIRING_PROTOCOL = "neo-device-pairing/v1"

        fun createPairingPayload(deviceId: String, challengeId: String, challenge: String): JSONObject {
            require(deviceId.matches(Regex("^[A-Za-z0-9_-]{16,128}$"))) { "Invalid pending device ID" }
            require(challengeId.matches(Regex("^[A-Za-z0-9_-]{16,128}$"))) { "Invalid pairing challenge ID" }
            require(challenge.matches(Regex("^[A-Za-z0-9_-]{43}$"))) { "Invalid pairing challenge" }
            val decoded = Base64.decode(challenge, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
            try {
                require(decoded.size == 32 && Base64.encodeToString(decoded, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING) == challenge) {
                    "Pairing challenge must be canonical 256-bit base64url"
                }
            } finally { decoded.fill(0) }
            return JSONObject().put("protocol", PAIRING_PROTOCOL).put("device_id", deviceId)
                .put("challenge_id", challengeId).put("challenge", challenge)
        }
    }

    class RecoveryPreview internal constructor(
        val accountId: String,
        val keyVersion: Int,
        private val recoveryKey: String,
        val envelope: JSONObject,
    ) {
        fun recoveryKeyForDisplay(): String = recoveryKey
        override fun toString(): String = "RecoveryPreview(accountId=$accountId, keyVersion=$keyVersion, recoveryKey=[REDACTED])"
    }

    class PairingPayload internal constructor(
        val protocol: String,
        val deviceId: String,
        val challengeId: String,
        private val challenge: String,
    ) {
        internal fun challengeForApproval(): String = challenge
        override fun toString(): String = "PairingPayload(deviceId=$deviceId, challengeId=$challengeId, challenge=[REDACTED])"
    }

    fun prepare(accountId: String, keyVersion: Int): RecoveryPreview {
        require(accountId.startsWith("google:") && accountId.length in 8..255) {
            "Recovery rehearsal requires a canonical Google account scope"
        }
        require(keyVersion > 0) { "Invalid memory-key version" }
        val accountMemoryKey = ByteArray(32).also { SecureRandom().nextBytes(it) }
        return try {
            val recovery = NeoMemoryRecovery.create(accountMemoryKey, accountId, keyVersion)
            RecoveryPreview(accountId, keyVersion, recovery.recoveryKey, JSONObject(recovery.envelope.toString()))
        } finally {
            accountMemoryKey.fill(0)
        }
    }

    fun verifySavedKey(preview: RecoveryPreview, candidate: String): Boolean {
        val recovered = NeoMemoryRecovery.recover(preview.envelope, candidate, preview.accountId, preview.keyVersion)
        try {
            require(recovered.size == 32) { "Recovered Account Memory Key has an invalid length" }
            return true
        } finally {
            recovered.fill(0)
        }
    }

    /** Strict parser. Server expiry and one-use challenge checks remain authoritative. */
    fun parsePairingPayload(raw: String): PairingPayload {
        require(raw.length in 2..4096) { "Pairing payload size is invalid" }
        val json = JSONObject(raw)
        val keys = mutableSetOf<String>()
        val iterator = json.keys()
        while (iterator.hasNext()) keys.add(iterator.next())
        require(keys == setOf("protocol", "device_id", "challenge_id", "challenge")) {
            "Pairing payload contains missing or unexpected fields"
        }
        require(json.getString("protocol") == PAIRING_PROTOCOL) { "Unsupported device pairing protocol" }
        val deviceId = json.getString("device_id")
        val challengeId = json.getString("challenge_id")
        val challenge = json.getString("challenge")
        require(deviceId.matches(Regex("^[A-Za-z0-9_-]{16,128}$"))) { "Invalid pending device ID" }
        require(challengeId.matches(Regex("^[A-Za-z0-9_-]{16,128}$"))) { "Invalid pairing challenge ID" }
        require(challenge.matches(Regex("^[A-Za-z0-9_-]{43}$"))) { "Invalid pairing challenge" }
        val decoded = Base64.decode(challenge, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        try {
            require(decoded.size == 32) { "Pairing challenge must contain 256 bits" }
            val canonical = Base64.encodeToString(decoded, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
            require(canonical == challenge) { "Pairing challenge is not canonical base64url" }
        } finally {
            decoded.fill(0)
        }
        return PairingPayload(PAIRING_PROTOCOL, deviceId, challengeId, challenge)
    }
}
