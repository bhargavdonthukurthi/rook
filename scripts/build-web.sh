#!/usr/bin/env bash
set -euo pipefail

# Helper to build either React or Flutter for production web deployment
# Usage:
#   ./scripts/build-web.sh react [API_URL]
#   ./scripts/build-web.sh flutter [API_URL]

TARGET="${1:-react}"
API_URL="${2:-${VITE_API_BASE_URL:-${ROOK_API_URL:-https://api.nikithtechservice.com}}}"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUTPUT_DIR="${ROOT_DIR}/web_out"

rm -rf "${OUTPUT_DIR}"
mkdir -p "${OUTPUT_DIR}"

if [ "${TARGET}" = "react" ]; then
  echo "🚀 Building React frontend pointing to ${API_URL}..."
  cd "${ROOT_DIR}/frontend"
  VITE_API_BASE_URL="${API_URL}" pnpm build
  cp -r dist/* "${OUTPUT_DIR}/"
  echo "✅ React build complete in ${OUTPUT_DIR}"

elif [ "${TARGET}" = "flutter" ]; then
  echo "🚀 Building Flutter Web pointing to ${API_URL}..."
  cd "${ROOT_DIR}"
  flutter build web --release --dart-define=ROOK_API_URL="${API_URL}"
  cp -r build/web/* "${OUTPUT_DIR}/"
  echo "✅ Flutter web build complete in ${OUTPUT_DIR}"

else
  echo "❌ Unknown target: ${TARGET}. Choose 'react' or 'flutter'."
  exit 1
fi
