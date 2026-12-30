import {generateKeyPairSync,sign} from "node:crypto";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({query:vi.fn(),channel:vi.fn(),enabled:vi.fn()}));
vi.mock("@/lib/db",()=>({query:mocks.query,sql:{UniqueIdentifier:"uuid",NVarChar:(length:number)=>length}}));
vi.mock("@/modules/channels/repository",()=>({getChannelConnection:mocks.channel}));
vi.mock("@/modules/otp/service",()=>({OtpApiError:class extends Error { constructor(readonly code:string,readonly status:number,message:string){super(message);} }}));
vi.mock("@/modules/otp/message-confirmation-v2-admission",()=>({isMessageConfirmationV2Available:mocks.enabled}));
import {canonicalReceiverSignaturePayload,type CanonicalReceiverEvidence} from "@/modules/otp/message-confirmation-v2-receiver";
import {resolveProductionReceiverForIntegration,resolveProductionReceiverForInbound} from "@/modules/otp/message-confirmation-v2-receiver-store";
import type {Integration} from "@/types/domain";
const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const now=1_800_000_000_000,keyId="fixture-independent-key";
const scope={tenantId:"11111111-1111-4111-8111-111111111111",businessId:"22222222-2222-4222-8222-222222222222",
 integrationId:"33333333-3333-4333-8333-333333333333",channelId:"44444444-4444-4444-8444-444444444444",accountKey:"synthetic-account"};
const integration={integrationId:scope.integrationId,businessId:scope.businessId,type:"DRVO_ERP",status:"ACTIVE",
 externalReference:null,configJson:null,createdAtUtc:new Date(),updatedAtUtc:new Date()} as Integration;
const channel={businessId:scope.businessId,channelConnectionId:scope.channelId,channel:"WHATSAPP",provider:"BAILEYS",
 externalAccountKey:scope.accountKey,isActive:true,status:"ACTIVE",maskedPhone:"******"};
const evidence:Omit<CanonicalReceiverEvidence,"signature">={...scope,mappingId:"55555555-5555-4555-8555-555555555555",
 destinationPhone:"201011111111",observedSelfJid:"201011111111@s.whatsapp.net",evidenceDigest:"a".repeat(64),
 verifierKeyId:keyId,observedAtMs:now-1000,expiresAtMs:now+1000,status:"ACTIVE"};
function row(e:typeof evidence=evidence){
 return {MappingID:e.mappingId,TenantID:e.tenantId,BusinessID:e.businessId,IntegrationID:e.integrationId,ChannelID:e.channelId,
 AccountKey:e.accountKey,DestinationPhone:e.destinationPhone,ObservedSelfJid:e.observedSelfJid,EvidenceDigest:e.evidenceDigest,
 VerifierKeyID:e.verifierKeyId,Signature:sign(null,canonicalReceiverSignaturePayload(e),privateKey).toString("base64url"),
 ObservedAtUtc:new Date(e.observedAtMs),ExpiresAtUtc:new Date(e.expiresAtMs),Status:e.status};
}
beforeEach(()=>{
 mocks.enabled.mockReturnValue(true);mocks.query.mockResolvedValue({recordset:[row()]});mocks.channel.mockResolvedValue(channel);
 vi.spyOn(Date,"now").mockReturnValue(now);
 vi.stubEnv("CUT_CLUB_V2_RECEIVER_VERIFIER_KEY_ID",keyId);
 vi.stubEnv("CUT_CLUB_V2_RECEIVER_VERIFIER_PUBLIC_KEY_PEM",publicKey.export({type:"spki",format:"pem"}).toString());
 vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE","201099999999"); // must never be used
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.clearAllMocks();});
describe("production receiver lookup contract — mock-only future branch",()=>{
 it("does not query mapping or live channel with real hard gate false",async()=>{
  mocks.enabled.mockReturnValue(false);
  await expect(resolveProductionReceiverForIntegration(integration,scope.tenantId)).rejects.toThrow();
  await expect(resolveProductionReceiverForInbound({businessId:scope.businessId,channelConnectionId:scope.channelId,accountKey:scope.accountKey})).rejects.toThrow();
  expect(mocks.query).not.toHaveBeenCalled();expect(mocks.channel).not.toHaveBeenCalled();
 });
 it("derives verified destination from independently signed current mapping, not masked or env phone",async()=>{
  const out=await resolveProductionReceiverForIntegration(integration,scope.tenantId);
  expect(out.pair).toEqual({...scope,destinationPhone:evidence.destinationPhone});
  expect(out.binding).toMatchObject({mappingId:evidence.mappingId,evidenceDigest:evidence.evidenceDigest,signature:row().Signature});
  expect((await resolveProductionReceiverForInbound({businessId:scope.businessId,channelConnectionId:scope.channelId,accountKey:scope.accountKey})).pair).toEqual(out.pair);
 });
 it("fails closed on missing duplicate/forged enrollment, request tenant mismatch, changed live account, missing verifier key",async()=>{
  for(const recordset of [[],[row(),row()],[{...row(),DestinationPhone:"201022222222"}],[row({...evidence,expiresAtMs:now})]]){
   mocks.query.mockResolvedValueOnce({recordset});
   await expect(resolveProductionReceiverForIntegration(integration,scope.tenantId)).rejects.toThrow();
  }
  await expect(resolveProductionReceiverForIntegration(integration,"99999999-9999-4999-8999-999999999999")).rejects.toThrow();
  mocks.channel.mockResolvedValueOnce({...channel,externalAccountKey:"different"});
  await expect(resolveProductionReceiverForIntegration(integration,scope.tenantId)).rejects.toThrow();
  vi.stubEnv("CUT_CLUB_V2_RECEIVER_VERIFIER_PUBLIC_KEY_PEM","");
  await expect(resolveProductionReceiverForIntegration(integration,scope.tenantId)).rejects.toThrow();
 });
});
