#!/usr/bin/env bash
# Updates the sync server + web app (dist-web/) on your own Linux server over SSH.
# The first installation is manual, see docs/SELF-HOSTING.md; this script only updates an existing one.
#   STUDYLESS_VPS=root@my-server ./scripts/deploy-vps.sh     # SSH host or alias with root access
set -euo pipefail
HOST="${STUDYLESS_VPS:?Set STUDYLESS_VPS to the SSH host of your server, e.g. STUDYLESS_VPS=root@my-server}"
cd "$(dirname "$0")/.."
node scripts/build-web.mjs
TS="$(date -u +%Y%m%dT%H%M%SZ)"
ssh -o BatchMode=yes "$HOST" 'test -d /opt/studyless-sync' || { echo "/opt/studyless-sync is missing on $HOST: do the first installation from docs/SELF-HOSTING.md" >&2; exit 1; }
ssh "$HOST" "set -e; cd /opt/studyless-sync; mkdir -p backups/deploy-$TS; cp -a server.js dashboard.js public studyless-app backups/deploy-$TS/ 2>/dev/null || true; cp -a assistant*.js sync*.js backups/deploy-$TS/ 2>/dev/null || true"
# database + blob backup before switching (uses the nightly backup unit, same paths and rights)
ssh "$HOST" "set -e; systemctl start studyless-sync-backup.service; ls -1t /var/backups/studyless-sync/sync-*.sqlite | head -1"
rsync -rlt --chmod=Du=rwx,Dgo=rx,Fu=rw,Fgo=r dist-web/ "$HOST:/opt/studyless-sync/.incoming-$TS/"
ssh "$HOST" "set -e; cd /opt/studyless-sync; rm -rf studyless-app.old; mv studyless-app studyless-app.old 2>/dev/null || true; cp -a .incoming-$TS/. ./; rm -rf .incoming-$TS studyless-app.old; chown -R root:root /opt/studyless-sync; chmod -R a+rX /opt/studyless-sync; systemctl restart studyless-sync; sleep 1.5; systemctl is-active studyless-sync; curl -fsS -o /dev/null -w 'dashboard %{http_code}\n' http://127.0.0.1:8787/dashboard/"
ssh "$HOST" "curl -sS http://127.0.0.1:8787/v1/health -o /dev/null -w 'health %{http_code} (401 = auth required, expected)\n' || true"
echo "Studyless deployed (backup: /opt/studyless-sync/backups/deploy-$TS)"
