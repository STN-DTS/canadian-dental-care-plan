#!/usr/bin/env bash
set -euo pipefail

test_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
configs=${REDIS_CONFIG_DIRECTORY:-$test_directory/../configs}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Exercise role selection with a stale self-primary record, without touching a PVC.
cp "$configs/sentinel.conf" "$work/template.conf"
echo 'sentinel monitor myprimary redis-dev-0.redis-headless-dev 6379 2' > "$work/sentinel.conf"
sed -e "s|/etc/sentinel.conf|$work/template.conf|g" \
    -e "s|/data/|$work/|g" \
    -e '/^echo "Configuring this pod as /q' "$configs/init.sh" > "$work/init.sh"
grep -q '^echo "Configuring this pod as ' "$work/init.sh"

hostname() {
  case ${1:-} in
    -i) echo 10.0.0.1 ;;
    -f) echo redis-dev-0.redis-headless-dev.test.svc.cluster.local ;;
    *) echo redis-dev-0 ;;
  esac
}
getent() { printf '10.0.0.2\n10.0.0.3\n'; }
sleep() {
  attempt=$((attempt + 1))
  SECONDS=$((SECONDS + 30))
}
timeout() {
  local host=redis-dev-1.redis-headless-dev flags=master
  if [[ ${!#} == role ]]; then
    if [[ $scenario == password_mismatch ]]; then
      echo 'NOAUTH Authentication required.'
      return 1
    fi
    echo master
    return
  fi
  case $scenario in
    silence) return 1 ;;
    transient) ((attempt > 0)) || return 1 ;;
    disagreement)
      ((attempt == 0)) || return 1
      if [[ $4 == 10.0.0.3 ]]; then host=redis-dev-0.redis-headless-dev; fi
      ;;
    failover) flags=master,failover_in_progress ;;
    incomplete) flags='' ;;
  esac
  printf 'ip\n%s\nport\n6379\nflags\n%s\n' "$host" "$flags"
}
export -f hostname getent sleep timeout

check() {
  local scenario=$1 bootstrap=$2 expected_status=$3 expected=$4 result status=0
  result=$(scenario=$scenario attempt=0 REDIS_PASSWORD=synthetic BOOTSTRAP_PRIMARY=$bootstrap \
    bash "$work/init.sh" 2>&1) || status=$?
  if [[ $result != *"$expected"* || $status != "$expected_status" ]]; then
    echo "FAIL: $scenario (bootstrap=$bootstrap): $result" >&2
    exit 1
  fi
  echo "PASS: $scenario (bootstrap=$bootstrap)"
}

check silence '' 1 'Aborting initialization'
check transient '' 0 'Configuring this pod as replica (primary redis-dev-1.redis-headless-dev:6379)'
check password_mismatch '' 1 'Aborting initialization'
check disagreement redis-dev-0 1 'Aborting initialization'
check failover redis-dev-0 1 'Aborting initialization'
check incomplete redis-dev-0 1 'Aborting initialization'
check silence redis-dev-0 0 'Configuring this pod as primary'
check silence redis-dev-2 0 'Configuring this pod as replica (primary redis-dev-2.redis-headless-dev:6379)'
check silence redis-0 1 'BOOTSTRAP_PRIMARY must name a pod'
