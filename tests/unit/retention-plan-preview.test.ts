import {beforeEach,describe,expect,it,vi} from "vitest";
const db=vi.hoisted(()=>({query:vi.fn()}));
vi.mock("@/lib/db",()=>({query:db.query,sql:{UniqueIdentifier:"uuid",Int:"int"}}));
import {previewIndependentRetention} from "@/modules/messaging/privacy-center-service";
const id="11111111-1111-4111-8111-111111111111";
const zero={totalRows:0,textRows:0,textBytes:0,expiredTextRows:0,expiredTextBytes:0,mediaRows:0,declaredMediaBytes:0,expiredMediaRows:0,expiredDeclaredMediaBytes:0,mediaUnknownSizeRows:0,expiredMediaUnknownSizeRows:0,historicalFallbackRows:0};
describe("independent retention plan (read only)",()=>{
 beforeEach(()=>vi.resetAllMocks());
 it("uses independent cutoffs, historical fallback, tenant and WhatsApp scope",async()=>{
  const row={...zero,totalRows:10,textRows:8,textBytes:500,expiredTextRows:2,expiredTextBytes:100,mediaRows:5,declaredMediaBytes:200000,expiredMediaRows:3,expiredDeclaredMediaBytes:100000,mediaUnknownSizeRows:1,expiredMediaUnknownSizeRows:1,historicalFallbackRows:2};
  db.query.mockResolvedValue({recordset:[row]});
  expect(await previewIndependentRetention(id,90,30)).toEqual({...row,textDays:90,mediaDays:30,basis:"ORIGINAL_HISTORICAL_TIMESTAMP_OR_STORED"});
  expect(db.query).toHaveBeenCalledTimes(1);const [q,p]=db.query.mock.calls[0];
  for(const s of ["m.BusinessID=@businessId","ch.BusinessID=m.BusinessID","ch.Channel=N'WHATSAPP'","m.PrivacyPurgedAtUtc IS NULL","-@textDays","-@mediaDays","m.ProviderTimestampUtc<=m.CreatedAtUtc","DATALENGTH(m.TextContent)"])expect(q).toContain(s);
  expect(q).not.toMatch(/\b(DELETE|UPDATE|INSERT|MERGE)\b/i);
  expect(p.map((x:{value:unknown})=>x.value)).toEqual([id,90,30]);
 });
 it("returns real zero for empty aggregate and never invents missing metrics",async()=>{
  db.query.mockResolvedValueOnce({recordset:[zero]}).mockResolvedValueOnce({recordset:[]});
  expect(await previewIndependentRetention(id,7,365)).toMatchObject(zero);
  await expect(previewIndependentRetention(id,7,365)).rejects.toThrow("RETENTION_PREVIEW_UNAVAILABLE");
 });
 it("rejects invalid durations before any SQL",async()=>{
  await expect(previewIndependentRetention(id,0,30)).rejects.toThrow("INVALID_RETENTION_DAYS");
  await expect(previewIndependentRetention(id,90,31)).rejects.toThrow("INVALID_RETENTION_DAYS");
  expect(db.query).not.toHaveBeenCalled();
 });
});
