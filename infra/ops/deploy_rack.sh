#!/bin/bash
# Deploy TARA on the rack (what is run today, by hand, after a fresh "deploy" from the owner).
# From a dev machine:
#   tar czf ../tara_deploy_ss.tgz --exclude=apps/server/src/public --exclude=node_modules migrations src apps/web/src tools docs
#   scp -P 2222 ../tara_deploy_ss.tgz <user>@<rack>:/home/shumit/ORCH_NEW/deploy_staging/
#   ssh -p 2222 <user>@<rack> "bash /home/shumit/ORCH_NEW/repo/scripts/ops/deploy_rack.sh"
# Steps: database backup (must pass its integrity check, else stop) -> unpack -> docker build -> restart -> health check.
# Migrations run by themselves when the server starts. Rollback today = restore the backup and redeploy the previous bundle
# (Day 6 of docs/TARA_APP_10_DAY_PLAN.md replaces this with tagged images and one-click rollback).
set -euo pipefail
ORCH=/home/shumit/ORCH_NEW
"$ORCH/backup.sh" || { echo "backup failed: NOT deploying" >&2; exit 1; }
cd "$ORCH/repo"
tar xzf "$ORCH/deploy_staging/tara_deploy_ss.tgz"
docker compose build orchestrator > /tmp/build.log 2>&1 || { tail -30 /tmp/build.log; exit 1; }
docker compose up -d orchestrator > /dev/null 2>&1
for i in $(seq 1 30); do
  sleep 5
  if docker ps --format '{{.Names}} {{.Status}}' | grep -q 'orchestrator-new.*(healthy)'; then
    code=$(curl -s -o /dev/null -w '%{http_code}' https://indev.eko.in/orchestrator/)
    echo "live: container healthy, site answers $code"; exit 0
  fi
done
echo "container did not become healthy in 150 s" >&2; docker logs --tail 50 orchestrator-new >&2; exit 1
