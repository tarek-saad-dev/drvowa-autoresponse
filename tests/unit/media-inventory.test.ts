import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {mkdtemp,mkdir,writeFile,rm,symlink,utimes,readdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {auditMediaInventory} from "@/modules/messaging/media-inventory";
let root:string;
const a="a".repeat(64),b="b".repeat(64),c="c".repeat(64),d="d".repeat(64);
beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),"drvo-media-audit-"));});
afterEach(async()=>{await rm(root,{recursive:true,force:true});});
describe("read-only bounded media inventory",()=>{
 it("reports mismatched, missing, unsafe, unreferenced and aged staging entries without deleting",async()=>{
  await writeFile(join(root,a),"hello");
  await writeFile(join(root,b),"orphan");
  await symlink(join(root,a),join(root,c));
  await mkdir(join(root,".upload-abcdef"));
  const old=new Date(Date.now()-48*3600_000);
  await utimes(join(root,b),old,old);await utimes(join(root,".upload-abcdef"),old,old);
  const before=await readdir(root);
  const reader={listReferences:vi.fn(async()=>[{key:a,declaredBytes:4},{key:c,declaredBytes:null},{key:d,declaredBytes:1},{key:"../other",declaredBytes:0}]),findReferencedKeys:vi.fn(async()=>new Set([a]))};
  const r=await auditMediaInventory(root,reader,{explicitRoot:true});
  expect(r).toMatchObject({rootState:"AVAILABLE",referenceRows:4,matchingReferences:1,missingReferences:1,invalidReferences:1,unsafeReferences:1,sizeMismatchReferences:1,unknownDeclaredSizeReferences:1,publishedFiles:2,publishedBytes:11,referencedFiles:1,unreferencedFiles:1,unreferencedBytes:6,olderUnreferencedFiles:1,stageDirectories:1,olderStageDirectories:1,unexpectedEntries:1});
  expect(await readdir(root)).toEqual(before);
  expect(JSON.stringify(r)).not.toContain(a);
 });
 it("marks both sides truncated rather than claiming complete coverage",async()=>{
  await writeFile(join(root,a),"1");await writeFile(join(root,b),"2");
  const reader={listReferences:vi.fn(async()=>[{key:a,declaredBytes:1},{key:b,declaredBytes:1}]),findReferencedKeys:vi.fn(async(keys:string[])=>new Set(keys))};
  const r=await auditMediaInventory(root,reader,{limit:1});
  expect(r).toMatchObject({referenceSampleTruncated:true,directorySampleTruncated:true,referenceRows:1,scannedEntries:1,unreferencedFiles:0});
  expect(reader.listReferences).toHaveBeenCalledWith(2);
 });
 it("does not create missing roots or claim references are missing",async()=>{
  const reader={listReferences:vi.fn(),findReferencedKeys:vi.fn()};
  expect(await auditMediaInventory(join(root,"missing"),reader)).toMatchObject({rootState:"UNAVAILABLE",missingReferences:0});
  expect(reader.listReferences).not.toHaveBeenCalled();expect(await readdir(root)).toEqual([]);
 });
 it("fails closed when SQL evidence is unavailable",async()=>{
  await writeFile(join(root,a),"1");
  await expect(auditMediaInventory(root,{listReferences:async()=>[],findReferencedKeys:async()=>{throw Error("DB unavailable");}})).rejects.toThrow();
  expect(await readdir(root)).toEqual([a]);
 });
});
