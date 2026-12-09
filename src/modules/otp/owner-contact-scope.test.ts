import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allowsExternalIntegration, allowsOtpPurpose, PLATFORM_OWNER_OTP_TYPE, PLATFORM_SIGNUP_OTP_TYPE, OWNER_CONTACT_OTP_PURPOSE, PLATFORM_OWNER_RECOVERY_OTP_TYPE, OWNER_RESET_OTP_PURPOSE } from "../integrations/otp-scope";
const state = vi.hoisted(()=>({auth:vi.fn(),send:vi.fn(),verify:vi.fn()}));
vi.mock("@/modules/integrations/service",()=>({authenticateExternalIntegration:state.auth}));
vi.mock("@/modules/otp/service",()=>({
  OtpApiError:class extends Error { constructor(readonly code:string, readonly status:number,message:string){super(message);} },
  sendExternalOtp:state.send,verifyExternalOtp:state.verify,
}));
vi.mock("@/lib/api/http",()=>({
  jsonOk:(data:unknown,init?:{status?:number})=>Response.json(data,{status:init?.status??200}),
  jsonError:(message:string,status:number)=>Response.json({error:message},{status}),
  parseJsonBody:(request:Request)=>request.json(),
  handleApiError:(error:unknown)=>Response.json({error:"denied"},{status:error instanceof Error && error.name==="ZodError"?400:403}),
}));
import { POST as send } from "@/app/api/external/v1/otp/send/route";
import { POST as verify } from "@/app/api/external/v1/otp/verify/route";
const phone="201012345678",id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const sendBody={phone,purpose:OWNER_CONTACT_OTP_PURPOSE,requestId:id};
const verifyBody={phone,purpose:OWNER_CONTACT_OTP_PURPOSE,challengeId:id,code:"123456"};
function request(action:string,body:object){return new Request("http://127.0.0.1/api/external/v1/otp/"+action,{method:"POST",headers:{authorization:"Bearer fixture-only","content-type":"application/json"},body:JSON.stringify(body)});}
describe("owner OTP isolated route contract",()=>{
  beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("NODE_ENV","test");vi.stubEnv("DRVO_OWNER_OTP_ISOLATED_QA","1");state.auth.mockResolvedValue({type:PLATFORM_OWNER_OTP_TYPE});state.send.mockResolvedValue({challengeId:id,status:"SENT",expiresAtUtc:new Date(Date.now()+240000).toISOString(),resendAfterSec:60,idempotentReplay:false});state.verify.mockResolvedValue({verified:true,phoneNormalized:phone,purpose:OWNER_CONTACT_OTP_PURPOSE});});
  afterEach(()=>vi.unstubAllEnvs());
  it("keeps owner scope off by default and impossible in production mode",()=>{
    vi.stubEnv("DRVO_OWNER_OTP_ISOLATED_QA","");
    expect(allowsExternalIntegration(PLATFORM_OWNER_OTP_TYPE,"otp")).toBe(false);
    expect(allowsOtpPurpose(PLATFORM_OWNER_OTP_TYPE,OWNER_CONTACT_OTP_PURPOSE)).toBe(false);
    vi.stubEnv("DRVO_OWNER_OTP_ISOLATED_QA","1");vi.stubEnv("NODE_ENV","production");
    expect(allowsExternalIntegration(PLATFORM_OWNER_OTP_TYPE,"otp")).toBe(false);
    expect(allowsOtpPurpose(PLATFORM_OWNER_OTP_TYPE,OWNER_CONTACT_OTP_PURPOSE)).toBe(false);
  });
  it("does not extend ERP or signup keys to owner enrollment",async()=>{
    for(const type of ["DRVO_ERP",PLATFORM_SIGNUP_OTP_TYPE,"OTHER"]){
      state.auth.mockResolvedValue({type});
      expect((await send(request("send",sendBody))).status).toBe(403);
      expect((await verify(request("verify",verifyBody))).status).toBe(403);
    }
    expect(state.send).not.toHaveBeenCalled();expect(state.verify).not.toHaveBeenCalled();
  });
  it("owner key cannot call ERP or other OTP purposes",()=>{
    expect(allowsExternalIntegration(PLATFORM_OWNER_OTP_TYPE,"erp")).toBe(false);
    expect(allowsExternalIntegration(PLATFORM_OWNER_OTP_TYPE,"otp")).toBe(true);
    for(const purpose of ["SIGNUP","CUT_CLUB_SIGNUP","LOGIN","PHONE_CHANGE","OWNER_RECOVERY"])expect(allowsOtpPurpose(PLATFORM_OWNER_OTP_TYPE,purpose)).toBe(false);
  });
  it("returns exact purpose, normalized phone and challenge binding via existing handlers",async()=>{
    const sent=await send(request("send",sendBody));
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({challengeId:id,status:"SENT",phoneNormalized:phone,purpose:OWNER_CONTACT_OTP_PURPOSE});
    const checked=await verify(request("verify",verifyBody));
    expect(checked.status).toBe(200);
    expect(await checked.json()).toEqual({verified:true,phoneNormalized:phone,purpose:OWNER_CONTACT_OTP_PURPOSE,challengeId:id});
    expect(state.auth).toHaveBeenCalledWith("Bearer fixture-only","otp");
    expect(state.verify).toHaveBeenCalledWith(expect.objectContaining({challengeId:id,purpose:OWNER_CONTACT_OTP_PURPOSE}));
  });
  it("separates recovery scope from enrollment and requires explicit test flag",async()=>{
    const recovery={...sendBody,purpose:OWNER_RESET_OTP_PURPOSE};
    const check={...verifyBody,purpose:OWNER_RESET_OTP_PURPOSE};
    vi.stubEnv("DRVO_OWNER_RECOVERY_OTP_QA","1");
    for(const type of [PLATFORM_OWNER_OTP_TYPE,PLATFORM_SIGNUP_OTP_TYPE,"DRVO_ERP"]){
      state.auth.mockResolvedValue({type});
      expect((await send(request("send",recovery))).status).toBe(403);
      expect((await verify(request("verify",check))).status).toBe(403);
    }
    state.auth.mockResolvedValue({type:PLATFORM_OWNER_RECOVERY_OTP_TYPE});
    expect((await send(request("send",sendBody))).status).toBe(403);
    expect(allowsExternalIntegration(PLATFORM_OWNER_RECOVERY_OTP_TYPE,"erp")).toBe(false);
    expect((await send(request("send",recovery))).status).toBe(200);
    state.verify.mockResolvedValue({verified:true,phoneNormalized:phone,purpose:OWNER_RESET_OTP_PURPOSE});
    expect(await (await verify(request("verify",check))).json()).toMatchObject({purpose:OWNER_RESET_OTP_PURPOSE,challengeId:id});
    vi.stubEnv("DRVO_OWNER_RECOVERY_OTP_QA","0");
    expect((await send(request("send",recovery))).status).toBe(403);
    vi.stubEnv("DRVO_OWNER_RECOVERY_OTP_QA","1");vi.stubEnv("NODE_ENV","production");
    expect((await verify(request("verify",check))).status).toBe(403);
  });
  it("keeps uncertain delivery non-success and existing signup response unchanged",async()=>{
    state.send.mockResolvedValue({challengeId:id,status:"UNKNOWN"});
    expect((await send(request("send",sendBody))).status).toBe(202);
    state.auth.mockResolvedValue({type:PLATFORM_SIGNUP_OTP_TYPE});
    const old={challengeId:id,status:"SENT"};state.send.mockResolvedValue(old);
    const res=await send(request("send",{...sendBody,purpose:"SIGNUP"}));
    expect(await res.json()).toEqual(old);
  });
});
