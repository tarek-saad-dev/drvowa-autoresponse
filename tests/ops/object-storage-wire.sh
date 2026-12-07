#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
# Local ephemeral certificate, no disabling TLS verification or cloud credentials.
tmp=$(mktemp -d /tmp/drvo-object-wire.XXXXXXXX)
trap 'rm -rf --one-file-system -- "$tmp"' EXIT
openssl req -x509 -newkey rsa:2048 -sha256 -days 1 -nodes \
  -subj '/CN=DRVO synthetic object wire fixture' \
  -addext 'subjectAltName=IP:127.0.0.1' \
  -keyout "$tmp/key.pem" -out "$tmp/cert.pem" >/dev/null 2>&1
env -i PATH="$PATH" HOME="$tmp" CI=true NODE_EXTRA_CA_CERTS="$tmp/cert.pem" \
  timeout 60s node --import tsx tests/ops/object-storage-wire.ts "$tmp"
