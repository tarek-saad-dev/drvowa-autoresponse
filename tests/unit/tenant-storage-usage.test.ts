import {describe,it,expect,vi,beforeEach} from "vitest";
const m=vi.hoisted(()=>({query:vi.fn(),trx:vi.fn(),tquery:vi.fn(),execute:vi.fn(),audit:vi.fn(),lock:vi.fn()}));
vi.mock("@/lib/db",()=>({query:m.query,withTransaction:m.trx,sql:{UniqueIdentifier:"uuid",Int:"int"}}));
vi.mock("@/modules/audit/service",()=>({writeAuditEvent:m.audit}));
vi.mock("@/modules/messaging/privacy-storage-lock",()=>({lockPrivacyStorage:m.lock}));
import {reserveMediaStage} from "@/modules/messaging/media-stage-reservations";
import {getTenantStorageUsage,setTenantStorageBudget} from "@/modules/messaging/tenant-storage-usage";
const id="11111111-1111-4111-8111-111111111111",actor="22222222-2222-4222-8222-222222222222";
const row={budgetGiB:1,messageRows:2,textBytes:50,mediaRows:2,declaredMediaBytes:20,mediaUnknownSizeRows:1,checksumRecordedRows:1,pendingPurgeRows:1};
beforeEach(()=>{vi.resetAllMocks();m.trx.mockImplementation(async(fn)=>fn({query:m.tquery,execute:m.execute}));});
describe("tenant storage accounting",()=>{
 it("reports logical usage and unknown bytes without enforcing a quota",async()=>{
  m.query.mockResolvedValue({recordset:[row]});
  expect(await getTenantStorageUsage(id)).toMatchObject({knownBytes:70,enforced:false,physicalUsageVerified:false,measurementComplete:false,assessment:{state:"UNKNOWN"}});
  expect(m.query.mock.calls[0][0]).toContain("m.BusinessID=@businessId");
  expect(m.query.mock.calls[0][0]).not.toMatch(/\b(DELETE|UPDATE|INSERT|MERGE)\b/i);
  m.query.mockResolvedValue({recordset:[{...row,budgetGiB:null}]});
  expect(await getTenantStorageUsage(id)).toMatchObject({assessment:null,budgetGiB:null});
 });
 it("reports tenant-only concurrent reservations without additional SQL or guaranteed headroom",async()=>{
  const a=reserveMediaStage(128,id),b=reserveMediaStage(256,actor);
  try{
   m.query.mockResolvedValue({recordset:[row]});
   expect(await getTenantStorageUsage(id)).toMatchObject({uploadReservations:{activeUploads:1,reservedBytes:128,distributed:false},uploadProjection:{projectedKnownBytes:198,estimatedHeadroomBytes:null,enforced:false,guaranteedHeadroom:false}});
   expect(m.query).toHaveBeenCalledTimes(1);
  }finally{a?.release();b?.release();}
 });
 it("rejects malformed usage",async()=>{
  m.query.mockResolvedValue({recordset:[{...row,mediaRows:3}]});await expect(getTenantStorageUsage(id)).rejects.toThrow();
 });
 it("changes only budget, with audit in same transaction",async()=>{
  m.tquery.mockResolvedValueOnce({recordset:[{BusinessID:id}]}).mockResolvedValueOnce({recordset:[{StorageBudgetGiB:1}]});
  expect(await setTenantStorageBudget(id,actor,5,"Approved advisory budget")).toMatchObject({budgetGiB:5,enforced:false});
  expect(m.lock).toHaveBeenCalled();expect(m.execute.mock.calls[0][0]).not.toContain("AutomaticEnabledAtUtc");
  expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({businessId:id,actorUserId:actor,action:"WHATSAPP_STORAGE_BUDGET_CHANGED"}),expect.anything());
  await expect(setTenantStorageBudget(id,actor,0,"invalid")).rejects.toThrow();
 });

 it("rejects stale budget changes before writing or auditing",async()=>{
  m.tquery.mockResolvedValueOnce({recordset:[{BusinessID:id}]}).mockResolvedValueOnce({recordset:[{StorageBudgetGiB:5}]});
  await expect(setTenantStorageBudget(id,actor,10,"Stale edit",1)).rejects.toThrow("STORAGE_BUDGET_CHANGED");
  expect(m.execute).not.toHaveBeenCalled();expect(m.audit).not.toHaveBeenCalled();
 });
});
