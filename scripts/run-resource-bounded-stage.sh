#!/usr/bin/env bash
# Operator-only transient build unit. No deployment or service configuration changes.
set -Eeuo pipefail
umask 077
[[ $# -eq 1 && "$1" =~ ^[0-9a-f]{40}$ ]] || { echo "Usage: run-resource-bounded-stage.sh EXACT_SHA"; exit 2; }
[[ $(id -u) == 0 ]] || { echo "BLOCKED: operator root required"; exit 2; }
SHA=$1
BASE=/var/cache/drvo-isolated-build
SOURCE="$BASE/source"
STAGE="$BASE/stage"
RUNNER=/usr/local/libexec/drvo-stage-isolated-release
BUILD_USER=drvo-build
die(){ echo "BLOCKED: $1"; exit 2; }
# Explicitly provision a separate unprivileged account and directories first.
uid=$(id -u "$BUILD_USER") || die "independent build user unavailable"
[[ "$uid" != 0 && "$uid" != "$(id -u drvowa)" ]] || die "unsafe build identity"
for svc in drvowa.service drvowa-ai-worker.service; do
 user=$(systemctl show "$svc" -p User --value)
 [[ -n "$user" && "$user" != "$BUILD_USER" ]] || die "runtime user overlaps or is unknown"
 systemctl is-active --quiet "$svc" || die "running service not healthy"
done
for d in "$BASE" "$SOURCE" "$STAGE"; do
 [[ -d "$d" && ! -L "$d" && "$(realpath -e "$d")" == "$d" ]] || die "invalid staging directory"
done
[[ "$(stat -c '%u:%a' "$BASE")" == 0:755 ]] || die "base must be root owned 0755"
[[ "$(stat -c '%u:%a' "$STAGE")" == "$uid:700" ]] || die "stage must be build-user owned 0700"
[[ "$(stat -c '%u:%a' "$RUNNER")" == 0:755 && ! -L "$RUNNER" && "$(realpath -e "$RUNNER")" == "$RUNNER" ]] || die "reviewed runner must be root controlled"
[[ "$(stat -c '%u:%a' /usr/local/libexec)" == 0:755 ]] || die "runner directory must be root controlled"
# Avoid spending production memory on a build while the VPS is under pressure.
available=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
[[ "$available" =~ ^[0-9]+$ && "$available" -ge 6291456 ]] || die "at least 6 GiB available RAM required"
[[ "$(stat -fc %T /sys/fs/cgroup)" == cgroup2fs ]] || die "cgroup v2 required"
printf 'MEM_AVAILABLE_BEFORE_KIB=%s\n' "$available"
# Fixed transient unit prevents competing builds. No extra persistent daemon.
# Registry access is required; production configuration and home directories
# are hidden. Source is read-only; only the stage and private /tmp are writable.
systemd-run --unit=drvo-isolated-build --wait --collect --pipe \
 --property=User="$BUILD_USER" --property=Group="$(id -gn "$BUILD_USER")" \
 --property=WorkingDirectory="$STAGE" \
 --property=ProtectSystem=strict --property=ProtectHome=yes \
 --property=PrivateTmp=yes --property=PrivateDevices=yes \
 --property=NoNewPrivileges=yes \
 --property="InaccessiblePaths=-/var/lib/drvowa -/etc/drvowa -/etc/drvo-backup -/etc/drvo-recovery -/var/opt/mssql" \
 --property="ReadWritePaths=$STAGE" --property="ReadOnlyPaths=$SOURCE" \
 --property=MemoryAccounting=yes --property=MemoryHigh=3G \
 --property=MemoryMax=5G --property=MemorySwapMax=512M \
 --property=CPUAccounting=yes --property=CPUQuota=150% \
 --property=TasksMax=192 --property=Nice=10 \
 --property=IOWeight=25 --property=RuntimeMaxSec=20min \
 /usr/bin/bash "$RUNNER" "$SOURCE" "$SHA" "$STAGE"
echo "BUILD_ONLY: resource-bounded transient unit exited successfully"
