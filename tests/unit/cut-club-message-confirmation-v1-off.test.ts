import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const calls=vi.hoisted(()=>({auth:vi.fn(),query:vi.fn(),transaction:vi.fn(),channel:vi.fn(),send:vi.fn(),verify:vi.fn()}));
vi.mock("@/lib/db",()=>({query:calls.query,withTransaction:calls.transaction,sql:{UniqueIdentifier:"uuid",NVarChar:(n:number)=>n}}));
vi.mock("@/modules/channels/repository",()=>({getChannelConnection:calls.channel}));
vi.mock("@/modules/integrations/service",()=>({authenticateExternalIntegration:calls.auth}));
vi.mock("@/modules/otp/service",()=>({OtpApiError:class extends Error { constructor(readonly code:string,readonly status:number,message:string){super(message);} },
 sendExternalOtp:calls.send,verifyExternalOtp:calls.verify}));
import {POST as start} from "@/app/api/external/v1/otp/message-confirmation/start/route";
import {POST as consume} from "@/app/api/external/v1/otp/message-confirmation/consume/route";
import {POST as otpSend} from "@/app/api/external/v1/otp/send/route";
import {POST as otpVerify} from "@/app/api/external/v1/otp/verify/route";
import {isMessageConfirmationV1Available} from "@/modules/otp/message-confirmation-v1-admission";
import {messageConfirmationConfig,startMessageConfirmation,consumeMessageConfirmation,acceptMessageConfirmation} from "@/modules/otp/message-confirmation-service";
import {confirmationMessage,hasPrivateConfirmationReference} from "@/modules/otp/message-confirmation-policy";
import type {Integration} from "@/types/domain";
const businessId="11111111-1111-4111-8111-111111111111",integrationId="22222222-2222-4222-8222-222222222222",channelConnectionId="33333333-3333-4333-8333-333333333333";
const requestId="44444444-4444-4444-8444-444444444444",challengeId="55555555-5555-4555-8555-555555555555",phone="201011111111";
const integration={businessId,integrationId,type:"DRVO_ERP",status:"ACTIVE"} as Integration;
const env={CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED:"true",CUT_CLUB_MESSAGE_CONFIRMATION_BUSINESS_ID:businessId,
 CUT_CLUB_MESSAGE_CONFIRMATION_INTEGRATION_ID:integrationId,CUT_CLUB_MESSAGE_CONFIRMATION_CHANNEL_ID:channelConnectionId,
 CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE:"201022222222"};
const make=(body:unknown,authorization?:string)=>new Request("http://localhost/synthetic-only",{method:"POST",
 headers:{"content-type":"application/json",...(authorization?{authorization}:{})},body:JSON.stringify(body)});
beforeEach(()=>{for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_V2_ENABLED","true");});
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
describe("V1 message-only hard OFF independent of real OTP",()=>{
 for(const post of [start,consume])it("returns 401 or 503 before body, auth, channel, SQL or provider calls",async()=>{
   expect(isMessageConfirmationV1Available()).toBe(false);
   const anon=make({phone});expect((await post(anon)).status).toBe(401);expect(anon.bodyUsed).toBe(false);
   const bearer=make({phone},"Bearer synthetic-token");const response=await post(bearer);
   expect(response.status).toBe(503);expect(await response.json()).toEqual({code:"MESSAGE_CONFIRMATION_UNAVAILABLE"});
   expect(response.headers.get("cache-control")).toContain("no-store");expect(bearer.bodyUsed).toBe(false);
   for(const f of Object.values(calls))expect(f).not.toHaveBeenCalled();
 });
 it("rejects direct service and inbound attempts even with complete active-looking config; private marker stays recognized",async()=>{
   expect(messageConfirmationConfig(env)).toBeNull();
   await expect(startMessageConfirmation({integration,phone,purpose:"LOGIN",requestId})).rejects.toThrow("Message confirmation is unavailable");
   await expect(consumeMessageConfirmation({integration,phone,purpose:"LOGIN",challengeId})).rejects.toThrow("Message confirmation is unavailable");
   const message=confirmationMessage("A".repeat(32));expect(hasPrivateConfirmationReference(message)).toBe(true);
   const now=new Date().toISOString();
   expect(await acceptMessageConfirmation({businessId,channelConnectionId,accountKey:"synthetic"},{
     accountKey:"synthetic",provider:"baileys",providerMessageId:"synthetic-message",externalContactKey:phone+"@s.whatsapp.net",
     sourceRemoteJid:phone+"@s.whatsapp.net",sourceIsBroadcast:false,fromMe:false,isGroup:false,upsertType:"notify",
     messageTimestamp:now,receivedAt:now,content:message})).toBe(false);
   for(const f of Object.values(calls))expect(f).not.toHaveBeenCalled();
 });
 it("ordinary OTP routes retain authenticated six-digit send/verify dispatch, never message-only service",async()=>{
   calls.auth.mockResolvedValue(integration);calls.send.mockResolvedValue({status:"SENT",challengeId});calls.verify.mockResolvedValue({verified:true});
   const sent=await otpSend(make({phone,purpose:"LOGIN",requestId},"Bearer synthetic-token"));
   expect(sent.status).toBe(200);expect(await sent.json()).toEqual({status:"SENT",challengeId});
   expect(calls.send).toHaveBeenCalledWith({integration,phone,purpose:"LOGIN",requestId});
   const verified=await otpVerify(make({phone,purpose:"LOGIN",challengeId,code:"123456"},"Bearer synthetic-token"));
   expect(verified.status).toBe(200);expect(await verified.json()).toEqual({verified:true});
   expect(calls.verify).toHaveBeenCalledWith({integration,phone,purpose:"LOGIN",challengeId,code:"123456"});
   expect(calls.auth).toHaveBeenCalledTimes(2);
   expect(calls.query).not.toHaveBeenCalled();expect(calls.transaction).not.toHaveBeenCalled();expect(calls.channel).not.toHaveBeenCalled();
 });
});
