#!/usr/bin/env bash
# Run Briefcase on this host itself, as systemd services without containers. Run as root:
#   install-native.sh TARBALL SHA256 REVISION [backend|web]   put a release live, both parts unless one is named
#   install-native.sh rollback [backend|web]                  go back to what ran before the last release
# A release that fails is undone by itself: the native release before it comes back or, the first time, the
# containers, which are only stopped and disabled. Database migrations are never undone.
set -euo pipefail
umask 077
base=/opt/silicon-briefcase
settings=/etc/silicon-briefcase
system_units=/etc/systemd/system
sessions=/var/lib/briefcase-browser-sessions
ca_bundle=$base/aws-rds-global-bundle.pem
swap_file=/briefcase.swap
owner_secret='arn:aws:secretsmanager:us-east-1:234951665042:secret:rds!db-89aa55e6-bcef-45e2-b68e-a8c1b29c9da4-7ocG2t'

refuse() { echo "$*" >&2; exit 2; }
# Prints a name for each service of a part: names PREFIX PART.
names() { if [ "$2" = web ]; then echo "$1-web"; else echo "$1-api $1-worker"; fi; }
native() { names briefcase "$1"; }
containers() { names silicon-briefcase-accounts "$1"; }
target() { readlink "$base/$1" || true; }
# Settings as systemd reads them, next to the originals.
settings_file() { if [ "$1" = web ]; then echo "$settings/accounts-web.systemd.env"; else echo "$settings/accounts/$1.systemd.env"; fi; }

# Settings from docker --env-file form to systemd's EnvironmentFile form: ROLE TARGET SOURCE...
convert=$(cat <<'PY'
import json, os, re, sys
from urllib.parse import quote, urlsplit
role, target, *sources = sys.argv[1:]
values = {}
for source in sources:
    if not os.path.exists(source):
        continue
    # As docker reads it: all after the first = is the value, with its quotes, backslashes and spaces.
    for line in open(source, encoding='utf-8-sig', newline='').read().split('\n'):
        line = line.removesuffix('\r').lstrip()
        if not line or line.startswith('#'):
            continue
        key, separator, value = line.partition('=')
        if not separator or not re.fullmatch('[A-Za-z_][A-Za-z0-9_]*', key):
            raise SystemExit(f'{source} has a line that is not KEY=value')
        if re.search('[\x00-\x08\x0a-\x1f\x7f]', value):
            raise SystemExit(f'{source}: {key} has a control character, which systemd would drop')
        values[key] = value
if role != 'web':
    url = values.get('BRIEFCASE_WORKER_DATABASE_URL' if role == 'worker' else 'BRIEFCASE_DATABASE_URL', '')
    server = url.partition('://')[2].partition('@')[2]
    if urlsplit('//' + server).path != '/briefcase_accounts':
        raise SystemExit(f'Refusing the {role}: its database is not briefcase_accounts')
    if values.get('BRIEFCASE_S3_KEY_PREFIX') != 'accounts':
        raise SystemExit(f'Refusing the {role}: its object prefix is not accounts')
if role == 'api':
    # Docker published the port on this machine only; nothing does that for a native service.
    values['BRIEFCASE_BIND_ADDR'] = '127.0.0.1:8180'
if role == 'migrate':
    owner = json.load(sys.stdin)
    login = ':'.join(quote(owner[key], safe='') for key in ('username', 'password'))
    values = {'BRIEFCASE_ENVIRONMENT': 'production', 'BRIEFCASE_MIGRATOR_DATABASE_URL': f'postgres://{login}@{server}'}
with open(target, 'w') as file:
    for key, value in sorted(values.items()):
        # Inside double quotes only these four characters are special to systemd.
        file.write(key + '="' + re.sub(r'(["\\$`])', r'\\\1', value) + '"\n')
PY
)

# Writes the units of this release beside it, so going back to a release brings its own units back.
write_units() {
  local role user command stop high max own
  mkdir -p "$release/units"
  for role in api worker web; do
    user=10001 command=$base/current-backend/bin/briefcase-$role stop=30
    # Of this directory the two see only the staging folder, under the name the containers knew it by.
    own="MemoryDenyWriteExecute=yes
TemporaryFileSystem=/var/lib/silicon-briefcase:ro
BindPaths=/var/lib/silicon-briefcase/accounts-staging:/var/lib/silicon-briefcase/staging"
    case $role in
      api) high=300M max=350M ;;
      worker) high=215M max=256M ;;
      web)
        user=10002 stop=20 high=260M max=300M
        # Node's heap may reach 160 + 3 x 16 MB; the rest of the limit is for its code and buffers.
        command="$base/current-web/node/node --max-old-space-size=160 --max-semi-space-size=16 --import ./request-timeout.mjs server.js"
        # systemd hands the sign-ins to this user. 143 is how Next.js ends when it is told to stop.
        own="WorkingDirectory=$base/current-web/web
StateDirectory=${sessions##*/}
StateDirectoryMode=0700
Environment=REFRESH_STATE_PATH=$sessions/state.sqlite
TemporaryFileSystem=$base/current-web/web/.next/cache:size=64M,mode=1777
SuccessExitStatus=143" ;;
    esac
    cat > "$release/units/briefcase-$role.service" <<UNIT
# Written by deploy/base-tier/install-native.sh.
[Unit]
Description=Briefcase $role
Wants=network-online.target
After=network-online.target silicon-briefcase-accounts-$role.service
# The container version listens on the same port: starting either one stops the other first.
Conflicts=silicon-briefcase-accounts-$role.service
StartLimitIntervalSec=0
[Service]
Type=exec
ExecStart=$command
EnvironmentFile=$(settings_file $role)
User=$user
Group=$user
Restart=always
RestartSec=2
TimeoutStopSec=$stop
LimitNOFILE=65536
# Over the first limit a service is slowed and its idle memory swapped out; over the second it is restarted.
MemoryHigh=$high
MemoryMax=$max
MemorySwapMax=256M
$own
UMask=0077
CapabilityBoundingSet=
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
# The services cannot read each other's settings in /proc, as in separate containers.
PrivateUsers=yes
ProtectProc=invisible
ProtectClock=yes
ProtectControlGroups=yes
ProtectHostname=yes
ProtectKernelLogs=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM
[Install]
WantedBy=multi-user.target
UNIT
  done
}

# Unpacks a verified tarball beside the running release.
unpack() {
  [ "$(tar -xzOf "$tarball" ./SOURCE_REVISION)" = "$revision" ] || refuse 'The tarball is of another revision'
  if [ -d "$release" ]; then
    tar -xzOf "$tarball" ./SHA256SUMS | cmp -s - "$release/SHA256SUMS" ||
      refuse "$release came from another tarball of this revision; release a new commit"
  else
    rm -rf "$release.partial"
    mkdir -p "$release.partial"
    (umask 022; tar -xzf "$tarball" --no-same-owner --no-same-permissions -C "$release.partial")
    chmod 0755 "$base/releases" "$release.partial"
    if [ -d "$release.partial/web" ]; then mkdir -p "$release.partial/web/.next/cache"; fi
    mv "$release.partial" "$release"
  fi
  (cd "$release" && sha256sum --quiet --check SHA256SUMS) || refuse "$release is damaged"
  local program libraries programs=''
  for part in $parts; do
    if [ "$part" = web ]; then programs="$programs node/node"
    else programs="$programs bin/briefcase-api bin/briefcase-worker bin/briefcase-migrate"; fi
  done
  for program in $programs; do
    [ -x "$release/$program" ] || refuse "The tarball has no $program"
    libraries=$(ldd "$release/$program" 2>&1) || refuse "$program does not run on this host: $libraries"
    if [[ $libraries == *'not found'* ]]; then refuse "$program does not run on this host: $libraries"; fi
  done
}

add_user() {
  if ! getent group "$2" >/dev/null; then groupadd --system --gid "$2" "$1"; fi
  if ! getent passwd "$2" >/dev/null; then
    useradd --system --uid "$2" --gid "$2" --no-create-home --home-dir /nonexistent --shell /sbin/nologin "$1"
  fi
}

# The three services, Nginx and the system may together want more than this host's 910 MB for a moment. Without swap
# the kernel then kills one of them; with it, memory nobody uses goes to disk first. Swappiness 10 keeps it for that.
add_swap() {
  if [ -n "$(swapon --show --noheadings)" ]; then return 0; fi
  if ! dd if=/dev/zero of="$swap_file" bs=1M count=1024 oflag=direct status=none; then
    rm -f "$swap_file"
    refuse 'There is no room for the swap file'
  fi
  chmod 0600 "$swap_file"
  mkswap "$swap_file" >/dev/null
  if ! grep -q "^$swap_file " /etc/fstab; then echo "$swap_file none swap nofail 0 0" >> /etc/fstab; fi
  echo 'vm.swappiness = 10' > /etc/sysctl.d/61-briefcase-swap.conf
  sysctl --quiet --load /etc/sysctl.d/61-briefcase-swap.conf
  swapon "$swap_file"
}

# As the database's owner, whose password only this step ever holds.
migrate() {
  aws secretsmanager get-secret-value --region us-east-1 --secret-id "$owner_secret" --query SecretString --output text |
    python3 -c "$convert" migrate "$temporary/migrate.env" "$settings/accounts/api.env"
  systemd-run --quiet --pipe --wait --collect --property=EnvironmentFile="$temporary/migrate.env" \
    --property=User=10001 --property=Group=10001 --property=CapabilityBoundingSet= --property=NoNewPrivileges=yes \
    --property=ProtectSystem=strict --property=ProtectHome=yes --property=PrivateTmp=yes --property=PrivateUsers=yes \
    "$release/bin/briefcase-migrate"
  rm "$temporary/migrate.env"
}

start() {
  local name
  ln -sfn "$2" "$base/current-$1"
  for name in $(native "$1"); do cp "$2/units/$name.service" "$system_units/"; done
  systemctl daemon-reload
  # A crash-looping old release would otherwise pass its restart count to this one.
  systemctl reset-failed $(native "$1") 2>/dev/null || true
  systemctl restart $(native "$1")
}

start_containers() {
  systemctl disable --now $(native "$1")
  rm -f "$base/current-$1"
  # The website's container reads its sign-ins as its own user.
  if [ "$1" = web ]; then chown -R 1000:1000 "$sessions"; fi
  systemctl enable --now $(containers "$1")
}

# The worker has no health address: a broken one exits and systemd restarts it.
steady() {
  local name
  for name in $(native "$1"); do
    systemctl is-active --quiet "$name" || return 1
    [ "$(systemctl show --property NRestarts --value "$name")" = 0 ] || return 1
  done
}

# Waits until a part answers 200. With a second argument it gives up at the first restart.
answers() {
  local url=http://127.0.0.1:8180/readyz attempt
  if [ "$1" = web ]; then url=http://127.0.0.1:4319/; fi
  for attempt in {1..60}; do
    if [ -n "${2:-}" ] && ! steady "$1"; then return 1; fi
    if [ "$(curl --silent --output /dev/null --max-time 5 --write-out '%{http_code}' "$url")" = 200 ]; then return 0; fi
    sleep 0.5
  done
  return 1
}

back_to() {
  if [ -n "$2" ]; then start "$1" "$2"; else start_containers "$1"; fi
  if ! answers "$1"; then echo "The $1 does not answer: look at it now" >&2; return 1; fi
  echo "The $1 is back on ${2:-the containers}" >&2
}

# Runs however the script ends. Until a release is complete, what it switched goes back.
finish() {
  local status=$? part name
  trap - EXIT
  # A lost terminal must not stop this halfway: neither its signal nor a message it no longer takes.
  trap '' HUP INT TERM PIPE
  set +e
  if [ "$status" != 0 ]; then
    for part in $switched; do
      for name in $(native "$part"); do
        journalctl --unit "$name" --lines 5 --no-pager --output cat >&2
        name=${name#briefcase-}
        if [ -f "$temporary/$name.before" ]; then cp "$temporary/$name.before" "$(settings_file "$name")"; fi
      done
      name=before_$part
      back_to "$part" "${!name}"
    done
    if [ -n "$worker" ]; then systemctl start "$worker"; fi
    echo 'The release failed' >&2
  fi
  rm -rf "$temporary" "$release.partial"
  exit "$status"
}

# Deletes this script's own releases that are neither among the last three nor in use.
prune() {
  local old kept=0
  for old in $(ls -1dt "$base/releases"/*); do
    [ "$(cat "$old/SOURCE_REVISION" 2>/dev/null)" = "${old##*/}" ] || continue
    kept=$((kept + 1))
    if [ "$kept" -le 3 ]; then continue; fi
    case " $(target current-backend) $(target current-web) $(target previous-backend) $(target previous-web) " in
      *" $old "*) ;;
      *) rm -rf "$old" ;;
    esac
  done
}

[ "$(id -u)" = 0 ] || refuse 'Run it as root, on the host'
if [ "${1:-}" = rollback ]; then parts=${2:-'backend web'}; else parts=${4:-'backend web'}; fi
case $parts in 'backend web' | backend | web) ;; *) refuse 'The part is backend or web' ;; esac

if [ "${1:-}" = rollback ]; then
  for part in $parts; do
    now=$(target "current-$part")
    if [ -z "$now" ]; then echo "The $part already runs in containers"; continue; fi
    before=$(target "previous-$part")
    if [ -n "$before" ]; then ln -sfn "$now" "$base/previous-$part"; fi
    back_to "$part" "$before"
  done
  exit
fi

tarball=${1:-} sha256=${2:-} revision=${3:-}
[[ $sha256 =~ ^[0-9a-f]{64}$ && $revision =~ ^[0-9a-f]{40}$ ]] || refuse 'Pass the tarball, its sha256 and its full commit'
[ "$(uname -m)" = aarch64 ] || refuse 'The release is for arm64'
echo "$sha256  $tarball" | sha256sum --quiet --check || refuse 'The tarball is not the one that was built'
release=$base/releases/$revision

switched='' worker='' before_backend=$(target current-backend) before_web=$(target current-web)
temporary=$(mktemp -d /run/briefcase-release.XXXXXX)
trap finish EXIT
trap 'exit 1' HUP INT TERM

# The services run as their own users, which docker gave access to both of these.
chmod a+x "$base"
chmod a+r "$ca_bundle"
unpack
for part in $parts; do
  for name in $(native "$part"); do
    role=${name#briefcase-}
    source=$(settings_file "$role")
    source=${source%.systemd.env}
    [ -f "$source.env" ] || refuse "$source.env is missing"
    python3 -c "$convert" "$role" "$temporary/$role.env" "$source.env" "$source.extra.env"
  done
done
write_units
add_user briefcase 10001
add_user briefcase-web 10002
install -d -m 0700 -o 10001 -g 10001 /var/lib/silicon-briefcase/accounts-staging
add_swap
if [[ $parts == *backend* ]]; then
  # A migration may hand files to the new worker, which the old one would settle its own way.
  for name in briefcase-worker silicon-briefcase-accounts-worker; do
    if systemctl is-active --quiet "$name"; then worker=$name; systemctl stop "$name"; fi
  done
  migrate
fi

for part in $parts; do
  switched="$switched $part"
  for name in $(native "$part"); do
    role=${name#briefcase-}
    live=$(settings_file "$role")
    if [ -f "$live" ]; then cp "$live" "$temporary/$role.before"; fi
    cp "$temporary/$role.env" "$live"
  done
  start "$part" "$release"
  answers "$part" quickly
done
sleep 10
for part in $parts; do steady "$part"; done

for part in $parts; do
  systemctl enable $(native "$part")
  for name in $(containers "$part"); do
    if [ -f "$system_units/$name.service" ]; then systemctl disable "$name"; fi
  done
  before=before_$part
  if [ -n "${!before}" ] && [ "${!before}" != "$release" ]; then ln -sfn "${!before}" "$base/previous-$part"; fi
done
switched=''
touch "$release"
prune
echo "Live: $parts of $revision, without containers"
