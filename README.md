# Rook

Rook is a Flutter business-workspace client backed by the FastAPI service in
[`backend/`](backend/README.md). The app connects to the backend API over HTTP/HTTPS:

```powershell
flutter run --dart-define=ROOK_API_URL=https://localhost/api
```

Run the API and Nginx reverse proxy using Docker Compose from the root directory after setting up environment variables in `backend/.env`.

## HTTPS & TLS Configuration

### Local Development / Testing (Self-Signed Certificates)
Generate self-signed SSL certificates for local testing:

```bash
bash scripts/generate-certs.sh
```

This creates `certs/rook.crt` and `certs/rook.key`. Then start the stack:

```bash
docker compose up --build
```

- Web UI (HTTPS): `https://localhost` (redirects HTTP from `http://localhost`)
- API Health Check: `https://localhost/health`
- OpenAPI Docs: `https://localhost/docs`

### Production Deployment (Let's Encrypt / Certbot)
For host VM deployment (Oracle Cloud VM, AWS EC2, etc.), refer to [`nginx.conf.example`](nginx.conf.example) to configure Nginx with automated Let's Encrypt certificates using Certbot.

