FROM rust:1.89.0-slim-bookworm@sha256:d7fc7de78bb8c1469933aeecbf801314d30d7d6e9f0578bba4cfa285bfa37fe6 AS builder
WORKDIR /src
COPY Cargo.toml Cargo.lock build.rs ./
COPY proto/ proto/
COPY src/ src/
ENV CUBE_ENVD_COMMIT=0313a2b9c4af114e8f3492b0d87ef76618145883 CARGO_PROFILE_DEV_DEBUG=0 CARGO_BUILD_JOBS=2 CARGO_NET_RETRY=3
RUN cargo fetch --locked
RUN --network=none cargo build --offline --locked
FROM scratch
COPY --from=builder /src/target/debug/cube-envd /cube-envd
