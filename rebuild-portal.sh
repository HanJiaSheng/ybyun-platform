#!/usr/bin/env bash
printf '%s\n' 'DISABLED: image-only rollback cannot restore bind-mounted source; reconcile release provenance first.' >&2
exit 64
# Rebuild + restart the portal container on the server.
# Detects docker compose v2 ("docker compose") vs v1 ("docker-compose").
set -e

cd /opt/my-model-hub

echo "--- files on server ---"
ls -la portal/public/app.js portal/public/index.html portal/public/styles.css

# 发布护栏：媒体目录是门户的固定能力。若同步包不含两个已发布的 Kling
# 模型，直接停止发布，绝不让旧文件覆盖正在运行的版本。
for required in "qiniu/kling-v2-1-image" "qiniu/kling-video-o1"; do
  if ! grep -Fq "$required" portal/server.js; then
    echo "ERROR: release guard failed: portal/server.js is missing $required"
    exit 1
  fi
done
previous_image="$(docker inspect -f '{{.Image}}' my-model-hub-portal 2>/dev/null || true)"

if docker compose version >/dev/null 2>&1; then
  DC="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  DC="docker-compose"
else
  echo "ERROR: neither 'docker compose' nor 'docker-compose' is available"
  exit 1
fi

echo "--- using: $DC ---"
$DC build portal
$DC up -d portal

echo "--- verifying published media models ---"
verified=""
for attempt in $(seq 1 15); do
  payload="$(curl -fsS http://127.0.0.1:3002/api/public/models/pricing 2>/dev/null || true)"
  if printf '%s' "$payload" | grep -Fq 'qiniu/kling-v2-1-image' && \
     printf '%s' "$payload" | grep -Fq 'qiniu/kling-video-o1'; then
    verified="yes"
    break
  fi
  sleep 2
done

if [ -z "$verified" ]; then
  echo "ERROR: media model verification failed after deployment."
  if [ -n "$previous_image" ]; then
    echo "Restoring previous portal image: $previous_image"
    docker tag "$previous_image" my-model-hub-portal
    $DC up -d --force-recreate portal
  fi
  exit 1
fi
echo "Media model verification passed."

echo "--- portal logs (last 30 lines) ---"
$DC logs --tail=30 portal
