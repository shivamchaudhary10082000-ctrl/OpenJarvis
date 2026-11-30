# Disposable staging deployment trigger

This documentation-only commit intentionally triggers the guarded disposable staging deployment workflow on `neo/foundation-architecture`.

Scope: deploy only the `neo-api-disposable-staging` Cloudflare Worker and browser Alpha assets from the current engineering branch head. Verify the Worker health endpoint, browser asset delivery, Google Web OAuth client configuration, D1-backed OIDC challenge issuance, and unauthenticated API rejection.

This commit does not authorize or perform D1 migrations. The migration approval remains `PREFLIGHT_ONLY`; the existing recovery attestation is retained as evidence only. No production deployment, main-branch merge, billing change, or paid provider activation is authorized or performed.

The browser client now displays the Worker's safe structured enrolment error code and message (without exposing identity tokens or private keys), so owner acceptance testing can identify the exact authentication rejection instead of only showing HTTP 401.

The browser chat request now uses the disposable Worker configured output-token ceiling (256 tokens) to avoid pre-provider rejection; this deployment includes that compatibility fix.

## 2026-11-30 owner-approved deployment attempt

The repository owner explicitly requested the disposable staging deployment. This commit is the guarded trigger for the deploy-only job. The separate D1 migration job remains excluded; no schema writes are authorized by this record.
