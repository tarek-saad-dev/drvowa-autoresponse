import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";

const script = resolve("scripts/drvo-sql-full-backup.sh");
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture(mode: string, log = false) {
  const root = mkdtempSync(join(tmpdir(), "drvo-backup-"));
  roots.push(root);
  const stage = join(root, "stage"), bin = join(root, "bin"), pw = join(root, "pw");
  mkdirSync(stage, { mode: 0o750 }); chmodSync(stage, 0o750); mkdirSync(bin);
  writeFileSync(pw, "test-only", { mode: 0o600 });
  function mock(name: string, body: string) {
    writeFileSync(join(bin, name), "#!/usr/bin/env bash\nset -eu\n" + body + "\n", { mode: 0o755 });
  }
  mock("sqlcmd", [
    'q="${!#}"',
    'case "$q" in',
    '  *backup_set_uuid*) echo ' + (mode === "chain" ? "0" : "1") + ' ;;',
    '  *"SELECT recovery_model_desc"*) echo ' + (mode === "simple" ? "SIMPLE" : "FULL") + ' ;;',
    '  *"SELECT LOWER(CONVERT(varchar(36),database_guid))"*) echo "11111111-1111-1111-1111-111111111111|22222222-2222-2222-2222-222222222222" ;;',
    '  *sys.database_files*) echo 1048576 ;;',
    '  *"BACKUP DATABASE"*) printf "mock SQL backup" > ' + JSON.stringify(join(stage,"pending/full.bak")) + ' ;;',
    '  *"BACKUP LOG"*) printf "mock SQL backup" > ' + JSON.stringify(join(stage,"pending-log/log.trn")) + ' ;;',
    '  *"RESTORE HEADERONLY"*) echo "mock header" ;;',
    '  *"RESTORE VERIFYONLY"*) if [[ -f ' + JSON.stringify(join(root,"fail-verify")) + ' ]]; then exit 1; fi ;;',
    '  *) exit 1 ;;',
    'esac',
  ].join("\n"));
  mock("df", 'printf "Filesystem 1-blocks Used Available Capacity Mounted\\nmock 9999999999 1 9000000000 1%% /\\n"');
  mock("restic", [
    '[[ -z "${SQLCMDPASSWORD:-}" ]] || exit 99',
    'shift',
    'case "$1" in',
    'snapshots) [[ ! -f "$TEST_ROOT/fail-remote" ]] ;;',
    'backup) printf \'{"message_type":"summary","snapshot_id":"%064d"}\\n\' 1 ;;',
    'dump) if [[ -f "$TEST_ROOT/fail-readback" ]]; then printf corrupt; else printf "mock SQL backup"; fi ;;',
    '*) exit 1 ;;',
    'esac',
  ].join("\n"));
  mock("node", ['[[ -z "${SQLCMDPASSWORD:-}" ]] || exit 99', 'case "$2" in', 'preflight) [[ ! -f "$TEST_ROOT/fail-catalogue" ]] ;;', 'publish) cat >/dev/null; [[ ! -f "$TEST_ROOT/fail-receipt" ]] ;;', '*) exit 1 ;;', 'esac'].join("\n"));
  mock("jq", 'cat >/dev/null; printf "%064d\\n" 1');
  if (mode !== "ok") writeFileSync(join(root, "fail-" + mode), "");
  const env = { ...process.env, PATH: bin + ":" + process.env.PATH, TEST_ROOT: root,
    DRVO_BACKUP_SQL_SERVER: "mock", DRVO_BACKUP_SQL_USER: "mock",
    SQLCMDPASSWORD: "test-only", DRVO_BACKUP_DB: "testdb", DRVO_BACKUP_STAGE: stage,
    DRVO_BACKUP_SQL_GROUP: execFileSync("id", ["-gn"], { encoding: "utf8" }).trim(),
    RESTIC_REPOSITORY: "s3:mock", RESTIC_PASSWORD_FILE: pw,
    DRVO_LOG_BACKUP_ENABLED: mode === "disabled" ? "0" : "1", DRVO_LOG_BASELINE_UUID:"11111111-1111-1111-1111-111111111111" };
  return { stage, run: () => spawnSync("bash", log ? [script,"--log"] : [script], { env, encoding: "utf8" }) };
}
describe.skipIf(process.platform !== "linux")("SQL backup operator safety (mocked commands only)", () => {
  it("has valid Bash syntax", () => expect(spawnSync("bash", ["-n", script]).status).toBe(0));
  it("cleans its staging slot only after verified readback", () => {
    const f = fixture("ok"), r = f.run();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("PASS:");
    expect(existsSync(join(f.stage, "pending"))).toBe(false);
  });
  it("retains backup on readback mismatch and blocks a subsequent run", () => {
    const f = fixture("readback"), r = f.run();
    expect(r.status).not.toBe(0);
    expect(existsSync(join(f.stage, "pending/full.bak"))).toBe(true);
    expect(f.run().stderr).toContain("unresolved staging slot");
  });
  it("retains backup if VERIFYONLY fails", () => {
    const f = fixture("verify"), r = f.run();
    expect(r.status).not.toBe(0);
    expect(existsSync(join(f.stage, "pending/full.bak"))).toBe(true);
  });
  it("does not stage anything when offsite preflight fails", () => {
    const f = fixture("remote");
    expect(f.run().status).not.toBe(0);
    expect(existsSync(join(f.stage, "pending"))).toBe(false);
  });
});

describe.skipIf(process.platform !== "linux")("transaction log chain safety", () => {
  it("requires explicit opt-in and a matching approved normal full baseline", () => {
    for (const mode of ["disabled","chain","simple"]) {
      const f=fixture(mode,true);
      expect(f.run().status).not.toBe(0);
      expect(existsSync(join(f.stage,"pending-log"))).toBe(false);
    }
  });
  it("verifies and cleans only the log slot on success", () => {
    const f=fixture("ok",true), r=f.run();
    expect(r.status,r.stderr).toBe(0);
    expect(r.stdout).toContain("PASS: SQL log");
    expect(existsSync(join(f.stage,"pending-log"))).toBe(false);
  });
  it("preserves the only log copy when offsite verification fails", () => {
    const f=fixture("readback",true);
    expect(f.run().status).not.toBe(0);
    expect(existsSync(join(f.stage,"pending-log/log.trn"))).toBe(true);
    expect(f.run().stderr).toContain("unresolved staging slot");
  });
});

describe.skipIf(process.platform !== "linux")("automatic receipt safety",()=>{
  it("blocks before creating a log when catalogue preflight fails",()=>{
    const f=fixture("catalogue",true);
    expect(f.run().status).not.toBe(0);
    expect(existsSync(join(f.stage,"pending-log"))).toBe(false);
  });
  it("retains the log if receipt publication fails despite verified backup readback",()=>{
    const f=fixture("receipt",true);
    expect(f.run().status).not.toBe(0);
    expect(existsSync(join(f.stage,"pending-log/log.trn"))).toBe(true);
  });
});
