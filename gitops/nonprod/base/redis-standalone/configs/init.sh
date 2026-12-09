#
# Prepares the standalone Redis configuration for this single-node pod.
#
# Cleans up any leftover replica or Sentinel configuration files on PVCs
# migrated from the Sentinel topology, then sets redis ownership without
# modifying lost+found.
#

set -euo pipefail

cp /etc/primary.conf /data/primary.conf
ln --force --symbolic /data/primary.conf /data/redis.conf
rm -f /data/replica.conf /data/sentinel.conf /data/sentinel.conf.new

#
# Redis drops privileges to the redis user, and the image entrypoint skips its
# own permission fixes when config files (or ext4 lost+found) are in /data.
# Give redis ownership of /data, the generated config, and any existing
# persistence files without modifying lost+found.
#
chown redis:redis /data /data/primary.conf
chmod u+rwx /data
chmod u+rw /data/primary.conf
chown --no-dereference redis:redis /data/redis.conf
if [[ -d /data/appendonlydir ]]; then
  find /data/appendonlydir \( ! -user redis -o ! -group redis \) -exec chown redis:redis {} +
fi
find /data -maxdepth 1 -name '*.rdb' \( ! -user redis -o ! -group redis \) -exec chown redis:redis {} +
