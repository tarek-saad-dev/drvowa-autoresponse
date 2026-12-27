import {describe,it,expect,vi,beforeEach} from "vitest";
const m=vi.hoisted(()=>({query:vi.fn()}));
vi.mock("@/lib/db",()=>({query:m.query,sql:{UniqueIdentifier:"uuid"}}));
import {previewExpirationBatch} from "@/modules/messaging/expiration-batch-preview";
const business="11111111-1111-4111-8111-111111111111";
const row={sampledRows:100,moreCandidates:1,textCandidates:70,mediaCandidates:40,activeAiRows:2,activeEscalationRows:3,unresolvedOutboundRows:5,sharedMediaRows:4,invalidMediaRows:1,derivedRows:2,queuedMediaRows:1,historicalFallbackRows:2,blockedRows:10,legacyAutomaticConfigured:1};
beforeEach(()=>vi.resetAllMocks());
describe("bounded expiry candidate preview",()=>{
 it("returns only advisory counts and never permits deletion",async()=>{
  m.query.mockResolvedValue({recordset:[row]});
  expect(await previewExpirationBatch(business)).toMatchObject({sampledRows:100,moreCandidates:true,blockedRows:10,authorizedRows:0,activationAllowed:false,legacyAutomaticConfigured:true});
  const [q,p]=m.query.mock.calls[0];expect(q).toContain("TOP (101)");expect(q).toContain("TOP (100)");expect(q).toContain("MAXDOP 1");expect(q).toContain("m.BusinessID=@businessId");expect(q).toContain("TblHumanEscalation");expect(q).toContain("UNCERTAIN");expect(q).toContain("TblPulseAiAssessment");expect(q).toContain("TblWhatsAppMediaPurge");expect(q).toContain("TextExpiredAtUtc IS NULL");expect(q).not.toMatch(/\b(DELETE|UPDATE|INSERT|MERGE)\b/i);expect(p[0].value).toBe(business);
 });
 it("rejects incomplete or inconsistent counts",async()=>{
  for(const bad of [null,{...row,sampledRows:101},{...row,blockedRows:0},{...row,moreCandidates:2}]){
   m.query.mockResolvedValueOnce({recordset:bad?[bad]:[]});await expect(previewExpirationBatch(business)).rejects.toThrow();
  }
 });
});
