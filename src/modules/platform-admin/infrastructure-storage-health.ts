import {lstat,statfs} from "node:fs/promises";
import {isAbsolute} from "node:path";
import {collectDataHealth} from "@/modules/reliability/data-health";
import {evaluateDataHealth} from "@/modules/reliability/data-health-policy";
import {INTEGRITY_LIMIT,INTEGRITY_BYTE_BUDGET} from "@/modules/messaging/media-integrity-audit";
import {collectMediaInventory,collectMediaIntegrity} from "@/modules/messaging/media-inventory-db";
import {ConflictError} from "@/lib/tenancy/errors";

export const ADMIN_MEDIA_SAMPLE_LIMIT=200;
let running=false;
async function exclusive<T>(work:()=>Promise<T>):Promise<T>{
 if(running)throw new ConflictError("STORAGE_CHECK_IN_PROGRESS");
 running=true;
 try{return await work();}finally{running=false;}
}
function explicitRoot(){const root=process.env.DRVO_MEDIA_STORAGE_DIR;return root&&isAbsolute(root)?root:null;}
async function mediaFilesystem(){
 const root=explicitRoot();
 if(!root)return null;
 try{
  const st=await lstat(root);
  if(!st.isDirectory()||st.isSymbolicLink())return null;
  const f=await statfs(root);
  const totalMiB=Math.floor(f.blocks*f.bsize/1048576),availableMiB=Math.floor(f.bavail*f.bsize/1048576);
  if(!Number.isSafeInteger(totalMiB)||!Number.isSafeInteger(availableMiB)||totalMiB<=0||availableMiB<0||availableMiB>totalMiB)return null;
  return {totalMiB,availableMiB};
 }catch{return null;}
}
export async function inspectInfrastructureStorage(){
 return exclusive(async()=>{
  const evidence=await collectDataHealth();
  const mediaDisk=await mediaFilesystem();
  return {sampledAtUtc:new Date().toISOString(),...evidence,...evaluateDataHealth(evidence),mediaDisk,
   recoveryProof:"NOT_VERIFIED_BY_THIS_CHECK" as const,backupVerification:"METADATA_ONLY_NOT_RESTORE_PROOF" as const,
   scope:"APP_PROCESS_AND_SQL_METADATA" as const};
 });
}
export async function inspectInfrastructureMedia(){
 return exclusive(async()=>{
  if(!explicitRoot())return {sampledAtUtc:new Date().toISOString(),sampleLimit:ADMIN_MEDIA_SAMPLE_LIMIT,status:"UNAVAILABLE" as const,inventory:null};
  // No fallback root in the web path. Reuse the existing read-only bounded audit.
  const inventory=await collectMediaInventory(ADMIN_MEDIA_SAMPLE_LIMIT);
  return {sampledAtUtc:new Date().toISOString(),sampleLimit:ADMIN_MEDIA_SAMPLE_LIMIT,
   status:inventory.rootState!=="AVAILABLE"?"UNAVAILABLE" as const:
    inventory.referenceSampleTruncated||inventory.directorySampleTruncated?"PARTIAL" as const:"SAMPLED" as const,inventory};
 });
}

export async function inspectInfrastructureIntegrity(){
 return exclusive(async()=>{
  const scope={sampleLimit:INTEGRITY_LIMIT,byteBudget:INTEGRITY_BYTE_BUDGET,recoveryProof:"NOT_VERIFIED_BY_THIS_CHECK" as const};
  if(!explicitRoot())return {...scope,sampledAtUtc:new Date().toISOString(),status:"UNAVAILABLE" as const,integrity:null};
  const integrity=await collectMediaIntegrity(INTEGRITY_LIMIT);
  return {...scope,sampledAtUtc:new Date().toISOString(),status:integrity.rootState!=="AVAILABLE"?"UNAVAILABLE" as const:
    integrity.sampledRows!==integrity.verifiedRows?"REVIEW_REQUIRED" as const:
    integrity.sampledRows===0?"EMPTY_SAMPLE" as const:
    integrity.referenceSampleTruncated?"PARTIAL" as const:"SAMPLED" as const,integrity};
 });
}
