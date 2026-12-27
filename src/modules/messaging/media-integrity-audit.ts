// Read-only physical verification. No migration, deletion or manifest update.
import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {lstat,open,realpath} from "node:fs/promises";
import {isAbsolute,join} from "node:path";
import {MAX_MEDIA_BYTES,validMediaKey} from "./media-storage";

export const INTEGRITY_LIMIT=10;
export const INTEGRITY_BYTE_BUDGET=64*1024*1024;
const CHUNK=64*1024;
export type IntegrityReference={key:string;backend:string|null;declaredBytes:number|null;sha256:string|null;shared:boolean};
export type IntegrityReader={listReferences(limit:number):Promise<IntegrityReference[]>};
export async function auditMediaIntegrity(root:string,reader:IntegrityReader,{limit=INTEGRITY_LIMIT,byteBudget=INTEGRITY_BYTE_BUDGET}={}){
 if(!isAbsolute(root)||!Number.isInteger(limit)||limit<1||limit>INTEGRITY_LIMIT||!Number.isSafeInteger(byteBudget)||byteBudget<1||byteBudget>INTEGRITY_BYTE_BUDGET)throw Error("INVALID_INTEGRITY_SCOPE");
 const report={mode:"READ_ONLY_INTEGRITY_SAMPLE" as const,rootState:"UNAVAILABLE" as "UNAVAILABLE"|"AVAILABLE",
  referenceSampleTruncated:false,sampledRows:0,verifiedRows:0,verifiedBytes:0,bytesRead:0,
  invalidRows:0,sharedRows:0,missingRows:0,unsafeRows:0,unreadableRows:0,sizeMismatchRows:0,
  checksumMissingRows:0,checksumMismatchRows:0,changedRows:0,remoteNotVerifiedRows:0,budgetSkippedRows:0,
  byteBudget,limit,deletionAuthorized:false as const,physicalUsageComplete:false as const};
 try{const st=await lstat(root);if(!st.isDirectory()||st.isSymbolicLink()||await realpath(root)!==root)return report;}catch{return report;}
 report.rootState="AVAILABLE";
 const rows=await reader.listReferences(limit+1);
 if(rows.length>limit+1)throw Error("INTEGRITY_SAMPLE_INVALID");
 report.referenceSampleTruncated=rows.length>limit;
 const seen=new Set<string>();
 // At most ten sequential file opens; never follow a symlink, FIFO or device.
 for(const row of rows.slice(0,limit)){
  report.sampledRows++;
  if(!validMediaKey(row.key)){report.invalidRows++;continue;}
  if(row.backend==="S3"){report.remoteNotVerifiedRows++;continue;}
  if(row.backend!==null&&row.backend!=="LOCAL"){report.invalidRows++;continue;}
  if(row.shared||seen.has(row.key)){report.sharedRows++;continue;}
  seen.add(row.key);
  const file=join(root,row.key);
  let handle:Awaited<ReturnType<typeof open>>|undefined;
  try{
   const entry=await lstat(file);
   if(!entry.isFile()||entry.isSymbolicLink()||entry.nlink!==1){report.unsafeRows++;continue;}
   handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   const st=await handle.stat();
   if(!st.isFile()||st.nlink!==1){report.unsafeRows++;continue;}
   if(st.dev!==entry.dev||st.ino!==entry.ino){report.changedRows++;continue;}
   if(row.declaredBytes===null||!Number.isSafeInteger(row.declaredBytes)||row.declaredBytes<1||row.declaredBytes>MAX_MEDIA_BYTES){report.invalidRows++;continue;}
   if(st.size!==row.declaredBytes){report.sizeMismatchRows++;continue;}
   if(!row.sha256||!/^[a-f0-9]{64}$/.test(row.sha256)){report.checksumMissingRows++;continue;}
   if(st.size>byteBudget-report.bytesRead){report.budgetSkippedRows++;continue;}
   const digest=createHash("sha256");
   const buffer=Buffer.allocUnsafe(Math.min(CHUNK,st.size));
   let offset=0;
   while(offset<st.size){
    const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,st.size-offset),offset);
    if(bytesRead===0)break;
    offset+=bytesRead;report.bytesRead+=bytesRead;digest.update(buffer.subarray(0,bytesRead));
   }
   const after=await handle.stat(),current=await lstat(file);
   if(offset!==st.size||[after,current].some(x=>!x.isFile()||x.dev!==st.dev||x.ino!==st.ino||x.nlink!==1||x.size!==st.size||x.mtimeMs!==st.mtimeMs||x.ctimeMs!==st.ctimeMs)){report.changedRows++;continue;}
   if(digest.digest("hex")!==row.sha256){report.checksumMismatchRows++;continue;}
   report.verifiedRows++;report.verifiedBytes+=offset;
  }catch(e){
   const code=(e as NodeJS.ErrnoException)?.code;
   if(code==="ENOENT")report.missingRows++;
   else if(code==="ELOOP"||code==="ENOTDIR")report.unsafeRows++;
   else report.unreadableRows++;
  }finally{if(handle)await handle.close().catch(()=>{});}
 }
 return report;
}
