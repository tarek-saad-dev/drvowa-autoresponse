import {describe,it,expect} from "vitest";
import {previewRetention} from "../../scripts/recovery-retention-preview.mjs";
const now=Date.parse("2026-12-07T04:00:00Z"), target="a".repeat(64);
const id=(n:number)=>n.toString(16).padStart(64,"0");
const uuid=(n:number)=>"11111111-1111-1111-1111-"+n.toString(16).padStart(12,"0");
function fixture(){
  const chain={version:1,environment:"production",targetFingerprint:target,baselineUuid:uuid(1),receipts:[
    {backupUuid:uuid(1),snapshotId:id(1),sha256:id(10),offsiteReadback:true,headerVerified:true},
    {backupUuid:uuid(2),snapshotId:id(2),sha256:id(11),offsiteReadback:true,headerVerified:true,receiptSnapshotId:id(3)}
  ]};
  const snapshots=[
    {id:id(1),tags:["drvo-sql-full"],time:"2026-10-01T00:00:00Z"},
    {id:id(2),tags:["drvo-sql-log"],time:"2026-10-02T00:00:00Z"},
    {id:id(3),tags:["drvo-sql-log-receipt"],time:"2026-10-02T00:00:00Z"},
    {id:id(4),tags:["drvo-sql-full"],time:"2026-10-03T00:00:00Z"},
    {id:id(5),tags:["drvo-sql-log"],time:"2026-12-06T00:00:00Z"},
    {id:id(6),tags:["drvo-media-snapshot"],time:"2026-10-04T00:00:00Z"},
    {id:id(7),tags:["unclassified"],time:"2026-10-04T00:00:00Z"}
  ];
  return {chain,snapshots};
}
describe("offsite retention preview",()=>{
  it("protects all active snapshots regardless of age; never authorizes deletion",()=>{
    const f=fixture();
    expect(previewRetention(f.chain,target,f.snapshots,now)).toMatchObject({
      status:"REVIEW_ONLY",activeProtectedSnapshots:3,missingActiveSnapshots:0,
      oldOutsideActiveReviewOnly:1,mediaOutsideActiveReviewOnly:1,unclassifiedProtected:1,
      withinReviewWindow:1,deletionAuthorized:false
    });
  });
  it("blocks if an active receipt snapshot is absent",()=>{
    const f=fixture();
    expect(previewRetention(f.chain,target,f.snapshots.filter(s=>s.id!==id(3)),now)).toMatchObject({
      status:"BLOCKED",code:"ACTIVE_SNAPSHOT_MISSING",missingActiveSnapshots:1,deletionAuthorized:false
    });
  });
  it("rejects missing baseline, invalid target and duplicate snapshots",()=>{
    const f=fixture();
    expect(previewRetention({...f.chain,baselineUuid:uuid(9)},target,f.snapshots,now).code).toBe("BASELINE_MISSING");
    expect(previewRetention(f.chain,id(99),f.snapshots,now).status).toBe("BLOCKED");
    expect(previewRetention(f.chain,target,[...f.snapshots,f.snapshots[0]],now).code).toBe("INVENTORY_INVALID");
  });
  it("warns early before the bounded chain catalogue fills",()=>{
    const f=fixture();
    const receipts=Array.from({length:1600},(_,i)=>({backupUuid:uuid(i+1),snapshotId:id(i+100),sha256:id(i+4000),offsiteReadback:true,headerVerified:true}));
    const snapshots=receipts.map(r=>({id:r.snapshotId,tags:["drvo-sql-log"],time:"2026-12-01T00:00:00Z"}));
    expect(previewRetention({...f.chain,receipts},target,snapshots,now)).toMatchObject({status:"REBASE_WARNING",deletionAuthorized:false});
  });
});
