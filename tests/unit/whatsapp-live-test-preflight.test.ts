import { describe, expect, it } from "vitest";
import { evaluateLiveTestPreflight } from "@/modules/channels/live-test-preflight-policy";
const base = { configuredPhone: "+201012345678", ready: true, state: "READY", linkedPhone: "201012345678", autoReplyEnabled: false };
describe("live test identity preflight", () => {
  it("matches the real linked phone but does not certify a live test", () => {
    expect(evaluateLiveTestPreflight(base)).toBe("IDENTITY_MATCHED");
  });
  it("blocks another phone even if READY", () => {
    expect(evaluateLiveTestPreflight({...base, linkedPhone: "201012345679"})).toBe("PHONE_MISMATCH");
  });
  it.each(["+20 10***5678", "201012345678@lid", "201012345678@s.whatsapp.net", "", null])("does not infer identity from %s", linkedPhone => {
    expect(evaluateLiveTestPreflight({...base, linkedPhone})).toBe("IDENTITY_UNAVAILABLE");
  });
  it("blocks a matching account with generic auto-reply enabled", () => {
    expect(evaluateLiveTestPreflight({...base, autoReplyEnabled: true})).toBe("AI_ENABLED");
  });
  it("requires both READY and ready flag", () => {
    expect(evaluateLiveTestPreflight({...base, ready: false})).toBe("NOT_CONNECTED");
    expect(evaluateLiveTestPreflight({...base, state: "CONNECTING"})).toBe("NOT_CONNECTED");
  });
  it("requires saved configuration", () => {
    expect(evaluateLiveTestPreflight({...base, configuredPhone: null})).toBe("NOT_CONFIGURED");
  });
});
