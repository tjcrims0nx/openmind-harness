#!/bin/sh
# Service entry point inside a dedicated, delegated cgroup v2 unit.
# An ordinary unprivileged service account runs both this script and OMH.
set -eu
unit="/sys/fs/cgroup$(sed -n 's/^0:://p' /proc/self/cgroup)"
[ "$unit" != /sys/fs/cgroup ] && [ "$unit" != /sys/fs/cgroup/ ] || exit 1
mkdir -p "$unit/host" "$unit/executions"
printf '%s\n' "$$" > "$unit/host/cgroup.procs"
printf '%s\n' '+cpu +memory +pids' > "$unit/cgroup.subtree_control"
pool="$unit/executions"
printf '%s\n' '100000 100000' > "$pool/cpu.max"
printf '%s\n' 536870912 > "$pool/memory.max"
printf '%s\n' 0 > "$pool/memory.swap.max"
printf '%s\n' 64 > "$pool/pids.max"
printf '%s\n' '+cpu +memory +pids' > "$pool/cgroup.subtree_control"
export OMH_CGROUP_ROOT="$pool"
exec "$@"
