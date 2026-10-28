FROM rust:1.77 as builder
WORKDIR /usr/src/app
COPY . .
# We use a release build for production
RUN cargo build --release

# Distroless or slim image for runtime
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y ca-certificates && rm -rf /var/lib/apt/lists/*
RUN groupadd -r app && useradd -r -g app app
USER app
WORKDIR /app
COPY --from=builder /usr/src/app/target/release/rust_api /app/rust_api
ENV PORT=8081
EXPOSE 8081
CMD ["/app/rust_api"]
