// Operator-owned bounded chain catalogue. Never makes a restore attestation.
import { constants, openSync, closeSync, fstatSync, lstatSync, readSync, writeFileSync, fsyncSync, fchownSync, fchmodSync, renameSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
const DIR="/etc/drvo-recovery", FILE=DIR+"/chain.json", LIMIT=2049, MAX=2*1024*1024;
const hex=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const lsn=v=>typeof v==="string"&&/^[1-9][0-9]{0,24}$/.test(v);
function requireOk(ok,code){if(!ok)throw Error(code);}
export function parseLogHeader(raw,db,fork){
  requireOk(typeof raw==="string"&&raw.length<=262144,"HEADER_LIMIT");
  const lines=raw.trim().split(/\r?\n/).filter(l=>l.trim());
  const fields=lines[0]?.split("|").map(x=>x.trim().toLowerCase())??[];
  const required=["backupsetguid","databasename","backuptype","firstlsn","lastlsn","firstrecoveryforkid","recoveryforkid","iscopyonly","hasbackupchecksums","isdamaged","hasincompletemetadata","hasbulkloggeddata","position"];
  requireOk(lines.length===3&&required.every(k=>fields.filter(f=>f===k).length===1),"HEADER_SHAPE");
  requireOk(lines[1].split("|").every(x=>/^-+$/.test(x.trim())),"HEADER_SEPARATOR");
  const values=lines[2].split("|").map(x=>x.trim());
  requireOk(values.length===fields.length,"HEADER_ROW");
  const h=Object.fromEntries(fields.map((k,i)=>[k,values[i]]));
  requireOk(h.databasename===db&&h.backuptype==="2"&&h.position==="1"&&h.iscopyonly==="0"&&h.hasbackupchecksums==="1"&&h.isdamaged==="0"&&h.hasincompletemetadata==="0"&&h.hasbulkloggeddata==="0","HEADER_NOT_REGULAR_LOG");
  const backupUuid=h.backupsetguid.toLowerCase();
  requireOk(uuid(backupUuid)&&uuid(fork)&&h.firstrecoveryforkid.toLowerCase()===fork&&h.recoveryforkid.toLowerCase()===fork&&lsn(h.firstlsn)&&lsn(h.lastlsn)&&BigInt(h.lastlsn)>BigInt(h.firstlsn),"HEADER_IDENTITY");
  return {backupUuid,firstLsn:h.firstlsn,lastLsn:h.lastlsn,fork};
}
export function checkCatalogue(c,expected){
  requireOk(c?.version===1&&c.environment==="production"&&hex(expected.target)&&c.targetFingerprint===expected.target&&uuid(expected.db)&&c.databaseGuid===expected.db&&uuid(expected.fork)&&c.fork===expected.fork&&uuid(expected.baseline)&&c.baselineUuid===expected.baseline,"CATALOGUE_IDENTITY");
  requireOk(Array.isArray(c.receipts)&&c.receipts.length>0&&c.receipts.length<LIMIT,"CATALOGUE_CAPACITY");
  const ids=new Set(),snapshots=new Set();
  for(const r of c.receipts){
    requireOk(r&&uuid(r.backupUuid)&&!ids.has(r.backupUuid)&&hex(r.snapshotId)&&!snapshots.has(r.snapshotId)&&hex(r.sha256)&&lsn(r.firstLsn)&&lsn(r.lastLsn)&&BigInt(r.lastLsn)>BigInt(r.firstLsn)&&r.fork===expected.fork&&r.offsiteReadback===true&&r.headerVerified===true&&typeof r.verifiedAtUtc==="string"&&r.verifiedAtUtc.endsWith("Z")&&Number.isFinite(Date.parse(r.verifiedAtUtc))&&Date.parse(r.verifiedAtUtc)<=Date.now(),"CATALOGUE_RECEIPT_INVALID");
    ids.add(r.backupUuid);snapshots.add(r.snapshotId);
  }
  requireOk(ids.has(expected.baseline),"BASELINE_RECEIPT_MISSING");
  return c;
}
export function appendReceipt(c,receipt,expected){
  checkCatalogue(c,expected);
  requireOk(receipt&&uuid(receipt.backupUuid)&&hex(receipt.snapshotId)&&hex(receipt.sha256)&&lsn(receipt.firstLsn)&&lsn(receipt.lastLsn)&&BigInt(receipt.lastLsn)>BigInt(receipt.firstLsn)&&receipt.fork===expected.fork&&receipt.offsiteReadback===true&&receipt.headerVerified===true&&typeof receipt.verifiedAtUtc==="string"&&receipt.verifiedAtUtc.endsWith("Z")&&Number.isFinite(Date.parse(receipt.verifiedAtUtc))&&Date.parse(receipt.verifiedAtUtc)<=Date.now(),"NEW_RECEIPT_INVALID");
  requireOk(!c.receipts.some(r=>r.backupUuid===receipt.backupUuid||r.snapshotId===receipt.snapshotId),"DUPLICATE_RECEIPT");
  const head=c.receipts.reduce((max,r)=>BigInt(r.lastLsn)>max?BigInt(r.lastLsn):max,0n);
  requireOk(BigInt(receipt.firstLsn)<=head&&BigInt(receipt.lastLsn)>head,"NEW_LOG_NOT_CONTIGUOUS");
  return {...c,receipts:[...c.receipts,receipt]};
}
function readCatalogue(){
  for(const dir of ["/","/etc",DIR]){
    const s=lstatSync(dir);requireOk(s.uid===0&&s.isDirectory()&&(s.mode&0o022)===0,"UNTRUSTED_DIRECTORY");
  }
  const fd=openSync(FILE,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd);
    requireOk(s.uid===0&&s.isFile()&&s.nlink===1&&(s.mode&0o022)===0&&s.size>0&&s.size<=MAX,"UNTRUSTED_CATALOGUE");
    const b=Buffer.alloc(s.size+1);let n=0;
    while(n<b.length){const k=readSync(fd,b,n,b.length-n,null);if(!k)break;n+=k;}
    requireOk(n===s.size,"CATALOGUE_CHANGED");
    return {record:JSON.parse(b.subarray(0,n).toString("utf8")),mode:s.mode&0o777,gid:s.gid};
  }finally{closeSync(fd);}
}
function restic(args,input){
  // Explicitly exclude SQL credentials. Backend credentials stay in operator environment.
  const env={...process.env};delete env.SQLCMDPASSWORD;delete env.DB_PASSWORD;delete env.DRVOWA_RUNTIME_TOKEN;
  const r=spawnSync("restic",["--no-cache",...args],{input,env,encoding:"utf8",maxBuffer:262144,timeout:120000});
  requireOk(r.status===0,"RECEIPT_REMOTE_FAILURE");
  return r.stdout;
}
function storeRemote(receipt,expected){
  const payload=JSON.stringify({version:1,environment:"production",targetFingerprint:expected.target,databaseGuid:expected.db,baselineUuid:expected.baseline,receipt})+"\n";
  let id=restic(["backup","--stdin","--stdin-filename","recovery-receipt.json","--tag","drvo-sql-log-receipt","--json"],payload).trim().split("\n").map(l=>JSON.parse(l)).find(x=>x.message_type==="summary")?.snapshot_id;
  if(typeof id==="string"&&/^[a-f0-9]{8,63}$/.test(id)){
    const matches=JSON.parse(restic(["snapshots","--json",id]));requireOk(matches.length===1&&matches[0].id.startsWith(id),"RECEIPT_ID_AMBIGUOUS");id=matches[0].id;
  }
  requireOk(hex(id),"RECEIPT_ID_INVALID");
  requireOk(restic(["dump",id,"/recovery-receipt.json"])===payload,"RECEIPT_READBACK_MISMATCH");
  return id;
}
function atomicWrite(value,original){
  const raw=JSON.stringify(value)+"\n";requireOk(Buffer.byteLength(raw)<=MAX,"CATALOGUE_LIMIT");
  const tmp=DIR+"/.chain-"+randomUUID();let fd,created=false;
  try{
    fd=openSync(tmp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);created=true;
    // Preserve the original root-owned read permissions for the operator monitor.
    // Set permissions only after writing a complete record.
    writeFileSync(fd,raw);
    fchownSync(fd,0,original.gid);
    fchmodSync(fd,original.mode);
    fsyncSync(fd);
    closeSync(fd);fd=undefined;
    renameSync(tmp,FILE);created=false;
    const dir=openSync(DIR,constants.O_RDONLY|constants.O_DIRECTORY);try{fsyncSync(dir);}finally{closeSync(dir);}
  }finally{if(fd!==undefined)closeSync(fd);if(created)unlinkSync(tmp);}
}
function main(){
  requireOk(process.getuid?.()===0,"ROOT_OPERATOR_REQUIRED");
  const [mode,db,fork,snapshotId,sha256]=process.argv.slice(2);
  const expected={target:process.env.DRVO_LOG_TARGET_FINGERPRINT,db,fork,baseline:process.env.DRVO_LOG_BASELINE_UUID?.toLowerCase()};
  const original=readCatalogue();
  checkCatalogue(original.record,expected);
  if(mode==="preflight"){requireOk(process.argv.length===5,"INVALID_ARGUMENTS");return;}
  requireOk(mode==="publish"&&process.argv.length===7&&hex(snapshotId)&&hex(sha256),"INVALID_ARGUMENTS");
  const raw=Buffer.alloc(262145);let n=0;
  while(n<raw.length){const k=readSync(0,raw,n,raw.length-n,null);if(!k)break;n+=k;}
  requireOk(n<raw.length,"HEADER_LIMIT");
  const header=parseLogHeader(raw.subarray(0,n).toString("utf8"),process.env.DRVO_BACKUP_DB,fork);
  const receipt={...header,snapshotId,sha256,verifiedAtUtc:new Date().toISOString(),offsiteReadback:true,headerVerified:true};
  const next=appendReceipt(original.record,receipt,expected);
  const receiptSnapshotId=storeRemote(receipt,expected);
  // This receipt snapshot is not a database backup; keep it with the associated chain.
  next.receipts[next.receipts.length-1].receiptSnapshotId=receiptSnapshotId;
  requireOk(JSON.stringify(readCatalogue().record)===JSON.stringify(original.record),"CATALOGUE_CHANGED");
  atomicWrite(next,original);
  console.log("PASS: verified log receipt archived and catalogue updated");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{main();}catch{console.error("BLOCKED: recovery receipt publication unavailable");process.exitCode=2;}
}
