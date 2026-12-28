# Used by test.sh and two-copies.sh: everything Briefcase needs, in containers that see only each other.
# They share one network without a way out, so nothing real can be asked. All addresses are http://127.0.0.1, which our settings accept without https.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
image="${1:-}"; [ -n "$image" ] || { sed -n '2,/^set\|^\. /p' "$0" | grep '^#' | sed 's/^# \{0,1\}//'; exit 2; }
P="briefcase-pods-$$"; label="briefcase-pods-test=$$"; scratch="$(mktemp -d)"
POSTGRES=postgres:18-alpine; S3=adobe/s3mock:5.2.3; NODE=node:22-alpine
# Live, new files go into the folder accounts. The one from before, organizations, still holds saved files.
KEY_PREFIX=accounts
export APP_SECRET=sa_app_test_of_no_use_0000 WEBHOOK_SECRET=whsec_test_webhook_secret_of_no_use

clean() {
  local all; all=$(docker ps -aq --filter "label=$label")
  # shellcheck disable=SC2086
  [ -z "$all" ] || docker rm -fv $all >/dev/null 2>&1
  docker volume rm "$P-certificates" >/dev/null 2>&1; docker network rm "$P" >/dev/null 2>&1
  rm -rf "$scratch"
}
trap clean EXIT; trap 'exit 130' INT TERM HUP
stop_here() { echo "STOPPED: $*"; exit 1; }
wait_for() { local what=$1 i; shift; for i in $(seq 240); do "$@" >/dev/null 2>&1 && return 0; sleep 0.5; done; stop_here "$what did not start"; }
inside() { docker exec "$P" "$@"; }

certificates() { # a certificate authority of our own, the database's certificate, as RDS has them, and one for the stand-ins of Postmark and Gemini
  (cd "$scratch" && openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Briefcase test CA" -keyout ca.key -out rds.pem \
    && openssl req -newkey rsa:2048 -nodes -subj "/CN=127.0.0.1" -keyout server.key -out server.csr \
    && printf 'subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n' > names \
    && openssl x509 -req -in server.csr -CA rds.pem -CAkey ca.key -CAcreateserial -days 2 -extfile names -out server.crt \
    && openssl req -newkey rsa:2048 -nodes -subj "/CN=outside" -keyout outside.key -out outside.csr \
    && printf 'subjectAltName=DNS:api.postmarkapp.com,DNS:generativelanguage.googleapis.com\nbasicConstraints=CA:FALSE\n' > outside-names \
    && openssl x509 -req -in outside.csr -CA rds.pem -CAkey ca.key -CAcreateserial -days 2 -extfile outside-names -out outside.crt \
    && printf 'token-of-the-pod' > pod-identity && chmod 644 ./*) >"$scratch/openssl.log" 2>&1 || { cat "$scratch/openssl.log"; stop_here "no certificates"; }
}

setup() {
  certificates
  docker volume create --label "$label" "$P-certificates" >/dev/null || stop_here "Docker does not work"
  # the stand-ins for our other projects, the guard of the storage, and the place where the tests run
  docker network create --internal --label "$label" "$P" >/dev/null || stop_here "no network"
  # Only here do Postmark and Gemini have other addresses. Every container below shares these names.
  docker run -d --name "$P" --network "$P" --label "$label" --add-host api.postmarkapp.com:127.0.0.1 --add-host generativelanguage.googleapis.com:127.0.0.1 -v "$P-certificates:/certificates" -e BRIEFCASE_ACCOUNTS_WEBHOOK_SECRET="$WEBHOOK_SECRET" -e REGIONS=strict -e BRIEFCASE_S3_KEY_PREFIX="$KEY_PREFIX" \
    "$NODE" sh -c 'until [ -f /test/ready ]; do sleep 0.1; done; node /test/s3-guard.mjs & exec node /test/neighbours.mjs' >/dev/null || stop_here "no $NODE"
  docker cp -q "$here/test/." "$P:/test" && docker cp -q "$here/../pod.yaml" "$P:/pod.yaml" && docker cp -q "$scratch/outside.key" "$P:/test/" && docker cp -q "$scratch/outside.crt" "$P:/test/" && docker cp -q "$scratch/rds.pem" "$P:/certificates/" && docker cp -q "$scratch/pod-identity" "$P:/certificates/" || stop_here "files could not be copied"
  inside touch /test/ready
  wait_for "the storage guard" inside wget -qO- http://127.0.0.1:9000/__calls
  # the database, made like the real one: the owner of the tables is no superuser, everybody comes in over TLS
  docker create --name "$P-db" --label "$label" --network "container:$P" -e POSTGRES_PASSWORD=unused "$POSTGRES" >/dev/null || stop_here "no $POSTGRES"
  cat > "$scratch/first.sh" <<'IN'
set -e
install -m 600 /server.key "$PGDATA/server.key"; install -m 600 /server.crt "$PGDATA/server.crt"
printf "ssl = on\nfsync = off\nlog_min_messages = warning\n" >> "$PGDATA/postgresql.conf"
psql -v ON_ERROR_STOP=1 -U postgres \
  -c "create role briefcase_accounts_api login nosuperuser nocreatedb nocreaterole nobypassrls password 'briefcase-api-local-only'" \
  -c "create role briefcase_accounts_worker login nosuperuser nocreatedb nocreaterole bypassrls password 'briefcase-worker-local-only'" \
  -c "create role briefcase login nosuperuser nocreatedb nocreaterole nobypassrls password 'owner-of-no-use'" \
  -c "create database briefcase owner briefcase template template0" -c "revoke all on database briefcase from public" \
  -c "grant connect on database briefcase to briefcase_accounts_api, briefcase_accounts_worker"
IN
  chmod 644 "$scratch/first.sh"
  docker cp -q "$scratch/server.key" "$P-db:/server.key" && docker cp -q "$scratch/server.crt" "$P-db:/server.crt" \
    && docker cp -q "$scratch/first.sh" "$P-db:/docker-entrypoint-initdb.d/first.sh" \
    && docker start "$P-db" >/dev/null || stop_here "the database could not be made"
  docker run -d --name "$P-s3" --label "$label" --network "container:$P" "$S3" >/dev/null || stop_here "no $S3"
  wait_for "the database" docker exec "$P-db" psql -h 127.0.0.1 -U postgres -d briefcase -c 'select 1'
  wait_for "the storage" inside wget -qO- http://127.0.0.1:9090/
  inside node --input-type=module -e "
    import { s3, FORMER, PRESENT, PLAIN, CUSTOMER } from '/test/kit.mjs';
    for (const bucket of [FORMER, PRESENT, PLAIN, CUSTOMER]) if (!(await s3('PUT', bucket)).ok) throw new Error('no bucket');
    for (const bucket of [FORMER, PRESENT]) {
      const on = await s3('PUT', bucket, '', 'versioning', {}, '<VersioningConfiguration xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\"><Status>Enabled</Status></VersioningConfiguration>');
      if (!on.ok) throw new Error('the storage cannot keep versions: ' + await on.text());
    }" || stop_here "the buckets could not be made"
}

url() { echo "postgres://$1:$2@127.0.0.1:5432/briefcase?sslmode=verify-full&sslrootcert=/certificates/rds.pem"; }
api_url=$(url briefcase_accounts_api briefcase-api-local-only); worker_url=$(url briefcase_accounts_worker briefcase-worker-local-only); owner_url=$(url briefcase owner-of-no-use)
# like the pod: read-only disk, /tmp in memory, its user, its memory limit, no rights of any kind
pod=(--label "$label" --network "container:$P" --read-only --tmpfs /tmp:size=300m,mode=1777 --user 65532:65532 --memory 512m --memory-swap 512m
  --cap-drop ALL --security-opt no-new-privileges -v "$P-certificates:/certificates:ro")
settings=(-e BRIEFCASE_ENVIRONMENT=development -e SILICON_BRIEFCASE_BACKEND_URL=http://127.0.0.1:8081 -e SILICON_BRIEFCASE_URL=http://localhost:4100
  -e SILICON_ACCOUNTS_BACKEND_URL=http://127.0.0.1:9589 -e SILICON_ORGANIZATIONS_BACKEND_URL=http://127.0.0.1:9589 -e SILICON_CONTACTS_BACKEND_URL=http://127.0.0.1:9589
  -e BRIEFCASE_APP_SECRET="$APP_SECRET" -e BRIEFCASE_ACCOUNTS_WEBHOOK_SECRET="$WEBHOOK_SECRET"
  -e AWS_ENDPOINT_URL_STS=http://127.0.0.1:9589/sts -e BRIEFCASE_S3_ENDPOINT_URL=http://127.0.0.1:9000 -e BRIEFCASE_S3_FORCE_PATH_STYLE=true -e BRIEFCASE_S3_KEY_PREFIX="$KEY_PREFIX"
  -e "BRIEFCASE_PROOF_ISSUERS=briefcase.uploads.reserve=waveform|scribe briefcase.uploads.commit=waveform|scribe briefcase.uploads.status=waveform|scribe briefcase.uploads.cancel=waveform|scribe briefcase.folders.create=waveform|scribe briefcase.entries.list=waveform|scribe|interface briefcase.entries.trash=waveform|scribe|interface briefcase.files.read=waveform|scribe|interface briefcase.invitations.create=waveform|scribe|interface briefcase.link_access.update=waveform|scribe|interface"
  -e BRIEFCASE_PROOF_FIRST_PARTY_ISSUERS=interface -e BRIEFCASE_WORKER_MAINTENANCE_INTERVAL_SECONDS=2 -e BRIEFCASE_LOG_FILTER=silicon_briefcase=info)
# the rights at the storage come like in EKS: from an address that hands them out against the pod's token
present=(-e BRIEFCASE_S3_REGION=ap-south-1 -e BRIEFCASE_S3_BUCKET=briefcase-present -e BRIEFCASE_S3_FORMER_BUCKET=briefcase-former
  -e AWS_CONTAINER_CREDENTIALS_FULL_URI=http://127.0.0.1:9589/aws/credentials -e AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE=/certificates/pod-identity)
former=(-e BRIEFCASE_S3_REGION=us-east-1 -e BRIEFCASE_S3_BUCKET=briefcase-former -e AWS_ACCESS_KEY_ID=host -e AWS_SECRET_ACCESS_KEY=host-secret)

# What the tests may ask for: start NAME [SETTING=VALUE...], term, kill, wait, remove, logs, watch, peak and idle NAME, and check USER.
start() {
  local name=$1 port command more=(); shift
  docker rm -fv "$P-$name" >/dev/null 2>&1
  case $name in
    host) port=8080; command=/briefcase-api; more=("${former[@]}" -e BRIEFCASE_DATABASE_URL="$api_url") ;;
    api1) port=8081; command=/briefcase-api; more=("${present[@]}" -e BRIEFCASE_DATABASE_URL="$api_url") ;;
    api2) port=8082; command=/briefcase-api; more=("${present[@]}" -e BRIEFCASE_DATABASE_URL="$api_url") ;;
    worker1) port=8083; command=/briefcase-worker; more=("${present[@]}" -e BRIEFCASE_WORKER_DATABASE_URL="$worker_url") ;;
    worker2) port=8084; command=/briefcase-worker; more=("${present[@]}" -e BRIEFCASE_WORKER_DATABASE_URL="$worker_url") ;;
    powerful) port=8085; command=/briefcase-api; more=("${present[@]}" -e BRIEFCASE_DATABASE_URL="$worker_url") ;;
    *) echo "unknown $name"; return 1 ;;
  esac
  local setting; for setting in "$@"; do more+=(-e "$setting"); done
  docker run -d --name "$P-$name" "${pod[@]}" "${settings[@]}" -e BRIEFCASE_BIND_ADDR="127.0.0.1:$port" -e BRIEFCASE_WORKER_BIND_ADDR="127.0.0.1:$port" \
    "${more[@]}" "$image" "$command" 2>&1 | cut -c1-12
}
bytes() { awk '{ n = $1; sub(/[A-Za-z]+$/, "", n); if ($1 ~ /GiB$/) n *= 1024; if ($1 ~ /KiB$/) n /= 1024; printf "%.1f\n", n }'; }
serve() {
  local verb=$1 name=${2:-}; shift 2
  case $verb in
    start) start "$name" "$@" ;;
    term) docker kill -s TERM "$P-$name" ;;
    kill) docker kill "$P-$name" ;;
    remove) docker rm -fv "$P-$name" ;;
    wait) docker wait "$P-$name" >/dev/null; docker inspect -f '{{.State.ExitCode}} {{.State.OOMKilled}}' "$P-$name" ;;
    logs) docker logs --tail "${1:-300}" "$P-$name" 2>&1 ;;
    watch) nohup docker stats --format '{{.MemUsage}}' "$P-$name" > "$scratch/memory-$name" 2>/dev/null & echo $! > "$scratch/watch-$name" ;;
    peak) kill "$(cat "$scratch/watch-$name")"; perl -pe 's/\e\[[0-9;]*[A-Za-z]//g' "$scratch/memory-$name" | awk 'NF' | bytes | sort -n | tail -1 ;;
    # Runs the program that compares every file with the database. The last line is its exit code.
    check) local user="$worker_url"; [ "$name" = api ] && user="$api_url"
      docker run --rm "${pod[@]}" "${settings[@]}" "${present[@]}" -e BRIEFCASE_WORKER_DATABASE_URL="$user" "$image" /briefcase-check-files 2>&1; echo "$?" ;;
    idle) docker stats --no-stream --format '{{.MemUsage}}' "$P-$name" | bytes ;;
    *) echo "unknown $verb" ;;
  esac
}
# Runs one test inside and does what it asks for outside.
run() {
  local name=$1 number words status; echo; echo "== $name"
  docker exec -i "$P" node "/test/$name.mjs" 2>&1 | while IFS= read -r line; do
    case $line in
      "@ "*) read -r _ number words <<< "$line"
        # shellcheck disable=SC2086
        { serve $words < /dev/null > "$scratch/answer-$number" 2>&1; docker exec -i "$P" sh -c "cat > /tmp/part-$number && mv /tmp/part-$number /tmp/answer-$number" < "$scratch/answer-$number"; } & ;;
      *) printf '%s\n' "$line" ;;
    esac
  done
  status=${PIPESTATUS[0]}
  if [ "$status" != 0 ]; then
    failed="${failed:-} $name"
    for c in host api1 api2 worker1 worker2; do
      docker logs --tail 400 "$P-$c" 2>/dev/null > "$scratch/log" && grep -E 'ERROR|WARN|panic' "$scratch/log" | tail -12 | sed "s/^/  $c: /" | cut -c1-600
    done
  fi
  for c in host api1 api2 worker1 worker2 powerful; do docker rm -fv "$P-$c" >/dev/null 2>&1; done
}
migrate() { docker run --rm "${pod[@]}" -e BRIEFCASE_ENVIRONMENT=production -e BRIEFCASE_MIGRATOR_DATABASE_URL="$owner_url" "$image" /briefcase-migrate; }
finish() { echo; if [ -n "${failed:-}" ]; then echo "FAILED:$failed"; exit 1; fi; echo "All tests passed."; }
