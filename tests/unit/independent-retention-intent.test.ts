import {describe,it,expect,vi,beforeEach} from "vitest";
const m=vi.hoisted(()=>({trx:vi.fn(),query:vi.fn(),execute:vi.fn(),lock:vi.fn()}));
vi.mock("@/lib/db",()=>({query:vi.fn(),withTransaction:m.trx,sql:{UniqueIdentifier:"uuid"}}));
vi.mock("@/modules/messaging/privacy-storage-lock",()=>({lockPrivacyStorage:m.lock}));
import {retentionIntentSchema,changeRetentionIntent} from "@/modules/messaging/independent-retention-intent";
const business="11111111-1111-4111-8111-111111111111",actor="22222222-2222-4222-8222-222222222222",version="33333333-3333-4333-8333-333333333333";
const input={action:"RECORD_INTENT" as const,policyVersion:version,acknowledgement:"FUTURE_EXPIRATION_NOT_ACTIVE" as const};
const row={IndependentPolicyVersion:version,IndependentIntentAtUtc:null,IndependentIntentOwnerActive:false,PlannedTextDays:30,PlannedMediaDays:90,AutomaticEnabledAtUtc:null};
beforeEach(()=>{vi.resetAllMocks();m.trx.mockImplementation(async(fn)=>fn({query:m.query,execute:m.execute}));});
describe("versioned owner intent",()=>{
 it("rejects implicit approval or client tenant identity",()=>{
  for(const bad of [{...input,automatic:true},{...input,businessId:business},{...input,acknowledgement:true},{action:"ACTIVATE",policyVersion:version}])expect(retentionIntentSchema.safeParse(bad).success).toBe(false);
 });
 it("rechecks ownership and refuses stale versions before writes",async()=>{
  m.query.mockResolvedValueOnce({recordset:[]});
  await expect(changeRetentionIntent(business,actor,input)).rejects.toThrow("Owner membership required");
  m.query.mockResolvedValueOnce({recordset:[{Allowed:1}]}).mockResolvedValueOnce({recordset:[{...row,IndependentPolicyVersion:actor}]});
  await expect(changeRetentionIntent(business,actor,input)).rejects.toThrow("RETENTION_POLICY_CHANGED");
  expect(m.execute).not.toHaveBeenCalled();
 });
 it("records only inactive intent with CAS and revokes by rotating version",async()=>{
  m.query.mockResolvedValueOnce({recordset:[{Allowed:1}]}).mockResolvedValueOnce({recordset:[row]}).mockResolvedValueOnce({recordset:[{...row,IndependentIntentAtUtc:new Date(),IndependentIntentOwnerActive:true}]});
  m.execute.mockResolvedValueOnce(1);
  expect(await changeRetentionIntent(business,actor,input)).toMatchObject({intentState:"RECORDED_NOT_ACTIVE",activationAllowed:false,automatic:false});
  expect(m.lock).toHaveBeenCalledWith(expect.anything(),business);
  expect(m.execute.mock.calls[0][0]).toContain("IndependentPolicyVersion=@version");
  m.query.mockResolvedValueOnce({recordset:[{Allowed:1}]}).mockResolvedValueOnce({recordset:[row]}).mockResolvedValueOnce({recordset:[{...row,IndependentPolicyVersion:actor}]});
  m.execute.mockResolvedValueOnce(1);
  expect(await changeRetentionIntent(business,actor,{action:"REVOKE_INTENT",policyVersion:version})).toMatchObject({intentState:"NOT_RECORDED",policyVersion:actor});
  expect(m.execute.mock.calls[1][0]).toContain("IndependentPolicyVersion=NEWID()");
 });
});
