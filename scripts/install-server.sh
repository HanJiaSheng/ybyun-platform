#!/usr/bin/env bash
printf '%s\n' 'DISABLED: legacy installer is quarantined pending verified release provenance.' >&2
exit 64
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
SOURCE_COMPOSE="${SOURCE_ROOT}/docker-compose.yml"

APP_DIR="${APP_DIR:-/opt/my-model-hub}"
APP_PORT="${APP_PORT:-3001}"
APP_BIND="${APP_BIND:-0.0.0.0}"
PORTAL_PORT="${PORTAL_PORT:-3002}"
ADMIN_PORTAL_PORT="${ADMIN_PORTAL_PORT:-3003}"
TOOL_GATEWAY_HOST_PORT="${TOOL_GATEWAY_HOST_PORT:-3010}"
TZ_VALUE="${TZ_VALUE:-Asia/Shanghai}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run this script as root."
  exit 1
fi

if [ ! -f "${SOURCE_COMPOSE}" ]; then
  echo "Canonical Compose file not found: ${SOURCE_COMPOSE}"
  exit 1
fi

echo "[1/9] Installing Docker if needed..."
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | bash
fi
systemctl enable --now docker

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose plugin is missing. Install Docker Compose and rerun."
  exit 1
fi

echo "[2/9] Preparing ${APP_DIR}..."
mkdir -p \
  "${APP_DIR}/data/new-api" \
  "${APP_DIR}/data/mysql" \
  "${APP_DIR}/data/redis" \
  "${APP_DIR}/scripts" \
  "${APP_DIR}/backups" \
  "${APP_DIR}/portal/data" \
  "${APP_DIR}/tool-gateway/data" \
  "${APP_DIR}/tool-gateway/config"

if [ ! -f "${APP_DIR}/portal/Dockerfile" ] || [ ! -f "${APP_DIR}/tool-gateway/Dockerfile" ]; then
  echo "Portal or Tool Gateway source is missing under ${APP_DIR}."
  echo "Place the complete repository at APP_DIR before running this installer."
  exit 1
fi

cd "${APP_DIR}"

backup_before_install() {
  local stamp backup_dir mysql_id mysql_running item service container_id
  local -a archive_items=() running_writers=()
  umask 077
  stamp="$(date +%F-%H%M%S)"
  backup_dir="${APP_DIR}/backups/pre-install-${stamp}"
  mkdir -p "${backup_dir}"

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

  for item in \
    .env \
    docker-compose.yml \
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
    tool-gateway/config; do
    if [ -e "${APP_DIR}/${item}" ]; then
      archive_items+=("${item}")
    fi
  done

  if [ "${#archive_items[@]}" -gt 0 ]; then
    tar -czf "${backup_dir}/application.tar.gz" \
      -C "${APP_DIR}" \
      "${archive_items[@]}"
  else
    printf '%s\n' "No pre-existing application files were present." \
      > "${backup_dir}/fresh-install.txt"
  fi

  mysql_id=""
  if [ -f "${APP_DIR}/docker-compose.yml" ] && [ -f "${APP_DIR}/.env" ]; then
    mysql_id="$(docker compose ps -q mysql 2>/dev/null || true)"
  fi
  mysql_running="false"
  if [ -n "${mysql_id}" ]; then
    mysql_running="$(docker inspect --format '{{.State.Running}}' "${mysql_id}" 2>/dev/null || true)"
  fi

  if [ "${mysql_running}" = "true" ]; then
    docker compose exec -T mysql sh -c \
      'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' \
      > "${backup_dir}/mysql.sql"
  elif [ -d "${APP_DIR}/data/mysql" ] \
    && [ -n "$(find "${APP_DIR}/data/mysql" -mindepth 1 -print -quit)" ]; then
    tar -czf "${backup_dir}/mysql-files.tar.gz" \
      -C "${APP_DIR}" \
      data/mysql
  fi

  restore_writers
  trap - EXIT

  printf '%s\n' "Pre-install backup created: ${backup_dir}"
}

echo "[3/9] Creating a pre-install backup before changing configuration..."
backup_before_install

ensure_env_value() {
  local key="$1"
  local value="$2"
  if ! grep -q "^${key}=" .env; then
    printf '%s=%s\n' "${key}" "${value}" >> .env
  fi
}

ensure_secret_value() {
  local key="$1"
  local value="$2"
  local current
  current="$(sed -n "s/^${key}=//p" .env | tail -n 1)"
  if [ -n "${current}" ]; then
    return
  fi
  sed -i "/^${key}=/d" .env
  printf '%s=%s\n' "${key}" "${value}" >> .env
}

echo "[4/9] Initializing environment without replacing existing secrets..."
if [ ! -f .env ]; then
  umask 077
  : > .env
fi
chmod 600 .env

ensure_env_value "APP_BIND" "${APP_BIND}"
ensure_env_value "APP_PORT" "${APP_PORT}"
ensure_env_value "PORTAL_BIND" "0.0.0.0"
ensure_env_value "PORTAL_PORT" "${PORTAL_PORT}"
ensure_env_value "ADMIN_PORTAL_BIND" "0.0.0.0"
ensure_env_value "ADMIN_PORTAL_PORT" "${ADMIN_PORTAL_PORT}"
ensure_env_value "TZ" "${TZ_VALUE}"
ensure_env_value "NEW_API_IMAGE" "calciumion/new-api:v1.0.0-rc.11"
ensure_env_value "MYSQL_DATABASE" "new-api"
ensure_secret_value "MYSQL_ROOT_PASSWORD" "$(openssl rand -base64 32 | tr -d '\n')"
ensure_secret_value "SESSION_SECRET" "$(openssl rand -base64 48 | tr -d '\n')"
ensure_secret_value "CRYPTO_SECRET" "$(openssl rand -hex 32 | tr -d '\n')"
ensure_env_value "PORTAL_APP_NAME" "My Model Hub"
ensure_env_value "PORTAL_ADMIN_EMAIL" "admin@local"
ensure_secret_value "PORTAL_ADMIN_PASSWORD" "$(openssl rand -base64 18 | tr -d '\n')"
ensure_env_value "REGISTER_TRIAL_CREDITS" "10000"

ensure_env_value "QNAIGC_CHAT_BASE_URL" "https://api.qnaigc.com"
ensure_env_value "QNAIGC_CHAT_API_KEY" ""
ensure_env_value "QNAIGC_MEDIA_BASE_URL" "https://api.qnaigc.com"
ensure_env_value "QNAIGC_MEDIA_API_KEY" ""
ensure_env_value "QNAIGC_MEDIA_USD_CNY_RATE" "7.3"
ensure_env_value "QNAIGC_MEDIA_IMAGE_CREDITS" "6850"
ensure_env_value "QNAIGC_MEDIA_VIDEO_CREDITS_PER_SECOND" "41096"
ensure_env_value "QNAIGC_MEDIA_VIDEO_PRO_MULTIPLIER" "1.3333333333"
ensure_env_value "QNAIGC_SEARCH_PRICE_CNY_PER_REQUEST" "0.036"
ensure_env_value "QNAIGC_TOOL_USD_CNY_RATE" "6.7892"

ensure_secret_value "TOOL_BILLING_INTERNAL_SECRET" "$(openssl rand -hex 32 | tr -d '\n')"
ensure_env_value "TOOL_BILLING_URL" "http://portal:3002/api/internal/tool-billing"
ensure_env_value "TOOL_BILLING_OUTBOX_PATH" "/app/data/tool-billing-outbox.json"
ensure_env_value "TOOL_BILLING_OUTBOX_RETRY_MS" "5000"
ensure_env_value "TOOL_BILLING_OUTBOX_BATCH_SIZE" "25"
ensure_env_value "TOOL_BILLING_OUTBOX_DEAD_LETTER_PATH" "/app/data/tool-billing-outbox.dead-letter.json"
ensure_env_value "TOOL_BILLING_TIMEOUT_MS" "5000"
ensure_env_value "TOOL_GATEWAY_MODEL_BASE_URL" "http://new-api:3000/v1"
ensure_env_value "TOOL_GATEWAY_MODEL_NAME" "z-ai/glm-5.2"
ensure_env_value "TOOL_GATEWAY_PUBLIC_MODEL_NAME" "GLM-5.2"
ensure_env_value "TOOL_GATEWAY_BIND_ADDR" "127.0.0.1"
ensure_env_value "TOOL_GATEWAY_HOST_PORT" "${TOOL_GATEWAY_HOST_PORT}"
ensure_env_value "TOOL_GATEWAY_MODEL_API_KEY" ""
ensure_env_value "TOOL_GATEWAY_API_KEY" ""
ensure_env_value "TOOL_GATEWAY_ADMIN_API_KEY" ""
ensure_env_value "TOOL_GATEWAY_UPSTREAM_AUTH_MODE" "new-api-passthrough"
ensure_env_value "TOOL_GATEWAY_ALLOW_DIRECT_MODEL" "false"
ensure_env_value "TOOL_GATEWAY_QNAIGC_SEARCH_URL" "https://api.qnaigc.com/v1/search/web"
ensure_env_value "QNAIGC_TIMEOUT_MS" "15000"
ensure_env_value "TOOL_GATEWAY_BODY_SIZE_LIMIT" "25mb"
ensure_env_value "TOOL_GATEWAY_MAX_TOOL_ROUNDS" "4"
ensure_env_value "TOOL_GATEWAY_MAX_PARALLEL_TOOLS" "4"
ensure_env_value "TOOL_GATEWAY_MAX_TOOL_RESULT_CHARS" "12000"

read_env_value() {
  sed -n "s/^$1=//p" .env | tail -n 1
}

APP_BIND="$(read_env_value APP_BIND)"
APP_PORT="$(read_env_value APP_PORT)"
PORTAL_BIND="$(read_env_value PORTAL_BIND)"
PORTAL_PORT="$(read_env_value PORTAL_PORT)"
ADMIN_PORTAL_BIND="$(read_env_value ADMIN_PORTAL_BIND)"
ADMIN_PORTAL_PORT="$(read_env_value ADMIN_PORTAL_PORT)"
TOOL_GATEWAY_BIND_ADDR="$(read_env_value TOOL_GATEWAY_BIND_ADDR)"
TOOL_GATEWAY_HOST_PORT="$(read_env_value TOOL_GATEWAY_HOST_PORT)"

echo "[5/9] Installing canonical Docker Compose topology..."
TARGET_COMPOSE="${APP_DIR}/docker-compose.yml"
if [ "$(readlink -f "${SOURCE_COMPOSE}")" != "$(readlink -m "${TARGET_COMPOSE}")" ]; then
  install -m 0644 "${SOURCE_COMPOSE}" "${TARGET_COMPOSE}"
fi

echo "[6/9] Writing backup script..."
cat > scripts/backup.sh <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/my-model-hub}"
cd "${APP_DIR}"
umask 077
mkdir -p backups
stamp="$(date +%F-%H%M%S)"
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
  docker-compose.yml
restore_writers
trap - EXIT
find backups -type f -mtime +14 -delete
echo "Backup created: ${APP_DIR}/backups/*-${stamp}.*"
EOF
chmod +x scripts/backup.sh

echo "[7/9] Validating Compose configuration..."
docker compose config --quiet

echo "[8/9] Starting the complete platform..."
docker compose pull new-api mysql redis admin-portal
docker compose up -d --build

health_host_for_bind() {
  case "$1" in
    ""|0.0.0.0)
      printf '%s' "127.0.0.1"
      ;;
    *)
      printf '%s' "$1"
      ;;
  esac
}

wait_for_mysql() {
  local attempt
  for attempt in $(seq 1 60); do
    if docker compose exec -T mysql sh -c \
      'mysqladmin ping -h 127.0.0.1 -uroot -p"$MYSQL_ROOT_PASSWORD" --silent' \
      >/dev/null 2>&1; then
      echo "  MySQL is ready."
      return 0
    fi
    sleep 2
  done
  echo "MySQL did not become ready before the health deadline."
  docker compose ps
  return 1
}

wait_for_http() {
  local name="$1"
  local url="$2"
  local attempt
  for attempt in $(seq 1 60); do
    if curl -fsS --max-time 3 "${url}" >/dev/null 2>&1; then
      echo "  ${name} is ready: ${url}"
      return 0
    fi
    sleep 2
  done
  echo "${name} did not become ready before the health deadline: ${url}"
  docker compose ps
  docker compose logs --tail=100 new-api portal tool-gateway admin-portal
  return 1
}

echo "[9/9] Waiting for database and HTTP health checks..."
wait_for_mysql
wait_for_http \
  "New API" \
  "http://$(health_host_for_bind "${APP_BIND}"):${APP_PORT}/"
wait_for_http \
  "Customer Portal" \
  "http://$(health_host_for_bind "${PORTAL_BIND}"):${PORTAL_PORT}/"
wait_for_http \
  "Admin Portal" \
  "http://$(health_host_for_bind "${ADMIN_PORTAL_BIND}"):${ADMIN_PORTAL_PORT}/"
wait_for_http \
  "Tool Gateway" \
  "http://$(health_host_for_bind "${TOOL_GATEWAY_BIND_ADDR}"):${TOOL_GATEWAY_HOST_PORT}/health"

server_ip="$(hostname -I | awk '{print $1}')"
echo
echo "Done."
echo "New API URL:      http://${server_ip}:${APP_PORT}"
echo "Customer URL:     http://${server_ip}:${PORTAL_PORT}"
echo "Administration:   http://${server_ip}:${ADMIN_PORTAL_PORT}"
echo "Tool Gateway:     bound internally/locally on port ${TOOL_GATEWAY_HOST_PORT}"
echo "Generated secrets are stored only in ${APP_DIR}/.env (mode 600)."
echo "Install path: ${APP_DIR}"
echo
echo "Next commands:"
echo "  cd ${APP_DIR}"
echo "  docker compose ps"
echo "  docker compose logs -f new-api portal tool-gateway admin-portal"
