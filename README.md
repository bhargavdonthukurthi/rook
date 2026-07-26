# Rook

Rook is a Flutter business-workspace client backed by the FastAPI service in
[`backend/`](backend/README.md). The app no longer connects to Turso, OCI, or
Zoho directly; configure its API endpoint at build time:

```powershell
flutter run --dart-define=ROOK_API_URL=http://10.0.2.2:8000
```

Run the API separately with Docker Compose from `backend/` after copying
`.env.example` to `.env` and supplying server-only credentials.
# rook
