import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalReceiverSignaturePayload, verifyCanonicalReceiverMapping,
  type CanonicalReceiverEvidence,type ExpectedReceiverIdentity } from "@/modules/otp/message-confirmation-v2-receiver";
const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const key={keyId:"isolated-verifier-v1",publicKeyPem:publicKey.export({type:"spki",format:"pem"}).toString()};
const now=1_800_000_000_000;
const expected:ExpectedReceiverIdentity={
 tenantId:"11111111-1111-4111-8111-111111111111",businessId:"22222222-2222-4222-8222-222222222222",
 integrationId:"33333333-3333-4333-8333-333333333333",channelId:"44444444-4444-4444-8444-444444444444",
 accountKey:"synthetic-account"
};
const unsigned:Omit<CanonicalReceiverEvidence,"signature">={...expected,mappingId:"55555555-5555-4555-8555-555555555555",
 destinationPhone:"201011111111",observedSelfJid:"201011111111@s.whatsapp.net",evidenceDigest:"a".repeat(64),
 verifierKeyId:key.keyId,observedAtMs:now-1000,expiresAtMs:now+1000,status:"ACTIVE"};
const signRow=(row:Omit<CanonicalReceiverEvidence,"signature">):CanonicalReceiverEvidence=>({...row,
 signature:sign(null,canonicalReceiverSignaturePayload(row),privateKey).toString("base64url")});
describe("signed independently observed v2 receiver mapping",()=>{
  it("derives exact canonical destination only from verified evidence bound to authenticated pair",()=>{
    expect(verifyCanonicalReceiverMapping(signRow(unsigned),expected,key,now)).toEqual({...expected,destinationPhone:"201011111111"});
  });
  it("fails closed against valid signatures for wrong scope, wrong self-JID, masked or inferred numbers, stale or revoked evidence",()=>{
    for(const patch of [
      {tenantId:"99999999-9999-4999-8999-999999999999"},{businessId:"99999999-9999-4999-8999-999999999999"},
      {integrationId:"99999999-9999-4999-8999-999999999999"},{channelId:"99999999-9999-4999-8999-999999999999"},
      {accountKey:"different"},{destinationPhone:"201022222222"},{observedSelfJid:"201011111111@lid"},
      {observedSelfJid:"201011***111@s.whatsapp.net"},{destinationPhone:"201011***111"},
      {expiresAtMs:now},{observedAtMs:now+1},{expiresAtMs:now+300001},{status:"REVOKED" as const},
      {evidenceDigest:"x"},{verifierKeyId:"untrusted"}]){
      expect(verifyCanonicalReceiverMapping(signRow({...unsigned,...patch}),expected,key,now)).toBeNull();
    }
  });
  it("rejects unsigned and tampered destination or evidence even when syntactically direct",()=>{
    const signed=signRow(unsigned);
    expect(verifyCanonicalReceiverMapping({...signed,destinationPhone:"201022222222",observedSelfJid:"201022222222@s.whatsapp.net"},expected,key,now)).toBeNull();
    expect(verifyCanonicalReceiverMapping({...signed,signature:""},expected,key,now)).toBeNull();
    expect(verifyCanonicalReceiverMapping({...signed,evidenceDigest:"b".repeat(64)},expected,key,now)).toBeNull();
    const other=generateKeyPairSync("ed25519").publicKey.export({type:"spki",format:"pem"}).toString();
    expect(verifyCanonicalReceiverMapping(signed,expected,{...key,publicKeyPem:other},now)).toBeNull();
    expect(verifyCanonicalReceiverMapping(signed,expected,{...key,publicKeyPem:"invalid"},now)).toBeNull();
  });
});
