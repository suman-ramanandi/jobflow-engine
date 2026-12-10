# Deploying on an Ubuntu VPS

This walks through a single-server install with Docker Compose behind HTTPS. It fits a
2 vCPU / 4 GB machine comfortably for moderate load; workers are the part to scale
out first.

The steps assume Ubuntu 24.04 and a domain (`jobflow.example.com` below) pointing at
the server.

## 1. Prepare the server

```sh
sudo apt update && sudo apt upgrade -y
sudo apt install -y ca-certificates curl git ufw

# Docker Engine + Compose plugin, from Docker's own repository
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER   # log out and back in

# Only SSH and web traffic in
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

Redis needs overcommit enabled to save snapshots reliably:

```sh
echo 'vm.overcommit_memory = 1' | sudo tee /etc/sysctl.d/90-redis.conf
sudo sysctl --system
```

## 2. Configure

```sh
sudo mkdir -p /opt/jobflow && sudo chown $USER /opt/jobflow
git clone https://github.com/suman-ramanandi/jobflow-engine.git /opt/jobflow
cd /opt/jobflow
cp .env.example .env
chmod 600 .env
```

Edit `.env`:

```sh
NODE_ENV=production
POSTGRES_PASSWORD=<openssl rand -base64 32>
JWT_ACCESS_SECRET=<openssl rand -base64 48>
JWT_REFRESH_SECRET=<openssl rand -base64 48>
PUBLIC_ORIGIN=https://jobflow.example.com
COOKIE_SECURE=true
TRUST_PROXY=2                     # Caddy + the bundled nginx
PUBLIC_HTTP_PORT=127.0.0.1:8080   # only the TLS proxy below should reach it
METRICS_TOKEN=<openssl rand -hex 24>
```

`PUBLIC_ORIGIN` must match the URL people use exactly, or login and refresh are
rejected by the origin check.

## 3. Start

```sh
docker compose up -d --build
docker compose ps        # everything "healthy", migrate "exited (0)"
curl -s http://127.0.0.1:8080/api/v1/ready
```

## 4. HTTPS

The Compose stack speaks plain HTTP on 127.0.0.1:8080. Put a TLS-terminating proxy in
front. Caddy is the least work because it gets and renews certificates itself:

```sh
sudo apt install -y caddy
sudo tee /etc/caddy/Caddyfile >/dev/null <<'CADDY'
jobflow.example.com {
  encode gzip
  reverse_proxy 127.0.0.1:8080
  header Strict-Transport-Security "max-age=31536000; includeSubDomains"
}
CADDY
sudo systemctl reload caddy
```

If you prefer nginx with certbot, proxy everything to `127.0.0.1:8080` and include the
WebSocket upgrade headers for `/socket.io/` (see `infrastructure/nginx/default.conf`
for the exact block).

## 5. Create the first account

Open https://jobflow.example.com/register. The account you create owns its
organization; invite others from Settings, Members once they have registered.

## Backups

Postgres holds everything that matters. Redis can be rebuilt (the scheduler
re-enqueues waiting jobs from Postgres), but keep its AOF volume anyway to avoid a
burst of re-enqueues after a restart.

Nightly logical backup, kept for 14 days:

```sh
sudo mkdir -p /var/backups/jobflow
sudo tee /etc/cron.d/jobflow-backup >/dev/null <<'CRON'
15 3 * * * root cd /opt/jobflow && docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > /var/backups/jobflow/jobflow-$(date +\%F).dump && find /var/backups/jobflow -name '*.dump' -mtime +14 -delete
CRON
```

Copy `/var/backups/jobflow` off the machine (restic, rclone, your provider's object
storage). A backup that only exists on the server it protects isn't one.

Restore into a fresh stack:

```sh
docker compose up -d postgres
docker compose exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --if-exists "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < /var/backups/jobflow/jobflow-2026-12-10.dump
docker compose up -d
```

Test a restore every so often on a scratch machine.

## Updating

```sh
cd /opt/jobflow
git fetch --tags
git checkout <new tag or commit>
docker compose build
docker compose up -d
```

`migrate` runs before the API, worker and scheduler start. Migrations are written to
be additive so that the previous version keeps working while containers roll over.
Workers get `stop_grace_period: 45s` to finish running jobs; raise it (and
`WORKER_SHUTDOWN_TIMEOUT_MS`) if your jobs run longer.

### Rolling back

```sh
git checkout <previous tag>
docker compose build
docker compose up -d
```

Code rolls back cleanly as long as the newer release only added columns or tables.
If a release notes a destructive migration, restore the backup taken before the
upgrade instead.

Tagging the images per release (`JOBFLOW_VERSION=1.2.0 docker compose build`) keeps
the previous images around so a rollback doesn't need a rebuild.

## Scaling and tuning

- More workers: `docker compose up -d --scale worker=4`. Each runs every queue unless
  `WORKER_QUEUES` limits it. Workers on other machines only need `DATABASE_URL`,
  `REDIS_URL` and your handler code; open Postgres and Redis to them over a private
  network, never the internet.
- Queue concurrency and rate limits are set per queue in the dashboard and apply
  across all workers.
- A second scheduler is safe and gives you failover.
- Postgres: the defaults are fine for small installs. Past a few million jobs, lower
  the retention days on busy queues before reaching for bigger hardware.

## Monitoring

- `docker compose --profile monitoring up -d` adds Prometheus on 127.0.0.1:9090,
  scraping the API and every worker.
- `GET /api/v1/ready` is the endpoint for uptime checks.
- Logs are JSON on stdout: `docker compose logs -f api worker`. Ship them with your
  usual collector; every API line carries
  `requestId`.
- Watch `jobflow_outbox_backlog` (should hover near zero) and queue health in the
  dashboard.
