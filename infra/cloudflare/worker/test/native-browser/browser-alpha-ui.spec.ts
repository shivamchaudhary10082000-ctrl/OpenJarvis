import { expect, test } from "@playwright/test";
declare global {
  interface Window { __neoTestSession?: { accountId: string; deviceId: string }; }
}
test("signed-in Browser Alpha restores, sends, saves, reloads and clears chat", async ({ page }) => {
  const chatRequests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  await page.route("**/v1/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === "/v1/session" && request.method() === "GET") {
      const session = await page.evaluate(() => window.__neoTestSession);
      if (!session) return route.fulfill({ status: 503, body: "test session not initialized" });
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "cache-control": "no-store" }, body: JSON.stringify({
        account_id: session.accountId, device_id: session.deviceId, expires_at: Math.floor(Date.now()/1000)+3600, session_type: "browser",
      }) });
    }
    if (path === "/v1/devices/heartbeat") return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    if (path === "/v1/memory" && request.method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ records: [], next_cursor: null }) });
    if (path === "/v1/memory/key/state") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ initialized: false, active_key_version: null }) });
    if (path === "/v1/devices" && request.method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ devices: [] }) });
    if (path === "/v1/model/status") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      primary: { configured: false, configured_model: null, private_memory_enabled: false },
      backup: { configured: false, configured_model: null, private_memory_enabled: false },
      keys_exposed: false, provider_urls_exposed: false,
    }) });
    if (path === "/v1/chat/completions" && request.method() === "POST") {
      const body = request.postDataJSON() as { messages: Array<{ role: string; content: string }> };
      chatRequests.push(body);
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        choices: [{ message: { role: "assistant", content: "UI test reply from NEO." } }],
        neo: { provider: "mock-test", configured_model: "mock-test", model: "mock-test", fallback_used: false },
      }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });

  await page.goto("/ui.html");
  await expect(page.locator("#connection-state")).toHaveText("Connected");
  await expect(page.locator("#chat-panel")).toBeVisible();
  await expect(page.locator("#send-button")).toBeEnabled();

  await page.locator("#message-input").fill("Remember this UI interaction marker.");
  await page.locator("#send-button").click();
  await expect(page.locator(".message-assistant")).toContainText("UI test reply from NEO.");
  await expect.poll(() => chatRequests.length).toBe(1);
  expect(chatRequests[0].messages).toContainEqual({ role: "user", content: "Remember this UI interaction marker." });

  const readPersistedHistory = async () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("neo-device-identity", 4);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const rows = await new Promise<any[]>((resolve, reject) => {
      const req = db.transaction("chat_history", "readonly").objectStore("chat_history").getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows;
  });
  // The UI renders the reply before its awaited IndexedDB write completes.
  // Poll storage instead of relying on Chromium's faster transaction timing.
  await expect.poll(async () => (await readPersistedHistory()).length).toBeGreaterThan(0);
  const persisted = await readPersistedHistory();
  expect(JSON.stringify(persisted)).not.toContain("Remember this UI interaction marker.");
  expect(JSON.stringify(persisted)).not.toContain("UI test reply from NEO.");

  await page.reload();
  await expect(page.locator("#connection-state")).toHaveText("Connected");
  await expect(page.locator(".message-user")).toContainText("Remember this UI interaction marker.");
  await expect(page.locator(".message-assistant")).toContainText("UI test reply from NEO.");

  await page.locator("#clear-button").click();
  await expect(page.locator("#messages .empty-state")).toContainText("Your conversation starts here.");
  await page.reload();
  await expect(page.locator("#connection-state")).toHaveText("Connected");
  await expect(page.locator("#messages .empty-state")).toContainText("Your conversation starts here.");
  await expect(page.locator(".message-user")).toHaveCount(0);
  await expect(page.locator(".message-assistant")).toHaveCount(0);
});


for (const rejectedStatus of [401, 403]) {
  test(`expired or revoked browser session blocks further chat operations (${rejectedStatus})`, async ({ page }) => {
    let protectedChatRequests = 0;
    await page.route("**/v1/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/v1/session" && request.method() === "GET") {
        const session = await page.evaluate(() => window.__neoTestSession);
        if (!session) return route.fulfill({ status: 503, body: "test session not initialized" });
        return route.fulfill({ status: 200, contentType: "application/json", headers: { "cache-control": "no-store" }, body: JSON.stringify({
          account_id: session.accountId, device_id: session.deviceId, expires_at: Math.floor(Date.now()/1000)+3600, session_type: "browser",
        }) });
      }
      if (path === "/v1/devices/heartbeat") return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      if (path === "/v1/memory" && request.method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ records: [], next_cursor: null }) });
      if (path === "/v1/memory/key/state") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ initialized: false, active_key_version: null }) });
      if (path === "/v1/devices" && request.method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ devices: [] }) });
      if (path === "/v1/model/status") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        primary: { configured: false, configured_model: null, private_memory_enabled: false },
        backup: { configured: false, configured_model: null, private_memory_enabled: false },
        keys_exposed: false, provider_urls_exposed: false,
      }) });
      if (path === "/v1/chat/completions" && request.method() === "POST") {
        protectedChatRequests++;
        return route.fulfill({ status: rejectedStatus, contentType: "application/json", body: JSON.stringify({ error: "session is no longer authorised" }) });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });

    await page.goto("/ui.html");
    await expect(page.locator("#connection-state")).toHaveText("Connected");
    await expect(page.locator("#send-button")).toBeEnabled();
    await page.locator("#message-input").fill("This request must be rejected.");
    await page.locator("#send-button").click();

    await expect(page.locator("#connection-state")).toHaveText("Sign-in required");
    await expect(page.locator("#chat-panel")).toBeHidden();
    expect(protectedChatRequests).toBe(1);

    await page.locator("#chat-form").evaluate((form: HTMLFormElement) => form.requestSubmit());
    await expect.poll(() => protectedChatRequests).toBe(1);
  });
}
