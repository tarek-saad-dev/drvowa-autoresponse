import { lstat, opendir } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { validMediaKey } from "./media-storage";

export const AUDIT_LIMIT=2000;
const MAX_AGE_MS=24*60*60_000;
export type MediaReference={key:string;declaredBytes:number|null};
export type MediaInventoryReader={
 // Must include ALL physical message references, including hidden rows.
 listReferences(limit:number):Promise<MediaReference[]>;
 findReferencedKeys(keys:string[]):Promise<Set<string>>;
};
export async function auditMediaInventory(root:string,reader:MediaInventoryReader,{limit=AUDIT_LIMIT,now=Date.now(),explicitRoot=false}={}){
 if(!Number.isInteger(limit)||limit<1||limit>AUDIT_LIMIT||!isAbsolute(root))throw Error("INVALID_MEDIA_AUDIT_SCOPE");
 const report={
  rootConfigured:explicitRoot,rootState:"UNAVAILABLE" as "UNAVAILABLE"|"AVAILABLE",
  referenceSampleTruncated:false,directorySampleTruncated:false,
  referenceRows:0,matchingReferences:0,missingReferences:0,invalidReferences:0,unsafeReferences:0,unreadableReferences:0,
  sizeMismatchReferences:0,unknownDeclaredSizeReferences:0,
  scannedEntries:0,publishedFiles:0,publishedBytes:0,referencedFiles:0,unreferencedFiles:0,
  unreferencedBytes:0,olderUnreferencedFiles:0,olderUnreferencedBytes:0,
  stageDirectories:0,olderStageDirectories:0,legacyTemporaryFiles:0,unexpectedEntries:0,unreadableEntries:0,
 };
 // Root absence is not equivalent to all files missing. Do not create it.
 try{const st=await lstat(root);if(!st.isDirectory()||st.isSymbolicLink())return report;}
 catch{return report;}
 report.rootState="AVAILABLE";
 const refs=await reader.listReferences(limit+1);
 report.referenceSampleTruncated=refs.length>limit;
 for(const ref of refs.slice(0,limit)){
  report.referenceRows++;
  if(!validMediaKey(ref.key)){report.invalidReferences++;continue;}
  if(ref.declaredBytes===null)report.unknownDeclaredSizeReferences++;
  try{
   const s=await lstat(join(root,ref.key));
   if(!s.isFile()||s.isSymbolicLink()){report.unsafeReferences++;continue;}
   report.matchingReferences++;
   if(ref.declaredBytes!==null&&s.size!==ref.declaredBytes)report.sizeMismatchReferences++;
  }catch(error){
   if((error as NodeJS.ErrnoException)?.code==="ENOENT")report.missingReferences++;
   else report.unreadableReferences++;
  }
 }
 // Directory iteration never loads the whole directory into memory.
 // No file bodies, customer identifiers or paths are returned or logged.
 type ObjectEntry={key:string;size:number;old:boolean};
 let objects:ObjectEntry[]=[];
 async function flush(){
  if(!objects.length)return;
  const known=await reader.findReferencedKeys(objects.map(o=>o.key));
  for(const o of objects){
   if(known.has(o.key))report.referencedFiles++;
   else{
    report.unreferencedFiles++;report.unreferencedBytes+=o.size;
    if(o.old){report.olderUnreferencedFiles++;report.olderUnreferencedBytes+=o.size;}
   }
  }
  objects=[];
 }
 const dir=await opendir(root);
 for await(const entry of dir){
  if(report.scannedEntries>=limit){report.directorySampleTruncated=true;break;}
  report.scannedEntries++;
  try{
   const s=await lstat(join(root,entry.name));
   const old=Number.isFinite(s.mtimeMs)&&s.mtimeMs<now-MAX_AGE_MS;
   if(validMediaKey(entry.name)&&s.isFile()&&!s.isSymbolicLink()){
    report.publishedFiles++;report.publishedBytes+=s.size;
    objects.push({key:entry.name,size:s.size,old});
   }else if(/^\.upload-[A-Za-z0-9]{6}$/.test(entry.name)&&s.isDirectory()&&!s.isSymbolicLink()){
    report.stageDirectories++;if(old)report.olderStageDirectories++;
   }else if(/^\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry.name)&&s.isFile()){
    report.legacyTemporaryFiles++;
   }else report.unexpectedEntries++;
  }catch{report.unreadableEntries++;}
  if(objects.length>=100)await flush();
 }
 await flush();
 return report;
}
