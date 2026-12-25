package com.neo.client

import android.content.Context
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID

/**
 * Reject insecure or ambiguous API origins before any identity token can be sent.
 * NEO Android API traffic must use HTTPS and an origin-only base URL.
 */
internal fun canonicalNeoRequestHost(url: java.net.URL): String {
    require(url.protocol.equals("https", ignoreCase = true)) { "NEO request URL must use HTTPS" }
    return if (url.port != -1 && url.port != 443) {
        url.host + ":" + url.port
    } else {
        url.host
    }
}

internal fun validateNeoApiBaseUrl(baseUrl: String) {
    val uri = try {
        java.net.URI(baseUrl)
    } catch (error: Exception) {
        throw IllegalArgumentException("NEO API base URL must be a valid HTTPS origin", error)
    }
    require(uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrBlank()) {
        "NEO API base URL must use HTTPS"
    }
    require(uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null &&
        (uri.rawPath.isNullOrEmpty() || uri.rawPath == "/")) {
        "NEO API base URL must contain only an origin, without credentials, path, query or fragment"
    }
}

/**
 * Android transport for the NEO Worker. Uses an Android Keystore-backed
 * non-exportable P-256 signing key. The host app supplies a fresh Google OIDC
 * ID token (obtained with Credential Manager) for each request and owns the
 * sign-in UI and microphone/audio permission handling.
 *
 * Requires OkHttp 4.12+ and Android API 23+.
 */
internal fun buildNeoChatCompletionBody(
    messages: org.json.JSONArray,
    model: String? = null,
    maxTokens: Int = 512
): String {
    require(messages.length() in 1..100) { "messages must contain 1–100 entries" }
    require(maxTokens in 1..1024) { "maxTokens must be between 1 and 1024" }
    val body = JSONObject()
        .put("messages", messages)
        .put("max_tokens", maxTokens)
        .put("allow_fallback", true)
    if (!model.isNullOrBlank()) body.put("model", model.trim())
    return body.toString()
}

enum class NeoDeviceApprovalState { PENDING, APPROVED, REJECTED, REVOKED, UNKNOWN }

internal fun requireNeoDeviceApproved(state: NeoDeviceApprovalState, operation: String) {
    check(state == NeoDeviceApprovalState.APPROVED) { "$operation blocked: device approval state is ${state.name}" }
}

internal fun parseNeoDeviceApprovalState(status: String?): NeoDeviceApprovalState = when (status?.lowercase()) {
    "pending" -> NeoDeviceApprovalState.PENDING
    "approved", "enrolled" -> NeoDeviceApprovalState.APPROVED
    "rejected" -> NeoDeviceApprovalState.REJECTED
    "revoked" -> NeoDeviceApprovalState.REVOKED
    else -> NeoDeviceApprovalState.UNKNOWN
}

internal fun approvalMessage(state: NeoDeviceApprovalState): String = when (state) {
    NeoDeviceApprovalState.PENDING -> "Pending approval. This device cannot access protected NEO features yet."
    NeoDeviceApprovalState.APPROVED -> "Approved. This device is authorized."
    NeoDeviceApprovalState.REJECTED -> "Rejected. Access is blocked; enrol a new device only if you trust it."
    NeoDeviceApprovalState.REVOKED -> "Revoked. Access has been disabled."
    NeoDeviceApprovalState.UNKNOWN -> "Unknown device state. Fail closed; protected access is unavailable."
}

class NeoAndroidClient(
    context: Context,
    private val baseUrl: String,
    private val identityToken: suspend () -> String,
    accountScope: String,
    private val accountId: String = accountScope,
    private val identity: NeoDeviceIdentity = NeoDeviceIdentity("neo-device-p256-${neoAccountScopeHash(accountScope)}"),
    private val http: OkHttpClient = OkHttpClient(),
    private val offlineStore: NeoOfflineStore = NeoOfflineStore(context, accountScope),
    private val keyAgreement: NeoDeviceKeyAgreement = NeoDeviceKeyAgreement("neo-device-ecdh-${neoAccountScopeHash(accountScope)}")
) {
    companion object {
        /**
         * Resolve the stable NEO account scope from a verified Google OIDC ID
         * token before constructing the account-scoped Android device client.
         * The caller obtains the token with Google Credential Manager and must
         * provide a fresh token on each call; tokens are never persisted here.
         */
        suspend fun resolveAccountScope(
            baseUrl: String,
            identityToken: suspend () -> String,
            http: OkHttpClient = OkHttpClient()
        ): String {
            validateNeoApiBaseUrl(baseUrl)
            val request = Request.Builder()
                .url(baseUrl.trimEnd('/') + "/v1/session")
                .header("Authorization", "Bearer ${identityToken()}")
                .get()
                .build()
            val response = withContext(Dispatchers.IO) { http.newCall(request).execute() }
            response.use {
                if (!it.isSuccessful) throw IllegalStateException("NEO identity bootstrap failed: HTTP ${it.code}")
                val account = JSONObject(it.body?.string() ?: "{}").optString("account_id", "")
                require(account.startsWith("google:") && account.length > 7) {
                    "NEO returned an invalid Google account scope"
                }
                return account
            }
        }
    }

    init {
        validateNeoApiBaseUrl(baseUrl)
    }

    @Volatile private var approvalState: NeoDeviceApprovalState = NeoDeviceApprovalState.UNKNOWN
    @Volatile private var pairingChallengeToken: String? = null
    @Volatile private var accountMemoryKey: ByteArray? = null
    @Volatile private var accountMemoryKeyVersion: Int? = null
    @Volatile private var pendingMemoryKeySetup: Pair<ByteArray, NeoMemoryRecoveryPackage>? = null

    internal fun updateApprovalState(state: NeoDeviceApprovalState) { approvalState = state }

    internal fun currentApprovalState(): NeoDeviceApprovalState = approvalState

    internal fun requireApproved(operation: String) {
        check(approvalState == NeoDeviceApprovalState.APPROVED) {
            "$operation blocked: device approval state is ${approvalState.name}"
        }
    }

    private val prefs = context.getSharedPreferences("neo_device_${neoAccountScopeHash(accountScope)}", Context.MODE_PRIVATE)
    val deviceId: String = prefs.getString("device_id", null) ?: UUID.randomUUID().toString().replace("-", "").also {
        prefs.edit().putString("device_id", it).apply()
    }

    fun enrolmentBody(label: String, platform: String = "android", capabilities: List<String> = emptyList()): String {
        identity.ensureKey()
        val agreementPublic = keyAgreement.publicJwk()
        val challenge = Base64.encodeToString(ByteArray(32).also { SecureRandom().nextBytes(it) },
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        pairingChallengeToken = challenge
        val proofMessage = listOf(
            NeoDeviceKeyAgreement.KEY_AGREEMENT_PROTOCOL,
            NeoDeviceKeyAgreement.ALGORITHM,
            accountId,
            deviceId,
            agreementPublic.toString(),
        ).joinToString("\\n")
        val proof = identity.signPayload(proofMessage.toByteArray(Charsets.UTF_8))
        return JSONObject()
            .put("label", label)
            .put("platform", platform)
            .put("public_key_jwk", JSONObject(identity.publicJwk()))
            .put("key_agreement_public_key_jwk", agreementPublic)
            .put("key_agreement_proof", proof)
            .put("pairing_challenge", challenge)
            .put("capabilities", org.json.JSONArray(capabilities))
            .toString()
    }

    fun pairingChallengeForQr(challengeId: String): JSONObject? {
        val challenge = pairingChallengeToken ?: return null
        require(challengeId.matches(Regex("^[A-Za-z0-9_-]{16,128}$"))) { "Invalid pairing challenge id" }
        return JSONObject().put("device_id", deviceId).put("challenge_id", challengeId).put("challenge", challenge)
    }

    suspend fun enrolForPairing(label: String, capabilities: List<String> = emptyList()): JSONObject {
        val response = enrol(label, capabilities)
        response.use {
            val raw = it.body?.string().orEmpty()
            if (!it.isSuccessful) throw IllegalStateException("NEO device enrolment failed: HTTP ${it.code}")
            val payload = JSONObject(raw)
            val state = parseNeoDeviceApprovalState(payload.optString("approval_status", payload.optString("status")))
            updateApprovalState(state)
            if (state == NeoDeviceApprovalState.APPROVED) {
                bindKeyAgreement()
                pairingChallengeToken = null
            } else if (state == NeoDeviceApprovalState.PENDING) {
                val challengeId = payload.optString("pairing_challenge_id", "")
                if (challengeId.isNotBlank()) payload.put("pairing_qr", pairingChallengeForQr(challengeId))
            }
            return payload
        }
    }

    /** Bind the separate ECDH public key after successful device enrollment. */
    suspend fun bindKeyAgreement(): JSONObject {
        val body = JSONObject()
            .put("protocol", NeoDeviceKeyAgreement.KEY_AGREEMENT_PROTOCOL)
            .put("algorithm", NeoDeviceKeyAgreement.ALGORITHM)
            .put("public_key_jwk", keyAgreement.publicJwk())
            .toString()
        val response = signedRequest("POST", "/devices/key-agreement", body.toByteArray(Charsets.UTF_8), "application/json")
        response.use {
            if (!it.isSuccessful) throw IllegalStateException("NEO ECDH key binding failed: HTTP ${it.code}")
            val payload = JSONObject(it.body?.string() ?: "{}")
            require(payload.optString("fingerprint") == keyAgreement.fingerprint()) {
                "NEO returned a mismatched ECDH public-key fingerprint"
            }
            return payload
        }
    }

    suspend fun enrol(label: String, capabilities: List<String> = emptyList()): okhttp3.Response {
        val token = identityToken()
        val body = enrolmentBody(label, capabilities = capabilities)
        val request = Request.Builder()
            .url(baseUrl.trimEnd('/') + "/v1/devices")
            .header("Authorization", "Bearer $token")
            .header("X-NEO-Device-ID", deviceId)
            .post(body.toRequestBody("application/json".toMediaType()))
            .build()
        return withContext(Dispatchers.IO) { http.newCall(request).execute() }
    }

    suspend fun signedRequest(
        method: String,
        pathAndQuery: String,
        body: ByteArray = ByteArray(0),
        contentType: String? = null,
        extraHeaders: Map<String, String> = emptyMap()
    ): okhttp3.Response {
        require(pathAndQuery.startsWith("/")) { "Path must be absolute" }
        requireApproved("Protected request $pathAndQuery")
        val url = baseUrl.trimEnd('/') + "/v1" + pathAndQuery
        val parsed = java.net.URL(url)
        // URL.host excludes a non-default port; the Worker signs URL.host,
        // which includes that port, so preserve it in the canonical request.
        val canonicalHost = canonicalNeoRequestHost(parsed)
        val timestamp = System.currentTimeMillis() / 1000
        val nonceBytes = ByteArray(24).also { SecureRandom().nextBytes(it) }
        val nonce = Base64.encodeToString(nonceBytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        val bodyHash = MessageDigest.getInstance("SHA-256").digest(body).joinToString("") { "%02x".format(it) }
        val path = parsed.file.ifEmpty { "/" }
        val signature = identity.sign(method, canonicalHost, path, timestamp, nonce, bodyHash)
        val builder = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer ${identityToken()}")
            .header("X-NEO-Device-ID", deviceId)
            .header("X-NEO-Timestamp", timestamp.toString())
            .header("X-NEO-Nonce", nonce)
            .header("X-NEO-Signature", signature)
        extraHeaders.forEach { (name, value) -> builder.header(name, value) }
        val media = (contentType ?: "application/octet-stream").toMediaType()
        when (method.uppercase()) {
            "GET" -> builder.get()
            "DELETE" -> builder.delete(body.toRequestBody(media))
            "POST" -> builder.post(body.toRequestBody(media))
            "PATCH" -> builder.patch(body.toRequestBody(media))
            else -> error("Unsupported HTTP method")
        }
        return withContext(Dispatchers.IO) { http.newCall(builder.build()).execute() }
    }

    suspend fun syncApprovedMemory(cursor: String? = null): JSONObject {
        val activeCursor = cursor ?: withContext(Dispatchers.IO) { offlineStore.loadCursor() }
        val query = activeCursor?.let { "?cursor=" + java.net.URLEncoder.encode(it, "UTF-8") } ?: ""
        val response = try {
            signedRequest("GET", "/memory$query")
        } catch (error: IOException) {
            return JSONObject()
                .put("records", withContext(Dispatchers.IO) { offlineStore.cachedApprovedMemory() })
                .put("next_cursor", activeCursor)
                .put("offline", true)
        }
        response.use {
            if (!it.isSuccessful) throw IllegalStateException("Memory sync failed: ${it.code}")
            val payload = JSONObject(it.body?.string() ?: "{}")
            withContext(Dispatchers.IO) {
                offlineStore.cacheMemory(payload.optJSONArray("records") ?: org.json.JSONArray())
                val next = payload.optString("next_cursor", "")
                if (next.isNotEmpty()) offlineStore.saveCursor(next)
            }
            payload.put("offline", false)
            return payload
        }
    }

    private fun sanitizeEncryptedPayload(jsonBody: String, allowedFields: Set<String>): String {
        val payload = JSONObject(jsonBody)
        val keys = payload.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            require(key in allowedFields) { "Offline-capable payload contains an unsupported field: $key" }
        }
        require(payload.has("payload_ciphertext") && payload.has("payload_nonce")) {
            "Offline-capable payload must contain encrypted ciphertext and nonce"
        }
        return payload.toString()
    }

    suspend fun createEncryptedMemory(jsonBody: String, idempotencyKey: String = UUID.randomUUID().toString().replace("-", "")): JSONObject {
        val safeBody = sanitizeEncryptedPayload(
            jsonBody, setOf("memory_id", "payload_ciphertext", "payload_nonce", "key_version", "source_kind")
        )
        val headers = mapOf("Idempotency-Key" to idempotencyKey, "Content-Type" to "application/json")
        val response = try {
            signedRequest("POST", "/memory", safeBody.toByteArray(), "application/json", headers)
        } catch (error: IOException) {
            val id = withContext(Dispatchers.IO) { offlineStore.enqueue("memory.create", "/memory", idempotencyKey, safeBody) }
            return JSONObject().put("status", "queued_offline").put("outbox_id", id).put("idempotency_key", idempotencyKey)
        }
        response.use {
            if (it.isSuccessful) return JSONObject(it.body?.string() ?: "{}")
            if (it.code == 408 || it.code == 425 || it.code == 429 || it.code >= 500) {
                val id = withContext(Dispatchers.IO) { offlineStore.enqueue("memory.create", "/memory", idempotencyKey, safeBody) }
                return JSONObject().put("status", "queued_offline").put("outbox_id", id).put("idempotency_key", idempotencyKey)
            }
            throw IllegalStateException("Memory write failed: ${it.code}")
        }
    }

    suspend fun queueEncryptedTask(jsonBody: String, idempotencyKey: String = UUID.randomUUID().toString().replace("-", "")): JSONObject {
        val safeBody = sanitizeEncryptedPayload(
            jsonBody, setOf("task_kind", "payload_ciphertext", "payload_nonce", "key_version", "required_capabilities")
        )
        val headers = mapOf("Idempotency-Key" to idempotencyKey, "Content-Type" to "application/json")
        val response = try {
            signedRequest("POST", "/tasks", safeBody.toByteArray(), "application/json", headers)
        } catch (error: IOException) {
            val id = withContext(Dispatchers.IO) { offlineStore.enqueue("task.enqueue", "/tasks", idempotencyKey, safeBody) }
            return JSONObject().put("status", "queued_offline").put("outbox_id", id).put("idempotency_key", idempotencyKey)
        }
        response.use {
            if (it.isSuccessful) return JSONObject(it.body?.string() ?: "{}")
            if (it.code == 408 || it.code == 425 || it.code == 429 || it.code >= 500) {
                val id = withContext(Dispatchers.IO) { offlineStore.enqueue("task.enqueue", "/tasks", idempotencyKey, safeBody) }
                return JSONObject().put("status", "queued_offline").put("outbox_id", id).put("idempotency_key", idempotencyKey)
            }
            throw IllegalStateException("Task enqueue failed: ${it.code}")
        }
    }

    suspend fun flushOutbox(): JSONObject {
        var sent = 0
        var blockedOn: String? = null
        val pendingItems = withContext(Dispatchers.IO) { offlineStore.pending() }
        for (item in pendingItems) {
            val response = try {
                signedRequest(
                    "POST", item.path, item.body.toByteArray(), "application/json",
                    mapOf("Idempotency-Key" to item.idempotencyKey, "Content-Type" to "application/json")
                )
            } catch (error: IOException) {
                blockedOn = item.id
                break
            }
            val accepted = response.use {
                if (it.isSuccessful) {
                    withContext(Dispatchers.IO) { offlineStore.remove(item.id) }
                    sent++
                    true
                } else {
                    blockedOn = item.id
                    false
                }
            }
            if (!accepted) break
        }
        return JSONObject()
            .put("sent", sent)
            .put("remaining", withContext(Dispatchers.IO) { offlineStore.pending().size })
            .put("blocked_on", blockedOn)
    }

    /** Re-query enrollment using the same account token, device ID and public key. Safe for pending devices. */
    suspend fun refreshApprovalStatus(label: String, capabilities: List<String> = emptyList()): NeoDeviceApprovalState {
        val response = enrol(label, capabilities)
        response.use {
            if (!it.isSuccessful) throw IllegalStateException("Approval status refresh failed: HTTP ${it.code}")
            val payload = JSONObject(it.body?.string() ?: "{}")
            val state = parseNeoDeviceApprovalState(payload.optString("approval_status", payload.optString("status")))
            updateApprovalState(state)
            return state
        }
    }

    suspend fun heartbeat(): okhttp3.Response =
        signedRequest("POST", "/devices/heartbeat", "{}".toByteArray(), "application/json")

    suspend fun claimTask(leaseSeconds: Int = 90): okhttp3.Response =
        signedRequest("POST", "/tasks/claim", JSONObject().put("lease_seconds", leaseSeconds).toString().toByteArray(), "application/json")

    suspend fun transcribe(audio: ByteArray, mimeType: String = "audio/webm"): okhttp3.Response =
        signedRequest("POST", "/voice/transcribe", audio, mimeType)

    suspend fun synthesize(jsonBody: String): okhttp3.Response =
        signedRequest("POST", "/voice/synthesize", jsonBody.toByteArray(), "application/json")

    /**
     * Send a non-streaming text conversation to the authenticated NEO Worker.
     * The Worker applies provider routing and fail-closed spend/token controls.
     * Chat content is sent to the configured model provider; this method does
     * not persist conversation history or claim end-to-end encrypted chat.
     */
    suspend fun chatCompletions(
        messages: org.json.JSONArray,
        model: String? = null,
        maxTokens: Int = 512
    ): JSONObject {
        val body = buildNeoChatCompletionBody(messages, model, maxTokens)
        val response = signedRequest(
            "POST",
            "/chat/completions",
            body.toByteArray(Charsets.UTF_8),
            "application/json"
        )
        response.use {
            val responseBody = it.body?.string().orEmpty()
            if (!it.isSuccessful) {
                val detail = try {
                    JSONObject(responseBody).optJSONObject("error")?.optString("message")
                } catch (_: Exception) { null }
                throw IllegalStateException(
                    detail?.takeIf { message -> message.isNotBlank() }
                        ?: "NEO chat request failed: HTTP ${it.code}"
                )
            }
            return JSONObject(responseBody)
        }
    }

}
