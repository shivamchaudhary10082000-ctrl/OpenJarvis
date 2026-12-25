import { describe, expect, it } from "vitest";
import worker, { modelStatus, providerReportedModel, providerResponseSettlement, geminiFreeTierConfigurationError, stagingReadiness, decodeMemoryCursor, encodeMemoryCursor, modelRouteMetadata, readRequestBodyBounded, isValidCapabilityList, resolveModelRouting, encodeBytesBase64Url } from "../src/index";
const env = {} as any;
describe("NEO Worker unauthenticated surface", () => {
  it("exposes a minimal health response without authentication", async () => {
    const response = await worker.fetch(new Request("https://neo.example/v1/health"), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });
  it("reports the exact deployment commit when supplied by the environment", async () => {
    const commit = "a".repeat(40);
    const response = await worker.fetch(new Request("https://neo.example/v1/health"), {
      NEO_ENV: "disposable-staging", NEO_BUILD_COMMIT: commit,
    } as any);
    expect(await response.json()).toMatchObject({
      status: "ok", environment: "disposable-staging", build_commit: commit,
    });
  });
  it("rejects protected endpoints, including model diagnostics, without device authentication", async () => {
    for (const path of ["/v1/devices", "/v1/model/status"]) {
      const response = await worker.fetch(new Request("https://neo.example" + path), env);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
    }
  });
});


describe("NEO memory sync cursor", () => {
  it("round-trips monotonically increasing D1 row ids", () => {
    for (const rowId of [0, 1, 199, 200, Number.MAX_SAFE_INTEGER]) {
      const token = encodeMemoryCursor(rowId);
      expect(decodeMemoryCursor(token)).toBe(rowId);
      expect(token).not.toMatch(/[+/=]/);
    }
  });

  it("rejects malformed, negative, fractional, and unsafe cursors", () => {
    for (const token of ["not-a-cursor", btoa(JSON.stringify({ n: -1 })), btoa(JSON.stringify({ n: 1.5 })), btoa(JSON.stringify({ n: Number.MAX_SAFE_INTEGER + 1 }))]) {
      expect(decodeMemoryCursor(token)).toBeNull();
    }
  });

  it("rejects invalid row ids before encoding", () => {
    expect(() => encodeMemoryCursor(-1)).toThrow("Invalid memory cursor row id");
    expect(() => encodeMemoryCursor(1.25)).toThrow("Invalid memory cursor row id");
  });
});


describe("NEO model route disclosure", () => {
  it("labels an explicitly selected backup as backup without claiming fallback", () => {
    expect(modelRouteMetadata("backup-model", "primary-model", false, true, "not_used", 12)).toEqual({
      tier: "backup", fallback_used: false, fallback_reason: null, latency_ms: 12, account_scope: "private",
    });
  });

  it("discloses automatic failover when the primary was available but failed", () => {
    expect(modelRouteMetadata("backup-model", "primary-model", true, true, "provider_http_503", 34)).toEqual({
      tier: "backup", fallback_used: true, fallback_reason: "provider_http_503", latency_ms: 34, account_scope: "private",
    });
  });

  it("does not claim fallback when only the backup is configured", () => {
    expect(modelRouteMetadata("backup-model", "primary-model", true, false, "not_used", 20).fallback_used).toBe(false);
  });
});


describe("bounded request body reader", () => {
  it("accepts a body exactly at the configured limit", async () => {
    const req = new Request("https://neo.example/upload", { method: "POST", body: "12345" });
    const body = await readRequestBodyBounded(req, 5);
    expect(new TextDecoder().decode(body)).toBe("12345");
  });

  it("rejects a streamed body that exceeds the limit without buffering the remainder", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("1234"));
        controller.enqueue(new TextEncoder().encode("5678"));
      },
      cancel() { cancelled = true; },
    });
    const req = new Request("https://neo.example/upload", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    await expect(readRequestBodyBounded(req, 5)).rejects.toThrow("Request body too large");
    expect(cancelled).toBe(true);
  });

  it("rejects an oversized declared Content-Length before reading", async () => {
    const req = new Request("https://neo.example/upload", {
      method: "POST", headers: { "content-length": "999" }, body: "x",
    });
    await expect(readRequestBodyBounded(req, 10)).rejects.toThrow("Request body too large");
  });
});


describe("device capability validation", () => {
  it("accepts bounded, unique capability identifiers", () => {
    expect(isValidCapabilityList(["cpu", "gpu", "voice.transcribe"])).toBe(true);
  });

  it("rejects malformed, duplicate, oversized, and non-string capability lists", () => {
    expect(isValidCapabilityList(["cpu", "CPU"])).toBe(false);
    expect(isValidCapabilityList(["cpu", "cpu"])).toBe(false);
    expect(isValidCapabilityList(Array.from({ length: 33 }, (_, i) => "cap" + i))).toBe(false);
    expect(isValidCapabilityList(["cpu", 42])).toBe(false);
    expect(isValidCapabilityList({ capability: "cpu" })).toBe(false);
  });
});


describe("model routing policy", () => {
  it("treats model=auto as automatic routing", () => {
    expect(resolveModelRouting("auto", true)).toEqual({
      explicit: false, requestedModel: null, automaticFallback: true,
    });
  });

  it("does not silently replace an explicit model", () => {
    expect(resolveModelRouting("my-model", true)).toEqual({
      explicit: true, requestedModel: "my-model", automaticFallback: false,
    });
  });

  it("honours an explicit no-fallback preference", () => {
    expect(resolveModelRouting(undefined, false)).toEqual({
      explicit: false, requestedModel: null, automaticFallback: false,
    });
  });
});


describe("encrypted memory wire encoding", () => {
  it("serializes D1 binary payloads as unpadded base64url", () => {
    expect(encodeBytesBase64Url(new Uint8Array([255, 254, 253]))).toBe("__79");
    expect(encodeBytesBase64Url(new Uint8Array([0, 1, 2]))).not.toMatch(/[+/=]/);
  });
});

describe("Gemini Free Tier staging policy", () => {
  const valid = {
    MODEL_PROVIDER_MODE: "gemini-free-tier",
    MODEL_PRIMARY_NAME: "gemini-3.5-flash-lite",
    MODEL_PRIMARY_URL: "https://generativelanguage.googleapis.com/v1beta/openai",
    MODEL_BACKUP_NAME: "unset",
    MODEL_BACKUP_URL: "",
    MAX_MONTHLY_SPEND_USD_MICROS: "50000",
    MAX_MONTHLY_INPUT_TOKENS: "100000",
    MAX_MONTHLY_OUTPUT_TOKENS: "20000",
    MODEL_PRIMARY_INPUT_USD_MICROS_PER_1M: "500000",
    MODEL_PRIMARY_OUTPUT_USD_MICROS_PER_1M: "3000000",
    VOICE_TRANSCRIBE_MAX_COST_USD_MICROS: "0",
    VOICE_SYNTHESIS_MAX_COST_USD_MICROS: "0",
  };
  it("accepts only the single Gemini Free Tier model with positive internal guardrails and voice disabled", () => {
    expect(geminiFreeTierConfigurationError(valid)).toBeNull();
  });
  it("fails closed when a backup provider or backup key is configured", () => {
    expect(geminiFreeTierConfigurationError({...valid, MODEL_BACKUP_URL:"https://backup.invalid"})).toContain("Backup provider");
    expect(geminiFreeTierConfigurationError({...valid, MODEL_BACKUP_API_KEY:"unexpected"})).toContain("Backup provider");
  });
  it("fails closed for a different model, endpoint, missing budget, or enabled voice", () => {
    expect(geminiFreeTierConfigurationError({...valid, MODEL_PRIMARY_NAME:"other-model"})).toContain("Only gemini-3.5-flash-lite");
    expect(geminiFreeTierConfigurationError({...valid, MODEL_PRIMARY_URL:"https://other.invalid"})).toContain("endpoint");
    expect(geminiFreeTierConfigurationError({...valid, MAX_MONTHLY_INPUT_TOKENS:"0"})).toContain("safeguards");
    expect(geminiFreeTierConfigurationError({...valid, VOICE_SYNTHESIS_MAX_COST_USD_MICROS:"1"})).toContain("Voice");
  });
});

describe("secret-free disposable staging readiness", () => {
  const readyEnv = {
    NEO_ENV: "disposable-staging",
    NEO_BUILD_COMMIT: "a".repeat(40),
    MODEL_PROVIDER_MODE: "gemini-free-tier",
    MODEL_PRIMARY_NAME: "gemini-3.5-flash-lite",
    MODEL_PRIMARY_URL: "https://generativelanguage.googleapis.com/v1beta/openai",
    MODEL_PRIMARY_API_KEY: "test-secret-value",
    MODEL_BACKUP_NAME: "unset",
    MODEL_BACKUP_URL: "",
    MODEL_BACKUP_INPUT_USD_MICROS_PER_1M: "0",
    MODEL_BACKUP_OUTPUT_USD_MICROS_PER_1M: "0",
    MAX_REQUESTS_PER_MINUTE: "10",
    MAX_MONTHLY_SPEND_USD_MICROS: "50000",
    MAX_MONTHLY_INPUT_TOKENS: "100000",
    MAX_MONTHLY_OUTPUT_TOKENS: "20000",
    MODEL_PRIMARY_INPUT_USD_MICROS_PER_1M: "500000",
    MODEL_PRIMARY_OUTPUT_USD_MICROS_PER_1M: "3000000",
    VOICE_TRANSCRIBE_MAX_COST_USD_MICROS: "0",
    VOICE_SYNTHESIS_MAX_COST_USD_MICROS: "0",
  } as any;
  it("reports exact live policy state without returning keys or provider URLs", () => {
    const status = stagingReadiness(readyEnv);
    expect(status).toMatchObject({
      environment: "disposable-staging",
      build_commit: "a".repeat(40),
      provider_mode: "gemini-free-tier",
      configured_model: "gemini-3.5-flash-lite",
      primary_configured: true,
      model_matches_approved_policy: true,
      backup_disabled: true,
      voice_disabled: true,
      monthly_guardrails_match: true,
      configuration_valid: true,
      secrets_exposed: false,
      provider_urls_exposed: false,
    });
    expect(JSON.stringify(status)).not.toContain("test-secret-value");
    expect(JSON.stringify(status)).not.toContain("generativelanguage.googleapis.com");
  });
  it("fails readiness if backup, voice, or guardrails are enabled", () => {
    expect(stagingReadiness({...readyEnv, MODEL_BACKUP_URL:"https://backup.invalid"} as any).backup_disabled).toBe(false);
    expect(stagingReadiness({...readyEnv, VOICE_SYNTHESIS_MAX_COST_USD_MICROS:"1"} as any).voice_disabled).toBe(false);
    expect(stagingReadiness({...readyEnv, MAX_MONTHLY_INPUT_TOKENS:"0"} as any).monthly_guardrails_match).toBe(false);
  });
  it("is not exposed outside disposable staging", async () => {
    const response = await worker.fetch(new Request("https://neo.example/v1/staging/readiness"), { ...readyEnv, NEO_ENV:"production" } as any);
    expect(response.status).toBe(404);
  });
});

describe("provider response spend settlement", () => {
  it("settles a model-identity mismatch exactly once using the full reserved ceiling", () => {
    expect(providerResponseSettlement(
      true,
      "unexpected-model",
      { spentMicros: 120, inputTokens: 30, outputTokens: 12 },
      { spentMicros: 500, inputTokens: 80, outputTokens: 64 },
    )).toEqual({
      identityMismatch: true,
      spentMicros: 500,
      inputTokens: 80,
      outputTokens: 64,
    });
  });

  it("uses measured usage when the exact approved model is reported", () => {
    expect(providerResponseSettlement(
      true,
      "gemini-3.5-flash-lite",
      { spentMicros: 120, inputTokens: 30, outputTokens: 12 },
      { spentMicros: 500, inputTokens: 80, outputTokens: 64 },
    )).toEqual({
      identityMismatch: false,
      spentMicros: 120,
      inputTokens: 30,
      outputTokens: 12,
    });
  });
});

describe("provider-reported model identity", () => {
  it("returns only the model identifier actually present in the upstream response", () => {
    expect(providerReportedModel({ model: "gemini-3.1-flash-lite" })).toBe("gemini-3.1-flash-lite");
    expect(providerReportedModel({ model: "provider/model-v2" })).toBe("provider/model-v2");
  });

  it("reports unavailable rather than guessing when provider metadata is absent or unsafe", () => {
    for (const payload of [{}, { model: null }, { model: 42 }, { model: "Gemini Flash Lite" }, null, "not-json", []]) {
      expect(providerReportedModel(payload)).toBeNull();
    }
  });
});

describe("safe model status diagnostics", () => {
 it("reports configuration readiness without exposing secrets or provider URLs", () => {
  const status=modelStatus({MODEL_PRIMARY_URL:"https://provider.invalid",MODEL_PRIMARY_NAME:"gemini-3.1-flash-lite",MODEL_PRIMARY_API_KEY:"secret"} as any);
  expect(status.primary.configured).toBe(true);
  expect(status.primary.configured_model).toBe("gemini-3.1-flash-lite");
  expect(status.backup.configured).toBe(false);
  expect(JSON.stringify(status)).not.toContain("secret");
  expect(JSON.stringify(status)).not.toContain("provider.invalid");
 });
 it("sanitizes configured identifiers", () => {
  expect(modelStatus({MODEL_PRIMARY_URL:"x",MODEL_PRIMARY_API_KEY:"k",MODEL_PRIMARY_NAME:"unsafe name"} as any).primary.configured_model).toBeNull();
 });
});
