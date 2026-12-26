FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS tests
RUN apt-get update && apt-get install -y --no-install-recommends luajit lua-cjson
COPY CubeProxy/ /probe/CubeProxy/
COPY CubeEgress/ /probe/CubeEgress/
USER 1000:1000
WORKDIR /probe
RUN --network=none set -eu; { \
  luajit -v; \
  for item in CubeProxy/tests/sandbox_backend_route_cache_test.lua CubeProxy/tests/request_host_test.lua CubeProxy/tests/rewrite_phase_route_test.lua CubeEgress/tests/port_scheme_test.lua CubeEgress/tests/port_scheme_extra_test.lua; do \
    echo "$item"; (cd "${item%%/*}" && luajit "${item#*/}"); \
  done; \
} > /tmp/policy.log
FROM scratch
COPY --from=tests /tmp/policy.log /policy.log
