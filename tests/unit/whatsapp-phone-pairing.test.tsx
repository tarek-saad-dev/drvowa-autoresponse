import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WhatsAppPairingMethods } from "@/components/dashboard/whatsapp-pairing-methods";
import { normalizePairingPhone } from "@/modules/channels/pairing-phone";
import {
  formatPairingCode,
  mapPairingRuntimeError,
  pairingErrorMessage,
  parsePairingCodeStatus,
  runPairingCodePoll,
  PairingCodeRequestError,
  type PairingCodeStatus,
} from "@/modules/channels/pairing-code";

describe("phone pairing", () => {
  it("normalizes international numbers and rejects ambiguous local ones", () => {
    expect(normalizePairingPhone("+20 (10) 1234-5678")).toBe("201012345678");
    expect(normalizePairingPhone("01012345678")).toBeNull();
    expect(normalizePairingPhone("+20oops")).toBeNull();
    expect(normalizePairingPhone("123")).toBeNull();
  });

  it("defaults to phone pairing, listed before QR", () => {
    const html = renderToStaticMarkup(<WhatsAppPairingMethods><p>QR preview</p></WhatsAppPairingMethods>);
    expect(html).not.toContain("QR preview");
    expect(html).toContain("احصل على كود الربط");
    expect(html.indexOf("الربط برقم الهاتف")).toBeLessThan(html.indexOf("مسح QR"));
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("الربط باستخدام رقم الهاتف بدلاً من ذلك");
  });

  it("validates pairing statuses and never carries a code on terminal states", () => {
    expect(parsePairingCodeStatus({ success: true, state: "starting" })).toEqual({ state: "starting" });
    expect(parsePairingCodeStatus({ state: "code_ready", pairingCode: "abcd1234" }))
      .toEqual({ state: "code_ready", pairingCode: "ABCD1234" });
    expect(parsePairingCodeStatus({ state: "code_ready" })).toBeNull();
    expect(parsePairingCodeStatus({ state: "code_ready", pairingCode: "nope" })).toBeNull();
    expect(parsePairingCodeStatus({ state: "expired", pairingCode: "ABCD1234" }))
      .toEqual({ state: "expired" });
    expect(parsePairingCodeStatus({ state: "bogus" })).toBeNull();
    expect(parsePairingCodeStatus(null)).toBeNull();
    expect(formatPairingCode("ABCD1234")).toBe("ABCD-1234");
  });

  it("maps runtime failures to precise app errors", () => {
    expect(mapPairingRuntimeError("INVALID_PHONE_NUMBER", 400))
      .toEqual({ code: "PAIRING_PHONE_INVALID", status: 400 });
    expect(mapPairingRuntimeError("ALREADY_REGISTERED", 409))
      .toEqual({ code: "PAIRING_ALREADY_REGISTERED", status: 409 });
    expect(mapPairingRuntimeError("CODE_EXPIRED", 410))
      .toEqual({ code: "PAIRING_CODE_EXPIRED", status: 410 });
    expect(mapPairingRuntimeError("TOO_MANY_REQUESTS", 429))
      .toEqual({ code: "PAIRING_RATE_LIMITED", status: 429 });
    expect(mapPairingRuntimeError("SOMETHING_ELSE", 500))
      .toEqual({ code: "PAIRING_CODE_FAILED", status: 502 });
    const messages = [
      "PAIRING_PHONE_INVALID",
      "PAIRING_ALREADY_REGISTERED",
      "PAIRING_CODE_EXPIRED",
      "PAIRING_CODE_FAILED",
      "PAIRING_RATE_LIMITED",
    ].map(pairingErrorMessage);
    expect(new Set(messages).size).toBe(messages.length);
  });
});

function sequencePoll(statuses: PairingCodeStatus[]) {
  const queue = [...statuses];
  const fetchStatus = vi.fn(async () => {
    const next = queue.shift();
    if (!next) throw new Error("poll sequence exhausted");
    return next;
  });
  const sleep = vi.fn(async () => {});
  const updates: PairingCodeStatus[] = [];
  return { fetchStatus, sleep, updates, onUpdate: (s: PairingCodeStatus) => updates.push(s) };
}

describe("pairing code polling", () => {
  it("polls every 2s from starting until the code is ready, then connected", async () => {
    const poll = sequencePoll([
      { state: "starting" },
      { state: "code_ready", pairingCode: "ABCD1234", expiresAt: new Date(Date.now() + 120_000).toISOString() },
      { state: "awaiting_code" },
      { state: "connected" },
    ]);
    const outcome = await runPairingCodePoll({
      initial: { state: "starting" },
      fetchStatus: poll.fetchStatus,
      onUpdate: poll.onUpdate,
      sleep: poll.sleep,
    });
    expect(outcome.kind).toBe("connected");
    expect(poll.updates.map((s) => s.state))
      .toEqual(["starting", "starting", "code_ready", "awaiting_code", "connected"]);
    expect(poll.sleep).toHaveBeenCalledWith(2_000);
    expect(poll.fetchStatus).toHaveBeenCalledTimes(4);
  });

  it("reports expired, then a fresh generation can reach a new code", async () => {
    const first = sequencePoll([{ state: "expired" }]);
    const expired = await runPairingCodePoll({
      initial: { state: "code_ready", pairingCode: "ABCD1234" },
      fetchStatus: first.fetchStatus,
      onUpdate: first.onUpdate,
      sleep: first.sleep,
    });
    expect(expired.kind).toBe("expired");
    expect(first.updates.at(-1)).toEqual({ state: "expired" });

    const second = sequencePoll([
      { state: "code_ready", pairingCode: "WXYZ9876" },
      { state: "connected" },
    ]);
    const outcome = await runPairingCodePoll({
      initial: { state: "starting" },
      fetchStatus: second.fetchStatus,
      onUpdate: second.onUpdate,
      sleep: second.sleep,
    });
    expect(outcome.kind).toBe("connected");
    expect(second.updates).toContainEqual({ state: "code_ready", pairingCode: "WXYZ9876" });
  });

  it("never shows a code past its expiry, even if the server still awaits entry", async () => {
    let now = 1_000_000;
    const poll = sequencePoll([{ state: "awaiting_code", pairingCode: "ABCD1234" }]);
    const outcome = await runPairingCodePoll({
      initial: {
        state: "code_ready",
        pairingCode: "ABCD1234",
        expiresAt: new Date(now + 5_000).toISOString(),
      },
      fetchStatus: poll.fetchStatus,
      onUpdate: poll.onUpdate,
      sleep: async (ms) => { now += ms + 4_000; },
      now: () => now,
    });
    expect(outcome.kind).toBe("expired");
    expect(poll.updates.at(-1)).toEqual({ state: "expired" });
  });

  it("times out when no code appears within the start window", async () => {
    let now = 0;
    const fetchStatus = vi.fn(async (): Promise<PairingCodeStatus> => ({ state: "starting" }));
    const outcome = await runPairingCodePoll({
      initial: { state: "starting" },
      fetchStatus,
      sleep: async (ms) => { now += ms; },
      now: () => now,
      startTimeoutMs: 60_000,
    });
    expect(outcome).toEqual({ kind: "timeout" });
    expect(fetchStatus).toHaveBeenCalledTimes(30);
  });

  it("stops polling when aborted (tab switch / unmount)", async () => {
    const controller = new AbortController();
    const fetchStatus = vi.fn(async (): Promise<PairingCodeStatus> => ({ state: "starting" }));
    const outcome = await runPairingCodePoll({
      initial: { state: "starting" },
      fetchStatus,
      signal: controller.signal,
      sleep: async () => { controller.abort(); },
    });
    expect(outcome).toEqual({ kind: "aborted" });
    expect(fetchStatus).not.toHaveBeenCalled();
  });

  it("retries transient status failures but surfaces terminal errors at once", async () => {
    let calls = 0;
    const flaky = vi.fn(async (): Promise<PairingCodeStatus> => {
      calls += 1;
      if (calls < 3) throw new PairingCodeRequestError("RUNTIME_UNAVAILABLE", 503);
      return { state: "connected" };
    });
    await expect(runPairingCodePoll({
      initial: { state: "awaiting_code", pairingCode: "ABCD1234" },
      fetchStatus: flaky,
      sleep: async () => {},
    })).resolves.toMatchObject({ kind: "connected" });

    const terminal = vi.fn(async (): Promise<PairingCodeStatus> => {
      throw new PairingCodeRequestError("PAIRING_ALREADY_REGISTERED", 409);
    });
    await expect(runPairingCodePoll({
      initial: { state: "starting" },
      fetchStatus: terminal,
      sleep: async () => {},
    })).rejects.toMatchObject({ code: "PAIRING_ALREADY_REGISTERED" });
    expect(terminal).toHaveBeenCalledTimes(1);
  });
});
