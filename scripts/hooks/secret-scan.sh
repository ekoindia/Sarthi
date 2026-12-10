#!/bin/sh
# Blocks secrets and files that must never be in git.
#   secret-scan.sh            checks what is staged (used by the pre-commit hook)
#   secret-scan.sh --all      checks every tracked file (used by `make secrets` and CI)
# Exit 1 = something found. Nothing is printed except the file name and the rule, never the secret itself.
set -u
mode="${1:-staged}"
if [ "$mode" = "--all" ]; then files=$(git ls-files); else files=$(git diff --cached --name-only --diff-filter=ACMR); fi
bad=0

# 1. files that must not be committed at all
for f in $files; do
  case "$f" in
    *.env|*/.env|.env.*|*/.env.*)
      case "$f" in *.example) ;; *) echo "BLOCKED  $f  (an .env file: keep it on the server)"; bad=1 ;; esac ;;
    *.db|*.db-shm|*.db-wal|*.sqlite|*.enc) echo "BLOCKED  $f  (database or secrets store)"; bad=1 ;;
    *.bak|*.bak_*|*.bak-*|*.orig|*.pem|*.key|*credentials*.json|*token*.json) echo "BLOCKED  $f  (backup copy or credential file)"; bad=1 ;;
  esac
done

# 2. text that looks like a key or password
pat='(sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[abp]-[A-Za-z0-9-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(PASSWORD|API_KEY|SECRET|TOKEN)[A-Z_]*[[:space:]]*[=:][[:space:]]*["'\'']?[A-Za-z0-9/+_-]{16,})'
for f in $files; do
  [ -f "$f" ] || continue
  case "$f" in *.example|docs/*|scripts/hooks/*|*.md|package-lock.json|*/package-lock.json) continue ;; esac
  grep -v "^#" scripts/hooks/secret-scan.allow 2>/dev/null | grep -F -x -q -- "$f" && continue
  if grep -I -E -q "$pat" "$f" 2>/dev/null; then echo "BLOCKED  $f  (looks like a key or password inside)"; bad=1; fi
done

[ "$bad" = 0 ] && echo "secret scan: clean"
exit "$bad"
