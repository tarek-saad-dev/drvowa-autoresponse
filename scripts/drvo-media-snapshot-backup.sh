#!/usr/bin/env bash
# Operator only: back up a separately provisioned, immutable, read-only media snapshot.
# Never use a live media directory or a WhatsApp auth/session directory.
set -Eeuo pipefail
umask 077
step=configuration
work=
trap 'rc=$?; if [[ -n "$work" ]]; then rm -f -- "$work/files" "$work/published"; rmdir -- "$work" || true; fi; if ((rc)); then printf "FAILED: %s\n" "$step" >&2; fi' EXIT
fail(){ printf 'BLOCKED: %s\n' "$1" >&2; exit 1; }
for cmd in restic jq findmnt find sort tar sha256sum flock stat realpath mktemp awk; do
  command -v "$cmd" >/dev/null || fail "required tool unavailable: $cmd"
done
: "${DRVO_MEDIA_SNAPSHOT_ROOT:?required}" "${DRVO_MEDIA_LIVE_ROOT:?required}" "${DRVO_MEDIA_BACKUP_WORK_DIR:?required}" "${RESTIC_REPOSITORY:?required}" "${RESTIC_PASSWORD_FILE:?required}"
canonical_dir(){
  [[ "$1" == /* && "$1" != / && -d "$1" && ! -L "$1" && "$(realpath -e -- "$1")" == "$1" ]]
}
source="$DRVO_MEDIA_SNAPSHOT_ROOT"
live="$DRVO_MEDIA_LIVE_ROOT"
base="$DRVO_MEDIA_BACKUP_WORK_DIR"
for path in "$source" "$live" "$base"; do canonical_dir "$path" || fail "noncanonical directory"; done
# Refuse equal or overlapping paths in either direction, including the work root.
for path in "$source" "$live" "$base"; do [[ "$path" != *:* ]] || fail "unsupported directory name"; done
for pair in "$source:$live" "$source:$base" "$live:$base"; do
  a="${pair%%:*}"; b="${pair#*:}"
  [[ "$a" != *:* && "$b" != *:* && "$a" != "$b" && "$a" != "$b/"* && "$b" != "$a/"* ]] || fail "snapshot, live and work roots must be separate"
done
[[ "$(stat -c %d:%i -- "$source")" != "$(stat -c %d:%i -- "$live")" ]] || fail "snapshot aliases live directory"
opts="$(findmnt -n -o OPTIONS -T "$source")"
[[ ",$opts," == *,ro,* ]] || fail "snapshot must be mounted read-only"
[[ -O "$base" && "$(stat -c %a -- "$base")" == 700 ]] || fail "private operator work directory required"
case "$RESTIC_REPOSITORY" in s3:*|sftp:*|b2:*|azure:*|gs:*) ;; *) fail "encrypted offsite repository required";; esac
[[ -f "$RESTIC_PASSWORD_FILE" && ! -L "$RESTIC_PASSWORD_FILE" && -O "$RESTIC_PASSWORD_FILE" && "$(stat -c %a -- "$RESTIC_PASSWORD_FILE")" == 600 ]] || fail "private restic password file required"
remote(){ ( unset SQLCMDPASSWORD DB_PASSWORD DRVOWA_RUNTIME_TOKEN; restic --no-cache "$@"; ); }
exec 9<"$base"
flock -n 9 || fail "media backup already running"
step=offsite-preflight
remote snapshots --latest 1 >/dev/null 2>&1
step=inventory
work="$(mktemp -d "$base/media-run.XXXXXXXX")"
# Only canonical flat published files; do not archive auth credentials or staging uploads.
# Reject unexpected objects instead of silently skipping possible customer media.
find -P "$source" -mindepth 1 -maxdepth 1 -printf '%f\0' | LC_ALL=C sort -z > "$work/files"
count=0
bytes=0
# Build an exact NUL-delimited list without publishing names or using an unbounded argv.
while IFS= read -r -d '' name; do
  if [[ "$name" =~ ^[a-f0-9]{64}$ && -f "$source/$name" && ! -L "$source/$name" ]]; then
    size="$(stat -c %s -- "$source/$name")"
    [[ "$size" =~ ^[0-9]{1,14}$ ]] || fail "invalid file size"
    ((count+=1))
    bytes=$((bytes+size))
    printf '%s\0' "$name"
  elif [[ "$name" =~ ^\.upload-[A-Za-z0-9]{6}$ && -d "$source/$name" && ! -L "$source/$name" ]]; then
    continue
  elif [[ "$name" =~ ^\.[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$ && -f "$source/$name" && ! -L "$source/$name" ]]; then
    continue
  else
    fail "unexpected media snapshot entry"
  fi
done < "$work/files" > "$work/published"
# The file list is transient; never archive it or log media identifiers.
mv -- "$work/published" "$work/files"
archive(){ tar --format=gnu --no-recursion -C "$source" --null --verbatim-files-from -T "$work/files" -cf -; }
step=source-integrity
source_hash="$(archive 2>/dev/null | sha256sum | awk '{print $1}')"
[[ "$source_hash" =~ ^[a-f0-9]{64}$ ]] || fail "source digest unavailable"
step=offsite-transfer
snapshot="$(archive 2>/dev/null | remote backup --stdin --stdin-filename media.tar --json --tag drvo-media-snapshot 2>/dev/null | jq -er 'select(.message_type=="summary") | .snapshot_id')"
if [[ "$snapshot" =~ ^[a-f0-9]{8,63}$ ]]; then
  snapshot="$(remote snapshots --json "$snapshot" 2>/dev/null | jq -er 'if length == 1 then .[0].id else error("ambiguous snapshot") end')"
fi
[[ "$snapshot" =~ ^[a-f0-9]{64}$ ]] || fail "missing exact snapshot ID"
step=offsite-readback
digest="$(remote dump "$snapshot" /media.tar 2>/dev/null | sha256sum | awk '{print $1}')"
[[ "$digest" == "$source_hash" ]] || fail "offsite digest mismatch"
printf 'PASS: media snapshot offsite byte readback; files=%s bytes=%s snapshot=%s sha256=%s\n' "$count" "$bytes" "$snapshot" "$digest"
printf 'NOTE: cross-domain SQL/media consistency and isolated extraction/reconciliation remain required.\n'
