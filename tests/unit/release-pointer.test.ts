import {afterEach,describe,it,expect} from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {readyResponse,transactReleasePointer} from "../../scripts/release-pointer.mjs";
const a="a".repeat(40),b="b".repeat(40);
const roots:string[]=[];
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"drvo-release-test-"));roots.push(root);
 for(const sha of [a,b]){
  const dir=path.join(root,"releases",sha);fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,".drvo-release-ready.json"),JSON.stringify({sha,mode:"BUILD_ONLY"}));
 }
 fs.symlinkSync("releases/"+a,path.join(root,"current"));
 return root;
}
afterEach(()=>{for(const root of roots.splice(0))fs.rmSync(root,{recursive:true,force:true});});
describe("isolated release pointer transaction",()=>{
 it("requires positive database readiness rather than HTTP status alone",()=>{
  expect(readyResponse(200,{status:"ok",database:"down"})).toBe(false);
  expect(readyResponse(200,{status:"ok"})).toBe(false);
  expect(readyResponse(503,{status:"ok",database:"up"})).toBe(false);
  expect(readyResponse(200,{status:"ok",database:"up"})).toBe(true);
 });
 it("switches only after checking rollback baseline and preserves both releases",async()=>{
  const root=fixture(),calls:string[]=[];
  expect(await transactReleasePointer({root,expected:a,candidate:b,restartAndCheck:async(sha:string)=>{calls.push(sha);return true;}})).toMatchObject({status:"CANDIDATE_VERIFIED",active:b,rollback:a});
  expect(calls).toEqual([a,b]);expect(fs.readlinkSync(path.join(root,"current"))).toBe("releases/"+b);
  expect(fs.existsSync(path.join(root,"releases",a))).toBe(true);
 });
 it("restores the pointer and verifies old release on failure",async()=>{
  const root=fixture(),calls:string[]=[];
  await expect(transactReleasePointer({root,expected:a,candidate:b,restartAndCheck:async(sha:string)=>{calls.push(sha);return sha===a;}})).rejects.toThrow("CANDIDATE_FAILED_ROLLBACK_VERIFIED");
  expect(calls).toEqual([a,b,a]);expect(fs.readlinkSync(path.join(root,"current"))).toBe("releases/"+a);
 });
 it("never reports rollback success without positive verification",async()=>{
  const root=fixture();let calls=0;
  await expect(transactReleasePointer({root,expected:a,candidate:b,restartAndCheck:async()=>++calls===1})).rejects.toThrow("ROLLBACK_UNVERIFIED_OPERATOR_REQUIRED");
  expect(fs.existsSync(path.join(root,".release-switch.lock"))).toBe(true);
 });
 it("blocks unverified baseline and stale lock before switch",async()=>{
  const root=fixture();
  await expect(transactReleasePointer({root,expected:a,candidate:b,restartAndCheck:async()=>false})).rejects.toThrow("ROLLBACK_BASELINE_UNVERIFIED");
  expect(fs.readlinkSync(path.join(root,"current"))).toBe("releases/"+a);
  fs.writeFileSync(path.join(root,".release-switch.lock"),"fixture");
  await expect(transactReleasePointer({root,expected:a,candidate:b,restartAndCheck:async()=>true})).rejects.toThrow();
  expect(fs.readlinkSync(path.join(root,"current"))).toBe("releases/"+a);
 });
});
