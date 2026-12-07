#!/bin/sh
set -eu

: "${TRIPTRACE_HTPASSWD:?Set TRIPTRACE_HTPASSWD to an htpasswd record}"
printf '%s\n' "$TRIPTRACE_HTPASSWD" > /etc/nginx/triptrace.htpasswd
unset TRIPTRACE_HTPASSWD
