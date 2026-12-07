import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";

const script = resolve("scripts/drvo-sql-full-backup.sh");
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture(mode: string) {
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
    '  *sys.database_files*) echo 1048576 ;;',
    '  *"BACKUP DATABASE"*) printf "mock SQL backup" > ' + JSON.stringify(join(stage,"pending/full.bak")) + ' ;;',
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
  mock("jq", 'cat >/dev/null; printf "%064d\\n" 1');
  if (mode !== "ok") writeFileSync(join(root, "fail-" + mode), "");
  const env = { ...process.env, PATH: bin + ":" + process.env.PATH, TEST_ROOT: root,
    DRVO_BACKUP_SQL_SERVER: "mock", DRVO_BACKUP_SQL_USER: "mock",
    SQLCMDPASSWORD: "test-only", DRVO_BACKUP_DB: "testdb", DRVO_BACKUP_STAGE: stage,
    DRVO_BACKUP_SQL_GROUP: execFileSync("id", ["-gn"], { encoding: "utf8" }).trim(),
    RESTIC_REPOSITORY: "s3:mock", RESTIC_PASSWORD_FILE: pw };
  return { stage, run: () => spawnSync("bash", [script], { env, encoding: "utf8" }) };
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
