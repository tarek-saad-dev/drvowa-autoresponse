import {beforeEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({query:vi.fn(),preview:vi.fn()}));
vi.mock("@/lib/db",()=>({query:m.query,sql:{UniqueIdentifier:"uuid"}}));
vi.mock("@/modules/messaging/expiration-batch-preview",()=>({previewExpirationBatch:m.preview}));
import {createIndependentExpirationShadow} from "@/modules/messaging/independent-expiration-shadow";
const a="11111111-1111-4111-8111-111111111111",b="22222222-2222-4222-8222-222222222222";
beforeEach(()=>{vi.resetAllMocks();m.preview.mockResolvedValue({sampledRows:100,moreCandidates:true,textCandidates:100,mediaCandidates:20,blockedRows:10,derivedRows:2,queuedMediaRows:1,legacyAutomaticConfigured:false});});
describe("independent expiry shadow scheduler",()=>{
 it("disabled by default, no query",async()=>{
  const shadow=createIndependentExpirationShadow({enabled:()=>false});
  expect(await shadow.tick()).toBeNull();expect(m.query).not.toHaveBeenCalled();
 });
 it("only one sample every fifteen minutes, advances cursor and wraps",async()=>{
  let t=0;const s=createIndependentExpirationShadow({now:()=>t,enabled:()=>true});
  m.query.mockResolvedValueOnce({recordset:[{BusinessID:a}]}).mockResolvedValueOnce({recordset:[{BusinessID:b}]}).mockResolvedValueOnce({recordset:[]}).mockResolvedValueOnce({recordset:[{BusinessID:a}]});
  const r=await s.tick();expect(r).toMatchObject({mode:"SHADOW_ONLY",sampledRows:100,authorizedRows:0,expiredRows:0,deletedFiles:0,activationAllowed:false});expect(JSON.stringify(r)).not.toContain(a);
  expect(await s.tick()).toBeNull();expect(m.query).toHaveBeenCalledTimes(1);
  t+=900000;await s.tick();expect(m.query.mock.calls[1][1][0].value).toBe(a);
  t+=900000;expect(await s.tick()).toBeNull();t+=900000;await s.tick();expect(m.query.mock.calls[3][1][0].value).toBeNull();
  expect(m.preview.mock.calls.map(x=>x[0])).toEqual([a,b,a]);
  const q=m.query.mock.calls[0][0];expect(q).toContain("TOP(1)");expect(q).toContain("IndependentIntentAtUtc IS NOT NULL");expect(q).toContain("MAXDOP 1");expect(q).not.toMatch(/\b(DELETE|UPDATE|INSERT|MERGE)\b/i);
 });
 it("does not overlap and advances past failed tenant",async()=>{
  let t=0;const s=createIndependentExpirationShadow({now:()=>t,enabled:()=>true});
  let resolve:(v:unknown)=>void=()=>{};m.query.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  m.preview.mockRejectedValueOnce(Error("fixture"));
  const pending=s.tick();const observed=expect(pending).rejects.toThrow("fixture");
  t+=900000;expect(await s.tick()).toBeNull();resolve({recordset:[{BusinessID:a}]});await observed;
  m.query.mockResolvedValueOnce({recordset:[{BusinessID:b}]});await s.tick();expect(m.query.mock.calls[1][1][0].value).toBe(a);
 });
});
