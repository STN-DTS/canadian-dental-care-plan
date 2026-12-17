#
# Prepares the Redis and Sentinel configuration for this pod.
#
# The running Sentinels decide the role, so a recreated pod rejoins the current
# primary. Only a controlled cold start may name a primary without Sentinel.
#

set -euo pipefail

discovery_timeout_seconds=90

pod_name=$(hostname)
[[ $pod_name =~ ^(.+)-([0-9]+)$ ]] || { echo "Unexpected hostname: $pod_name" >&2; exit 1; }
statefulset_name=${BASH_REMATCH[1]}
pod_ip=$(hostname -i | awk '{ print $1 }')

# Derive the headless service from the Kubernetes StatefulSet FQDN
# (<pod>.<serviceName>.<namespace>.svc.<cluster-domain>) when present, or fall
# back to the template service plus any StatefulSet name suffix (e.g. -dev).
read -r _ _ _ template_host seed_port _ < <(grep '^sentinel monitor myprimary ' /etc/sentinel.conf)
pod_fqdn=$(hostname -f 2>/dev/null || true)
if [[ $pod_fqdn == "$pod_name".*.svc.* ]]; then
  headless_service=${pod_fqdn#"$pod_name".}
  headless_service=${headless_service%%.*}
else
  headless_service=${template_host#*.}${statefulset_name#redis}
fi
pod_host=${pod_name}.${headless_service}
bootstrap_host=''
if [[ -n ${BOOTSTRAP_PRIMARY:-} ]]; then
  # Both Sentinel StatefulSets have three pods. Require an exact pod name.
  if [[ $BOOTSTRAP_PRIMARY != "$statefulset_name"-[012] ]]; then
    echo "BOOTSTRAP_PRIMARY must name a pod in $statefulset_name (0-2)." >&2
    exit 1
  fi
  bootstrap_host=$BOOTSTRAP_PRIMARY.$headless_service
fi

#
# Prints "host port flags" when every Sentinel that answers agrees on the primary.
# The flags are the union of the Sentinels' flags for the primary, such as o_down.
# Returns 1 for silence and 2 for conflicting or incomplete replies.
#
sentinel_primary() {
  local peer reply host port peer_flags flags=''
  local -A answers=()
  for peer in $(getent ahostsv4 "$headless_service" | awk '{ print $1 }' | sort -u || true); do
    [[ $peer == "$pod_ip" ]] && continue
    # Read address and failover flags from the same Sentinel snapshot.
    reply=$(timeout 3 redis-cli -h "$peer" -p 26379 --raw sentinel master myprimary 2>/dev/null) || continue
    read -r host port peer_flags < <(awk 'NR % 2 { key = $0; next }
      { fields[key] = $0 }
      END { print fields["ip"], fields["port"], fields["flags"] }' <<< "$reply")
    [[ -n $host && $port =~ ^[0-9]+$ && ,$peer_flags, == *,master,* ]] || return 2
    answers["$host $port"]=1
    flags+=,$peer_flags
  done
  case ${#answers[@]} in
  0) return 1 ;;
  1) echo "${!answers[*]} ${flags#,}" ;;
  *) return 2 ;;
  esac
}

is_primary() {
  [[ $(REDISCLI_AUTH=$REDIS_PASSWORD timeout 3 redis-cli -h "$1" -p "$2" --raw role 2>/dev/null | head -n 1) == master ]]
}

role=''
sentinel_seen=false
deadline=$((SECONDS + discovery_timeout_seconds))
while ((SECONDS < deadline)); do
  if answer=$(sentinel_primary); then
    sentinel_seen=true
    read -r host port flags <<< "$answer"
    if [[ ,$flags, == *,o_down,* || ,$flags, == *,failover_in_progress,* ]]; then
      echo "Sentinel reports an unavailable primary or failover. Waiting."
    elif [[ $host == "$pod_host" || $host == "$pod_ip" ]]; then
      role=primary primary_host=$pod_host primary_port=$port
      break
    elif [[ $host == "$bootstrap_host" ]] || is_primary "$host" "$port"; then
      # OrderedReady can start replicas before the designated bootstrap primary.
      role=replica primary_host=$host primary_port=$port
      break
    else
      echo "Sentinel reports primary $host:$port, but it does not answer as a primary yet. Waiting."
    fi
  elif (($? == 1)); then
    echo "No Sentinel answered. Waiting."
  else
    sentinel_seen=true
    echo "Sentinel replies conflict or are incomplete. Waiting."
  fi
  sleep 2
done

if [[ -z $role ]]; then
  if $sentinel_seen || [[ -z $bootstrap_host ]]; then
    echo "Cannot determine a safe Redis primary after discovery. Aborting initialization." >&2
    exit 1
  fi
  echo "No Sentinel answered during discovery. Bootstrapping with $bootstrap_host."
  primary_host=$bootstrap_host primary_port=$seed_port
  [[ $pod_host == "$bootstrap_host" ]] && role=primary || role=replica
fi
echo "Configuring this pod as $role (primary $primary_host:$primary_port)."

# Every node keeps the primary's append-only file settings, so a replica promoted by Sentinel restarts with its data.
{
  cat /etc/primary.conf
  echo
  echo "replica-announce-ip $pod_host"
} > /data/primary.conf
{
  cat /data/primary.conf
  echo
  echo "replicaof $primary_host $primary_port"
} > /data/replica.conf

#
# Keep Sentinel's myid so the other Sentinels update this one's address instead
# of keeping a stale entry for every pod recreation.
#
sentinel_id=$(awk '$1 == "sentinel" && $2 == "myid" { print $3 }' /data/sentinel.conf 2>/dev/null || true)
rm -f /data/sentinel.conf.new
(
  umask 0077
  {
    awk -v host="$primary_host" -v port="$primary_port" \
      '$1 == "sentinel" && $2 == "monitor" && $3 == "myprimary" { $4 = host; $5 = port } { print }' /etc/sentinel.conf
    echo
    if [[ -n $sentinel_id ]]; then
      echo "sentinel myid $sentinel_id"
    fi
    echo "sentinel announce-hostnames yes"
    echo "sentinel announce-ip $pod_host"
    echo "sentinel auth-pass myprimary ${REDIS_PASSWORD}"
  } > /data/sentinel.conf.new
)
chown redis:redis /data/sentinel.conf.new
mv /data/sentinel.conf.new /data/sentinel.conf

ln --force --symbolic "/data/$role.conf" /data/redis.conf

#
# Redis and Sentinel drop privileges to the redis user, and the image entrypoint
# skips its own permission fixes when config files (or ext4 lost+found) are in
# /data. Give redis ownership of /data, the generated configs, and any existing
# persistence files without modifying lost+found.
#
chown redis:redis /data /data/primary.conf /data/replica.conf
chmod u+rwx /data
chmod u+rw /data/primary.conf /data/replica.conf
chown --no-dereference redis:redis /data/redis.conf
if [[ -d /data/appendonlydir ]]; then
  find /data/appendonlydir \( ! -user redis -o ! -group redis \) -exec chown redis:redis {} +
fi
find /data -maxdepth 1 -name '*.rdb' \( ! -user redis -o ! -group redis \) -exec chown redis:redis {} +
