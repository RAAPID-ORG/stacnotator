# Deploy with Docker Compose

This is a single-host deployment for a Linux server, a virtual machine on any
cloud, or an on-premises host. It runs PostgreSQL with PostGIS and pgvector,
the FastAPI backend, and the built frontend. Caddy provides HTTPS and sends API
and frontend requests through the same public origin. No Azure services are
required, but multi-user authentication still requires Firebase.

This setup is a starting point for operators, not a managed service or a
high-availability deployment. You are responsible for updates, backups,
monitoring, access controls, and your deployment's privacy notice.

## Prepare the host

Install Docker Engine and its Compose plugin, Git, and OpenSSL. Point a public
hostname's DNS records at the server. Allow inbound TCP ports 80 and 443 so
Caddy can obtain and renew its certificates; do not expose the database or
backend directly.

Clone the repository and run the following commands from its root:

```bash
cp deployment/compose/.env.production.example .env.production
chmod 600 .env.production
```

Edit `.env.production`:

- Set `APP_DOMAIN` to the hostname without a scheme, and `CORS_ORIGINS` to its
  full HTTPS origin.
- Set a unique `POSTGRES_PASSWORD` and generate independent application secrets:
  `openssl rand -hex 32` for `TILER_TOKEN_SECRET` and
  `openssl rand -base64 32` for `APIKEY_ENCRYPTION_SECRET`.
- Configure Firebase using the [README instructions](../../README.md#firebase-authentication).
  Set the three `VITE_FIREBASE_*` values and an absolute path to the Firebase
  Admin SDK JSON key in `FIREBASE_CREDENTIALS_PATH_HOST`. Keep the key outside
  the checkout. The backend runs as a non-root user, so the file and its parent
  directories must allow that container user to read it.
- Leave `VITE_API_BASE_URL_PROD` empty. The gateway routes `/api/` to the backend.
  Firebase settings are embedded at build time, so changing them requires
  rebuilding the frontend.

The database, backend, and frontend ports bind only to loopback. Caddy is the
public entry point. The application refuses local authentication and development
secrets in production. Earth Engine credentials are optional; leave the
corresponding settings commented out unless those features are needed.

## Start the application

Use the same environment file and both Compose files for every command:

```bash
docker compose --env-file .env.production \
  -f docker-compose.prod.yml -f deployment/compose/compose.https.yml config --quiet

docker compose --env-file .env.production \
  -f docker-compose.prod.yml -f deployment/compose/compose.https.yml up -d --build

docker compose --env-file .env.production \
  -f docker-compose.prod.yml -f deployment/compose/compose.https.yml ps
```

The backend runs database migrations before starting. The gateway waits for
backend readiness. Open `https://<APP_DOMAIN>` and check
`https://<APP_DOMAIN>/readyz`. If startup fails, inspect the services with the
same Compose command followed by `logs --tail=100 backend gateway`.

### Set up the first administrator

Register through the application, verify the email if using email/password, and
choose a username. Firebase users are not automatically platform administrators.
Promote your account once, from the host:

```bash
docker compose --env-file .env.production \
  -f docker-compose.prod.yml -f deployment/compose/compose.https.yml exec backend \
  python -m src.auth.grant_admin you@example.org
```

The command changes exactly one existing account and prints which one. It
refuses an email nobody has signed in with. Reload the app, then use Platform
admin to approve organizations, grant further administrators and manage access.
Do not run the development seeding script against a production database.

### Restrict who can sign up

By default anyone who can sign in with Firebase gets an account. A new account
has no memberships and sees no projects, but it can request an organization.
To run an instance for a closed group, set in `.env.production`:

```dotenv
REGISTRATION_MODE=invite
REGISTRATION_ALLOWED_DOMAINS=example.org
REGISTRATION_ALLOWED_EMAILS=first.admin@partner.example
```

In `invite` mode a first sign-in only creates an account when one of these holds:

- an organization or project admin has invited that email address (Members >
  Invite). The app sends no email; tell the person to sign up with that address
- the address is on a domain in `REGISTRATION_ALLOWED_DOMAINS`. The domain has to
  equal the whole part after the `@`, so `example.org` does not admit
  `sub.example.org`
- the address is listed in `REGISTRATION_ALLOWED_EMAILS`. Use this for the first
  administrator, who has to sign in before anyone can invite

Everyone else is told the instance is invite-only. Both lists only admit; they
grant no role. Recreate the backend after changing them
(`up -d backend` with the Compose command above).

Things this setting does not do:

- It does not remove accounts that already exist. Review Platform admin > Users
  after switching from `open`.
- It does not stop a person from holding a Firebase account. To prevent that too,
  turn off "Enable create (sign-up)" under Authentication > Settings > User
  actions in the Firebase console and create accounts there.
- It does not take access away later. There is no way yet to block an account;
  remove the person's memberships, and disable their Firebase user.

## Optional imagery services

Microsoft Planetary Computer imagery with first-valid compositing works without
a hosted tiler. Other public STAC catalogs, advanced compositing and masking, and
COG overlays require [stacnotator-tiler](https://github.com/RAAPID-ORG/stacnotator-tiler).
Deploy that service separately and set `TILERS` and `DEFAULT_TILER` in
`.env.production`. Its browser-facing URL must use HTTPS and share the app's
registrable domain, for example `tiler.example.org` beside `annotate.example.org`.
Set `TILER_COOKIE_DOMAIN=.example.org` and use the same `TILER_TOKEN_SECRET`
on the backend and tiler. `internal_url` in the registry can supply a separate
address reachable from the backend container.

See the tiler's production deployment instructions and
[tile-serving documentation](../../docs/tilers.md). Azure managed-identity
storage access is specific to Azure; configure storage access for the platform
where you run the tiler. Paid imagery providers still require their own
credentials and licenses.

## Operations

Named volumes retain PostgreSQL data and Caddy's certificates across container
replacements. Do not use `down -v` on a deployment you want to keep.
Back up the database, environment configuration, credential files, and
`APIKEY_ENCRYPTION_SECRET` separately. Losing the encryption secret makes stored
provider API keys unreadable.

For a database backup, using the same Compose prefix:

```bash
docker compose --env-file .env.production \
  -f docker-compose.prod.yml -f deployment/compose/compose.https.yml exec -T db \
  sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' \
  > stacnotator.dump
```

Store backups securely off-host and test restoration before relying on them.
Take a backup before updating the checkout and repeating `up -d --build`.
Keep one backend replica: startup migrations are not coordinated across
replicas. If increasing `WORKERS`, keep
`WORKERS * (DB_POOL_SIZE + DB_MAX_OVERFLOW)` within the database's connection
budget, with room for administration and migrations.

Set log retention and disk limits on the host. Review the
[privacy policy](../../frontend/src/features/legal/privacy.md) and
[terms](../../frontend/src/features/legal/terms.md) before publishing your
instance: the shipped notices describe the project's deployment and are not
automatically correct for another operator.
