import { describe,it,expect } from "vitest";
import { evaluateChain } from "../../scripts/recovery-chain.mjs";
const now=Date.parse("2026-12-07T04:00:00Z");
const target="a".repeat(64), db="11111111-1111-1111-1111-111111111111", fork="22222222-2222-2222-2222-222222222222";
const ids=["33333333-3333-3333-3333-333333333333","44444444-4444-4444-4444-444444444444","55555555-5555-5555-5555-555555555555"];
const lsn=(offset:number)=>(BigInt("1234567890123456789012340")+BigInt(offset)).toString();
function fixture(){
  const rows=ids.map((backupUuid,i)=>({backupUuid,type:i===0?"D":"L",firstLsn:lsn(i*10),lastLsn:lsn(i*10+10),
    databaseGuid:db,firstFork:fork,lastFork:fork,damaged:false,checksum:true,copyOnly:false,incomplete:false,bulkLogged:false,
    finishAgeSeconds:600-i*100,restoreAgeSeconds:650-i*100}));
  const identity={recovery:"FULL",databaseGuid:db,fork,nextLogLsn:lsn(30)};
  const record={version:1,environment:"production",targetFingerprint:target,baselineUuid:ids[0],databaseGuid:db,fork,
    receipts:rows.map((r,i)=>({backupUuid:r.backupUuid,firstLsn:r.firstLsn,lastLsn:r.lastLsn,fork,
      snapshotId:String(i+1).repeat(64),sha256:"f".repeat(64),offsiteReadback:true,headerVerified:true,
      verifiedAtUtc:"2026-12-07T03:59:00Z"}))};
  return {record,identity,rows};
}
describe("verified receipt chain",()=>{
  it("checks contiguous 25-digit LSNs without floating-point rounding",()=>{
    const f=fixture();
    expect(evaluateChain(f.record,target,f.identity,f.rows,now)).toMatchObject({
      status:"CHAIN_ATTESTED",logs:2,sqlRecoveryPointAgeSeconds:450,productionRestoreProven:false
    });
  });
  it("allows a log overlapping the baseline but rejects a one-unit gap",()=>{
    const f=fixture(); f.rows[1].firstLsn=lsn(9);f.record.receipts[1].firstLsn=lsn(9);
    expect(evaluateChain(f.record,target,f.identity,f.rows,now).status).toBe("CHAIN_ATTESTED");
    f.rows[1].firstLsn=lsn(11);f.record.receipts[1].firstLsn=lsn(11);
    expect(evaluateChain(f.record,target,f.identity,f.rows,now).code).toBe("LSN_GAP");
  });
  it("rejects absent, mismatched and duplicated receipts",()=>{
    const f=fixture();f.record.receipts.pop();
    expect(evaluateChain(f.record,target,f.identity,f.rows,now).code).toBe("LOG_OFFSITE_EVIDENCE_MISSING");
    const g=fixture();g.record.receipts[1].lastLsn=lsn(19);
    expect(evaluateChain(g.record,target,g.identity,g.rows,now).code).toBe("LOG_OFFSITE_EVIDENCE_MISSING");
    const h=fixture();h.record.receipts[1].snapshotId=h.record.receipts[0].snapshotId;
    expect(evaluateChain(h.record,target,h.identity,h.rows,now).code).toBe("INVALID_OR_DUPLICATE_RECEIPT");
  });
  it("rejects recovery fork changes, copy-only backups and advanced live head",()=>{
    const f=fixture();f.identity.fork=db;
    expect(evaluateChain(f.record,target,f.identity,f.rows,now).code).toBe("RECOVERY_FORK_OR_DATABASE_CHANGED");
    const g=fixture();g.rows[0].copyOnly=true;
    expect(evaluateChain(g.record,target,g.identity,g.rows,now).code).toBe("INVALID_BACKUP_METADATA");
    const h=fixture();h.identity.nextLogLsn=lsn(31);
    expect(evaluateChain(h.record,target,h.identity,h.rows,now).code).toBe("LIVE_LOG_HEAD_MISMATCH");
  });
  it("distinguishes stale recovery time from missing evidence",()=>{
    const f=fixture();f.rows[2].restoreAgeSeconds=901;
    expect(evaluateChain(f.record,target,f.identity,f.rows,now).status).toBe("RPO_STALE");
    expect(evaluateChain(f.record,target,f.identity,f.rows.slice(0,1),now).code).toBe("NO_VERIFIED_LOG_BACKUP");
    expect(evaluateChain(null,target,f.identity,f.rows,now).code).toBe("CATALOGUE_INVALID");
  });
});
