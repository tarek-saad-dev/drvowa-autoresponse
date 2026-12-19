// Synthetic fixture only. No production route or command. The source must be
// a private immutable test file, and the destination an injected test adapter.
import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {open,lstat,realpath} from "node:fs/promises";
import {join} from "node:path";
import {MAX_MEDIA_BYTES,validMediaKey} from "../../src/modules/messaging/media-storage";
import type {CopyCandidate} from "../../src/modules/messaging/media-migration-plan";
import type {ObjectMediaStore} from "../../src/modules/messaging/object-media-store";

export async function rehearseMediaCopy(root:string,candidate:CopyCandidate,remote:Pick<ObjectMediaStore,"publishVerified">){
 if(process.env.CI!=="true"||!/^\/tmp\/drvo-object-wire\.[A-Za-z0-9]+$/.test(root)||await realpath(root)!==root)throw Error("SYNTHETIC_ONLY");
 const dir=await lstat(root);
 if(!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o077)!==0)throw Error("SYNTHETIC_ROOT_UNSAFE");
 const {key,size,sha256}=candidate;
 if(!validMediaKey(key)||!Number.isSafeInteger(size)||size<1||size>MAX_MEDIA_BYTES||!/^[a-f0-9]{64}$/.test(sha256))throw Error("COPY_MANIFEST_INVALID");
 const file=join(root,key);
 const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=await handle.stat();
  if(!before.isFile()||before.nlink!==1||before.size!==size||(before.mode&0o077)!==0)throw Error("COPY_SOURCE_INVALID");
  const hash=createHash("sha256");let count=0;
  for await(const chunk of handle.createReadStream({autoClose:false,highWaterMark:64*1024})){
   count+=chunk.length;if(count>size)throw Error("COPY_SOURCE_CHANGED");hash.update(chunk);
  }
  if(count!==size||hash.digest("hex")!==sha256)throw Error("COPY_SOURCE_MISMATCH");
  const result=await remote.publishVerified(key,file,size,sha256);
  const after=await lstat(file);
  if(after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw Error("COPY_SOURCE_CHANGED");
  return {status:"COPY_VERIFIED_ONLY" as const,created:result.created,manifestChanged:false as const,sourceDeleted:false as const};
 }finally{await handle.close().catch(()=>{});}
}
