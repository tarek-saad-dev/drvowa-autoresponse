// Operator attestation, not automated proof generation. No customer data or secrets.
import { createHash } from "node:crypto";
import { constants, openSync, closeSync, fstatSync, readFileSync, lstatSync } from "node:fs";
import { dirname } from "node:path";

export const EVIDENCE_FILE = "/etc/drvo-recovery/evidence.json";
const MAX_BYTES = 16384;
const MAX_AGE = 24 * 60 * 60 * 1000;
const hex = v => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function targetFingerprint(env) {
  const server = env.DB_SERVER?.trim().toLowerCase();
  const database = env.DB_NAME?.trim();
  const port = Number(env.DB_PORT);
  if (!server || !database || !Number.isInteger(port) || port < 1 || port > 65535) throw Error("TARGET_UNAVAILABLE");
  return hash([server, port, database]);
}
export function schemaFingerprint(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 10000) throw Error("SCHEMA_UNAVAILABLE");
  const pairs = rows.map(r => [String(r.Version), r.Name]);
  if (pairs.some(([v,n]) => !/^\d{3}$/.test(v) || typeof n !== "string" || !n || n.length > 256)) throw Error("SCHEMA_INVALID");
  if (new Set(pairs.map(p => p[0])).size !== pairs.length) throw Error("SCHEMA_INVALID");
  pairs.sort((a,b) => a[0].localeCompare(b[0],"en"));
  return hash(pairs);
}
const time = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) ? Date.parse(value) : NaN;
export function evaluateRecoveryEvidence(record, target, schema, now = Date.now()) {
  const blocked = code => ({ status: "BLOCKED", code, fullDisasterRecovery: false });
  if (!record || typeof record !== "object" || record.version !== 1 || record.environment !== "production") return blocked("PRODUCTION_EVIDENCE_REQUIRED");
  if (!hex(target) || record.targetFingerprint !== target) return blocked("TARGET_MISMATCH");
  if (!hex(schema) || record.schemaFingerprint !== schema) return blocked("SCHEMA_MISMATCH");
  const point = time(record.recoveryPointUtc), tested = time(record.restoreVerifiedAtUtc), expires = time(record.expiresAtUtc);
  if (![point,tested,expires,now].every(Number.isFinite) || point > tested || tested > now || now >= expires || expires > point + MAX_AGE || now - point >= MAX_AGE) return blocked("EVIDENCE_STALE_OR_INVALID");
  if (!hex(record.sql?.snapshotId) || !hex(record.sql?.sha256) || !hex(record.media?.snapshotId) || !hex(record.media?.sha256)) return blocked("SNAPSHOT_EVIDENCE_MISSING");
  const checks = record.checks;
  if (!checks || !["isolatedRestore","offsiteSqlReadback","offsiteMediaReadback","sqlCheckdb","sqlSchemaMatch","sqlDataChecks","appReadOnlySmoke","mediaReferenceReconciliation","coordinatedRecoveryPoint","retentionFencesVerified"].every(k => checks[k] === true)) return blocked("RESTORE_CHECKS_INCOMPLETE");
  if (!Number.isSafeInteger(record.restoreDurationSeconds) || record.restoreDurationSeconds <= 0 || record.restoreDurationSeconds > 3600) return blocked("RTO_TARGET_NOT_VERIFIED");
  // SQL/media verification is not evidence of runtime sessions, keys or log-chain recovery.
  return { status: "SQL_MEDIA_ATTESTED", code: "OPERATOR_ATTESTATION_VALID", fullDisasterRecovery: false, recoveryPointAgeMinutes: Math.floor((now-point)/60000), restoreDurationSeconds: record.restoreDurationSeconds };
}
function trusted(stat, directory) {
  return stat.uid === 0 && (stat.mode & 0o022) === 0 && (directory ? stat.isDirectory() : stat.isFile());
}
export function readRecoveryEvidence(target, schema, now = Date.now()) {
  let fd;
  try {
    // Only fixed, root-controlled location. Never read from app checkout or env override.
    for (const dir of ["/", "/etc", dirname(EVIDENCE_FILE)]) {
      if (!trusted(lstatSync(dir), true)) throw Error("unsafe directory");
    }
    fd = openSync(EVIDENCE_FILE, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!trusted(st,false) || st.nlink !== 1 || st.size < 1 || st.size > MAX_BYTES) throw Error("unsafe record");
    // Root is trusted to atomically replace the record; refuse writable/unbounded input.
    const raw = readFileSync(fd);
    if (raw.length !== st.size || raw.length > MAX_BYTES) throw Error("record changed");
    return evaluateRecoveryEvidence(JSON.parse(raw.toString("utf8")),target,schema,now);
  } catch {
    return { status:"BLOCKED", code:"EVIDENCE_UNAVAILABLE_OR_UNTRUSTED", fullDisasterRecovery:false };
  } finally { if (fd !== undefined) closeSync(fd); }
}


// Preserve the historical reserved block 048–089. Every other version must
// exist in sequence, and the applied ledger must be an exact prefix.
// Reject a candidate that drops/renames a migration or inserts an older one.
export function pendingMigrationVersions(files, rows) {
  if (!Array.isArray(files) || files.length > 10000 || !Array.isArray(rows) || !rows.length || rows.length > 10000)
    throw Error("MIGRATION_LEDGER_UNAVAILABLE");
  const planned = new Map();
  for (const file of files) {
    if (typeof file !== "string") throw Error("MIGRATION_CANDIDATE_INVALID");
    if (!/\.sql$/i.test(file)) continue;
    const m = /^(\d{3})_(.+)\.sql$/.exec(file);
    if (!m || m[2].length > 256 || planned.has(m[1])) throw Error("MIGRATION_CANDIDATE_INVALID");
    const n = Number(m[1]);
    if (n === 0 || (n >= 48 && n <= 89)) throw Error("MIGRATION_RESERVED_VERSION");
    planned.set(m[1], m[2]);
  }
  const ordered = [...planned.keys()].sort();
  const last = Number(ordered.at(-1));
  if (!Number.isInteger(last) || last < 47) throw Error("MIGRATION_CANDIDATE_INVALID");
  for (let n = 1; n <= last; n++) {
    if (n >= 48 && n <= 89) continue;
    if (!planned.has(String(n).padStart(3, "0"))) throw Error("MIGRATION_CANDIDATE_GAP");
  }
  const applied = new Map();
  for (const row of rows) {
    const v = String(row?.Version);
    if (!/^\d{3}$/.test(v) || typeof row?.Name !== "string" || applied.has(v))
      throw Error("MIGRATION_LEDGER_INVALID");
    if (!planned.has(v) || planned.get(v) !== row.Name) throw Error("MIGRATION_LEDGER_MISMATCH");
    applied.set(v, row.Name);
  }
  if (ordered.slice(0, applied.size).some(v => !applied.has(v))) throw Error("MIGRATION_LEDGER_GAP");
  return ordered.slice(applied.size);
}
