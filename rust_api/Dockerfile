FROM rust:bookworm AS builder
WORKDIR /usr/src/app

# Cache dependency compilation separately from application source
COPY Cargo.toml Cargo.lock ./
RUN mkdir -p src/bin && \
    echo "pub fn _dummy() {}" > src/lib.rs && \
    echo "fn main() {}" > src/main.rs && \
    echo "fn main() {}" > src/bin/worker.rs && \
    echo "fn main() {}" > src/bin/audit_orphans.rs && \
    echo "fn main() {}" > src/bin/pii_remediate.rs && \
    echo "fn main() {}" > src/bin/restore_backup.rs && \
    echo "fn main() {}" > src/bin/platform_owner.rs && \
    CARGO_BUILD_JOBS=2 cargo build --release --bin rust_api --bin worker && \
    rm -rf src

COPY . .
# Touch entrypoints so Cargo rebuilds the workspace crate against cached dependencies
RUN touch src/lib.rs src/main.rs src/bin/worker.rs && \
    CARGO_BUILD_JOBS=2 cargo build --release --bin rust_api --bin worker

# Distroless or slim image for runtime
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN groupadd -g 1000 app && useradd -u 1000 -g app -s /bin/sh -m app
WORKDIR /app
RUN mkdir -p /app/data && chown -R app:app /app /app/data && chmod 777 /app/data
COPY --from=builder --chown=app:app /usr/src/app/target/release/rust_api /app/rust_api
COPY --from=builder --chown=app:app /usr/src/app/target/release/worker /app/worker
USER app
ENV PORT=8081
EXPOSE 8081
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -f http://127.0.0.1:8081/ready || exit 1
CMD ["/app/rust_api"]
