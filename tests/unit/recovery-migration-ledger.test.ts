import {describe,it,expect} from "vitest";
import {pendingMigrationVersions} from "../../scripts/recovery-evidence.mjs";
const versions=Array.from({length:124},(_,i)=>i+1).filter(n=>n<48||n>89).map(n=>String(n).padStart(3,"0"));
const files=versions.map(v=>v+"_fixture.sql");
const rows=versions.filter(v=>Number(v)<=116).map(v=>({Version:v,Name:"fixture"}));
describe("production migration ledger gate",()=>{
 it("accepts exact prefix and historical reserved gap; returns 117 through 124",()=>{
  expect(pendingMigrationVersions(files,rows)).toEqual(["117","118","119","120","121","122","123","124"]);
  expect(pendingMigrationVersions([...files].reverse(),[...rows].reverse())).toHaveLength(8);
  expect(pendingMigrationVersions(files,versions.map(v=>({Version:v,Name:"fixture"})))).toEqual([]);
 });
 it("rejects missing or renamed applied migrations, including dropped tail",()=>{
  expect(()=>pendingMigrationVersions(files.filter(f=>!f.startsWith("116_")),rows)).toThrow();
  expect(()=>pendingMigrationVersions(files.map(f=>f.startsWith("116_")?"116_other.sql":f),rows)).toThrow("MIGRATION_LEDGER_MISMATCH");
  expect(()=>pendingMigrationVersions(files.filter(f=>Number(f.slice(0,3))<116),rows)).toThrow("MIGRATION_LEDGER_MISMATCH");
 });
 it("rejects missing candidate or ledger versions and duplicates",()=>{
  expect(()=>pendingMigrationVersions(files.filter(f=>!f.startsWith("117_")),rows)).toThrow("MIGRATION_CANDIDATE_GAP");
  expect(()=>pendingMigrationVersions(files,rows.filter(r=>r.Version!=="115"))).toThrow("MIGRATION_LEDGER_GAP");
  expect(()=>pendingMigrationVersions([...files,"117_conflict.sql"],rows)).toThrow("MIGRATION_CANDIDATE_INVALID");
  expect(()=>pendingMigrationVersions([...files,"048_unapproved.sql"],rows)).toThrow("MIGRATION_RESERVED_VERSION");
  expect(()=>pendingMigrationVersions(files,[...rows,rows[0]])).toThrow("MIGRATION_LEDGER_INVALID");
  expect(()=>pendingMigrationVersions(files,[])).toThrow("MIGRATION_LEDGER_UNAVAILABLE");
 });
});
