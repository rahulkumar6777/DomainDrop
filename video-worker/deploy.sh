#!/bin/sh
# The SSH action passes the script to the deployment user's login shell.
bash -se <<'DEPLOY_WORKER'
set -euo pipefail

image=${IMAGE:?Missing worker image}
for name in GHCR_USER GHCR_TOKEN MONGODB_URI RABBITMQ_URL MINIO_ENDPOINT MINIO_PORT MINIO_ACCESS_KEY MINIO_SECRET_KEY VIDEO_BUCKET VIDEO_QUEUE; do
  if [[ -z "${!name:-}" ]]; then
    echo "Missing deployment variable: $name" >&2
    exit 1
  fi
done

worker=video-worker
candidate="video-worker-next-$$"
previous="video-worker-previous-$$"

# Keep the short-lived registry login separate from the VPS user's Docker config.
(
  DOCKER_CONFIG=$(mktemp -d)
  export DOCKER_CONFIG
  trap 'rm -rf "$DOCKER_CONFIG"' EXIT
  printf '%s' "$GHCR_TOKEN" | docker login ghcr.io --username "$GHCR_USER" --password-stdin
  docker pull "$image"
)
unset GHCR_TOKEN

rollback() {
  docker rm -f "$candidate" > /dev/null 2>&1 || true
  if docker container inspect "$previous" > /dev/null 2>&1; then
    docker rename "$previous" "$worker"
  fi
}

docker run -d --name "$candidate" \
  --env MONGODB_URI --env RABBITMQ_URL --env VIDEO_BUCKET --env VIDEO_QUEUE \
  --env MINIO_ENDPOINT --env MINIO_PORT --env MINIO_ACCESS_KEY --env MINIO_SECRET_KEY \
  --log-opt max-size=10m --log-opt max-file=3 "$image"
trap rollback EXIT

for attempt in {1..45}; do
  if [[ $(docker inspect -f '{{.State.Running}}' "$candidate") != true ]]; then
    echo 'Video worker exited during startup' >&2
    exit 1
  fi
  if docker logs "$candidate" 2>&1 | grep -F "[videos] Listening on $VIDEO_QUEUE," > /dev/null; then
    docker update --restart unless-stopped "$candidate" > /dev/null
    if docker container inspect "$worker" > /dev/null 2>&1; then
      docker rename "$worker" "$previous"
    fi
    docker rename "$candidate" "$worker"
    trap - EXIT
    if docker container inspect "$previous" > /dev/null 2>&1; then
      old_image=$(docker inspect -f '{{.Config.Image}}' "$previous")
      docker stop --time 30 "$previous"
      docker rm "$previous"
      if [[ "$old_image" != "$image" && ( "$old_image" == dd-video-worker:* || "$old_image" == "${image%@*}"@sha256:* ) ]]; then
        docker image rm "$old_image" || echo 'Previous image still in use'
      fi
    fi
    echo "Video worker is listening on RabbitMQ ($image)"
    exit 0
  fi
  sleep 2
done

echo 'Video worker did not connect to RabbitMQ within 90 seconds' >&2
exit 1
DEPLOY_WORKER
