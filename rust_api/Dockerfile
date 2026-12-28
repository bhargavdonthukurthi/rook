FROM rust:bookworm as builder
WORKDIR /usr/src/app
COPY . .
# We use a release build for production (cap jobs to avoid OOM thrashing on small VMs)
RUN CARGO_BUILD_JOBS=2 cargo build --release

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
