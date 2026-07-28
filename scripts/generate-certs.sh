#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
CERTS_DIR="$ROOT_DIR/certs"

mkdir -p "$CERTS_DIR"

CRT_FILE="$CERTS_DIR/rook.crt"
KEY_FILE="$CERTS_DIR/rook.key"

if [ -f "$CRT_FILE" ] && [ -f "$KEY_FILE" ]; then
    echo "SSL certificates already exist at $CERTS_DIR"
    echo "  - Certificate: $CRT_FILE"
    echo "  - Private Key: $KEY_FILE"
    exit 0
fi

echo "Generating self-signed SSL certificate for local development..."

openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
    -keyout "$KEY_FILE" \
    -out "$CRT_FILE" \
    -subj "/CN=nikithtechservice.com/O=Rook/C=US" \
    -addext "subjectAltName=DNS:nikithtechservice.com,DNS:www.nikithtechservice.com,DNS:localhost,IP:127.0.0.1"


chmod 600 "$KEY_FILE"
chmod 644 "$CRT_FILE"

echo "Successfully generated self-signed SSL certificates:"
echo "  - Certificate: $CRT_FILE"
echo "  - Private Key: $KEY_FILE"
