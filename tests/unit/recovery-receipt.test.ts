import {describe,it,expect} from "vitest";
import {parseLogHeader,appendReceipt,checkCatalogue} from "../../scripts/recovery-receipt.mjs";
const db="11111111-1111-1111-1111-111111111111",fork="22222222-2222-2222-2222-222222222222",baseline="33333333-3333-3333-3333-333333333333",backupUuid="44444444-4444-4444-4444-444444444444";
const expected={db,fork,baseline,target:"a".repeat(64)};
const keys=["BackupSetGUID","DatabaseName","BackupType","FirstLSN","LastLSN","FirstRecoveryForkID","RecoveryForkID","IsCopyOnly","HasBackupChecksums","IsDamaged","HasIncompleteMetaData","HasBulkLoggedData","Position"];
const vals=[backupUuid,"testdb","2","100","200",fork,fork,"0","1","0","0","0","1"];
const header=(values=vals)=>[keys.join("|"),keys.map(()=>"-").join("|"),values.join("|")].join("\n");
function receipt(id:string,start:string,end:string,snapshot:string){
  return {backupUuid:id,firstLsn:start,lastLsn:end,fork,snapshotId:snapshot.repeat(64),sha256:"f".repeat(64),offsiteReadback:true,headerVerified:true,verifiedAtUtc:"2026-01-01T00:00:00Z"};
}
function catalogue(){return {version:1,environment:"production",targetFingerprint:expected.target,databaseGuid:db,fork,baselineUuid:baseline,receipts:[receipt(baseline,"10","100","1")]};}
describe("verified log receipts",()=>{
  it("parses an actual named header shape and rejects multiple rows",()=>{
    expect(parseLogHeader(header(),"testdb",fork)).toEqual({backupUuid,firstLsn:"100",lastLsn:"200",fork});
    expect(()=>parseLogHeader(header()+"\n"+vals.join("|"),"testdb",fork)).toThrow();
    expect(()=>parseLogHeader(header(),"other",fork)).toThrow();
  });
  it("rejects copy only, missing checksums, damaged and wrong fork",()=>{
    for(const [i,value] of [[7,"1"],[8,"0"],[9,"1"],[6,db]] as const){
      const changed=[...vals];changed[i]=value;
      expect(()=>parseLogHeader(header(changed),"testdb",fork)).toThrow();
    }
  });
  it("appends advancing continuous receipts without mutating the original",()=>{
    const c=catalogue(); const next=appendReceipt(c,receipt(backupUuid,"100","200","2"),expected);
    expect(next.receipts).toHaveLength(2);expect(c.receipts).toHaveLength(1);
    expect(()=>appendReceipt(next,receipt(backupUuid,"100","200","2"),expected)).toThrow();
    expect(()=>appendReceipt(c,receipt(backupUuid,"101","200","2"),expected)).toThrow();
    expect(()=>checkCatalogue({...c,baselineUuid:backupUuid},expected)).toThrow();
  });
});
