#!/usr/bin/env bash
# Fails if a private/personal file or something that looks like a secret is tracked by git.
set -euo pipefail
fail=0
forbidden=$(git ls-files | grep -E '(^|/)\.env$|\.db$|\.db-(wal|shm)$|^private/|^data/|auth_info|\.pdf$|\.docx$' || true)
if [ -n "$forbidden" ]; then echo "::error::Forbidden files tracked:"; echo "$forbidden"; fail=1; fi
secrets=$(git grep -nIE '(sk-ant-[A-Za-z0-9_-]{20,}|gsk_[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)' -- . ':!scripts/check-secrets.sh' || true)
if [ -n "$secrets" ]; then echo "::error::Possible secrets found:"; echo "$secrets"; fail=1; fi
[ $fail -eq 0 ] && echo "No private files or secrets found."
exit $fail
