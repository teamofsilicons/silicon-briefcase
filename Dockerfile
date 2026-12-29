# syntax=docker/dockerfile:1.7
#
# docker build .                 the pod: our programs and nothing else (deploy/pods/README.md)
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
