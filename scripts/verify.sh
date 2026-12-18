#!/usr/bin/env bash
set -euo pipefail

# SoloHQ Developer Verification Framework Entry Point
# Thin wrapper executing Python standard library verification engine.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if ! command -v python3 &> /dev/null; then
    echo "Error: python3 is required to run the verification framework." >&2
    exit 1
fi

export PYTHONPATH="${REPO_ROOT}:${PYTHONPATH:-}"
exec python3 "${SCRIPT_DIR}/verification/cli.py" "$@"
