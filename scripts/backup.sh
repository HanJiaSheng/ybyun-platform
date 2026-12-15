#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/my-model-hub}"
cd "${APP_DIR}"
umask 077
mkdir -p backups
stamp="$(date +%F-%H%M%S)"

release_metadata=()
if [ -f .release/state.json ]; then
  release_metadata+=(
    .release/state.json
  )
fi

running_writers=()
for service in new-api portal tool-gateway; do
  container_id="$(docker compose ps -q "${service}" 2>/dev/null || true)"
  if [ -n "${container_id}" ] \
    && [ "$(docker inspect --format '{{.State.Running}}' "${container_id}" 2>/dev/null || true)" = "true" ]; then
    running_writers+=("${service}")
  fi
done

restore_writers() {
  if [ "${#running_writers[@]}" -gt 0 ]; then
    docker compose start "${running_writers[@]}" >/dev/null
  fi
}

trap restore_writers EXIT
if [ "${#running_writers[@]}" -gt 0 ]; then
  docker compose stop "${running_writers[@]}" >/dev/null
fi

docker compose exec -T mysql sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' > "backups/mysql-${stamp}.sql"
tar -czf "backups/data-${stamp}.tar.gz" \
  data/new-api \
  data/redis \
  portal/server.js \
  portal/lib \
  portal/public \
  portal/package.json \
  portal/package-lock.json \
  portal/Dockerfile \
  portal/nginx-admin.conf \
  portal/data \
  tool-gateway/src \
  tool-gateway/package.json \
  tool-gateway/package-lock.json \
  tool-gateway/Dockerfile \
  tool-gateway/data \
  tool-gateway/config \
  .env \
  "${release_metadata[@]}" \
  docker-compose.yml
restore_writers
trap - EXIT
find backups -type f -mtime +14 -delete

echo "Backup created: ${APP_DIR}/backups/*-${stamp}.*"
