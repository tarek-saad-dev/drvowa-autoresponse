import {describe,it,expect,vi,beforeEach} from "vitest";
const m=vi.hoisted(()=>({query:vi.fn()}));
vi.mock("@/lib/db",()=>({query:m.query,sql:{UniqueIdentifier:"uuid",NVarChar:(n:number)=>n}}));
import {listStorageDirectory} from "@/modules/platform-admin/storage-directory";
beforeEach(()=>vi.resetAllMocks());
describe("bounded storage directory",()=>{
 it("reads only business metadata and returns a lookahead cursor",async()=>{
  const rows=Array.from({length:26},(_,i)=>({BusinessID:"11111111-1111-4111-8111-"+String(i).padStart(12,"0"),Name:"Synthetic "+i,Slug:"synthetic-"+i,StorageBudgetGiB:null}));
  m.query.mockResolvedValue({recordset:rows});
  const r=await listStorageDirectory({search:" synthetic "});
  expect(r.items).toHaveLength(25);expect(r.nextAfter).toBe(rows[24].BusinessID);expect(r.search).toBe("synthetic");
  const [sql,params]=m.query.mock.calls[0];expect(sql).toContain("TOP(26)");expect(sql).not.toMatch(/TblMessage|TblContact|TblUser/);expect(params[0].value).toBe("synthetic");
  m.query.mockResolvedValue({recordset:[rows[25]]});
  expect(await listStorageDirectory({after:r.nextAfter!})).toMatchObject({nextAfter:null,items:[{businessId:rows[25].BusinessID}]});
  expect(m.query.mock.calls[1][1][1].value).toBe(rows[24].BusinessID);
 });
 it("rejects invalid cursor and budget",async()=>{
  await expect(listStorageDirectory({after:"invalid"})).rejects.toThrow();expect(m.query).not.toHaveBeenCalled();
  m.query.mockResolvedValue({recordset:[{BusinessID:"x",Name:"Synthetic",Slug:"synthetic",StorageBudgetGiB:2}]});
  await expect(listStorageDirectory()).rejects.toThrow("STORAGE_BUDGET_INVALID");
 });
});
