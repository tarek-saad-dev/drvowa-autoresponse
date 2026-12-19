// Conservative read-only SQL log chain catalogue check. No automatic restore/prune.
import { constants, openSync, closeSync, fstatSync, lstatSync, readSync } from "node:fs";
export const LIMIT=2048;
const PATH="/etc/drvo-recovery/chain.json";
const MAX_BYTES=2*1024*1024;
const hex=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const lsn=v=>typeof v==="string"&&/^(0|[1-9][0-9]{0,24})$/.test(v);
const blocked=code=>({status:"BLOCKED",code,productionRestoreProven:false});
function trusted(s,dir){return s.uid===0&&(s.mode&0o022)===0&&(dir?s.isDirectory():s.isFile());}
export function readChainCatalogue(){
  let fd;
  try{
    for(const dir of ["/","/etc","/etc/drvo-recovery"])if(!trusted(lstatSync(dir),true))throw Error("unsafe");
    fd=openSync(PATH,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=fstatSync(fd);
    if(!trusted(st,false)||st.nlink!==1||st.size<1||st.size>MAX_BYTES)throw Error("unsafe");
    const buf=Buffer.alloc(st.size+1);
    let offset=0;
    while(offset<buf.length){const n=readSync(fd,buf,offset,buf.length-offset,null);if(!n)break;offset+=n;}
    if(offset!==st.size)throw Error("changed");
    return JSON.parse(buf.subarray(0,offset).toString("utf8"));
  }catch{return null;}finally{if(fd!==undefined)closeSync(fd);}
}
export function catalogueBaseline(record,target){
  if(!record||record.version!==1||record.environment!=="production"||!hex(target)||record.targetFingerprint!==target||!uuid(record.baselineUuid))throw Error("CATALOGUE_INVALID");
  return record.baselineUuid;
}
export function evaluateChain(record,target,identity,rows,now=Date.now()){
  let baselineId;
  try{baselineId=catalogueBaseline(record,target);}catch{return blocked("CATALOGUE_INVALID");}
  if(!identity||identity.recovery!=="FULL"||!uuid(identity.databaseGuid)||!uuid(identity.fork)||!lsn(identity.nextLogLsn))return blocked("LIVE_CHAIN_IDENTITY_UNAVAILABLE");
  if(record.databaseGuid!==identity.databaseGuid||record.fork!==identity.fork)return blocked("RECOVERY_FORK_OR_DATABASE_CHANGED");
  if(!Array.isArray(rows)||!rows.length||rows.length>LIMIT+1||!Array.isArray(record.receipts)||record.receipts.length>LIMIT+1)return blocked("CHAIN_LIMIT_OR_HISTORY_UNAVAILABLE");
  const receipts=new Map();
  const snapshots=new Set();
  for(const r of record.receipts){
    if(!r||!uuid(r.backupUuid)||receipts.has(r.backupUuid)||!hex(r.snapshotId)||snapshots.has(r.snapshotId)||!hex(r.sha256)||r.offsiteReadback!==true||r.headerVerified!==true||!lsn(r.firstLsn)||!lsn(r.lastLsn)||r.fork!==identity.fork)return blocked("INVALID_OR_DUPLICATE_RECEIPT");
    const verified=Date.parse(r.verifiedAtUtc);
    if(typeof r.verifiedAtUtc!=="string"||!r.verifiedAtUtc.endsWith("Z")||!Number.isFinite(verified)||verified>now)return blocked("INVALID_RECEIPT_TIME");
    receipts.set(r.backupUuid,r);snapshots.add(r.snapshotId);
  }
  const rowIds=new Set();
  for(const r of rows){
    if(!r||!uuid(r.backupUuid)||rowIds.has(r.backupUuid)||!lsn(r.firstLsn)||!lsn(r.lastLsn)||BigInt(r.firstLsn)>=BigInt(r.lastLsn)||r.databaseGuid!==identity.databaseGuid||r.firstFork!==identity.fork||r.lastFork!==identity.fork||r.damaged!==false||r.checksum!==true||r.copyOnly!==false||r.incomplete!==false||r.bulkLogged!==false||!Number.isFinite(r.finishAgeSeconds)||r.finishAgeSeconds<0)return blocked("INVALID_BACKUP_METADATA");
    rowIds.add(r.backupUuid);
  }
  const baseline=rows.find(r=>r.backupUuid===baselineId&&r.type==="D");
  if(!baseline||rows.some(r=>r!==baseline&&r.type!=="L"))return blocked("NORMAL_FULL_BASELINE_REQUIRED");
  const matches=r=>{
    const proof=receipts.get(r.backupUuid);
    return !!proof&&proof.firstLsn===r.firstLsn&&proof.lastLsn===r.lastLsn&&Date.parse(proof.verifiedAtUtc)>=now-r.finishAgeSeconds*1000-2000;
  };
  if(!matches(baseline))return blocked("BASELINE_OFFSITE_EVIDENCE_MISSING");
  let cursor=BigInt(baseline.lastLsn), used=0,last=null;
  const logs=rows.filter(r=>r.type==="L").sort((a,b)=>BigInt(a.firstLsn)<BigInt(b.firstLsn)?-1:BigInt(a.firstLsn)>BigInt(b.firstLsn)?1:BigInt(a.lastLsn)<BigInt(b.lastLsn)?-1:1);
  for(const r of logs){
    const end=BigInt(r.lastLsn);
    if(end<=cursor)continue;
    if(BigInt(r.firstLsn)>cursor)return blocked("LSN_GAP");
    if(!matches(r))return blocked("LOG_OFFSITE_EVIDENCE_MISSING");
    cursor=end;used++;last=r;
  }
  if(!last)return blocked("NO_VERIFIED_LOG_BACKUP");
  if(cursor!==BigInt(identity.nextLogLsn))return blocked("LIVE_LOG_HEAD_MISMATCH");
  const age=last.restoreAgeSeconds;
  if(!Number.isFinite(age)||age<0)return blocked("LAST_VALID_RESTORE_TIME_UNAVAILABLE");
  return {status:age<=900?"CHAIN_ATTESTED":"RPO_STALE",code:age<=900?"CONTIGUOUS_OFFSITE_ATTESTATIONS":"SQL_RPO_TARGET_EXCEEDED",logs:used,sqlRecoveryPointAgeSeconds:age,productionRestoreProven:false};
}
