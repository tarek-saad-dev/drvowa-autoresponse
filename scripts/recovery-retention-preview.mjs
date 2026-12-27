// Read-only inventory advisory. Never passes snapshot IDs to forget/prune.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { readChainCatalogue, catalogueBaseline, LIMIT } from "./recovery-chain.mjs";
const hex=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const DAY=86400000;
const blocked=code=>({status:"BLOCKED",code,deletionAuthorized:false});
const tags=new Map([["drvo-sql-full",14],["drvo-sql-log",30],["drvo-sql-log-receipt",30],["drvo-media-snapshot",null]]);
export function previewRetention(chain,target,snapshots,now=Date.now()){
  let baseline;
  try{baseline=catalogueBaseline(chain,target);}catch{return blocked("CATALOGUE_INVALID");}
  if(!Array.isArray(chain.receipts)||!chain.receipts.length||chain.receipts.length>LIMIT+1||!Array.isArray(snapshots)||snapshots.length>20000||!Number.isFinite(now))return blocked("INVENTORY_LIMIT");
  const protectedIds=new Set(),backupIds=new Set();
  for(const r of chain.receipts){
    if(!r||typeof r.backupUuid!=="string"||backupIds.has(r.backupUuid)||!hex(r.snapshotId)||protectedIds.has(r.snapshotId)||!hex(r.sha256)||r.offsiteReadback!==true||r.headerVerified!==true)return blocked("INVALID_ACTIVE_RECEIPT");
    backupIds.add(r.backupUuid);protectedIds.add(r.snapshotId);
    if(r.receiptSnapshotId!==undefined){
      if(!hex(r.receiptSnapshotId)||protectedIds.has(r.receiptSnapshotId))return blocked("INVALID_RECEIPT_SNAPSHOT");
      protectedIds.add(r.receiptSnapshotId);
    }
  }
  if(!backupIds.has(baseline))return blocked("BASELINE_MISSING");
  const seen=new Set();
  let oldOutsideActive=0,mediaOutsideActive=0,unclassified=0,withinReviewWindow=0;
  for(const s of snapshots){
    if(!s||!hex(s.id)||seen.has(s.id)||!Array.isArray(s.tags??[]))return blocked("INVENTORY_INVALID");
    seen.add(s.id);
    if(protectedIds.has(s.id))continue;
    const matched=(s.tags??[]).filter(t=>tags.has(t));
    if(matched.length!==1){unclassified++;continue;}
    const age=now-Date.parse(s.time);
    if(!Number.isFinite(age)||age<0)return blocked("INVENTORY_TIME_INVALID");
    const days=tags.get(matched[0]);
    if(days===null){mediaOutsideActive++;continue;}
    if(age>=days*DAY)oldOutsideActive++;else withinReviewWindow++;
  }
  const missing=[...protectedIds].filter(id=>!seen.has(id)).length;
  const usage=chain.receipts.length/(LIMIT+1);
  return {
    status:missing?"BLOCKED":usage>=0.9?"REBASE_CRITICAL":usage>=0.75?"REBASE_WARNING":"REVIEW_ONLY",
    code:missing?"ACTIVE_SNAPSHOT_MISSING":usage>=0.75?"CATALOGUE_REBASE_REQUIRED":"NO_DELETION_AUTHORIZED",
    catalogueEntries:chain.receipts.length, catalogueLimit:LIMIT+1,
    activeProtectedSnapshots:protectedIds.size, missingActiveSnapshots:missing,
    oldOutsideActiveReviewOnly:oldOutsideActive,mediaOutsideActiveReviewOnly:mediaOutsideActive,
    unclassifiedProtected:unclassified,withinReviewWindow, deletionAuthorized:false
  };
}
function main(){
  const env={...process.env};
  delete env.SQLCMDPASSWORD;delete env.DB_PASSWORD;delete env.DRVOWA_RUNTIME_TOKEN;
  if(!/^(s3|sftp|b2|azure|gs):/.test(env.RESTIC_REPOSITORY??""))throw Error("OFFSITE_REQUIRED");
  const chain=readChainCatalogue(),target=env.DRVO_LOG_TARGET_FINGERPRINT;
  catalogueBaseline(chain,target);
  const r=spawnSync("restic",["--no-cache","snapshots","--json"],{env,encoding:"utf8",maxBuffer:8*1024*1024,timeout:60000});
  if(r.status!==0)throw Error("INVENTORY_UNAVAILABLE");
  const report=previewRetention(chain,target,JSON.parse(r.stdout));
  console.log(JSON.stringify(report));
  if(report.status!=="REVIEW_ONLY")process.exitCode=2;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{main();}catch{console.error(JSON.stringify(blocked("RETENTION_PREVIEW_UNAVAILABLE")));process.exitCode=2;}
}
