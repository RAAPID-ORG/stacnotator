#!/usr/bin/env bash
# Installs and runs STACNotator without Docker. Everything it installs, and the
# database, live in .local/. Must stay compatible with bash 3.2 (macOS).
set -euo pipefail
cd "$(dirname "$0")"

MICROMAMBA_VERSION=2.10.0-1
FRONTEND_PORT=${FRONTEND_PORT:-5173}
BACKEND_PORT=${BACKEND_PORT:-8000}
POSTGRES_PORT=${POSTGRES_PORT:-5433}

ROOT=$PWD
LOCAL=$ROOT/.local
CONDA_ENV=$LOCAL/env
PGDATA=$LOCAL/data/postgres
SEEDED=$LOCAL/data/seeded
PIDFILE=$LOCAL/start.pid

say() { printf '\n==> %s\n' "$*"; }
die() {
  printf '\nError: %s\n' "$*" >&2
  exit 1
}
sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1
}
stop_postgres() {
  if [ -x "$CONDA_ENV/bin/pg_ctl" ] && pg_ctl -D "$PGDATA" status >/dev/null 2>&1; then
    pg_ctl -D "$PGDATA" -m fast stop >/dev/null
  fi
}

# The checksums belong to MICROMAMBA_VERSION; change them together.
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) platform=linux-64 micromamba_sha256=73ffc9f5294c552c6abf3c647a014e3076a19e6dccd01286302e923a1cba9d1d ;;
  Linux-aarch64) platform=linux-aarch64 micromamba_sha256=5f052d6b83c48b49cadd4a1819600835e8d9d33052879a9b68c9880de90e4b07 ;;
  Darwin-x86_64) platform=osx-64 micromamba_sha256=0d6a447ffb45a422089b10da0ee284a975e3c511e8445d561ce527626c542324 ;;
  Darwin-arm64) platform=osx-arm64 micromamba_sha256=488515013ecdeb3756bb81439a58d612866abecd0b3f3bbbc69de5e31a04efff ;;
  *) die "$(uname -s) $(uname -m) is not supported. On Windows, use start.cmd." ;;
esac
[ "$(id -u)" -ne 0 ] || die "PostgreSQL refuses to run as root. Run this as a normal user."

mkdir -p "$LOCAL/data" "$LOCAL/bin"
if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  die "Already running as process $(cat "$PIDFILE"). If that is another program, delete $PIDFILE."
fi
echo $$ >"$PIDFILE"

backend_pid=
frontend_pid=
cleanup() {
  set +e
  trap - EXIT
  trap '' INT TERM HUP
  for pid in $frontend_pid $backend_pid; do
    kill "$pid" 2>/dev/null && wait "$pid" 2>/dev/null
  done
  stop_postgres
  rm -f "$PIDFILE"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

# An activated conda environment points these at its own, possibly incompatible, files.
unset PROJ_DATA PROJ_LIB GDAL_DATA PYTHONPATH PYTHONHOME
export PATH="$CONDA_ENV/bin:$PATH"

# Left behind when an earlier run was killed before it could clean up.
stop_postgres

for name in FRONTEND_PORT BACKEND_PORT POSTGRES_PORT; do
  if (exec 3<>"/dev/tcp/127.0.0.1/${!name}") 2>/dev/null; then
    die "Port ${!name} is in use. Stop what uses it (for the Docker stack: make dev-down), or pick another: $name=<port> ./start.sh"
  fi
done

if ! cmp -s environment.yml "$CONDA_ENV/environment.yml"; then
  say "Installing PostgreSQL, Python and Node.js from conda-forge"
  micromamba=$LOCAL/bin/micromamba-$MICROMAMBA_VERSION
  if [ ! -x "$micromamba" ]; then
    curl -fL --retry 3 --progress-bar -o "$micromamba.part" \
      "https://github.com/mamba-org/micromamba-releases/releases/download/$MICROMAMBA_VERSION/micromamba-$platform"
    [ "$(sha256 "$micromamba.part")" = "$micromamba_sha256" ] ||
      die "The micromamba download does not have the expected checksum."
    chmod +x "$micromamba.part"
    mv "$micromamba.part" "$micromamba"
  fi
  rm -rf "$CONDA_ENV"
  "$micromamba" create --yes --quiet --no-rc --root-prefix "$LOCAL/micromamba" \
    --prefix "$CONDA_ENV" --file environment.yml
  cp environment.yml "$CONDA_ENV/environment.yml"
fi

say "Checking application packages"
export UV_PROJECT_ENVIRONMENT=$LOCAL/venv UV_PYTHON=$CONDA_ENV/bin/python
(cd backend && uv sync --frozen --no-dev --quiet)
if [ ! frontend/node_modules/.package-lock.json -nt frontend/package-lock.json ]; then
  (cd frontend && npm ci --omit=dev --no-audit --no-fund)
fi

export DBNAME=stacnotator DBUSER=stacnotator DBPASS=devpassword
export DBHOST=127.0.0.1 DBPORT=$POSTGRES_PORT
export PGPASSWORD=$DBPASS
export ENVIRONMENT=development AUTH_PROVIDER=local
export CORS_ORIGINS=http://localhost:$FRONTEND_PORT
export VITE_AUTH_MODE=local VITE_API_BASE_URL=http://localhost:$BACKEND_PORT

say "Starting the database"
if [ ! -f "$PGDATA/PG_VERSION" ]; then
  # Moved into place once complete, so that an interrupted first start can be repeated.
  rm -rf "$PGDATA.new"
  initdb -D "$PGDATA.new" --username="$DBUSER" --pwfile=<(echo "$DBPASS") --auth=scram-sha-256 \
    --encoding=UTF8 --locale=C --locale-provider=icu --icu-locale=en-US >/dev/null
  mv "$PGDATA.new" "$PGDATA"
fi
pg_ctl -D "$PGDATA" -l "$LOCAL/postgres.log" -w start \
  -o "-p $DBPORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" >/dev/null ||
  die "PostgreSQL did not start. See $LOCAL/postgres.log"
db_args=(-h "$DBHOST" -p "$DBPORT" -U "$DBUSER")
if ! psql "${db_args[@]}" -d "$DBNAME" -c 'SELECT 1' >/dev/null 2>&1; then
  createdb "${db_args[@]}" "$DBNAME"
fi

cd "$ROOT/backend"
"$LOCAL/venv/bin/alembic" upgrade head
if [ ! -f "$SEEDED" ]; then
  say "Creating the sample campaigns"
  "$LOCAL/venv/bin/python" seed_dev_data.py ||
    die "Could not create the sample campaigns. This needs internet access; run ./start.sh again to retry."
  touch "$SEEDED"
fi

say "Starting the application"
"$LOCAL/venv/bin/uvicorn" src.main:app --host 127.0.0.1 --port "$BACKEND_PORT" --reload --reload-dir src &
backend_pid=$!
until curl -fs --noproxy "*" -o /dev/null "http://127.0.0.1:$BACKEND_PORT/readyz"; do
  kill -0 "$backend_pid" 2>/dev/null || die "The backend did not start; see the messages above."
  sleep 1
done

# Without --host the dev server listens on every interface, and local sign-in makes
# every visitor an administrator.
cd "$ROOT/frontend"
node node_modules/vite/bin/vite.js --host 127.0.0.1 --port "$FRONTEND_PORT" --open "http://localhost:$FRONTEND_PORT" &
frontend_pid=$!

say "STACNotator is running at http://localhost:$FRONTEND_PORT (Ctrl+C stops it)"
while kill -0 "$backend_pid" 2>/dev/null && kill -0 "$frontend_pid" 2>/dev/null; do
  sleep 1
done
die "The backend or frontend stopped; see the messages above."
