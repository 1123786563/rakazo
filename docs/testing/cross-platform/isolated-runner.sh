#!/usr/bin/env bash
# Sourced at the repo root. Keep application credentials and .env files out of QA.
runner=(env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1)

# On macOS the CLI can work without /var/run/docker.sock while Testcontainers cannot.
if [[ $OSTYPE == darwin* && ! -S /var/run/docker.sock ]]; then
  endpoint=$("${runner[@]}" docker context inspect --format '{{.Endpoints.docker.Host}}')
  if [[ $endpoint != unix:///* || ! -S ${endpoint#unix://} ]]; then
    echo "Select a local Docker context with an active Unix socket" >&2
    exit 2
  fi
  runner+=("DOCKER_HOST=$endpoint" TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock)
fi
