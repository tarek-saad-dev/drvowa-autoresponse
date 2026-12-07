#!/usr/bin/env bash
# Run on the SQL host with a dedicated backup principal, never app credentials.
set -Eeuo pipefail
umask 077
mode=full
case "$#" in
  0) ;;
  1) [[ "$1" == --log ]] || exit 2; mode=log ;;
  *) exit 2 ;;
esac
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
  local -a format=(-h -1 -W)
  if [[ "${2:-}" == header ]]; then format=(-h 1000 -W -s "|" -w 65535); fi
  while IFS= read -r name; do
    case "$name" in PATH|HOME|LANG|LC_ALL|SQLCMDPASSWORD) ;; *) unset "$name" 2>/dev/null || fail "cannot isolate SQL environment";; esac
  done < <(compgen -e)
  export SQLCMDPASSWORD
  exec sqlcmd -S "$server" -U "$user" -d "$db" -N -b -V 11 -l 15 -t 1800 "${format[@]}" -Q "$query"
)
remote() { ( unset SQLCMDPASSWORD; restic --no-cache "$@"; ); }
exec 9>"$DRVO_BACKUP_STAGE/.lock"
flock -n 9 || fail "backup already running"
slot="$DRVO_BACKUP_STAGE/pending"
tag=drvo-sql-full
filename=full.bak
if [[ "$mode" == log ]]; then
  [[ "${DRVO_LOG_BACKUP_ENABLED:-}" == 1 ]] || fail "log backup not explicitly enabled"
  [[ "${DRVO_LOG_BASELINE_UUID:-}" =~ ^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$ ]] || fail "approved normal full baseline required"
  step=log-chain-preflight
  chain="$(sql_run "SET NOCOUNT ON; SELECT CASE WHEN s.recovery_model_desc = N'FULL' AND EXISTS(SELECT 1 FROM msdb.dbo.backupset b WHERE b.database_name=DB_NAME() AND b.backup_set_uuid=CONVERT(uniqueidentifier,N'$DRVO_LOG_BASELINE_UUID') AND b.type='D' AND b.is_copy_only=0 AND b.is_damaged=0 AND b.has_backup_checksums=1 AND b.backup_finish_date IS NOT NULL AND b.backup_size>0 AND b.last_recovery_fork_guid=d.recovery_fork_guid) THEN 1 ELSE 0 END FROM sys.database_recovery_status d JOIN sys.databases s ON s.database_id=d.database_id WHERE d.database_id=DB_ID();" 2>/dev/null | tr -d '[:space:]')"
  [[ "$chain" == 1 ]] || fail "recovery model or approved full baseline unavailable"
  # BULK_LOGGED can preserve a log chain but cannot guarantee arbitrary STOPAT.
  model="$(sql_run "SET NOCOUNT ON; SELECT recovery_model_desc FROM sys.databases WHERE database_id=DB_ID();" 2>/dev/null | tr -d '[:space:]')"
  [[ "$model" == FULL ]] || fail "FULL recovery required for this point-in-time workflow"
  step=receipt-preflight
  command -v node >/dev/null || fail "Node.js operator tool required"
  receipt_tool="$(dirname -- "$0")/recovery-receipt.mjs"
  [[ -f "$receipt_tool" && ! -L "$receipt_tool" ]] || fail "receipt helper unavailable"
  identity="$(sql_run "SET NOCOUNT ON; SELECT LOWER(CONVERT(varchar(36),database_guid))+N'|'+LOWER(CONVERT(varchar(36),recovery_fork_guid)) FROM sys.database_recovery_status WHERE database_id=DB_ID();" 2>/dev/null | tr -d '[:space:]')"
  [[ "$identity" =~ ^[a-f0-9-]{36}\|[a-f0-9-]{36}$ ]] || fail "SQL chain identity unavailable"
  db_guid="${identity%%|*}"; fork="${identity#*|}"
  (unset SQLCMDPASSWORD; node "$receipt_tool" preflight "$db_guid" "$fork")
  slot="$DRVO_BACKUP_STAGE/pending-log"
  tag=drvo-sql-log
  filename=log.trn
fi
[[ ! -e "$slot" && ! -L "$slot" ]] || fail "unresolved staging slot; operator recovery required"
step=remote-preflight
remote snapshots --latest 1 >/dev/null 2>&1
step=capacity-preflight
capacity_query='SET NOCOUNT ON; SELECT CONVERT(bigint,SUM(CONVERT(bigint,size))*8192) FROM sys.database_files;'
if [[ "$mode" == log ]]; then
  capacity_query='SET NOCOUNT ON; SELECT CONVERT(bigint,SUM(CONVERT(bigint,size))*8192) FROM sys.database_files WHERE type=1;'
fi
allocated="$(sql_run "$capacity_query" 2>/dev/null | tr -d '[:space:]')"
available="$(df -PB1 -- "$DRVO_BACKUP_STAGE" | awk 'NR==2 {print $4}')"
[[ "$allocated" =~ ^[1-9][0-9]{0,14}$ && "$available" =~ ^[1-9][0-9]{0,14}$ ]] || fail "unknown SQL or staging capacity"
(( available >= allocated + 1073741824 )) || fail "insufficient staging headroom"
step="sql-$mode-backup"
install -d -m 0770 -g "$DRVO_BACKUP_SQL_GROUP" -- "$slot"
file="$slot/$filename"
[[ ! -e "$file" && ! -L "$file" ]] || fail "backup path already occupied"
if [[ "$mode" == log ]]; then
  # Normal log backups advance the existing chain; never create a competing job.
  # No COPY_ONLY, NO_TRUNCATE, INIT, FORMAT or recovery model changes.
  sql_run "SET NOCOUNT ON; BACKUP LOG [$DRVO_BACKUP_DB] TO DISK=N'$file' WITH CHECKSUM;" >/dev/null 2>&1
else
  sql_run "SET NOCOUNT ON; BACKUP DATABASE [$DRVO_BACKUP_DB] TO DISK=N'$file' WITH COPY_ONLY, CHECKSUM;" >/dev/null 2>&1
fi
[[ -f "$file" && ! -L "$file" && -s "$file" && -r "$file" ]] || fail "backup not present on SQL host"
step=sql-verifyonly
sql_run "RESTORE VERIFYONLY FROM DISK=N'$file' WITH CHECKSUM;" >/dev/null 2>&1
step=offsite-transfer
local_hash="$(sha256sum -- "$file" | awk '{print $1}')"
snapshot="$(remote backup --json --tag "$tag" -- "$file" 2>/dev/null | jq -er 'select(.message_type=="summary") | .snapshot_id')"
# Older restic releases may emit a short ID. Resolve only a unique exact prefix.
if [[ "$snapshot" =~ ^[a-f0-9]{8,63}$ ]]; then
  snapshot="$(remote snapshots --json "$snapshot" 2>/dev/null | jq -er 'if length == 1 then .[0].id else error("ambiguous snapshot") end')"
fi
[[ "$snapshot" =~ ^[a-f0-9]{64}$ ]] || fail "missing immutable snapshot identifier"
step=offsite-readback
remote_hash="$(remote dump "$snapshot" "$file" 2>/dev/null | sha256sum | awk '{print $1}')"
[[ "$local_hash" =~ ^[a-f0-9]{64}$ && "$remote_hash" == "$local_hash" ]] || fail "offsite readback mismatch"
if [[ "$mode" == log ]]; then
  step=verified-receipt-publication
  # The remote readback matched this exact local backup; parse its real header.
  # Do not publish from SQL history alone, and do not delete on publication failure.
  header="$(sql_run "SET NOCOUNT ON; RESTORE HEADERONLY FROM DISK=N'$file';" header 2>/dev/null)"
  printf '%s\n' "$header" |
    (unset SQLCMDPASSWORD; node "$receipt_tool" publish "$db_guid" "$fork" "$snapshot" "$local_hash")
fi
# Only remove the exact staging artifact created by this successful run.
step=verified-staging-cleanup
rm -- "$file"
rmdir -- "$slot"
printf 'PASS: SQL %s + CHECKSUM + VERIFYONLY + encrypted offsite byte readback; snapshot=%s sha256=%s\n' "$mode" "$snapshot" "$local_hash"
printf 'NOTE: isolated restore and DBCC CHECKDB still required; no log-chain or media recovery proof.\n'
