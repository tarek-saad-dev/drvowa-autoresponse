import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({authenticate:vi.fn(),capability:vi.fn(),start:vi.fn(),consume:vi.fn()}));
// Hypothetical gate is only a Vitest mock, not a runtime flag.
vi.mock("@/modules/otp/service",()=>({OtpApiError:class extends Error { constructor(readonly code:string,readonly status:number,message:string){super(message);} }}));
vi.mock("@/modules/otp/message-confirmation-v2-admission",()=>({isMessageConfirmationV2Available:()=>true}));
vi.mock("@/modules/integrations/service",()=>({authenticateExternalIntegration:mocks.authenticate}));
vi.mock("@/modules/otp/message-confirmation-v2",()=>({capabilityProductionMessageConfirmationV2:mocks.capability,
 startProductionMessageConfirmationV2:mocks.start,consumeProductionMessageConfirmationV2:mocks.consume}));
import {POST as capability} from "@/app/api/external/v2/otp/message-confirmation/capability/route";
import {POST as start} from "@/app/api/external/v2/otp/message-confirmation/start/route";
import {POST as consume} from "@/app/api/external/v2/otp/message-confirmation/consume/route";
const tenantId="11111111-1111-4111-8111-111111111111",requestId="22222222-2222-4222-8222-222222222222",challengeId="33333333-3333-4333-8333-333333333333";
const scope={businessId:"44444444-4444-4444-8444-444444444444",integrationId:"55555555-5555-4555-8555-555555555555",
 channelId:"66666666-6666-4666-8666-666666666666",accountKey:"synthetic-pinned",destinationPhone:"201011111111"};
const integration={type:"DRVO_ERP",status:"ACTIVE",businessId:scope.businessId,integrationId:scope.integrationId};
const body={tenantId,requestId,phone:"201022222222",purpose:"LOGIN"};
const post=(data:unknown)=>new Request("http://localhost/mock-future",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer synthetic-test"},body:JSON.stringify(data)});
beforeEach(()=>{mocks.authenticate.mockResolvedValue(integration);mocks.capability.mockResolvedValue({available:true,tenantId,scope});
 mocks.start.mockResolvedValue({tenantId,requestId,challengeId,phone:body.phone,purpose:body.purpose,scope,createdAtMs:1,expiresAtMs:120001,message:"test"});
 mocks.consume.mockResolvedValue({status:"PENDING",verified:false});});
afterEach(()=>vi.clearAllMocks());
describe("canonical V2 route wiring — mocked future admission only",()=>{
 it("authenticates the OTP-scoped integration before strict requests dispatch to verified production functions",async()=>{
  expect(await (await capability(post({tenantId}))).json()).toEqual({available:true,tenantId,scope});
  expect(mocks.authenticate).toHaveBeenCalledWith("Bearer synthetic-test","otp");
  expect(mocks.capability).toHaveBeenCalledWith(integration,tenantId);
  expect((await start(post(body))).status).toBe(200);
  expect(mocks.start).toHaveBeenCalledWith({integration,...body});
  expect(await (await consume(post({...body,challengeId}))).json()).toEqual({status:"PENDING",verified:false});
  expect(mocks.consume).toHaveBeenCalledWith({integration,...body,challengeId});
 });
 it("rejects untrusted pair scope from all request bodies before invoking writer",async()=>{
  expect((await capability(post({tenantId,scope}))).status).toBe(400);
  expect((await start(post({...body,scope}))).status).toBe(400);
  expect((await consume(post({...body,challengeId,scope}))).status).toBe(400);
  expect(mocks.capability).not.toHaveBeenCalled();expect(mocks.start).not.toHaveBeenCalled();expect(mocks.consume).not.toHaveBeenCalled();
 });
});
