#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
script=$(realpath scripts/stage-isolated-release.sh)
sandbox=$(mktemp -d /tmp/drvo-release-fixture.XXXXXXXX)
trap 'rm -rf --one-file-system -- "$sandbox"' EXIT
[[ $(id -u) != 0 ]] || { echo "CI must run unprivileged"; exit 2; }
mkdir -m 700 "$sandbox/repo" "$sandbox/stage" "$sandbox/bin"
git -C "$sandbox/repo" init -q
git -C "$sandbox/repo" config user.email fixture@example.invalid
git -C "$sandbox/repo" config user.name fixture
printf '{}\n' > "$sandbox/repo/package.json"
git -C "$sandbox/repo" add package.json
git -C "$sandbox/repo" commit -qm fixture
sha=$(git -C "$sandbox/repo" rev-parse HEAD)
# The stub never installs dependencies or runs a real application.
cat > "$sandbox/bin/npm" <<'MOCK'
#!/usr/bin/env bash
set -eu
[[ -z "${DRVO_SYNTHETIC_SECRET+x}" ]] || exit 90
[[ "$HOME" == */.candidate.*/home && "$npm_config_cache" == */.candidate.*/npm-cache ]] || exit 91
case "$*" in
 ci|'run typecheck') ;;
 'run build') mkdir -p .next/cache; echo fixture > .next/BUILD_ID ;;
 *) exit 92 ;;
esac
MOCK
chmod 700 "$sandbox/bin/npm"
export PATH="$sandbox/bin:$PATH"
export DRVO_SYNTHETIC_SECRET=synthetic-sentinel
if bash "$script" "$sandbox/repo" "$sha" "$sandbox/repo"; then echo "unsafe overlap accepted"; exit 1; fi
bash "$script" "$sandbox/repo" "$sha" "$sandbox/stage"
test -f "$sandbox/stage/$sha/.drvo-release-ready.json"
test -s "$sandbox/stage/$sha/.next/BUILD_ID"
test ! -e "$sandbox/stage/$sha/.next/cache"
test "$(find "$sandbox/stage" -mindepth 1 -maxdepth 1 | wc -l)" -eq 1
if bash "$script" "$sandbox/repo" "$sha" "$sandbox/stage"; then echo "second stage accepted"; exit 1; fi
mkdir -m 700 "$sandbox/rejected"
printf 'synthetic\n' > "$sandbox/repo/.env"
git -C "$sandbox/repo" add -f .env
git -C "$sandbox/repo" commit -qm "forbidden tracked env fixture"
bad=$(git -C "$sandbox/repo" rev-parse HEAD)
if bash "$script" "$sandbox/repo" "$bad" "$sandbox/rejected"; then echo "tracked env accepted"; exit 1; fi
test -z "$(find "$sandbox/rejected" -mindepth 1 -print -quit)"
echo "ISOLATED_RELEASE_STAGE_GUARDS: PASS"
