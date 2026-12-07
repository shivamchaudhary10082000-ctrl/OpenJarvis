import { NeoDeviceClient } from "../neo-client";
import { decryptMemoryPayload, encryptMemoryPayload, type MemoryCategory, type ProviderMemoryConsent } from "../neo-memory-crypto";
import "./style.css";

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
const $ = <T extends HTMLElement>(id: string) => {
  const node = document.getElementById(id);
  if (!node) throw new Error("Missing UI element: " + id);
  return node as T;
};
const googleButton = $("google-signin");
const googleTopButton = $("google-signin-top");
const connectionState = $("connection-state");
const welcome = $("welcome");
const chatPanel = $("chat-panel");
const errorPanel = $("error-panel");
const deviceLabel = $("device-label");
const form = $("chat-form") as HTMLFormElement;
const input = $("message-input") as HTMLTextAreaElement;
const sendButton = $("send-button") as HTMLButtonElement;
const messagesNode = $("messages");
const clearButton = $("clear-button") as HTMLButtonElement;
const logoutButton = $("logout-button") as HTMLButtonElement;
const memoryRefreshButton = $("memory-refresh") as HTMLButtonElement;
const memoryStatus = $("memory-status");
const memoryRecordsNode = $("memory-records");
const memoryCreateForm = $("memory-create-form") as HTMLFormElement;
const memoryCreateCategory = $("memory-create-category") as HTMLSelectElement;
const memoryCreateContent = $("memory-create-content") as HTMLTextAreaElement;
const memoryCreateStatus = $("memory-create-status");
const memoryCreateButton = $("memory-create-button") as HTMLButtonElement;
const memoryKeyRefreshButton = $("memory-key-refresh") as HTMLButtonElement;
const memoryKeyStatus = $("memory-key-status");
const memoryKeyInitializeButton = $("memory-key-initialize") as HTMLButtonElement;
const memoryKeySavePanel = $("memory-key-save-panel");
const memoryKeyRecoveryDisplay = $("memory-key-recovery-display") as HTMLTextAreaElement;
const memoryKeyCopyButton = $("memory-key-copy") as HTMLButtonElement;
const memoryKeyConfirmButton = $("memory-key-confirm") as HTMLButtonElement;
const memoryKeyCancelButton = $("memory-key-cancel") as HTMLButtonElement;
const memoryKeyRestorePanel = $("memory-key-restore-panel");
const memoryKeyRecoveryInput = $("memory-key-recovery-input") as HTMLInputElement;
const memoryKeyRestoreButton = $("memory-key-restore") as HTMLButtonElement;
const memoryKeyEnvelopeRestoreButton = $("memory-key-envelope-restore") as HTMLButtonElement;
const deviceRefreshButton = $("device-refresh") as HTMLButtonElement;
const deviceStatus = $("device-status");
const deviceRecordsNode = $("device-records");
const modelRefreshButton = $("model-refresh") as HTMLButtonElement;
const modelStatusNode = $("model-status");
const modelResponseStatusNode = $("model-response-status");
const memoryRecallEnabled = $("memory-recall-enabled") as HTMLInputElement;
const memoryRecallPolicyReviewed = $("memory-recall-policy-reviewed") as HTMLInputElement;
const memoryRecallProviderAllows = $("memory-recall-provider-allows") as HTMLInputElement;
const memoryRecallUserOptIn = $("memory-recall-user-opt-in") as HTMLInputElement;
const memoryRecallProviderNode = $("memory-recall-provider");
const memoryRecallGateStatus = $("memory-recall-gate-status");
let client: NeoDeviceClient | null = null;
let history: ChatMessage[] = [];
let busy = false;
let historyReady = false;
let pendingMemoryKeyBootstrap: Awaited<ReturnType<NeoDeviceClient["prepareMemoryKeyBootstrap"]>> | null = null;
let memoryKeyBootstrapBusy = false;
let googleIdToken: string | null = null;
let configuredPrimaryProvider: string | null = null;
let memoryRecallServerEnabled = false;
function resetMemoryRecallConsent() {
  memoryRecallEnabled.checked = false;
  memoryRecallPolicyReviewed.checked = false;
  memoryRecallProviderAllows.checked = false;
  memoryRecallUserOptIn.checked = false;
  syncMemoryRecallControls();
}
function syncMemoryRecallControls() {
  const enabled = memoryRecallEnabled.checked && Boolean(configuredPrimaryProvider) && memoryRecallServerEnabled;
  memoryRecallPolicyReviewed.disabled = !enabled;
  memoryRecallProviderAllows.disabled = !enabled;
  memoryRecallUserOptIn.disabled = !enabled;
}
type GoogleCredentialResponse = { credential?: string };
type GoogleIdentityApi = { initialize(options: { client_id: string; nonce: string; callback(response: GoogleCredentialResponse): void }): void; renderButton(parent: HTMLElement, options: { theme: string; size: string; shape: string; text: string }): void };
declare global { interface Window { google?: { accounts?: { id?: GoogleIdentityApi } } } }

function showError(message: string) {
  errorPanel.textContent = message;
  errorPanel.hidden = false;
}
function clearError() { errorPanel.hidden = true; errorPanel.textContent = ""; }
function setConnected(label: string) {
  const activeClient = client;
  if (!activeClient) return;
  connectionState.textContent = "Connected";
  connectionState.className = "state state-connected";
  deviceLabel.textContent = label;
  welcome.hidden = true;
  chatPanel.hidden = false;
  void refreshMemoryManagement();
  void refreshMemoryKeyManagement();
  void refreshDeviceManagement();
  void refreshModelDiagnostics();
  void activeClient.flushOutbox().then(result => {
    if (result.sent > 0) void refreshMemoryManagement();
  }).catch(() => {
    // Outbox remains encrypted locally; a later online event retries it.
  });
  historyReady = false;
  input.disabled = true;
  sendButton.disabled = true;
  clearButton.disabled = true;
  void restoreLocalChatHistory();
}
function addMessage(role: "user" | "assistant", content: string) {
  const empty = messagesNode.querySelector(".empty-state");
  empty?.remove();
  const wrapper = document.createElement("article");
  wrapper.className = "message message-" + role;
  const meta = document.createElement("div");
  meta.className = "message-meta";
  meta.textContent = role === "user" ? "YOU" : "NEO";
  const body = document.createElement("div");
  body.textContent = content;
  wrapper.append(meta, body);
  messagesNode.append(wrapper);
  messagesNode.scrollTop = messagesNode.scrollHeight;
}

async function restoreLocalChatHistory() {
  if (!client) return;
  try {
    const saved = await client.loadLocalChatHistory();
    history = saved;
    if (saved.length) {
      messagesNode.replaceChildren();
      for (const message of saved) if (message.role !== "system") addMessage(message.role, message.content);
    }
    historyReady = true;
    input.disabled = false;
    sendButton.disabled = false;
    clearButton.disabled = false;
  } catch {
    clearButton.disabled = false;
    showError("This browser could not decrypt its saved conversation. The encrypted local copy was left untouched; sending is paused to prevent overwriting it.");
  }
}

async function refreshMemoryManagement() {
  if (!client) return;
  memoryRefreshButton.setAttribute("disabled", "true");
  memoryStatus.textContent = "Loading encrypted memory records…";
  memoryRecordsNode.replaceChildren();
  try {
    const allRecords = await client.listMemoryForManagement();
    const latestById = new Map<string, Record<string, unknown>>();
    for (const record of allRecords) {
      if (typeof record.memory_id !== "string" || typeof record.revision !== "number") continue;
      const previous = latestById.get(record.memory_id);
      if (!previous || Number(previous.revision) < record.revision) latestById.set(record.memory_id, record);
    }
    const records = [...latestById.values()].sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0));
    if (!records.length) {
      memoryStatus.textContent = "No cloud memory records found.";
      return;
    }
    memoryStatus.textContent = records.length + " latest encrypted memory records loaded. Decryption happens locally in this browser.";
    const keyCache = new Map<number, Uint8Array | null>();
    try {
    for (const record of records) {
      const memoryId = typeof record.memory_id === "string" ? record.memory_id : "";
      const revision = typeof record.revision === "number" ? record.revision : 0;
      const state = typeof record.trust_state === "string" ? record.trust_state : "unknown";
      if (!memoryId || revision < 1) continue;
      const row = document.createElement("article");
      row.className = "memory-record";
      const details = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = memoryId.slice(0, 12) + (memoryId.length > 12 ? "…" : "");
      const meta = document.createElement("span");
      meta.textContent = "Revision " + revision + " · " + state;
      const preview = document.createElement("p");
      preview.className = "memory-content";
      if (state === "deleted") {
        preview.textContent = "Deleted memory";
      } else {
        const keyVersion = Number(record.key_version);
        const nonce = record.payload_nonce;
        const ciphertext = record.payload_ciphertext;
        if (!Number.isSafeInteger(keyVersion) || keyVersion < 1 || typeof nonce !== "string" || typeof ciphertext !== "string") {
          preview.textContent = "Encrypted content has an invalid record format.";
        } else {
          if (!keyCache.has(keyVersion)) keyCache.set(keyVersion, await client!.loadAccountMemoryKey(keyVersion));
          const memoryKey = keyCache.get(keyVersion);
          if (!memoryKey) {
            preview.textContent = "Encrypted content unavailable here. Restore this device's account memory key to view it.";
          } else {
            try {
              const payload = await decryptMemoryPayload({
                protocol: "neo-memory-payload/v1",
                account_id: client!.accountScope,
                memory_id: memoryId,
                key_version: keyVersion,
                nonce,
                ciphertext,
              }, memoryKey, client!.accountScope, memoryId, keyVersion);
              preview.textContent = "[" + payload.category + "] " + payload.content;
            } catch {
              preview.textContent = "This memory could not be decrypted with the locally available key.";
            }
          }
        }
      }
      details.append(title, meta, preview);
      const actions = document.createElement("div");
      actions.className = "memory-actions";
      const actionButton = (label: string, action: () => Promise<void>, danger = false) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = danger ? "button button-danger" : "button button-outline";
        button.textContent = label;
        button.addEventListener("click", async () => {
          button.disabled = true;
          try { await action(); await refreshMemoryManagement(); }
          catch (error) { memoryStatus.textContent = error instanceof Error ? error.message : "Memory action failed"; button.disabled = false; }
        });
        actions.append(button);
      };
      if (state === "pending") {
        actionButton("Approve", async () => { await client!.approveMemory(memoryId, revision); });
        actionButton("Reject", async () => { await client!.rejectMemory(memoryId, revision); }, true);
      } else if (state === "approved") {
        actionButton("Delete", async () => {
          if (!window.confirm("Delete this memory across NEO devices?")) return;
          await client!.deleteMemory(memoryId, revision);
        }, true);
      }
      row.append(details, actions);
      memoryRecordsNode.append(row);
    }
    } finally {
      for (const key of keyCache.values()) key?.fill(0);
    }
  } catch (error) {
    memoryStatus.textContent = error instanceof Error ? error.message : "Could not load cloud memory";
  } finally {
    memoryRefreshButton.removeAttribute("disabled");
  }
}
memoryRefreshButton.addEventListener("click", () => void refreshMemoryManagement());

memoryCreateForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!client || memoryCreateButton.disabled) return;
  const content = memoryCreateContent.value.trim();
  const category = memoryCreateCategory.value as MemoryCategory;
  const categories: MemoryCategory[] = ["identity", "preferences", "goals", "knowledge", "episodic", "project"];
  if (!content || content.length > 6000 || !categories.includes(category)) {
    memoryCreateStatus.textContent = "Enter a valid memory (up to 6,000 characters) and choose a category.";
    return;
  }
  memoryCreateButton.disabled = true;
  memoryCreateStatus.textContent = "Encrypting this memory on your device…";
  let key: Uint8Array | null = null;
  try {
    const state = await client.getMemoryKeyState();
    if (!state.initialized || !state.active_key_version) {
      throw new Error("Initialize encrypted memory and save your recovery key before creating cloud memories.");
    }
    key = await client.loadAccountMemoryKey(state.active_key_version);
    if (!key) throw new Error("This device does not have the account memory key. Restore it before creating memories.");
    const memoryId = crypto.randomUUID().replaceAll("-", "");
    const encrypted = await encryptMemoryPayload({
      category,
      content,
      source: "user",
      confidence: 1,
      created_at: Math.floor(Date.now() / 1000),
    }, key, client.accountScope, memoryId, state.active_key_version);
    const saved = await client.createMemory({
      memory_id: memoryId,
      payload_ciphertext: encrypted.ciphertext,
      payload_nonce: encrypted.nonce,
      key_version: state.active_key_version,
      source_kind: "user",
    });
    memoryCreateContent.value = "";
    if (saved.status === "queued_offline") {
      memoryCreateStatus.textContent = "Encrypted on this device and queued offline. It will be uploaded when this browser reconnects; approval is still required afterward.";
    } else {
      memoryCreateStatus.textContent =
        "Encrypted on this device and saved as " + (saved.trust_state || "pending") +
        ". Review and approve it below before it can be used as trusted memory.";
      await refreshMemoryManagement();
    }
  } catch (error) {
    memoryCreateStatus.textContent = error instanceof Error ? error.message : "Could not save encrypted memory.";
  } finally {
    key?.fill(0);
    memoryCreateButton.disabled = false;
  }
});

async function refreshMemoryKeyManagement() {
  if (!client) return;
  memoryKeyRefreshButton.disabled = true;
  if (pendingMemoryKeyBootstrap) {
    memoryKeySavePanel.hidden = false;
    memoryKeyInitializeButton.hidden = true;
    memoryKeyStatus.textContent = "A recovery key has been generated. Save it and finish setup, or cancel after NEO verifies the server state.";
    memoryKeyRefreshButton.disabled = false;
    return;
  }
  memoryKeyStatus.textContent = "Checking encrypted account memory key…";
  try {
    const state = await client.getMemoryKeyState();
    if (!state.initialized || !state.active_key_version) {
      memoryKeyStatus.textContent = "Account memory key is not initialized. Setup is optional; cloud memory stays encrypted and cannot be recalled without it.";
      memoryKeyInitializeButton.hidden = false;
      memoryKeyRestorePanel.hidden = true;
      memoryKeySavePanel.hidden = true;
      return;
    }
    memoryKeyInitializeButton.hidden = true;
    const local = await client.loadAccountMemoryKey(state.active_key_version);
    if (local) {
      local.fill(0);
      memoryKeyStatus.textContent = "Account memory key v" + state.active_key_version + " is initialized and available on this device.";
      memoryKeyRestorePanel.hidden = true;
    } else {
      memoryKeyStatus.textContent = "Account memory key v" + state.active_key_version + " exists, but this device has no local key. Restore with your recovery key.";
      memoryKeyRestorePanel.hidden = false;
    }
    memoryKeySavePanel.hidden = true;
  } catch (error) {
    memoryKeyStatus.textContent = error instanceof Error ? error.message : "Could not check the account memory key";
  } finally {
    memoryKeyRefreshButton.disabled = false;
  }
}
memoryKeyRefreshButton.addEventListener("click", () => void refreshMemoryKeyManagement());
memoryKeyInitializeButton.addEventListener("click", async () => {
  if (!client || pendingMemoryKeyBootstrap) return;
  memoryKeyInitializeButton.disabled = true;
  try {
    pendingMemoryKeyBootstrap = await client.prepareMemoryKeyBootstrap();
    memoryKeyRecoveryDisplay.value = pendingMemoryKeyBootstrap.recovery_key;
    memoryKeySavePanel.hidden = false;
    memoryKeyRestorePanel.hidden = true;
    memoryKeyStatus.textContent = "Save the recovery key offline, then confirm. NEO will not store the plaintext recovery key.";
  } catch (error) {
    memoryKeyStatus.textContent = error instanceof Error ? error.message : "Could not prepare encrypted memory";
  } finally {
    memoryKeyInitializeButton.disabled = false;
  }
});
memoryKeyCopyButton.addEventListener("click", async () => {
  const value = memoryKeyRecoveryDisplay.value;
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    memoryKeyStatus.textContent = "Recovery key copied. Save it in a secure place outside NEO.";
  } catch {
    memoryKeyRecoveryDisplay.focus();
    memoryKeyRecoveryDisplay.select();
    memoryKeyStatus.textContent = "Clipboard access was blocked. Select and copy the recovery key manually.";
  }
});
memoryKeyConfirmButton.addEventListener("click", async () => {
  if (!client || !pendingMemoryKeyBootstrap) return;
  memoryKeyConfirmButton.disabled = true;
  memoryKeyBootstrapBusy = true;
  try {
    await client.completeMemoryKeyBootstrap(pendingMemoryKeyBootstrap);
    pendingMemoryKeyBootstrap = null;
    memoryKeyRecoveryDisplay.value = "";
    memoryKeySavePanel.hidden = true;
    memoryKeyStatus.textContent = "Encrypted account memory initialized. NEO does not retain the plaintext recovery key; keep your offline copy safe.";
    await refreshMemoryKeyManagement();
  } catch (error) {
    memoryKeyStatus.textContent = (error instanceof Error ? error.message : "Memory key setup failed") + ". You can retry without generating a different key.";
  } finally {
    memoryKeyBootstrapBusy = false;
    memoryKeyConfirmButton.disabled = false;
  }
});
memoryKeyCancelButton.addEventListener("click", async () => {
  if (!client || !pendingMemoryKeyBootstrap) return;
  memoryKeyCancelButton.disabled = true;
  try {
    const state = await client.getMemoryKeyState();
    if (state.initialized) {
      await client.restoreMemoryKeyFromDeviceEnvelope();
      memoryKeyStatus.textContent = "The server had already committed the key. It has been recovered locally; keep the recovery key you saved.";
    } else {
      memoryKeyStatus.textContent = "Setup cancelled. The server confirms no account memory key was submitted.";
    }
    pendingMemoryKeyBootstrap.memory_key_material.fill(0);
    pendingMemoryKeyBootstrap = null;
    memoryKeyRecoveryDisplay.value = "";
    memoryKeySavePanel.hidden = true;
    await refreshMemoryKeyManagement();
  } catch (error) {
    memoryKeyStatus.textContent = (error instanceof Error ? error.message : "Could not verify cancellation") + ". Keep the recovery key visible and retry or finish setup.";
  } finally {
    memoryKeyCancelButton.disabled = false;
  }
});
memoryKeyEnvelopeRestoreButton.addEventListener("click", async () => {
  if (!client) return;
  memoryKeyEnvelopeRestoreButton.disabled = true;
  try {
    await client.restoreMemoryKeyFromDeviceEnvelope();
    memoryKeyStatus.textContent = "Account memory key received from the trusted-device envelope and stored encrypted on this device.";
    await refreshMemoryKeyManagement();
  } catch (error) {
    memoryKeyStatus.textContent = error instanceof Error ? error.message : "Trusted-device envelope restore failed";
  } finally {
    memoryKeyEnvelopeRestoreButton.disabled = false;
  }
});
memoryKeyRestoreButton.addEventListener("click", async () => {
  if (!client) return;
  const recoveryKey = memoryKeyRecoveryInput.value.trim();
  if (!recoveryKey) {
    memoryKeyStatus.textContent = "Enter your recovery key to restore this device.";
    return;
  }
  memoryKeyRestoreButton.disabled = true;
  try {
    await client.recoverMemoryKeyFromUserSecret(recoveryKey);
    memoryKeyRecoveryInput.value = "";
    memoryKeyStatus.textContent = "Account memory key restored to this device's encrypted local key store.";
    await refreshMemoryKeyManagement();
  } catch (error) {
    memoryKeyStatus.textContent = error instanceof Error ? error.message : "Recovery failed. The key was not changed.";
  } finally {
    memoryKeyRestoreButton.disabled = false;
  }
});
window.addEventListener("pagehide", () => {
  if (!pendingMemoryKeyBootstrap || memoryKeyBootstrapBusy) return;
  pendingMemoryKeyBootstrap.memory_key_material.fill(0);
  pendingMemoryKeyBootstrap = null;
  memoryKeyRecoveryDisplay.value = "";
  memoryKeySavePanel.hidden = true;
});
window.addEventListener("pageshow", () => {
  if (client) void refreshMemoryKeyManagement();
});


async function refreshDeviceManagement() {
  if (!client) return;
  deviceRefreshButton.disabled = true;
  deviceStatus.textContent = "Loading authorised devices…";
  deviceRecordsNode.replaceChildren();
  try {
    const payload = await client.listDevices();
    const devices = payload.devices || [];
    if (!devices.length) {
      deviceStatus.textContent = "No enrolled devices found.";
      return;
    }
    deviceStatus.textContent = devices.length + " device(s). New devices stay pending until an authorised device approves them; revocation takes effect immediately.";
    for (const device of devices) {
      const row = document.createElement("article");
      row.className = "memory-record";
      const details = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = device.label || device.device_id.slice(0, 12);
      const meta = document.createElement("span");
      const isCurrent = device.device_id === client.deviceId;
      meta.textContent = device.platform + " · " + device.presence + " · " + device.status + (isCurrent ? " · this browser" : "");
      details.append(title, meta);
      const actions = document.createElement("div");
      actions.className = "memory-actions";
      if (device.status === "pending") {
        const approve = document.createElement("button");
        approve.type = "button";
        approve.className = "button button-outline";
        approve.textContent = "Approve";
        approve.addEventListener("click", async () => {
          approve.disabled = true;
          try { await client!.approveDevice(device.device_id); await refreshDeviceManagement(); }
          catch (error) { deviceStatus.textContent = error instanceof Error ? error.message : "Device approval failed"; approve.disabled = false; }
        });
        const reject = document.createElement("button");
        reject.type = "button";
        reject.className = "button button-danger";
        reject.textContent = "Reject";
        reject.addEventListener("click", async () => {
          if (!window.confirm("Reject this device enrollment? It will remain unable to access NEO.")) return;
          reject.disabled = true;
          try { await client!.rejectDevice(device.device_id); await refreshDeviceManagement(); }
          catch (error) { deviceStatus.textContent = error instanceof Error ? error.message : "Device rejection failed"; reject.disabled = false; }
        });
        actions.append(approve, reject);
      } else if (device.status === "active" || device.status === "approved") {
        if (!isCurrent) {
          const share = document.createElement("button");
          share.type = "button";
          share.className = "button button-outline";
          share.textContent = "Share encrypted memory";
          share.addEventListener("click", async () => {
            if (!window.confirm("Send an encrypted account-memory key envelope to this approved device? The device will be able to decrypt approved memories.")) return;
            share.disabled = true;
            try {
              await client!.shareMemoryKeyWithDevice(device.device_id);
              deviceStatus.textContent = "Encrypted memory key shared with " + (device.label || device.device_id) + ".";
            } catch (error) {
              deviceStatus.textContent = error instanceof Error ? error.message : "Memory key distribution failed";
              share.disabled = false;
            }
          });
          actions.append(share);
        }
        const revoke = document.createElement("button");
        revoke.type = "button";
        revoke.className = "button button-danger";
        revoke.textContent = "Revoke";
        revoke.addEventListener("click", async () => {
          const message = isCurrent
            ? "Revoke this browser? NEO will sign this browser out immediately."
            : "Revoke " + (device.label || device.device_id) + "? It will lose access to NEO immediately.";
          if (!window.confirm(message)) return;
          revoke.disabled = true;
          const activeClient = client;
          if (!activeClient) return;
          try {
            await activeClient.revokeDevice(device.device_id);
            if (isCurrent) {
              await activeClient.logout();
              await activeClient.discardRevokedIdentity();
              pendingMemoryKeyBootstrap?.memory_key_material.fill(0);
              pendingMemoryKeyBootstrap = null;
              client = null;
              googleIdToken = null;
              welcome.hidden = false;
              chatPanel.hidden = true;
              connectionState.textContent = "Device revoked";
              connectionState.className = "state state-idle";
              deviceLabel.textContent = "No device enrolled";
              void initialiseGoogleSignIn();
              return;
            }
            await refreshDeviceManagement();
          } catch (error) {
            deviceStatus.textContent = error instanceof Error ? error.message : "Device revocation failed";
            revoke.disabled = false;
          }
        });
        actions.append(revoke);
      }
      row.append(details, actions);
      deviceRecordsNode.append(row);
    }
  } catch (error) {
    deviceStatus.textContent = error instanceof Error ? error.message : "Could not load authorised devices";
  } finally {
    deviceRefreshButton.disabled = false;
  }
}
deviceRefreshButton.addEventListener("click", () => void refreshDeviceManagement());
window.addEventListener("online", () => {
  if (!client) return;
  void client.flushOutbox().then(result => {
    if (result.sent > 0) void refreshMemoryManagement();
  }).catch(() => undefined);
});

async function refreshModelDiagnostics() {
  if (!client) return;
  modelRefreshButton.disabled = true;
  modelStatusNode.textContent = "Checking authenticated model configuration…";
  try {
    const status = await client.getModelStatus();
    const primary = status.primary;
    const backup = status.backup;
    configuredPrimaryProvider = primary.configured && typeof primary.configured_model === "string"
      ? primary.configured_model : null;
    memoryRecallServerEnabled = primary.private_memory_enabled === true;
    memoryRecallProviderNode.textContent = configuredPrimaryProvider || "No configured primary provider";
    memoryRecallGateStatus.textContent = memoryRecallServerEnabled
      ? "Server-side private-memory policy gate: enabled."
      : "Server-side private-memory policy gate: disabled. NEO will not forward saved memory to any provider.";
    memoryRecallEnabled.disabled = !configuredPrimaryProvider || !memoryRecallServerEnabled;
    syncMemoryRecallControls();
    modelStatusNode.textContent =
      "Primary: " + (primary.configured ? "configured" : "not configured") +
      " · configured model: " + (primary.configured_model || "not reported") +
      " | Backup: " + (backup.configured ? "configured" : "not configured") +
      " · configured model: " + (backup.configured_model || "not reported") +
      " | secrets/URLs exposed: " + (status.keys_exposed || status.provider_urls_exposed ? "unexpected" : "no");
  } catch (error) {
    configuredPrimaryProvider = null;
    memoryRecallServerEnabled = false;
    memoryRecallProviderNode.textContent = "Provider unavailable";
    memoryRecallGateStatus.textContent = "Server-side private-memory policy gate status unavailable; recall remains disabled.";
    memoryRecallEnabled.disabled = true;
    syncMemoryRecallControls();
    modelStatusNode.textContent = error instanceof Error ? error.message : "Authenticated model diagnostics failed";
  } finally {
    modelRefreshButton.disabled = false;
  }
}
modelRefreshButton.addEventListener("click", () => void refreshModelDiagnostics());
memoryRecallEnabled.addEventListener("change", syncMemoryRecallControls);

async function connect() {
  clearError();
  connectionState.textContent = "Connecting…";
  try {
    if (!googleIdToken) throw new Error("Sign in with Google first, then connect this browser.");
    const baseUrl = window.location.origin;
    const identityToken = async () => {
      if (!googleIdToken) throw new Error("Google sign-in has expired. Sign in again.");
      return googleIdToken;
    };
    const account = await NeoDeviceClient.resolveAccountScope(baseUrl, identityToken);
    const device = await NeoDeviceClient.create(baseUrl, identityToken, account);
    const enrollment = await device.enrol("NEO Browser", "browser", ["chat", "memory.sync"]) as {session_type?:unknown;status?:string};
    if (enrollment.status === "pending") {
      googleIdToken = null;
      connectionState.textContent = "Approval pending";
      connectionState.className = "state state-idle";
      showError("This browser is enrolled but not trusted yet. Open NEO on an already-approved device and approve this request under Authorised devices. This browser cannot access NEO until approved.");
      return;
    }
    if (enrollment.status === "rejected") {
      googleIdToken = null;
      connectionState.textContent = "Device rejected";
      connectionState.className = "state state-error";
      showError("This device enrollment was rejected by an authorised device. Create a new device identity before requesting access again.");
      return;
    }
    if (enrollment.session_type !== "browser") throw new Error("NEO did not establish a secure browser session. Please sign in again.");
    googleIdToken = null;
    await device.heartbeat();
    client = device;
    setConnected("Browser device · " + device.deviceId.slice(0, 8));
  } catch (error) {
    connectionState.textContent = "Not connected";
    connectionState.className = "state state-error";
    const message = error instanceof Error ? error.message : "Connection failed";
    showError(message + " — NEO staging may not be configured or reachable yet.");
  }
}
async function restoreBrowserSession(): Promise<boolean> {
  try {
    const session = await NeoDeviceClient.resolveBrowserSession(window.location.origin);
    const restored = await NeoDeviceClient.create(window.location.origin, undefined, session.account_id);
    if (restored.deviceId !== session.device_id) {
      await fetch(window.location.origin + "/v1/auth/logout", { method: "POST", credentials: "same-origin", cache: "no-store" });
      throw new Error("This browser's local device key does not match its server session. Sign in again to enrol a new browser identity.");
    }
    await restored.heartbeat();
    client = restored;
    setConnected("Browser device · " + restored.deviceId.slice(0, 8));
    return true;
  } catch {
    return false;
  }
}
async function initialiseGoogleSignIn() {
  try {
    const response = await fetch("/v1/config", { cache: "no-store" });
    if (!response.ok) throw new Error("Unable to load NEO sign-in configuration.");
    const config = await response.json() as { google_web_client_id?: string | null };
    if (!config.google_web_client_id) {
      showError("Google sign-in is not configured yet. The NEO owner must add the Google Web OAuth client ID before browser authentication can be tested.");
      return;
    }
    const challengeResponse = await fetch("/v1/auth/challenge", { cache: "no-store" });
    if (!challengeResponse.ok) throw new Error("NEO could not create a one-time Google sign-in challenge.");
    const challenge = await challengeResponse.json() as { nonce?: string };
    const loginNonce = challenge.nonce;
    if (typeof loginNonce !== "string" || loginNonce.length < 32) {
      throw new Error("NEO returned an invalid Google sign-in challenge.");
    }
    let attempts = 0;
    const waitForGoogle = () => {
      const api = window.google?.accounts?.id;
      if (!api) {
        if (++attempts < 40) window.setTimeout(waitForGoogle, 100);
        else showError("Google sign-in could not load. Check the network connection and content blockers.");
        return;
      }
      api.initialize({
        client_id: config.google_web_client_id!,
        nonce: loginNonce,
        callback: (credentialResponse: GoogleCredentialResponse) => {
          if (!credentialResponse.credential) {
            showError("Google did not return an identity token. Please try signing in again.");
            return;
          }
          googleIdToken = credentialResponse.credential;
          clearError();
          void connect();
        },
      });
      googleButton.replaceChildren();
      googleTopButton.replaceChildren();
      api.renderButton(googleButton, { theme: "filled_black", size: "large", shape: "pill", text: "signin_with" });
      api.renderButton(googleTopButton, { theme: "outline", size: "medium", shape: "pill", text: "signin" });
    };
    waitForGoogle();
  } catch (error) {
    showError(error instanceof Error ? error.message : "Google sign-in initialisation failed.");
  }
}
form.addEventListener("submit", async event => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || !client || busy || !historyReady) return;
  clearError();
  history.push({ role: "user", content: text });
  addMessage("user", text);
  input.value = "";
  busy = true;
  sendButton.disabled = true;
  try {
    let result;
    if (memoryRecallEnabled.checked) {
      if (!configuredPrimaryProvider) throw new Error("No configured primary provider is available for private-memory recall.");
      if (!memoryRecallPolicyReviewed.checked || !memoryRecallProviderAllows.checked || !memoryRecallUserOptIn.checked) {
        throw new Error("To send saved memory, confirm that you reviewed this exact provider's policy, that it permits private-memory processing, and that you consent to this message using your approved memories.");
      }
      const consent: ProviderMemoryConsent = {
        provider_id: configuredPrimaryProvider,
        policy_reviewed: true,
        provider_allows_private_memory: true,
        user_opt_in: true,
        consented_at: Math.floor(Date.now() / 1000),
      };
      result = await client.chatCompletionWithApprovedMemory({ messages: history, consent, max_tokens: 256 });
    } else {
      result = await client.chatCompletion({ messages: history, model: "auto", max_tokens: 256 });
    }
    const answer = result.choices?.[0]?.message?.content;
    if (typeof answer !== "string" || !answer.trim()) throw new Error("NEO returned an empty response");
    const reported = result.neo?.provider_reported_model || "not supplied by provider";
    modelResponseStatusNode.textContent =
      "Live response verified · provider: " + (result.neo?.provider || "unknown") +
      " · configured: " + (result.neo?.configured_model || result.neo?.model || "unknown") +
      " · provider-reported model: " + reported +
      (result.neo?.fallback_used ? " · fallback used" : "");
    history.push({ role: "assistant", content: answer });
    if (history.length > 100) history = history.slice(-100);
    addMessage("assistant", answer);
    try { await client.saveLocalChatHistory(history); }
    catch { showError("Reply received, but this browser could not save the encrypted local conversation."); }
  } catch (error) {
    history.pop();
    const message = error instanceof Error ? error.message : "Chat request failed";
    showError(message);
    if (message.includes("401") || message.includes("403")) {
      client = null;
      welcome.hidden = false;
      chatPanel.hidden = true;
      connectionState.textContent = "Sign-in required";
      connectionState.className = "state state-error";
    }
  } finally {
    busy = false;
    sendButton.disabled = false;
    resetMemoryRecallConsent();
    input.focus();
  }
});
clearButton.addEventListener("click", async () => {
  history = [];
  try { await client?.clearLocalChatHistory(); }
  catch { showError("The local conversation could not be cleared from encrypted browser storage."); }
  messagesNode.replaceChildren();
  const empty = document.createElement("div");
  empty.className = "empty-state";
  empty.textContent = "Your conversation starts here. Ask NEO anything.";
  messagesNode.append(empty);
});
logoutButton.addEventListener("click", async () => {
  try {
    await client?.logout();
    pendingMemoryKeyBootstrap?.memory_key_material.fill(0);
    pendingMemoryKeyBootstrap = null;
    client = null;
    googleIdToken = null;
    welcome.hidden = false;
    chatPanel.hidden = true;
    connectionState.textContent = "Signed out";
    connectionState.className = "state state-idle";
    await initialiseGoogleSignIn();
  } catch (error) {
    showError(error instanceof Error ? error.message : "Sign out failed.");
  }
});

void (async () => {
  if (!await restoreBrowserSession()) await initialiseGoogleSignIn();
})();
