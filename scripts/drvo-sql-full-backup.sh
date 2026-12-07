#!/usr/bin/env bash
# Run on the SQL host with a dedicated backup principal, never app credentials.
set -Eeuo pipefail
umask 077
step=configuration
trap 'rc=$?; if (( rc != 0 )); then printf "FAILED: %s (staging retained if created)\n" "$step" >&2; fi' EXIT
fail(){ printf 'BLOCKED: %s\n' "$1" >&2; exit 1; }
for cmd in sqlcmd restic jq sha256sum flock df awk stat install id; do
  command -v "$cmd" >/dev/null || fail "required tool unavailable: $cmd"
done
: "${DRVO_BACKUP_SQL_SERVER:?required}" "${DRVO_BACKUP_SQL_USER:?required}" "${SQLCMDPASSWORD:?required}" "${DRVO_BACKUP_DB:?required}" "${DRVO_BACKUP_STAGE:?required}" "${DRVO_BACKUP_SQL_GROUP:?required}" "${RESTIC_REPOSITORY:?required}" "${RESTIC_PASSWORD_FILE:?required}"
[[ "$DRVO_BACKUP_DB" =~ ^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$ ]] || fail "invalid database identifier"
case "${DRVO_BACKUP_DB,,}" in master|model|msdb|tempdb) fail "system database forbidden";; esac
[[ "$DRVO_BACKUP_STAGE" =~ ^/[A-Za-z0-9_/-]+$ && "$DRVO_BACKUP_STAGE" != / && "$DRVO_BACKUP_STAGE" != */ ]] || fail "invalid staging path"
[[ "$(realpath -e -- "$DRVO_BACKUP_STAGE")" == "$DRVO_BACKUP_STAGE" ]] || fail "staging path must be canonical and pre-provisioned"
[[ -d "$DRVO_BACKUP_STAGE" && -O "$DRVO_BACKUP_STAGE" && "$(stat -c %a -- "$DRVO_BACKUP_STAGE")" == 750 ]] || fail "staging root must be owned by operator and mode 0750"
[[ "$(stat -c %G -- "$DRVO_BACKUP_STAGE")" == "$DRVO_BACKUP_SQL_GROUP" ]] || fail "staging group mismatch"
case "$RESTIC_REPOSITORY" in s3:*|sftp:*|b2:*|azure:*|gs:*) ;; *) fail "encrypted offsite repository required";; esac
[[ -f "$RESTIC_PASSWORD_FILE" && ! -L "$RESTIC_PASSWORD_FILE" && -O "$RESTIC_PASSWORD_FILE" && "$(stat -c %a -- "$RESTIC_PASSWORD_FILE")" == 600 ]] || fail "private restic password file required"
# Never send SQL password to the storage command, or storage credentials to SQL.
sql_run() (
  # Unexport backend credentials without putting SQLCMDPASSWORD in argv.
  local server="$DRVO_BACKUP_SQL_SERVER" user="$DRVO_BACKUP_SQL_USER" db="$DRVO_BACKUP_DB" query="$1" name
  while IFS= read -r name; do
    case "$name" in PATH|HOME|LANG|LC_ALL|SQLCMDPASSWORD) ;; *) unset "$name" 2>/dev/null || fail "cannot isolate SQL environment";; esac
  done < <(compgen -e)
  export SQLCMDPASSWORD
  exec sqlcmd -S "$server" -U "$user" -d "$db" -N -b -V 11 -l 15 -t 1800 -h -1 -W -Q "$query"
)
remote() { ( unset SQLCMDPASSWORD; restic --no-cache "$@"; ); }
exec 9>"$DRVO_BACKUP_STAGE/.lock"
flock -n 9 || fail "backup already running"
slot="$DRVO_BACKUP_STAGE/pending"
[[ ! -e "$slot" && ! -L "$slot" ]] || fail "unresolved staging slot; operator recovery required"
step=remote-preflight
remote snapshots --latest 1 >/dev/null 2>&1
step=capacity-preflight
allocated="$(sql_run 'SET NOCOUNT ON; SELECT CONVERT(bigint,SUM(CONVERT(bigint,size))*8192) FROM sys.database_files;' 2>/dev/null | tr -d '[:space:]')"
available="$(df -PB1 -- "$DRVO_BACKUP_STAGE" | awk 'NR==2 {print $4}')"
[[ "$allocated" =~ ^[1-9][0-9]{0,14}$ && "$available" =~ ^[1-9][0-9]{0,14}$ ]] || fail "unknown SQL or staging capacity"
(( available >= allocated + 1073741824 )) || fail "insufficient staging headroom"
step=sql-full-backup
install -d -m 0770 -g "$DRVO_BACKUP_SQL_GROUP" -- "$slot"
file="$slot/full.bak"
[[ ! -e "$file" && ! -L "$file" ]] || fail "backup path already occupied"
sql_run "SET NOCOUNT ON; BACKUP DATABASE [$DRVO_BACKUP_DB] TO DISK=N'$file' WITH COPY_ONLY, CHECKSUM;" >/dev/null 2>&1
[[ -f "$file" && ! -L "$file" && -s "$file" && -r "$file" ]] || fail "backup not present on SQL host"
step=sql-verifyonly
sql_run "RESTORE VERIFYONLY FROM DISK=N'$file' WITH CHECKSUM;" >/dev/null 2>&1
step=offsite-transfer
local_hash="$(sha256sum -- "$file" | awk '{print $1}')"
snapshot="$(remote backup --json --tag drvo-sql-full -- "$file" 2>/dev/null | jq -er 'select(.message_type=="summary") | .snapshot_id')"
# Older restic releases may emit a short ID. Resolve only a unique exact prefix.
if [[ "$snapshot" =~ ^[a-f0-9]{8,63}$ ]]; then
  snapshot="$(remote snapshots --json "$snapshot" 2>/dev/null | jq -er 'if length == 1 then .[0].id else error("ambiguous snapshot") end')"
fi
[[ "$snapshot" =~ ^[a-f0-9]{64}$ ]] || fail "missing immutable snapshot identifier"
step=offsite-readback
remote_hash="$(remote dump "$snapshot" "$file" 2>/dev/null | sha256sum | awk '{print $1}')"
[[ "$local_hash" =~ ^[a-f0-9]{64}$ && "$remote_hash" == "$local_hash" ]] || fail "offsite readback mismatch"
# Only remove the exact staging artifact created by this successful run.
step=verified-staging-cleanup
rm -- "$file"
rmdir -- "$slot"
printf 'PASS: SQL COPY_ONLY + CHECKSUM + VERIFYONLY + encrypted offsite byte readback; snapshot=%s sha256=%s\n' "$snapshot" "$local_hash"
printf 'NOTE: isolated restore and DBCC CHECKDB still required; no log-chain or media recovery proof.\n'
