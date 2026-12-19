import {beforeEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({query:vi.fn(),trx:vi.fn(),trxQuery:vi.fn(),execute:vi.fn(),lock:vi.fn()}));
vi.mock("@/lib/db",()=>({query:m.query,withTransaction:m.trx,sql:{UniqueIdentifier:"uuid",Int:"int"}}));
vi.mock("@/modules/messaging/privacy-storage-lock",()=>({lockPrivacyStorage:m.lock}));
import {getIndependentRetentionPlan,saveIndependentRetentionPlan,previewSavedPlanPreflight,independentRetentionPlanSchema} from "@/modules/messaging/independent-retention-plan";
const id="11111111-1111-4111-8111-111111111111",row={PlannedTextDays:90,PlannedMediaDays:30,IndependentPlanUpdatedAtUtc:new Date("2026-12-07T00:00:00Z"),RetentionDays:7,AutomaticEnabledAtUtc:new Date("2026-12-07T00:00:00Z")};
beforeEach(()=>{vi.resetAllMocks();m.trx.mockImplementation(async(fn)=>fn({query:m.trxQuery,execute:m.execute}));});
describe("independent retention plan",()=>{
 it("has no implicit default or consent",async()=>{
  m.query.mockResolvedValue({recordset:[]});
  expect(await getIndependentRetentionPlan(id)).toEqual({textDays:null,mediaDays:null,savedAtUtc:null,policyVersion:null,intentRecordedAtUtc:null,intentState:"NOT_RECORDED",mode:"PLAN_ONLY",automatic:false,activationAllowed:false,legacyAutomaticConfigured:false});
  expect(await previewSavedPlanPreflight(id)).toMatchObject({preflight:null});
  expect(m.trx).not.toHaveBeenCalled();
 });
 it("saves only plan fields, under the existing privacy lock, without modifying legacy consent",async()=>{
  m.trxQuery.mockResolvedValue({recordset:[row]});
  expect(await saveIndependentRetentionPlan(id,{textDays:90,mediaDays:30})).toMatchObject({textDays:90,mediaDays:30,mode:"PLAN_ONLY",automatic:false,legacyAutomaticConfigured:true});
  expect(m.lock).toHaveBeenCalledWith(expect.anything(),id);
  const [q,p]=m.execute.mock.calls[0];expect(q).not.toContain("AutomaticEnabledAtUtc");expect(q).toContain("IndependentPolicyVersion=NEWID()");expect(q).toContain("IndependentIntentAtUtc=NULL");expect(q).not.toMatch(/\bRetentionDays\s*=/);
  expect(p.map((x:{value:unknown})=>x.value)).toEqual([id,90,30]);
 });
 it("rejects activation, invalid days, or client tenant identifiers",async()=>{
  for(const x of [{textDays:90,mediaDays:30,automatic:true},{textDays:0,mediaDays:30},{textDays:90,mediaDays:30,businessId:id}]){
   expect(independentRetentionPlanSchema.safeParse(x).success).toBe(false);
  }
  expect(m.trx).not.toHaveBeenCalled();
 });
 it("reports known AI blockers but never labels other candidates safe to delete",async()=>{
  m.query.mockResolvedValueOnce({recordset:[row]}).mockResolvedValueOnce({recordset:[{textCandidates:5,mediaCandidates:8,textBlockedByAi:2,mediaBlockedByAi:3,historicalFallbackRows:0}]});
  expect(await previewSavedPlanPreflight(id)).toMatchObject({preflight:{textCandidates:5,mediaCandidates:8,textBlockedByAi:2,mediaBlockedByAi:3,activationAllowed:false}});
  const [q,p]=m.query.mock.calls[1];expect(q).toContain("j.BusinessID=m.BusinessID");expect(q).toContain("m.BusinessID=@businessId");expect(q).not.toMatch(/\b(DELETE|UPDATE|INSERT|MERGE)\b/i);expect(p.map((x:{value:unknown})=>x.value)).toEqual([id,90,30]);
 });
});
