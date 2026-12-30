#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

# Resolve only disposable values. Never print the resolved service environments.
fixture=(env -i "PATH=$PATH" "HOME=$HOME" RAKAZO_HOST=app.example.test
  BETTER_AUTH_URL=https://app.example.test WEB_ORIGIN=https://app.example.test API_URL=https://app.example.test
  POSTGRES_PASSWORD=fixture-migrations POSTGRES_APP_PASSWORD=fixture-runtime
  BETTER_AUTH_SECRET=fixture-auth ENCRYPTION_KEY=fixture-encryption
  SCREEN_PROXY_SECRET=fixture-screen SANDBOX_SUPERVISOR_TOKEN=fixture-supervisor)
for provider in e2b docker; do
  files=(-f infra/compose/docker-compose.prod.yml)
  if [[ $provider == docker ]]; then files+=(-f infra/compose/docker-compose.prod.docker.yml); fi
  "${fixture[@]}" "SANDBOX_PROVIDER=$provider" docker compose --env-file /dev/null "${files[@]}" config --format json |
    node --input-type=module -e '
      import { readFileSync } from "node:fs";
      import assert from "node:assert/strict";
      const {services} = JSON.parse(readFileSync(0, "utf8"));
      const provider = process.argv[1];
      for (const key of ["api","worker","web","postgres","migrate","caddy"]) assert.ok(services[key], key);
      if (provider === "docker") assert.ok(services.supervisor && services.computer);
      const api = services.api.environment;
      for (const key of ["api", "worker"]) {
        const env = services[key].environment;
        assert.equal(env.WAKEUP_DRIVER, "graphile");
        assert.equal(env.SANDBOX_PROVIDER, provider);
        assert.equal(env.DATABASE_URL, api.DATABASE_URL);
        assert.equal(new URL(env.DATABASE_URL).username, "rakazo_app");
      }
      assert.equal(api.API_URL, "https://app.example.test");
      assert.equal(api.BETTER_AUTH_URL, api.API_URL);
      assert.equal(api.WEB_ORIGIN, api.API_URL);
      assert.notEqual(services.migrate.environment.DATABASE_MIGRATION_URL, api.DATABASE_URL);
      assert.equal(new URL(services.migrate.environment.DATABASE_MIGRATION_URL).username, "rakazo");
      console.log(provider, Object.keys(services).sort().join(", "), "OK");
    ' "$provider"
done

# Reproduce a developer migration URL taking precedence over a disposable runtime URL.
(
  mkdir -p packages/db/.tmp
  check=$(mktemp -d "$PWD/packages/db/.tmp/qa-config.XXXXXXXX")
  trap 'rm -rf -- "$check"' EXIT
  mkdir -p "$check/packages/db"
  cp packages/db/prisma.config.ts "$check/packages/db/"
  cd "$check"
  printf 'DATABASE_MIGRATION_URL=postgres://fixture@127.0.0.1:6432/fixture\n' > .env
  for mode in normal none; do
    vars=(env -i "PATH=$PATH" "HOME=$HOME" DATABASE_URL=postgres://test@127.0.0.1:5433/test)
    if [[ $mode == none ]]; then vars+=(RAKAZO_ENV_FILE=none); fi
    "${vars[@]}" node --input-type=module -e '
      import assert from "node:assert/strict";
      import config from "./packages/db/prisma.config.ts";
      const expected = process.argv[1] === "none" ? "/test" : "/fixture";
      assert.equal(new URL(config.datasource.url).pathname, expected);
      console.log("Prisma config", process.argv[1], "OK");
    ' "$mode"
  done
)
