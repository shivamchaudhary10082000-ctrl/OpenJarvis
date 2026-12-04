# Trusted device approval protocol

## Trust states

- Existing enrolled devices are migrated as `approved`; migration 0013 does not silently revoke existing access.
- The first device for an account is approved during identity-verified bootstrap.
- Every later device is inserted as `pending` and receives no browser session or protected API access.
- A pending device becomes usable only after an already-approved device signs a request to approve it.
- Rejection is terminal for that device identity. The client must create a fresh device identity to request access again.
- Revocation is separate from rejection and immediately invalidates browser sessions associated with the device.

## API

- `GET /v1/devices` lists approved, pending, rejected, and revoked devices for the authenticated account.
- `POST /v1/devices/{device_id}/approve` approves a pending device.
- `POST /v1/devices/{device_id}/reject` rejects a pending device.
- `DELETE /v1/devices/{device_id}` revokes an enrolled device and its browser sessions.

Approval and rejection require a valid signed request from an approved device. Updates are scoped to the authenticated account and use a conditional state transition from `pending`, so duplicate or racing decisions cannot silently overwrite a prior decision. Each decision is recorded in `audit_events`.

## Android follow-up

The Android device test harness is not a sign-in application. A future native NEO client must complete Google OIDC with a server-issued nonce, request device enrollment, display the pending state, and wait for approval before attempting signed protected requests or ECDH key-agreement binding. It must never collect or transmit a Google password and must keep the private signing and ECDH keys in Android Keystore.
