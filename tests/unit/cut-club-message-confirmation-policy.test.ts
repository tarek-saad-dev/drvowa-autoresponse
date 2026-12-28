import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConfirmationReference, parseConfirmationMessage, hasPrivateConfirmationReference, collectLiveConfirmationEvidence, matchesChallengeScope } from "@/modules/otp/message-confirmation-policy";

import { redactMirroredOtp, MESSAGE_CONFIRMATION_INBOX_MARKER } from "@/modules/otp/redaction";

const ref = "A".repeat(32);
const now = new Date("2026-12-27T18:30:30.000Z");
const createdAtUtc = new Date("2026-12-27T18:30:00.000Z");
const expiresAtUtc = new Date("2026-12-27T18:32:00.000Z");
const context = {businessId:"business-A",channelConnectionId:"channel-A",accountKey:"account-A"};
const event = {
  accountKey: context.accountKey,provider:"baileys" as const,providerMessageId:"synthetic-1",
  externalContactKey:"201012345678@s.whatsapp.net",sourceRemoteJid:"201012345678@s.whatsapp.net",
  sourceIsBroadcast:false,fromMe:false,isGroup:false,upsertType:"notify",
  messageTimestamp:"2026-12-27T18:30:20.000Z",receivedAt:"2026-12-27T18:30:21.000Z",
  content: `CUT CLUB: أؤكد تسجيل الدخول. طلب: ${ref}`,
};
describe("optional CUT CLUB ordinary-message proof", () => {
  beforeEach(() => vi.stubEnv("OTP_HMAC_SECRET","synthetic-test-key-only-not-used-in-production-2026"));
  afterEach(() => vi.unstubAllEnvs());
  it("uses unique opaque references and exact explicit login intent only", () => {
    const first=createConfirmationReference(),second=createConfirmationReference();
    expect(first).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(second).not.toBe(first);
    expect(parseConfirmationMessage(event.content)).toBe(ref);
    expect(parseConfirmationMessage("hello "+event.content)).toBeNull();
    expect(parseConfirmationMessage(event.content+" extra")).toBeNull();
    expect(parseConfirmationMessage("123456")).toBeNull();
  });
  it("preserves ordinary prefix-only messages when the feature is off and protects stale private references",()=>{
    vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","false");
    const ordinary="CUT CLUB: أؤكد تسجيل الدخول. طلب: كيف أقدر أحجز؟";
    expect(hasPrivateConfirmationReference(ordinary)).toBe(false);
    expect(redactMirroredOtp({direction:"INBOUND",text:ordinary})).toBe(ordinary);
    expect(hasPrivateConfirmationReference(event.content)).toBe(true);
    expect(redactMirroredOtp({direction:"INBOUND",text:event.content})).toBe(MESSAGE_CONFIRMATION_INBOX_MARKER);
    expect(hasPrivateConfirmationReference(event.content+" extra")).toBe(true);
  });
  it("requires direct live inbound with trusted matching phone evidence", () => {
    const good=collectLiveConfirmationEvidence(context,event,now);
    expect(good).toMatchObject({phoneNormalized:"201012345678",providerMessageId:"synthetic-1"});
    expect(collectLiveConfirmationEvidence(context,{...event,externalContactKey:"201012345678"},now)).toMatchObject({phoneNormalized:"201012345678"});
    for(const invalid of [
      {...event,fromMe:true},{...event,isGroup:true},{...event,upsertType:"append"},
      {...event,sourceIsBroadcast:true},{...event,sourceRemoteJid:"123@lid"},
      {...event,sourceRemoteJid:undefined},{...event,sourceRemoteJid:"201122233344@s.whatsapp.net"},
      {...event,content:{caption:event.content}},{...event,content:{text:event.content,quoted:"not proof"}},
      {...event,accountKey:"account-B"},{...event,messageTimestamp:undefined},
      {...event,messageTimestamp:"2026-12-27T18:00:00.000Z"},
    ]) expect(collectLiveConfirmationEvidence(context,invalid,now)).toBeNull();
  });
  it("requires the exact business, channel, account, phone, nonce and live interval", () => {
    const good=collectLiveConfirmationEvidence(context,event,now)!;
    const challenge={...context, phoneNormalized:"201012345678", referenceDigest:good.referenceDigest, createdAtUtc, expiresAtUtc, status:"PENDING" as const};
    expect(matchesChallengeScope(challenge,good,now)).toBe(true);
    for(const changed of [
      {...challenge,businessId:"business-B"},{...challenge,channelConnectionId:"channel-B"},
      {...challenge,accountKey:"account-B"},{...challenge,phoneNormalized:"201122233344"},
      {...challenge,referenceDigest:"other"},{...challenge,createdAtUtc:new Date("2026-12-27T18:30:22.000Z")},
      {...challenge,status:"CONSUMED" as const},{...challenge,expiresAtUtc:now},
    ]) expect(matchesChallengeScope(changed,good,now)).toBe(false);
  });
});
