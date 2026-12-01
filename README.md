# Rook

Rook is a multi-tenant business workspace. The backend is a Rust (Axum) API in [`rust_api/`](rust_api/README.md) on Turso libSQL, and the client is a React web app in [`frontend/`](frontend/README.md) (React 19, Vite, TypeScript, Tailwind 4, pnpm). The earlier Python/FastAPI backend and Flutter client are archived under the git tag `archive/python-flutter-20261201` and are no longer part of the build.

Start with [`CLAUDE.md`](CLAUDE.md) (commands, configuration, multi-tenancy and migration rules) and [`ARCHITECTURE.md`](ARCHITECTURE.md) (product and architecture specification).

## Quick start

Backend (from `rust_api/`):

```bash
cp .env.example .env          # local SQLite file by default; set JWT_SECRET (32+ bytes)
cargo run --bin rust_api      # API on http://localhost:8081
cargo test --all-targets
```

Frontend (from `frontend/`; Node 24.19+ and pnpm):

```bash
pnpm install --frozen-lockfile
pnpm dev                      # http://localhost:3000
pnpm lint && pnpm test && pnpm build
```

Point the frontend at your API with `VITE_API_BASE_URL` (see `frontend/.env.example`).

## Docker Compose and HTTPS

`docker-compose.yml` runs the Rust API (`rust_api`), the automation worker (`rust_worker`) and an Nginx reverse proxy (`web`) that fronts the API only; the web app is deployed separately (Cloudflare Pages, see `.github/workflows/deploy.yml`). The services read their environment from `backend/.env` as configured in the compose file (unverified: the template is `rust_api/.env.example`).

### Local Development / Testing (Self-Signed Certificates)
Generate self-signed SSL certificates for local testing:

```bash
bash scripts/generate-certs.sh
```

This creates `certs/rook.crt` and `certs/rook.key`. Then start the stack:

```bash
docker compose up --build
```

- API Health Check: `https://localhost/health`
- API: `https://localhost/api/v1/...` (HTTP on port 80 redirects to HTTPS). Nginx deliberately returns 404 for `/docs` and `/openapi.json`.

### Production Deployment (Let's Encrypt / Certbot)
For host VM deployment (Oracle Cloud VM, AWS EC2, etc.), refer to [`nginx.conf.example`](nginx.conf.example) to configure Nginx with automated Let's Encrypt certificates using Certbot.
