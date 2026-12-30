import { afterEach, describe, expect, it, vi } from "vitest";
const guards=vi.hoisted(()=>({authenticate:vi.fn(),getChannel:vi.fn(),query:vi.fn(),createDraft:vi.fn()}));
vi.mock("@/modules/integrations/service",()=>({authenticateExternalIntegration:guards.authenticate}));
vi.mock("@/modules/channels/repository",()=>({getChannelConnection:guards.getChannel}));
vi.mock("@/lib/db",()=>({query:guards.query}));
vi.mock("@/modules/otp/message-confirmation-v2",()=>({createIsolatedV2Draft:guards.createDraft}));
import { POST as start } from "@/app/api/external/v2/otp/message-confirmation/start/route";
import { POST as consume } from "@/app/api/external/v2/otp/message-confirmation/consume/route";
import { POST as capability } from "@/app/api/external/v2/otp/message-confirmation/capability/route";
import { isMessageConfirmationV2Available } from "@/modules/otp/message-confirmation-v2-admission";
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
const make=(auth?:string)=>new Request("http://localhost/synthetic-off",{method:"POST",
  headers:{"content-type":"application/json",...(auth?{authorization:auth}:{})},body:'{"unexpected":"ignored while hard OFF"}'});
describe("versioned CUT CLUB provider route hard OFF",()=>{
  for(const post of [start,consume,capability])it("denies anonymous and well-formed bearer without reading body, touching DB or invoking provider",async()=>{
    vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","true");
    vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_V2_ENABLED","true");
    expect(isMessageConfirmationV2Available()).toBe(false);
    for(const token of [undefined,"Basic test","Bearer","Bearer two tokens"]){
      const req=make(token);
      const r=await post(req);
      expect(r.status).toBe(401);
      expect(await r.json()).toEqual({code:"UNAUTHORIZED"});
      expect(req.bodyUsed).toBe(false);
    }
    const req=make("Bearer synthetic-only-credential");
    const r=await post(req);
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(await r.json()).toEqual({code:"MESSAGE_CONFIRMATION_UNAVAILABLE"});
    expect(req.bodyUsed).toBe(false);
    for(const f of Object.values(guards))expect(f).not.toHaveBeenCalled();
  });
});
