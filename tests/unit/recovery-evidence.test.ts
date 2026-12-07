import { describe, expect, it } from "vitest";
import { evaluateRecoveryEvidence, targetFingerprint, schemaFingerprint } from "../../scripts/recovery-evidence.mjs";

const NOW = Date.parse("2026-12-07T04:00:00Z");
const env = {DB_SERVER:"db.example.test",DB_PORT:"1433",DB_NAME:"drvo_synthetic"};
const rows = [{Version:"002",Name:"second"},{Version:"001",Name:"first"}];
const target = targetFingerprint(env), schema = schemaFingerprint(rows);
const hex = "a".repeat(64);
function record() {
  return {
    version:1, environment:"production", targetFingerprint:target, schemaFingerprint:schema,
    recoveryPointUtc:"2026-12-07T03:00:00Z", restoreVerifiedAtUtc:"2026-12-07T03:30:00Z",
    expiresAtUtc:"2026-12-08T03:00:00Z", restoreDurationSeconds:600,
    sql:{snapshotId:hex,sha256:hex}, media:{snapshotId:hex,sha256:hex},
    checks:{isolatedRestore:true,offsiteSqlReadback:true,offsiteMediaReadback:true,sqlCheckdb:true,
      sqlSchemaMatch:true,sqlDataChecks:true,appReadOnlySmoke:true,mediaReferenceReconciliation:true,
      coordinatedRecoveryPoint:true,retentionFencesVerified:true},
  };
}
describe("recovery attestation",()=>{
  it("accepts recent attested SQL and media only, not full disaster recovery",()=>{
    expect(evaluateRecoveryEvidence(record(),target,schema,NOW)).toMatchObject({
      status:"SQL_MEDIA_ATTESTED",fullDisasterRecovery:false,recoveryPointAgeMinutes:60
    });
  });
  it("rejects absent and synthetic evidence",()=>{
    expect(evaluateRecoveryEvidence(null,target,schema,NOW).code).toBe("PRODUCTION_EVIDENCE_REQUIRED");
    expect(evaluateRecoveryEvidence({...record(),environment:"ci"},target,schema,NOW).status).toBe("BLOCKED");
  });
  it("binds evidence to database and schema",()=>{
    expect(evaluateRecoveryEvidence(record(),targetFingerprint({...env,DB_NAME:"other"}),schema,NOW).code).toBe("TARGET_MISMATCH");
    expect(evaluateRecoveryEvidence(record(),target,schemaFingerprint([{Version:"001",Name:"different"}]),NOW).code).toBe("SCHEMA_MISMATCH");
    expect(schemaFingerprint([...rows].reverse())).toBe(schema);
    expect(()=>schemaFingerprint([...rows,rows[0]])).toThrow();
  });
  it("rejects stale, future and excessively long evidence",()=>{
    expect(evaluateRecoveryEvidence(record(),target,schema,NOW+86400000).status).toBe("BLOCKED");
    expect(evaluateRecoveryEvidence({...record(),restoreVerifiedAtUtc:"2026-12-07T04:01:00Z"},target,schema,NOW).status).toBe("BLOCKED");
    expect(evaluateRecoveryEvidence({...record(),expiresAtUtc:"2026-12-09T03:00:00Z"},target,schema,NOW).status).toBe("BLOCKED");
  });
  it("fails closed on incomplete checks or missing snapshots",()=>{
    const r=record();
    expect(evaluateRecoveryEvidence({...r,checks:{...r.checks,sqlCheckdb:false}},target,schema,NOW).code).toBe("RESTORE_CHECKS_INCOMPLETE");
    expect(evaluateRecoveryEvidence({...r,media:{snapshotId:hex,sha256:"bad"}},target,schema,NOW).code).toBe("SNAPSHOT_EVIDENCE_MISSING");
    expect(evaluateRecoveryEvidence({...r,restoreDurationSeconds:3601},target,schema,NOW).code).toBe("RTO_TARGET_NOT_VERIFIED");
  });
});
