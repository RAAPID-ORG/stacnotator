# Development

How we run, branch, review, test, and ship STACNotator. To host an instance see the [deployment guide](../deployment/README.md), for contribution etiquette see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Development stack

The [README](../README.md#local-development) starts the stack: `make dev-init`
builds the images, starts the services, runs migrations and seeds example
campaigns, and `make dev-up` starts it again later with hot reloading. The
setup is tested on macOS and Linux.

| Service                       | Address                        |
| ----------------------------- | ------------------------------ |
| Application                   | http://localhost:5173          |
| Backend                       | http://localhost:8000          |
| Interactive API documentation | http://localhost:8000/api/docs |

> [!WARNING]
> Local authentication gives every request administrator access. Use it only on
> a trusted development machine, and do not expose the development ports to a
> network. Local authentication is refused in production.

Everyday commands (`make help` lists all of them):

```bash
make dev-up             # Start the stack with hot reloading
make dev-down           # Stop it; data stays in Docker volumes
make dev-logs-backend   # Follow backend logs
make dev-shell-backend  # Open a backend shell (dev-shell-db for PostgreSQL)
make dev-migrate        # Apply database migrations
make dev-migrate-create MSG="..."  # Autogenerate a migration
make dev-openapi        # Regenerate the frontend API client from the running backend
make dev-reset          # Recreate the database, migrate and seed again
```

On Linux the development containers run as root, so files they create in the
repository belong to root: a migration from `make dev-migrate-create` and the
`backend/logs` folder. Take a new migration back with
`sudo chown -R "$USER" backend/alembic/versions` before editing it.

To run tooling outside Docker, use Python 3.12 with [uv](https://docs.astral.sh/uv/)
for the backend and SDK, and Node.js 22 with npm for the frontend. Install the
locked dependencies with `uv sync --frozen` in `backend/` and `sdk/`, and
`npm ci` in `frontend/`. The SDK itself also supports Python 3.10+ for people
who only use the library.

### Running without Docker

[`start.sh`](../start.sh) runs the same application, with hot reloading, from
conda-forge packages ([`environment.yml`](../environment.yml)) and the two lock
files. Its database is separate from the Docker stack's, and it does not read the
root `.env`. On Windows, `start.cmd` does the same through
[`start.ps1`](../start.ps1), with the differences listed below.

- **Ports:** it uses the same ports as the Docker stack, so stop that first or
  choose others:
  `FRONTEND_PORT=5273 BACKEND_PORT=8100 POSTGRES_PORT=5533 ./start.sh`.
  In PowerShell, set them first, for example `$env:FRONTEND_PORT = 5273`.
- **Earth Engine:** put `EE_SERVICE_ACCOUNT` and `EE_PRIVATE_KEY_PATH` (an absolute
  path) in `backend/config/.env`. To give the sample campaigns a time series,
  delete `.local/data/seeded` before the next start. This recreates them and
  deletes the annotations they hold.
- **PostgreSQL version:** it runs PostgreSQL 18, because conda-forge has no
  matching PostGIS and pgvector builds of 16 for ARM. Docker runs 16, so test
  migrations there too. A dump made with 18 may not restore into 16.
- **PostgreSQL security releases:** existing installs are only updated when the
  environment file changes, so raise the minimum version there. Windows still installs
  16.15, because conda-forge's current pgvector does not install with 16.16 yet.
- **Development tools:** it installs only the npm packages the application needs to
  run. Run `npm ci` in `frontend/` to add the linters and test tools. For the same
  reason, a package that `vite.config.ts` imports belongs in `dependencies`.
- **Database log:** `.local/postgres.log`.

On Windows:

- **Packages:** Windows has its own list,
  [`environment-windows.yml`](../environment-windows.yml), with PostgreSQL 16 and
  pgvector. PostGIS is not in it, because conda-forge has no Windows build.
  `start.ps1` downloads that from the PostGIS project and verifies its checksum.
- **Backend changes** need a restart. Uvicorn's reloader restarts by sending Ctrl+C to
  the whole console, which would stop the script. The frontend still hot-reloads.
- **Stopping:** Ctrl+C stops everything; answer the "Terminate batch job" question
  either way. If you close the window instead, the database keeps running until the
  next start.
- **Company networks:** package indexes configured for uv and npm are used. An index
  that holds back new releases may not have the newest versions in the lock files
  yet, and the installation then fails until it does.

### Tiler and Earth Engine

With `COMPOSE_PROFILES=tiler` (see the [README](../README.md#optional-features-custom-imagery-and-time-series)),
Docker builds the tiler from the checkout that `TILER_CONTEXT` names. Without
`TILER_CONTEXT` it fetches the tiler's GitHub repository, which only works once
that repository is public. See [`.env.example`](../.env.example) for the port
option. The tiler listens on http://localhost:8083. To serve custom maps from
disk instead of a URL, point `COG_DIR` at a folder of COGs and register them as
`/data/cogs/<file>.tif`.

An organization can only use a tiler it has been allowed. `make dev-init`
allows the development organization every configured tiler; for any other
organization a platform admin switches it on under **Platform admin >
Organizations > Tile access**.

Without a tiler, imagery configurations that need one are rejected during
campaign setup. Leave the Earth Engine settings empty to work without time
series and embeddings.

### Agent labelling against the development stack

The [agentic labelling](agentic-labelling.md) plugin and its MCP server also
work against the development stack; they need [uv](https://docs.astral.sh/uv/)
on your machine. Give the agent `http://localhost:5173` as the deployment. It
opens a browser tab where you confirm with **Authorize**. Of the sample
campaign's 100 tasks, 80 are assigned to you and 20 are left open for agents.

### Firebase sign-in in the development stack

The default local administrator is enough for most work. To develop against
multi-user sign-in:

1. Create a Firebase project as described in
   [Set up Firebase](../deployment/README.md#1-set-up-firebase), with
   `localhost` as an authorized domain.
2. In `.env`, set `AUTH_PROVIDER=firebase` and `VITE_AUTH_MODE=firebase`. Set
   `FIREBASE_CREDENTIALS_PATH_HOST` to the private key file and fill in
   `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN` and
   `VITE_FIREBASE_PROJECT_ID`.
3. Create a user under **Authentication > Users** in the Firebase console, copy
   its UID, and initialize the stack for that account:

   ```bash
   make dev-init FIREBASE_UID="<YOUR-FIREBASE-UID>"
   make dev-up
   ```

The seed script makes that account an administrator of the development
database. A real instance gets its first administrator
[another way](../deployment/README.md#3-create-the-first-administrator).

## Branching

Feature work happens on `feature/*`, `fix/*`, `refactor/*`, or `hotfix/*` branches.

- Branches are merged via pull request into `develop`.
- `develop` is the integration branch and is deployed (manually) to the dev environment for testing.
- `develop` is merged into `main` for releases. `main` is production.

## Pull requests & review

- Open PRs against `develop`.
- `.github/CODEOWNERS` makes `@rohansaw` the default reviewer. Changes under `/.github/` and `/deployment/azure/` (CI and production-credentialed paths) always require owner review.
- Include a short description, add tests where applicable, and keep code mostly self-documenting.
- PRs are merged with GitHub's "Merge pull request".

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request to `main` and `develop`:

| Job                                 | What it runs                                                           | When                                                        |
| ----------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| Secret scanning                     | Gitleaks                                                               | every CI run                                                |
| Backend lint                        | Ruff lint + format check, mypy (Python 3.12 via `uv`)                  | every CI run                                                |
| Frontend lint                       | ESLint, `tsc --noEmit`, Prettier check (Node 22)                       | every CI run                                                |
| Backend tests                       | Dockerized `pytest`                                                    | `develop`/`main` + PRs to them                              |
| Frontend E2E                        | Playwright with mocked APIs                                            | `main` + PRs to `main`                                      |
| Docker build and vulnerability scan | Production images (backend, tiler, frontend) and frontend dependencies | every CI run                                                |
| CodeQL                              | Python, JavaScript/TypeScript and GitHub Actions source-code analysis  | pushes/PRs to `main`/`develop`, weekly on `main`, or manual |

Backend tests and vulnerability scans run after the lint jobs pass. The required
`Docker: Production Build` check reports whether all builds and scans succeeded,
including a failure when prerequisite scans were skipped. Pushes to feature
branches without an open PR trigger no CI.

The reusable `vulnerability-scan.yml` workflow uses Trivy to scan production images
for known OS and library vulnerabilities, and the frontend lockfile for dependency
vulnerabilities, including development/build dependencies. All severities are
reported in the workflow logs. High and critical OS findings block production CI
deployment and manual dev deployment when a fix is available; unfixed OS findings
remain visible in the report but do not block. High and critical application-library
and frontend dependency findings block even without an available fix, unless covered
by an applicable ignore entry. Scanner errors also block deployment.
These scans cover newly built images, not continuous monitoring of deployed images.

Backend and tiler images are built once. On a push to `main` and in the Deploy Dev
workflow, an image that passes its scan is pushed to a private GitHub package
(`stacnotator-ci-backend`, `stacnotator-ci-tiler`), and the deploy copies that digest
into the Azure registry and runs it. The tiler's deploy script runs from the commit
its image was built from. Two builds stay outside this: the frontend, which is
bundled during the deploy because its API address and sign-in configuration are
compiled in (from the same lockfile that was scanned), and `make az-deploy-*` from a
laptop, which builds in the Azure registry without a scan.

Scanned builds pull current base images. The backend and tiler Dockerfiles apply
Debian stable updates, remove unused mount tools, and clear setuid/setgid bits
from system command directories before switching to their non-root users.
This reduces privilege-escalation paths; it does not patch remaining library
advisories.

`.trivyignore.yaml` lists Debian advisories that have no fixed package and were
triaged as not reachable from the backend or tiler. Each entry names its CVE,
the affected packages and the reason, and expires on a set date. The report step
still shows these findings. An expired entry no longer suppresses a finding; it blocks
when it meets the gate's severity and fix-availability rules. Recheck the reasoning
before extending an entry. Add an entry only after the same triage; never raise the
severity threshold instead.

Tiler scans and deployments build the tiler's `main` branch unless the
`TILER_REPO_REF` repository variable names another ref.

The frontend overrides the SWA CLI's `adm-zip` and `devcert`'s `tmp` dependencies
to patched releases outside their upstream version ranges. These overrides affect
deployment tooling, not the browser bundle.

## Local checks before pushing

Install the pre-commit hooks once (`.pre-commit-config.yaml` covers whitespace/yaml/json/toml checks, Gitleaks, Ruff for the backend, and ESLint/`tsc`/Prettier for the frontend):

```bash
make pre-commit-install
```

Run tests and type checks locally:

```bash
make test              # backend pytest + SDK pytest + frontend Playwright
make test-backend      # backend only (test-sdk / test-e2e for the others)
make lint              # ruff + eslint (backend, frontend, sdk)
make format-check      # ruff format --check + prettier --check
make typecheck         # mypy (backend + sdk) + tsc --noEmit
make ci-check          # all of the above, mirrors CI
```

The frontend also exposes `npm run test` (vitest unit tests) and `npm run test:e2e` (Playwright) directly.

To measure cold imagery navigation against the real campaign 113 configuration
and Planetary Computer tiles, run the frontend's
`npm run benchmark:campaign-113`. It selects five random, spatially separated
tasks and fails a sample if its center tiles were already requested by that
browser page. The output separates navigation-to-request, request-to-response,
and response-to-canvas-paint timings. Set `BENCH_TASK_IDS=50150,50230,...` to
repeat the same tasks against another build, and `BASE_URL` to choose that
build. This benchmark is opt-in and is skipped by the normal E2E suite because
it depends on the local campaign database and external network latency.

Backend tests are split: pure logic lives in DB-free unit tests under `backend/tests/unit/`, everything else in `backend/tests/` runs against a real Postgres (CI starts the dev-compose `db` for this). E2E specs live in `frontend/e2e/` and run against mocked APIs.

## Deployment

- **Production:** pushing to `main` triggers the `deploy-prod` job in CI, gated by the `production` GitHub Environment (manual approval). It runs `deployment/azure/deploy.sh prod` on a GitHub-hosted runner, via the reusable `.github/workflows/deploy.yml`.
- **Dev:** run the `Deploy Dev` workflow manually (`workflow_dispatch`); it only runs on `develop` and is gated by the `dev` Environment. Can be run via the GH Action -> workflows page.

See [deployment/azure/README.md](../deployment/azure/README.md) for the full Azure workflow, and the [deployment guide](../deployment/README.md) for hosting an instance of your own.

## Releases

A release is a tag on `main`. It deploys nothing: production already deploys on every push to `main`, and the tag is set afterwards on a commit that is running.

| Artifact                      | Version lives in                         | Tag          | Workflow          |
| ----------------------------- | ---------------------------------------- | ------------ | ----------------- |
| Application                   | `backend/pyproject.toml`, `CITATION.cff` | `vX.Y.Z`     | `release.yml`     |
| Python SDK, `stacnotator-sdk` | `sdk/pyproject.toml`                     | `sdk-vX.Y.Z` | `release-sdk.yml` |

`release.yml` refuses a tag that is not on `main` or does not match those versions and a `CHANGELOG.md` section. It then pushes the backend image to `ghcr.io/raapid-org/stacnotator-backend` and creates the GitHub release from the changelog section plus the list of merged pull requests; Zenodo archives that release under the project DOI. The frontend is not published as an image because its API address and sign-in configuration are compiled in. `release-sdk.yml` runs the SDK tests, builds the package and publishes it to PyPI after approval of the `pypi` environment.

**Versioning.** [Semantic Versioning](https://semver.org/). Until 1.0, a minor version may break and a patch version may not. Breaking means an operator or integrator has to act: an environment variable renamed, removed or newly required; a migration that `alembic upgrade head` cannot apply alone; an `/api` endpoint or export column the SDK or exports rely on changing shape; a newer tiler being required. Such a change gets an "Upgrade notes" subsection in the changelog.

**Changelog.** `CHANGELOG.md` and `sdk/CHANGELOG.md` are written for users and operators. A pull request they will notice adds a line under "Unreleased"; refactors, tests and CI changes stay out.

**Cutting an application release:**

1. On a branch: `cd backend && uv version X.Y.Z`, set `version` and `date-released` in `CITATION.cff`, and rename the changelog's "Unreleased" section to `## [X.Y.Z] - YYYY-MM-DD` with a new empty "Unreleased" above it.
2. Merge through `develop` into `main` and wait for the production deployment to report healthy.
3. `git tag -a vX.Y.Z -m "STACNotator X.Y.Z"` on that commit and push the tag.

The SDK is the same with `sdk/pyproject.toml`, `sdk/CHANGELOG.md` and an `sdk-vX.Y.Z` tag. If a workflow check fails nothing is published: fix the cause, delete the tag and tag again.

**One-time setup outside the repository:** a tag ruleset restricting who may push `v*` and `sdk-v*` tags; public visibility for the `stacnotator-backend` package after its first push; a PyPI [trusted publisher](https://docs.pypi.org/trusted-publishers/) for `stacnotator-sdk` (workflow `release-sdk.yml`, environment `pypi`) and that GitHub Environment with required reviewers.
