import { NeoDeviceClient } from "../../../clients/web/neo-client";
declare global {
  interface Window { __neoTestSession?: { accountId: string; deviceId: string }; }
}
const accountId = sessionStorage.getItem("neo-ui-test-account") || "browser-alpha-ui-test-account";
sessionStorage.setItem("neo-ui-test-account", accountId);
const client = await NeoDeviceClient.create(window.location.origin, undefined, accountId);
window.__neoTestSession = { accountId, deviceId: client.deviceId };
await import("../../../clients/web/src/main");
