FROM rust:1.85-slim-bookworm@sha256:9f841bbe9e7d8e37ceb96ed907265a3a0df7f44e3737d0b100e7907a679acb36 AS builder
WORKDIR /src/CubeAPI
COPY CubeAPI/Cargo.toml CubeAPI/Cargo.lock CubeAPI/build.rs ./
COPY CubeAPI/src/ src/
COPY openapi.yml ../openapi.yml
ENV CUBE_COMMIT=0313a2b9c4af114e8f3492b0d87ef76618145883 CARGO_PROFILE_DEV_DEBUG=0 CARGO_BUILD_JOBS=2
RUN cargo fetch --locked
RUN --network=none cargo build --offline --locked
RUN --network=none cargo test --offline --locked -- --test-threads=2 > /src/tests.log || (tail -60 /src/tests.log && exit 1)
FROM scratch
COPY --from=builder /src/CubeAPI/target/debug/cube-api /cube-api
COPY --from=builder /src/tests.log /api-tests.log
