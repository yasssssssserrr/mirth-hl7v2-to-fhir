#!/bin/sh
# Imports channels/hl7v2-to-fhir.xml into a running Mirth Connect through its REST API and deploys it.
# Usage: MIRTH_URL=https://localhost:8443 sh scripts/deploy-channel.sh [channel.xml]
# Uses the default admin/admin login of the Docker image; set MIRTH_USER and MIRTH_PASSWORD otherwise.
set -eu
URL="${MIRTH_URL:-https://localhost:8443}"
FILE="${1:-/channels/hl7v2-to-fhir.xml}"
[ -f "$FILE" ] || FILE="$(dirname "$0")/../channels/hl7v2-to-fhir.xml"
JAR="$(mktemp)"

# wait for Mirth (and for the FHIR server when FHIR_URL is set) to answer
wait_for() { i=0; until curl -sk -o /dev/null -f -H 'X-Requested-With: OpenAPI' "$1"; do i=$((i + 1)); [ $i -lt 120 ] || { echo "timeout waiting for $1"; exit 1; }; sleep 2; done; }
wait_for "$URL/api/server/version"
[ -z "${FHIR_URL:-}" ] || wait_for "$FHIR_URL/metadata"
api() { curl -sk -b "$JAR" -c "$JAR" -H 'X-Requested-With: OpenAPI' "$@"; }

api -o /dev/null -w 'login: HTTP %{http_code}\n' -X POST "$URL/api/users/_login" \
  --data-urlencode "username=${MIRTH_USER:-admin}" --data-urlencode "password=${MIRTH_PASSWORD:-admin}"

ID="$(sed -n 's:.*<id>\([0-9a-f-]*\)</id>.*:\1:p' "$FILE" | head -n 1)"
CODE="$(api -o /dev/null -w '%{http_code}' -X POST "$URL/api/channels" -H 'Content-Type: application/xml' --data-binary "@$FILE")"
if [ "$CODE" != 201 ] && [ "$CODE" != 200 ]; then
  # the channel exists already: replace it
  CODE="$(api -o /dev/null -w '%{http_code}' -X PUT "$URL/api/channels/$ID?override=true" -H 'Content-Type: application/xml' --data-binary "@$FILE")"
fi
echo "import $ID: HTTP $CODE"
[ "$CODE" = 200 ] || [ "$CODE" = 201 ] || [ "$CODE" = 204 ] || exit 1

api -w 'deploy: HTTP %{http_code}\n' -X POST "$URL/api/channels/$ID/_deploy?returnErrors=true"
