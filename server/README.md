# Studyless Sync

Step-by-step setup: [docs/SELF-HOSTING.md](../docs/SELF-HOSTING.md).

Small append-only sync service for Studyless. It stores authenticated operations in SQLite and binds to loopback only. Tailscale Serve terminates HTTPS and forwards the private tailnet endpoint to `127.0.0.1:8787`.

## Runtime layout

- Application: `/opt/studyless-sync`
- Database: `/var/lib/studyless-sync/sync.db`
- Environment: `/etc/studyless-sync.env`
- Backups: `/var/backups/studyless-sync`
- HTTPS: `https://<machine-name>.<tailnet-name>.ts.net:8443` (via `tailscale serve`)

Node 24 or newer is required. There are no npm runtime dependencies.

## Administration

Set `SYNC_DB_PATH`, then provision one independent token per device:

```sh
node cli.js provision <device-id> <display-name>
node cli.js rotate <device-id> <display-name>
node cli.js list
node cli.js revoke <device-id>
```

Tokens are shown once. Only their SHA-256 hashes are stored in SQLite. The desktop application encrypts its local token with Electron `safeStorage` when the operating system provides it.

For a health check without placing a token in shell history, pipe it on standard input:

```sh
node health-check.js https://<machine-name>.<tailnet-name>.ts.net:8443 <device-id>
```

The included systemd units run the service with a dedicated unprivileged account and create a nightly SQLite backup, retaining the newest 14 files.
