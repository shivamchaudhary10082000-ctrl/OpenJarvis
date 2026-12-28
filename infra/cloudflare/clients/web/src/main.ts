import { NeoDeviceClient } from "../neo-client";
import * as QRCode from "qrcode";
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
const deviceRefreshButton = $("device-refresh") as HTMLButtonElement;
const deviceStatus = $("device-status");
const deviceRecordsNode = $("device-records");
const modelRefreshButton = $("model-refresh") as HTMLButtonElement;
const modelStatusNode = $("model-status");
const modelResponseStatusNode = $("model-response-status");
const notificationsButton = $("notifications-button") as HTMLButtonElement;
const notificationsCloseButton = $("notifications-close") as HTMLButtonElement;
const notificationCenter = $("notification-center");
const notificationList = $("notification-list");
const notificationCount = $("notification-count");
const memoryKeyStatus = $("memory-key-status");
const memoryKeyRefresh = $("memory-key-refresh") as HTMLButtonElement;
const memoryKeyCreate = $("memory-key-create") as HTMLButtonElement;
const memoryKeySetup = $("memory-key-setup");
const recoveryDisplay = $("memory-recovery-display");
const recoveryKeyText = $("memory-recovery-key") as HTMLTextAreaElement;
const recoveryCopy = $("memory-recovery-copy") as HTMLButtonElement;
const recoveryConfirm = $("memory-recovery-confirm") as HTMLInputElement;
const recoveryKeyConfirmInput = $("memory-recovery-confirm-input") as HTMLInputElement;
const recoveryFinish = $("memory-recovery-finish") as HTMLButtonElement;
const recoveryRestore = $("memory-recovery-restore");
const recoveryInput = $("memory-recovery-input") as HTMLInputElement;
const recoveryRestoreButton = $("memory-recovery-restore-button") as HTMLButtonElement;
const pendingPairing = $("pending-pairing");
const pendingPairingQr = $("pending-pairing-qr") as HTMLCanvasElement;
const pendingPairingPayload = $("pending-pairing-payload") as HTMLTextAreaElement;
const pairingScanStart = $("pairing-scan-start") as HTMLButtonElement;
const pairingCamera = $("pairing-camera") as HTMLVideoElement;
const pairingPayload = $("pairing-payload") as HTMLTextAreaElement;
const pairingApprove = $("pairing-approve") as HTMLButtonElement;
const pairingStatus = $("pairing-status");
let pairingStream: MediaStream | null = null;
let pairingScanTimer = 0;
let notificationTotal = 0;
let client: NeoDeviceClient | null = null;
let history: ChatMessage[] = [];
let busy = false;
let historyReady = false;
let googleIdToken: string | null = null;
type GoogleCredentialResponse = { credential?: string };
type GoogleIdentityApi = { initialize(options: { client_id: string; nonce: string; callback(response: GoogleCredentialResponse): void }): void; renderButton(parent: HTMLElement, options: { theme: string; size: string; shape: string; text: string }): void };
declare global { interface Window { google?: { accounts?: { id?: GoogleIdentityApi } } } }

function addNotification(message: string) {
  notificationTotal += 1;
  const item = document.createElement("article");
  item.className = "notification-item";
  const title = document.createElement("strong");
  title.textContent = "NEO message";
  const body = document.createElement("p");
  body.textContent = message;
  const time = document.createElement("time");
  time.dateTime = new Date().toISOString();
  time.textContent = new Date().toLocaleTimeString();
  item.append(title, body, time);
  notificationList.querySelector(".notification-empty")?.remove();
  notificationList.prepend(item);
  notificationCount.textContent = String(notificationTotal);
  notificationCount.hidden = false;
}
function showError(message: string) {
  // Login failures must remain visible before the authenticated workspace exists.
  // Keep diagnostics text-only and redact common credential formats defensively.
  const safeMessage = message
    .replace(/Bearer\\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
    .replace(/\\beyJ[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b/g, "[redacted token]")
    .slice(0, 800);
  errorPanel.textContent = "NEO diagnostic: " + safeMessage;
  errorPanel.hidden = false;
  addNotification(safeMessage);
}
function clearError() { errorPanel.hidden = true; errorPanel.textContent = ""; }
notificationsButton.addEventListener("click", () => {
  const opening = notificationCenter.hidden;
  notificationCenter.hidden = !opening;
  notificationsButton.setAttribute("aria-expanded", String(opening));
  if (opening) {
    notificationTotal = 0;
    notificationCount.hidden = true;
  }
});
notificationsCloseButton.addEventListener("click", () => {
  notificationCenter.hidden = true;
  notificationsButton.setAttribute("aria-expanded", "false");
});
function setConnected(label: string) {
  connectionState.textContent = "Connected";
  connectionState.className = "state state-connected";
  deviceLabel.textContent = label;
  welcome.hidden = true;
  chatPanel.hidden = false;
  void refreshMemoryManagement();
  void refreshDeviceManagement();
  void refreshModelDiagnostics();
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
    memoryStatus.textContent = records.length + " encrypted record revisions loaded. Content stays encrypted on this device.";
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
      details.append(title, meta);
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
  } catch (error) {
    memoryStatus.textContent = error instanceof Error ? error.message : "Could not load cloud memory";
  } finally {
    memoryRefreshButton.removeAttribute("disabled");
  }
}
memoryRefreshButton.addEventListener("click", () => void refreshMemoryManagement());

async function refreshMemoryKeyStatus() {
  if (!client) return;
  memoryKeyRefresh.disabled = true;
  memoryKeyStatus.textContent = "Checking encrypted memory-key status…";
  try {
    const status = await client.getMemoryKeyStatus();
    if (status.initialized) {
      memoryKeyStatus.textContent = "Encrypted memory key is active (version " + (status.key_version || "unknown") + "). Recovery key is never stored by NEO.";
      memoryKeySetup.hidden = true;
    } else {
      memoryKeyStatus.textContent = "Encrypted memory is not initialized. Create a key and save its recovery key before enabling cloud memory.";
      memoryKeySetup.hidden = false;
    }
    recoveryRestore.hidden = false;
  } catch (error) {
    memoryKeyStatus.textContent = error instanceof Error ? error.message : "Could not check memory-key status";
    memoryKeySetup.hidden = true;
    recoveryRestore.hidden = false;
  } finally {
    memoryKeyRefresh.disabled = false;
  }
}
memoryKeyRefresh.addEventListener("click", () => void refreshMemoryKeyStatus());
memoryKeyCreate.addEventListener("click", async () => {
  if (!client) return;
  memoryKeyCreate.disabled = true;
  try {
    const setup = await client.prepareMemoryKeySetup();
    recoveryKeyText.value = setup.recovery_key;
    recoveryDisplay.hidden = false;
    recoveryConfirm.checked = false;
    recoveryFinish.disabled = true;
    memoryKeyStatus.textContent = "Recovery key generated locally. Save it before confirming; this is the only time it will be displayed.";
  } catch (error) {
    memoryKeyStatus.textContent = error instanceof Error ? error.message : "Could not prepare encrypted memory";
    memoryKeyCreate.disabled = false;
  }
});
recoveryCopy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(recoveryKeyText.value);
    recoveryCopy.textContent = "Copied";
  } catch {
    recoveryKeyText.focus();
    recoveryKeyText.select();
    memoryKeyStatus.textContent = "Clipboard access was blocked. Select and copy the recovery key manually.";
  }
});
function updateRecoveryConfirmationState() {
  recoveryFinish.disabled = !recoveryConfirm.checked || !recoveryKeyConfirmInput.value.trim();
}
recoveryConfirm.addEventListener("change", updateRecoveryConfirmationState);
recoveryKeyConfirmInput.addEventListener("input", updateRecoveryConfirmationState);
recoveryFinish.addEventListener("click", async () => {
  if (!client || !recoveryConfirm.checked) return;
  recoveryFinish.disabled = true;
  try {
    await client.confirmMemoryRecoverySaved(recoveryKeyConfirmInput.value.trim());
    recoveryDisplay.hidden = true;
    recoveryKeyText.value = "";
    recoveryKeyConfirmInput.value = "";
    recoveryConfirm.checked = false;
    memoryKeySetup.hidden = true;
    memoryKeyStatus.textContent = "Encrypted memory initialized. The recovery key was not sent to NEO and cannot be displayed again.";
    await refreshMemoryKeyStatus();
  } catch (error) {
    memoryKeyStatus.textContent = error instanceof Error ? error.message : "Memory-key initialization failed";
    recoveryFinish.disabled = false;
  }
});
recoveryRestoreButton.addEventListener("click", async () => {
  if (!client || !recoveryInput.value.trim()) return;
  recoveryRestoreButton.disabled = true;
  try {
    const result = await client.restoreMemoryKeyFromRecovery(recoveryInput.value.trim());
    recoveryInput.value = "";
    memoryKeyStatus.textContent = "Recovery successful. This device now has an encrypted key envelope (version " + result.key_version + ").";
    await refreshMemoryManagement();
  } catch (error) {
    memoryKeyStatus.textContent = error instanceof Error ? error.message : "Memory recovery failed";
  } finally {
    recoveryRestoreButton.disabled = false;
  }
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
        const waiting = document.createElement("span");
        waiting.textContent = "Scan this device's one-time QR to approve";
        actions.append(waiting);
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
        actions.append(reject);
      } else if (device.status === "active" || device.status === "approved") {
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

type PairingPayload = { protocol: "neo-device-pairing/v1"; device_id: string; challenge_id: string; challenge: string };
function parsePairingPayload(raw: string): PairingPayload {
  const value = JSON.parse(raw) as Partial<PairingPayload>;
  if (value.protocol !== "neo-device-pairing/v1" ||
      typeof value.device_id !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(value.device_id) ||
      typeof value.challenge_id !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(value.challenge_id) ||
      typeof value.challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.challenge)) {
    throw new Error("Invalid or expired NEO pairing QR payload");
  }
  return value as PairingPayload;
}
async function approveFromPairingPayload(raw: string) {
  if (!client) throw new Error("An already-authorised device session is required");
  const pairing = parsePairingPayload(raw);
  const listed = await client.listDevices();
  if (!(listed.devices || []).some(device => device.device_id === pairing.device_id && device.status === "pending")) {
    throw new Error("This device is not currently pending approval. Refresh the device list and scan its latest QR.");
  }
  await client.approveDevice(pairing.device_id, { challenge_id: pairing.challenge_id, challenge: pairing.challenge });
  pairingStatus.textContent = "Device approved. Its encrypted memory-key envelope was shared through the trusted-device flow.";
  pairingPayload.value = "";
  await refreshDeviceManagement();
}
function stopPairingCamera() {
  if (pairingScanTimer) window.clearInterval(pairingScanTimer);
  pairingScanTimer = 0;
  pairingStream?.getTracks().forEach(track => track.stop());
  pairingStream = null;
  pairingCamera.srcObject = null;
  pairingCamera.hidden = true;
}
pairingScanStart.addEventListener("click", async () => {
  type BarcodeDetectorLike = { detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>> };
  type BarcodeDetectorConstructor = new (options?: { formats: string[] }) => BarcodeDetectorLike;
  const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
  if (!Detector) {
    pairingStatus.textContent = "QR camera scanning is not supported by this browser. Paste the scanned QR contents below.";
    return;
  }
  try {
    stopPairingCamera();
    pairingStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    pairingCamera.srcObject = pairingStream;
    pairingCamera.hidden = false;
    await pairingCamera.play();
    const detector = new Detector({ formats: ["qr_code"] });
    pairingStatus.textContent = "Camera active. Hold the new device's QR inside the frame.";
    pairingScanTimer = window.setInterval(async () => {
      if (!pairingStream || pairingCamera.readyState < 2) return;
      try {
        const codes = await detector.detect(pairingCamera);
        if (codes[0]?.rawValue) {
          stopPairingCamera();
          pairingPayload.value = codes[0].rawValue;
          await approveFromPairingPayload(codes[0].rawValue);
        }
      } catch (error) {
        stopPairingCamera();
        pairingStatus.textContent = error instanceof Error ? error.message : "Could not read pairing QR";
      }
    }, 450);
  } catch (error) {
    stopPairingCamera();
    pairingStatus.textContent = error instanceof Error ? error.message : "Camera access failed";
  }
});
pairingApprove.addEventListener("click", async () => {
  pairingApprove.disabled = true;
  try { await approveFromPairingPayload(pairingPayload.value.trim()); }
  catch (error) { pairingStatus.textContent = error instanceof Error ? error.message : "Pairing approval failed"; }
  finally { pairingApprove.disabled = false; }
});

async function refreshModelDiagnostics() {
  if (!client) return;
  modelRefreshButton.disabled = true;
  modelStatusNode.textContent = "Checking authenticated model configuration…";
  try {
    const status = await client.getModelStatus();
    const primary = status.primary;
    const backup = status.backup;
    modelStatusNode.textContent =
      "Primary: " + (primary.configured ? "configured" : "not configured") +
      " · configured model: " + (primary.configured_model || "not reported") +
      " | Backup: " + (backup.configured ? "configured" : "not configured") +
      " · configured model: " + (backup.configured_model || "not reported") +
      " | secrets/URLs exposed: " + (status.keys_exposed || status.provider_urls_exposed ? "unexpected" : "no");
  } catch (error) {
    modelStatusNode.textContent = error instanceof Error ? error.message : "Authenticated model diagnostics failed";
  } finally {
    modelRefreshButton.disabled = false;
  }
}
modelRefreshButton.addEventListener("click", () => void refreshModelDiagnostics());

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
      const pending = enrollment as { status: string; pairing_challenge_id?: string; pairing_challenge?: string };
      if (!pending.pairing_challenge_id || !pending.pairing_challenge) throw new Error("NEO did not return a valid one-time pairing challenge. Refresh and enrol again.");
      const qrPayload: PairingPayload = {
        protocol: "neo-device-pairing/v1",
        device_id: device.deviceId,
        challenge_id: pending.pairing_challenge_id,
        challenge: pending.pairing_challenge,
      };
      const encoded = JSON.stringify(qrPayload);
      pendingPairingPayload.value = encoded;
      await QRCode.toCanvas(pendingPairingQr, encoded, { errorCorrectionLevel: "M", margin: 2, width: 260 });
      pendingPairing.hidden = false;
      showError("This device is waiting for approval. Keep this page open and scan its one-time QR from an already-authorised NEO device. The challenge expires after five minutes.");
      return;
    }
    if (enrollment.status === "rejected") {
      googleIdToken = null;
      connectionState.textContent = "Device rejected";
      connectionState.className = "state state-error";
      showError("This device enrollment was rejected by an authorised device. Create a new device identity before requesting access again.");
      return;
    }
    pendingPairing.hidden = true;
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
    pendingPairing.hidden = true;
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
    const result = await client.chatCompletion({ messages: history, model: "gemini-3.5-flash-lite", max_tokens: 256 });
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
