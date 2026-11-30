#!/usr/bin/env bash
# Redaction filter for anything printed from the production boxes (ops.yml). stdin → stdout.
# Removes: query strings (?token=…, ?s=…), /track/<slug>, Authorization / X-Staff-Pin values, IPv4 addresses, the sslip.io host
# (it embeds the Elastic IP) and any SITE_HOST passed as $1. The PIN itself is also masked by GitHub.
set -euo pipefail
SITE="${1:-}"
sed -E \
  -e 's/\?[^[:space:]"'"'"'<>]*/?<redacted>/g' \
  -e 's#/track/[A-Za-z0-9_-]+#/track/<slug>#g' \
  -e 's/([Pp]in["'"'"']?[:=][[:space:]]*"?)[^"&[:space:],}]+/\1<redacted>/g' \
  -e 's/[Xx]-[Ss]taff-[Pp]in[^,}]*/X-Staff-Pin: <redacted>/g' \
  -e 's/[Aa]uthorization: *[Bb]earer [A-Za-z0-9_.-]*/Authorization: Bearer <redacted>/g' \
  -e 's/[0-9]{1,3}-[0-9]{1,3}-[0-9]{1,3}-[0-9]{1,3}\.sslip\.io/<site-host>/g' \
  -e 's/(^|[^0-9.])(([0-9]{1,3}\.){3}[0-9]{1,3})([^0-9.]|$)/\1<ip>\4/g' \
  -e 's/(^|[^0-9.])(([0-9]{1,3}\.){3}[0-9]{1,3})([^0-9.]|$)/\1<ip>\4/g' \
  | if [ -n "$SITE" ]; then sed "s/$(printf '%s' "$SITE" | sed 's/[.[\*^$/]/\\&/g')/<site-host>/g"; else cat; fi
