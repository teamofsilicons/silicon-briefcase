# syntax=docker/dockerfile:1.7
#
# docker build .                 the pod: our programs and nothing else (deploy/pods/README.md)
# docker build --target host .   the same programs for the production host of today (deploy/base-tier/README.md)

# Debian 11: these programs also run on the production host itself, which has glibc 2.34. Built on 13 they need 2.39.
FROM rust:1.98.0-bullseye AS host-builder
ARG CARGO_BUILD_JOBS=2
WORKDIR /workspace
COPY rust-toolchain.toml .
RUN rustup toolchain install --no-self-update
COPY . .
RUN --mount=type=cache,id=silicon-briefcase-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=silicon-briefcase-target-bullseye,target=/workspace/target,sharing=locked \
    cargo build --locked --release --bins --jobs "$CARGO_BUILD_JOBS" \
    && install -D -m 0755 target/release/briefcase-api /opt/silicon-briefcase/briefcase-api \
    && install -D -m 0755 target/release/briefcase-worker /opt/silicon-briefcase/briefcase-worker \
    && install -D -m 0755 target/release/briefcase-migrate /opt/silicon-briefcase/briefcase-migrate

FROM debian:13-slim AS host
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 briefcase \
    && useradd --system --uid 10001 --gid briefcase --no-create-home --home-dir /nonexistent briefcase

COPY --from=host-builder /opt/silicon-briefcase/briefcase-api /usr/local/bin/briefcase-api
COPY --from=host-builder /opt/silicon-briefcase/briefcase-worker /usr/local/bin/briefcase-worker
COPY --from=host-builder /opt/silicon-briefcase/briefcase-migrate /usr/local/bin/briefcase-migrate

USER 10001:10001

ENV RUST_BACKTRACE=0

EXPOSE 8080
STOPSIGNAL SIGTERM

# The image carries all three processes and the command selects one, so a
# deployment runs `briefcase-worker` or `briefcase-migrate` from the same
# immutable image it serves the API from. An ENTRYPOINT would swallow that
# choice and pass the name to the API as an argument instead.
CMD ["briefcase-api"]

# Debian 13 for the pod, in both stages: a program built on 13 does not start on 12.
FROM rust:1-trixie AS pod-builder
WORKDIR /src
COPY rust-toolchain.toml .
RUN rustup toolchain install --no-self-update
COPY . .
RUN --mount=type=cache,id=silicon-briefcase-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=silicon-briefcase-target-trixie,target=/src/target,sharing=locked \
    cargo build --locked --release --bins \
    && install -D -m 0755 -t /out target/release/briefcase-api target/release/briefcase-worker \
       target/release/briefcase-migrate target/release/briefcase-check-files

# No shell, no package manager, no website. The disk can be read-only except /tmp.
FROM gcr.io/distroless/cc-debian13:nonroot
COPY --from=pod-builder /out/ /
ENV BRIEFCASE_BIND_ADDR=0.0.0.0:8080 \
    BRIEFCASE_WORKER_BIND_ADDR=0.0.0.0:8080 \
    BRIEFCASE_TEMPORARY_DIRECTORY=/tmp/silicon-briefcase
EXPOSE 8080
CMD ["/briefcase-api"]
