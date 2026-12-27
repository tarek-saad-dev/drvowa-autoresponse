import {beforeEach,afterEach,describe,it,expect} from "vitest";
import {createHash} from "node:crypto";
import {mkdtemp,rm,writeFile,symlink,link,readdir,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {auditMediaIntegrity,type IntegrityReference} from "@/modules/messaging/media-integrity-audit";
let root:string;
const key=(n:number)=>n.toString(16).repeat(64);
const digest=createHash("sha256").update("hello").digest("hex");
const row=(n:number,change:Partial<IntegrityReference>={}):IntegrityReference=>({key:key(n),backend:null,declaredBytes:5,sha256:digest,shared:false,...change});
const reader=(rows:IntegrityReference[])=>({listReferences:async()=>rows});
beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),"drvo-integrity-"));});
afterEach(async()=>{await rm(root,{recursive:true,force:true});});
describe("bounded read-only media integrity sample",()=>{
 it("distinguishes actual verified bytes, checksum mismatch, legacy gap, size and missing files",async()=>{
  await writeFile(join(root,key(1)),"hello");await writeFile(join(root,key(2)),"other");await writeFile(join(root,key(3)),"hello");await writeFile(join(root,key(4)),"shorter");
  const before=await readdir(root);
  const r=await auditMediaIntegrity(root,reader([row(1),row(2),row(3,{sha256:null}),row(4),row(5)]));
  expect(r).toMatchObject({sampledRows:5,verifiedRows:1,verifiedBytes:5,bytesRead:10,checksumMismatchRows:1,checksumMissingRows:1,sizeMismatchRows:1,missingRows:1,deletionAuthorized:false,physicalUsageComplete:false});
  expect(await readdir(root)).toEqual(before);expect(await readFile(join(root,key(2)),"utf8")).toBe("other");expect(JSON.stringify(r)).not.toContain(key(1));
 });
 it("blocks symlinks, hardlinks, duplicate keys, unknown backends and remote reads",async()=>{
  await writeFile(join(root,key(1)),"hello");await symlink(join(root,key(1)),join(root,key(2)));await link(join(root,key(1)),join(root,key(3)));await writeFile(join(root,key(4)),"hello");
  expect(await auditMediaIntegrity(root,reader([row(2),row(3),row(4),row(4),row(5,{backend:"S3"}),row(6,{backend:"unknown"}),row(7,{shared:true})]))).toMatchObject({unsafeRows:2,verifiedRows:1,sharedRows:2,remoteNotVerifiedRows:1,invalidRows:1,bytesRead:5});
 });
 it("enforces byte and row budgets, rejects missing roots without SQL",async()=>{
  await writeFile(join(root,key(1)),"hello");await writeFile(join(root,key(2)),"hello");
  expect(await auditMediaIntegrity(root,reader([row(1),row(2),row(3)]),{limit:2,byteBudget:5})).toMatchObject({verifiedRows:1,budgetSkippedRows:1,bytesRead:5,referenceSampleTruncated:true});
  expect(await auditMediaIntegrity(join(root,"absent"),{listReferences:async()=>{throw Error("must not query");}})).toMatchObject({rootState:"UNAVAILABLE",sampledRows:0});
 });
});
