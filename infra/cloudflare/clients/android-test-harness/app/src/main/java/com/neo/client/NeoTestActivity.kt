package com.neo.client

import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle
import android.view.Gravity
import android.text.InputType
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.credentials.CredentialManager
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import com.neo.client.testharness.BuildConfig
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.UUID

/** Diagnostic shell; real Credential Manager identity, staging enrolment, and local tests only. */
class NeoTestActivity : Activity() {
    private val accountScope = "neo-physical-device-test"
    private val identity by lazy { NeoDeviceIdentity("neo-manual-test-p256") }
    private val storeLazy = lazy { NeoOfflineStore(this, accountScope) }
    private val store by storeLazy
    private lateinit var output: TextView
    private val activityScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val googleIdTokenStore = NeoGoogleIdTokenStore()
    private val recoveryFlow = NeoAndroidRecoveryFlow()
    private var localRecoveryPreview: NeoAndroidRecoveryFlow.RecoveryPreview? = null
    private val credentialManager by lazy { CredentialManager.create(this) }
    private var session: NeoSessionController? = null
    private var connectedClient: NeoAndroidClient? = null
    private var lifecycleController: NeoDeviceLifecycleController? = null
    private var appCoordinator: NeoAppCoordinator? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "NEO Device Test"
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(24, 24, 24, 24) }
        content.addView(TextView(this).apply {
            text = "NEO Android device checks"; textSize = 24f
        })
        content.addView(TextView(this).apply {
            text = "Local diagnostics use synthetic ciphertext. Recovery and pairing exercises below are offline-only. Google sign-in tests disposable staging; no cloud memory writes are enabled."
            textSize = 14f; setPadding(0, 12, 0, 20)
        })
        output = TextView(this).apply { text = "Ready. Run the checks below."; textSize = 14f; setTextIsSelectable(true); setPadding(0, 16, 0, 16) }
        content.addView(actionButton("1. Create / verify Keystore identity") { checkIdentity() })
        content.addView(actionButton("2. Queue synthetic encrypted test record") { queueTestRecord() })
        content.addView(actionButton("3. Recover pending records from SQLite") { recoverOutbox() })
        content.addView(actionButton("4. Clear test records") { clearOutbox() })
        content.addView(actionButton("5. Sign in with Google and enrol this device") { signInAndConnect() })
        content.addView(actionButton("6. Refresh approval status") { refreshApproval() })
        content.addView(actionButton("7. Sign out and clear in-memory session") { signOut() })
        content.addView(actionButton("8. Prepare local recovery key (offline)") { prepareLocalRecovery() })
        content.addView(actionButton("9. Verify saved recovery key (offline)") { verifyLocalRecovery() })
        content.addView(actionButton("10. Validate browser pairing payload (offline)") { validatePairingPayload() })
        content.addView(actionButton("11. Show pending pairing payload") { showPendingPairingPayload() })
        content.addView(output)
        setContentView(ScrollView(this).apply { addView(content) })
    }

    private fun actionButton(label: String, action: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; gravity = Gravity.CENTER
        setOnClickListener { try { action() } catch (error: Exception) { output.text = "FAILED: ${error.javaClass.simpleName}: ${error.message}" } }
    }

    private fun signInAndConnect() {
        if (BuildConfig.GOOGLE_WEB_CLIENT_ID.isBlank() || BuildConfig.NEO_API_BASE_URL.isBlank()) {
            output.text = "CONFIGURATION REQUIRED\nBuild with -PgoogleWebClientId=<Google Web OAuth client ID> and -PneoApiBaseUrl=<HTTPS NEO staging origin>."
            return
        }
        output.text = "Opening Google Credential Manager…"
        activityScope.launch {
            try {
                val challengeRequest = Request.Builder().url(BuildConfig.NEO_API_BASE_URL.trimEnd('/') + "/v1/auth/challenge").get().build()
                val nonce = withContext(Dispatchers.IO) {
                    OkHttpClient().newCall(challengeRequest).execute().use { response ->
                        if (!response.isSuccessful) throw IllegalStateException("NEO sign-in challenge failed: HTTP ${response.code}")
                        val value = JSONObject(response.body?.string() ?: "{}").optString("nonce", "")
                        require(value.length >= 32) { "NEO returned an invalid sign-in challenge" }; value
                    }
                }
                val option = GetGoogleIdOption.Builder().setFilterByAuthorizedAccounts(false)
                    .setServerClientId(BuildConfig.GOOGLE_WEB_CLIENT_ID).setNonce(nonce).setAutoSelectEnabled(false).build()
                val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
                val result = credentialManager.getCredential(this@NeoTestActivity, request)
                val credential = result.credential
                if (credential !is CustomCredential || credential.type != GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL)
                    throw IllegalStateException("Google Credential Manager returned an unsupported credential type")
                val token = GoogleIdTokenCredential.createFrom(credential.data).idToken
                googleIdTokenStore.replace(token)
                // This controller centralizes token availability and fail-closed state.
                // Credential Manager acquisition is UI-driven; this source returns the token for the current
                // sign-in session and does not claim to silently refresh an expired token.
                val sessionController = NeoSessionController(NeoFreshIdentityTokenSource {
                    googleIdTokenStore.requireUsableToken()
                })
                sessionController.activate()
                session = sessionController
                val tokenProvider = sessionController.tokenProvider()
                val account = NeoAndroidClient.resolveAccountScope(BuildConfig.NEO_API_BASE_URL, tokenProvider)
                val client = NeoAndroidClient(this@NeoTestActivity, BuildConfig.NEO_API_BASE_URL, tokenProvider, account)
                connectedClient = client
                val controller = NeoDeviceLifecycleController(AndroidNeoDeviceRepository(client))
                lifecycleController = controller
                val coordinator = NeoAppCoordinator(sessionController, controller)
                appCoordinator = coordinator
                val lifecycleState = coordinator.enroll("NEO Android Alpha", listOf("chat", "memory.sync"))
                if (coordinator.state.value.canUseProtectedFeatures && !coordinator.heartbeatIfApproved()) throw IllegalStateException("Approved-device heartbeat failed")
                output.text = "Enrollment result.\nSession: ${sessionController.state}\nLifecycle: ${lifecycleState.name}\n${controller.lastError ?: approvalMessage(client.currentApprovalState())}\nAccount scope: ${account.take(24)}…\nDevice ID: ${client.deviceId}\nP-256 private key remains in Android Keystore.\nNo AI provider was called."
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                session?.signOut(); session = null; googleIdTokenStore.clear(); appCoordinator = null
                connectedClient?.updateApprovalState(NeoDeviceApprovalState.UNKNOWN)
                connectedClient = null; lifecycleController = null
                output.text = "Google sign-in / NEO staging connection failed.\n${error.javaClass.simpleName}: ${error.message}"
            }
        }
    }

    private fun refreshApproval() {
        val controller = lifecycleController; val client = connectedClient; val coordinator = appCoordinator
        if (controller == null || client == null || coordinator == null || session?.state == NeoSessionState.SIGNED_OUT) {
            output.text = "Sign in and enrol this device first."; return
        }
        output.text = "Refreshing approval status…"
        activityScope.launch {
            val lifecycleState = coordinator.refresh("NEO Android Alpha", listOf("chat", "memory.sync"))
            if (coordinator.state.value.canUseProtectedFeatures && !coordinator.heartbeatIfApproved()) {
                output.text = "Approved-device heartbeat failed; authorization was invalidated."; return@launch
            }
            output.text = "Approval status refreshed.\nSession: ${session?.state}\nLifecycle: ${lifecycleState.name}\n${controller.lastError ?: approvalMessage(client.currentApprovalState())}\nDevice ID: ${client.deviceId}\nNo AI provider was called."
        }
    }

    private fun signOut() {
        appCoordinator?.signOut() ?: session?.signOut()
        connectedClient?.updateApprovalState(NeoDeviceApprovalState.UNKNOWN)
        session = null
        googleIdTokenStore.clear()
        connectedClient = null
        lifecycleController = null
        appCoordinator = null
        output.text = "Signed out locally. In-memory identity token cleared; protected operations require a new sign-in and enrolment."
        activityScope.launch {
            try { credentialManager.clearCredentialState(ClearCredentialStateRequest()) }
            catch (_: Exception) { /* Local sign-out remains complete; next sign-in is explicit. */ }
        }
    }


    /**
     * Local-only recovery rehearsal. It deliberately does not call the Worker,
     * persist the recovery key, initialize AMK remotely, or write cloud memory.
     */
    private fun prepareLocalRecovery() {
        val preview = recoveryFlow.prepare("google:neo-android-local-recovery-test", 1)
        localRecoveryPreview = preview
        val keyView = TextView(this).apply {
            text = preview.recoveryKeyForDisplay()
            textSize = 16f
            setTextIsSelectable(true)
            setPadding(24, 24, 24, 24)
        }
        AlertDialog.Builder(this)
            .setTitle("Save your recovery key")
            .setMessage("Synthetic offline test only. Write this key down and keep it private. It is not uploaded or stored by this app.")
            .setView(keyView)
            .setPositiveButton("I saved it") { _, _ ->
                confirmSavedRecoveryKey(preview)
            }
            .setNegativeButton("Cancel") { _, _ ->
                localRecoveryPreview = null
                output.text = "Local recovery rehearsal cancelled. No key was stored or uploaded."
            }
            .show()
    }

    private fun confirmSavedRecoveryKey(preview: NeoAndroidRecoveryFlow.RecoveryPreview) {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            setSingleLine(true)
            hint = "Re-enter the recovery key you saved"
        }
        AlertDialog.Builder(this)
            .setTitle("Confirm saved recovery key")
            .setMessage("Re-enter the key from your saved copy. NEO will compare it locally; the key is never uploaded.")
            .setView(input)
            .setPositiveButton("Confirm saved key") { _, _ ->
                try {
                    recoveryFlow.verifySavedKey(preview, input.text.toString().trim())
                    output.text = "PASS — the key you re-entered decrypts the local test envelope. No network request or cloud write occurred."
                } catch (_: Exception) {
                    output.text = "FAIL — the re-entered key did not authenticate this local test envelope."
                } finally {
                    input.text?.clear()
                }
            }
            .setNegativeButton("Cancel") { _, _ ->
                input.text?.clear()
                output.text = "Recovery-key confirmation cancelled. No cloud write occurred."
            }
            .show()
    }

    private fun verifyLocalRecovery() {
        val preview = localRecoveryPreview
        if (preview == null) {
            output.text = "Prepare a local recovery key first. This exercise uses synthetic data only."
            return
        }
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            setSingleLine(true)
            hint = "Paste the saved recovery key"
        }
        AlertDialog.Builder(this)
            .setTitle("Verify recovery key")
            .setMessage("The key is checked locally against the synthetic encrypted envelope. It is never sent to NEO.")
            .setView(input)
            .setPositiveButton("Verify") { _, _ ->
                try {
                    recoveryFlow.verifySavedKey(preview, input.text.toString().trim())
                    output.text = "PASS — recovery key decrypted the matching local test envelope. No network request or cloud write occurred."
                } catch (_: Exception) {
                    output.text = "FAIL — recovery key did not authenticate this local test envelope."
                } finally {
                    input.text?.clear()
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun showPendingPairingPayload() {
        val payload = connectedClient?.pendingPairingPayload()
        if (payload == null) {
            output.text = "No pending one-use pairing payload is available. Enrol or refresh a pending device first."
            return
        }
        val payloadView = TextView(this).apply {
            text = payload.toString()
            textSize = 14f
            setTextIsSelectable(true)
            setPadding(24, 24, 24, 24)
        }
        AlertDialog.Builder(this)
            .setTitle("One-use device pairing payload")
            .setMessage("Transfer this payload only to the trusted device you intend to approve. The challenge expires after five minutes and can be consumed once. Do not send it in chat or save it in logs.")
            .setView(payloadView)
            .setPositiveButton("Close", null)
            .show()
    }

    private fun validatePairingPayload() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            minLines = 3
            hint = "Paste the browser pairing payload JSON"
        }
        AlertDialog.Builder(this)
            .setTitle("Validate browser pairing payload")
            .setMessage("Offline format check only. This does not approve a device or contact the Worker. The server still enforces expiry and one-use challenge consumption.")
            .setView(input)
            .setPositiveButton("Validate") { _, _ ->
                try {
                    val payload = recoveryFlow.parsePairingPayload(input.text.toString())
                    output.text = "PASS — pairing payload format is valid.\\nPending device: ${payload.deviceId}\\nChallenge ID: ${payload.challengeId}\\nChallenge secret: not displayed or logged.\\nNo device approval request was sent."
                } catch (_: Exception) {
                    output.text = "FAIL — malformed pairing payload. Nothing was sent to the Worker."
                } finally {
                    input.text?.clear()
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun checkIdentity() {
        identity.ensureKey(); val jwk = identity.publicJwk()
        val fingerprintInput = "P-256\n${jwk.getValue("x")}\n${jwk.getValue("y")}"
        val fingerprint = java.security.MessageDigest.getInstance("SHA-256").digest(fingerprintInput.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
        val signature = identity.sign("GET", "neo.local.test", "/v1/memory", 1L, UUID.randomUUID().toString().replace("-", ""), "0".repeat(64))
        check(signature.length == 86) { "Unexpected P-256 signature encoding" }
        output.text = buildString {
            appendLine("PASS — Android Keystore identity created and signed a test request.")
            appendLine("Curve: ${jwk["crv"]}"); appendLine("Public key coordinates: valid 32-byte Base64URL values")
            appendLine("Public-key SHA-256 fingerprint: $fingerprint"); appendLine("Signature length: ${signature.length}")
            appendLine("The private key remains inside Android Keystore."); appendLine("Compare after restart to check persistence.")
        }
    }

    private fun queueTestRecord() {
        val idempotencyKey = UUID.randomUUID().toString().replace("-", "")
        val body = JSONObject().put("memory_id", "physical-device-test").put("payload_ciphertext", "SYNTHETIC_TEST_CIPHERTEXT_DO_NOT_USE_AS_REAL_DATA")
            .put("payload_nonce", "SYNTHETIC_TEST_NONCE").put("key_version", 1).toString()
        val id = store.enqueue("memory.create", "/memory", idempotencyKey, body)
        output.text = "PASS — synthetic ciphertext record queued locally.\nOutbox ID: $id\nIdempotency key: $idempotencyKey\nNo network request was made."
    }

    private fun recoverOutbox() {
        val items = store.pending()
        output.text = buildString {
            appendLine("SQLite recovery result: ${items.size} pending record(s).")
            items.forEachIndexed { index, item -> appendLine(); appendLine("${index + 1}. ${item.kind}"); appendLine("ID: ${item.id}")
                appendLine("Idempotency key: ${item.idempotencyKey}"); appendLine("Ciphertext field present: ${item.body.contains("payload_ciphertext")}")
                appendLine("Synthetic test data only; not synced.") }
            if (items.isEmpty()) appendLine("No records found. Queue a test record first.")
        }
    }

    private fun clearOutbox() { val items = store.pending(); items.forEach { store.remove(it.id) }; output.text = "Cleared ${items.size} local test record(s)." }

    override fun onDestroy() {
        activityScope.cancel()
        if (storeLazy.isInitialized()) try { store.close() } catch (_: Exception) { }
        super.onDestroy()
    }
}
