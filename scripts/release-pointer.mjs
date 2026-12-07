// Atomic pointer transaction for a provisioned release layout. No CLI, systemd
// actions or production mutation by default. Caller owns restart/health fencing.
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
const SHA=/^[a-f0-9]{40}$/;
function requireSha(s){if(typeof s!=="string"||!SHA.test(s))throw Error("INVALID_RELEASE_SHA");}
function directory(p){const st=fs.lstatSync(p);if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(p)!==p)throw Error("INVALID_RELEASE_DIRECTORY");}
function verifyRelease(root,sha){
 requireSha(sha);const p=path.join(root,"releases",sha);directory(p);
 const fd=fs.openSync(path.join(p,".drvo-release-ready.json"),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size<1||st.size>4096)throw Error("INVALID_RELEASE_MARKER");
  const r=JSON.parse(fs.readFileSync(fd,"utf8"));
  if(r.sha!==sha||r.mode!=="BUILD_ONLY")throw Error("INVALID_RELEASE_MARKER");
 }finally{fs.closeSync(fd);}
}
function current(root){
 const p=path.join(root,"current");
 if(!fs.lstatSync(p).isSymbolicLink())throw Error("INVALID_RELEASE_POINTER");
 const target=fs.readlinkSync(p);
 const m=/^releases\/([a-f0-9]{40})$/.exec(target);
 if(!m)throw Error("INVALID_RELEASE_POINTER");
 return m[1];
}
function sync(root){const fd=fs.openSync(root,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function switchTo(root,from,to){
 if(current(root)!==from)throw Error("RELEASE_POINTER_CHANGED");
 const tmp=path.join(root,".current-"+randomUUID());let created=false;
 try{fs.symlinkSync("releases/"+to,tmp);created=true;fs.renameSync(tmp,path.join(root,"current"));created=false;sync(root);}
 finally{if(created)fs.unlinkSync(tmp);}
}
// Explicit positive JSON DB readiness: HTTP 200 alone is not sufficient.
export function readyResponse(status,body){
 return status===200&&body?.status==="ok"&&body?.database==="up";
}
export async function transactReleasePointer({root,expected,candidate,restartAndCheck}){
 requireSha(expected);requireSha(candidate);
 if(expected===candidate||typeof restartAndCheck!=="function"||!path.isAbsolute(root)||root==="/")throw Error("INVALID_RELEASE_TRANSACTION");
 directory(root);directory(path.join(root,"releases"));
 const st=fs.statSync(root);
 if(st.uid!==process.getuid?.()||(st.mode&0o022)!==0)throw Error("UNTRUSTED_RELEASE_ROOT");
 // Stale lock after process death is deliberately not auto-removed.
 const lock=path.join(root,".release-switch.lock");
 const fd=fs.openSync(lock,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);
 let needsReview=false;
 try{
  verifyRelease(root,expected);verifyRelease(root,candidate);
  if(current(root)!==expected)throw Error("RELEASE_POINTER_CHANGED");
  if(await restartAndCheck(expected,{phase:"preflight",restart:false})!==true)throw Error("ROLLBACK_BASELINE_UNVERIFIED");
  try{
   switchTo(root,expected,candidate);
   if(await restartAndCheck(candidate,{phase:"candidate",restart:true})!==true)throw Error("CANDIDATE_UNHEALTHY");
   if(current(root)!==candidate)throw Error("RELEASE_POINTER_CHANGED");
   return {status:"CANDIDATE_VERIFIED",active:candidate,rollback:expected};
  }catch{
   needsReview=true;
   // Check actual pointer even if rename succeeded but directory fsync failed.
   if(current(root)===candidate){
    try{
     switchTo(root,candidate,expected);
     if(await restartAndCheck(expected,{phase:"rollback",restart:true})!==true||current(root)!==expected)throw Error("ROLLBACK_UNVERIFIED");
    }catch{throw Error("ROLLBACK_UNVERIFIED_OPERATOR_REQUIRED");}
    needsReview=false;
    throw Error("CANDIDATE_FAILED_ROLLBACK_VERIFIED");
   }
   // Do not clobber another operator's pointer.
   throw Error("SWITCH_UNVERIFIED_OPERATOR_REQUIRED");
  }
 }finally{fs.closeSync(fd);if(!needsReview)fs.unlinkSync(lock); }
}
