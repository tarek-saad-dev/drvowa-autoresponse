#!/usr/bin/env bash
# Build-only staging. No deployment, migration, service restart or live env access.
set -Eeuo pipefail
umask 077
[[ $# -eq 3 ]] || { echo "Usage: bash stage-isolated-release.sh SOURCE_REPO EXACT_SHA PRIVATE_STAGE_ROOT"; exit 2; }
source_repo=$(realpath -e -- "$1")
sha=$2
root=$(realpath -e -- "$3")
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$root" != / && "$source_repo" != / && -d "$root" && ! -L "$3" ]] || exit 2
[[ "$root/" != "$source_repo/"* && "$source_repo/" != "$root/"* ]] || { echo "BLOCKED: staging overlaps source"; exit 2; }
[[ "$(stat -c '%u:%a' "$root")" == "$(id -u):700" ]] || { echo "BLOCKED: private staging root required"; exit 2; }
# Refuse known live roots or their descendants, even if source differs.
case "$root/" in /home/drvowa/app/*|/var/www/*|/var/lib/drvowa/*|/etc/*|/run/*) echo "BLOCKED: live/system root"; exit 2;; esac
[[ "$(id -u)" != 0 && "$(id -un)" != drvowa ]] || { echo "BLOCKED: build must use an independent unprivileged account"; exit 2; }
exec 9<"$root"
flock -n 9 || { echo "BLOCKED: staging busy"; exit 2; }
# One staging candidate only. No automatic deletion of prior artifacts.
[[ -z "$(find "$root" -mindepth 1 -maxdepth 1 -print -quit)" ]] || { echo "BLOCKED: staging root is not empty"; exit 2; }
[[ "$(git -C "$source_repo" rev-parse --verify "$sha^{commit}")" == "$sha" ]] || exit 2
git -C "$source_repo" ls-tree -r "$sha" | awk '
$1 != "100644" && $1 != "100755" {bad=1}
END {exit bad?1:0}' || { echo "BLOCKED: candidate contains unsupported tree entry"; exit 2; }
# Do not export tracked environment files or private state into the candidate.
if git -C "$source_repo" ls-tree -r --name-only "$sha" | grep -E '(^|/)(\.env($|\.)|node_modules/|\.next/|data/|.*\.(pem|key|bak|trn)$)' | grep -Ev '(^|/)\.env\.(example|sample|template)$' >/dev/null; then
  echo "BLOCKED: candidate contains environment or runtime state"; exit 2
fi
avail=$(df -Pk "$root" | awk 'END {print $4}')
[[ "$avail" =~ ^[0-9]+$ && "$avail" -ge 5242880 ]] || { echo "BLOCKED: at least 5 GiB staging headroom required"; exit 2; }
printf 'STAGE_FREE_BEFORE_KIB=%s\n' "$avail"
work=$(mktemp -d "$root/.candidate.XXXXXXXX")
work_id=$(stat -c '%d:%i' "$work")
cleanup(){
 rc=$?
 trap - EXIT
 if [[ -d "$work" && ! -L "$work" && "$(stat -c '%d:%i' "$work")" == "$work_id" && "$work" == "$root"/.candidate.* ]]; then
   rm -rf --one-file-system -- "$work"
 fi
 exit "$rc"
}
trap cleanup EXIT
mkdir -m 700 "$work/source" "$work/home" "$work/npm-cache"
git -C "$source_repo" archive "$sha" | tar -xf - -C "$work/source"
(
 cd "$work/source"
 # Use a clean environment so live credentials, NODE_OPTIONS and inherited
 # npm configuration do not leak into a build. Registry access may be needed.
 export HOME="$work/home"
 env -i PATH="$PATH" HOME="$HOME" CI=true NEXT_TELEMETRY_DISABLED=1 npm_config_cache="$work/npm-cache" npm ci
 env -i PATH="$PATH" HOME="$HOME" CI=true NEXT_TELEMETRY_DISABLED=1 npm_config_cache="$work/npm-cache" npm run typecheck
 env -i PATH="$PATH" HOME="$HOME" CI=true NEXT_TELEMETRY_DISABLED=1 npm_config_cache="$work/npm-cache" npm run build
 test -s .next/BUILD_ID
 # Discard only build cache from this task's fresh candidate.
 if [[ -d .next/cache && ! -L .next/cache ]]; then
   printf 'STAGE_BUILD_CACHE_KIB=%s\n' "$(du -sk .next/cache | awk '{print $1}')"
   rm -rf --one-file-system -- .next/cache
 fi
 test -s .next/BUILD_ID
 printf '{"sha":"%s","mode":"BUILD_ONLY","productionConfigVerified":false}\n' "$sha" > .drvo-release-ready.json
)
test ! -e "$root/$sha"
mv -T -- "$work/source" "$root/$sha"
printf 'STAGE_CANDIDATE_KIB=%s\n' "$(du -sk "$root/$sha" | awk '{print $1}')"
printf 'STAGE_FREE_AFTER_KIB=%s\n' "$(df -Pk "$root" | awk 'END {print $4}')"
echo "BUILD_ONLY_READY: $sha; not deployed; verify production configuration and rollback separately"
