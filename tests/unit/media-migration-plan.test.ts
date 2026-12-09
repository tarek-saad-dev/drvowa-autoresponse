import {describe,it,expect,vi,beforeEach} from "vitest";
const m=vi.hoisted(()=>({query:vi.fn()}));
vi.mock("@/lib/db",()=>({query:m.query,sql:{UniqueIdentifier:"uuid"}}));
import {classifyMigrationRow,planMediaMigrationBatch} from "@/modules/messaging/media-migration-plan";
const id="11111111-1111-4111-8111-111111111111";
const row={MessageID:id,MediaStorageKey:"a".repeat(64),MediaStorageBackend:"LOCAL",MediaSizeBytes:5,Digest:"b".repeat(64),MediaStoredAtUtc:new Date(),Current:1,Visible:1,Expired:0,Shared:0,Queued:0};
beforeEach(()=>vi.resetAllMocks());
describe("bounded media migration plan",()=>{
 it("requires current visible unique local manifest with checksum",()=>{
  expect(classifyMigrationRow(row).state).toBe("CANDIDATE_ONLY");
  for(const change of [{Current:0},{Visible:0},{Expired:1}])expect(classifyMigrationRow({...row,...change}).state).toBe("PRIVACY_BLOCKED");
  for(const change of [{Shared:1},{Queued:1}])expect(classifyMigrationRow({...row,...change}).state).toBe("REFERENCE_CONFLICT");
  expect(classifyMigrationRow({...row,MediaStorageBackend:"S3"}).state).toBe("BACKEND_UNSUPPORTED");
  for(const change of [{Digest:null},{MediaSizeBytes:0},{MediaStorageKey:"../x"},{MediaStoredAtUtc:null}])expect(classifyMigrationRow({...row,...change}).state).toBe("EVIDENCE_MISSING");
 });
 it("pages at most ten rows and never authorizes copying or mutation",async()=>{
  m.query.mockResolvedValue({recordset:Array.from({length:11},(_,i)=>({...row,MessageID:"11111111-1111-4111-8111-"+String(i).padStart(12,"0")}))});
  const result=await planMediaMigrationBatch(id);
  expect(result).toMatchObject({sampledRows:10,counts:{CANDIDATE_ONLY:10},nextAfter:"11111111-1111-4111-8111-000000000009",copyAuthorized:false,manifestSwitchAuthorized:false,sourceDeleteAuthorized:false});
  const [q,p]=m.query.mock.calls[0];expect(q).toContain("TOP(11)");expect(q).toContain("m.BusinessID=@businessId");expect(q).toContain("MAXDOP 1");expect(q).toContain("TRY_CONVERT(int,c.MediaSizeBytes)");expect(q).not.toMatch(/\b(DELETE|UPDATE|INSERT|MERGE)\b/i);expect(p[0].value).toBe(id);
  await expect(planMediaMigrationBatch(id,"invalid")).rejects.toThrow();expect(m.query).toHaveBeenCalledTimes(1);
 });
});
