# Contributing

Thank you for considering a contribution to STACNotator. Bug reports, feature
proposals, documentation fixes, translations and code are all welcome.

## Reporting bugs and proposing features

Use the [issue forms](https://github.com/RAAPID-ORG/stacnotator/issues/new/choose).
Search the open issues first; adding detail to an existing one helps more than a
duplicate.

**Security problems are the exception: never report them publicly.** Follow
[SECURITY.md](SECURITY.md).

For a new feature, open an issue before writing code. The project aims to stay
focused on functionality most annotation teams need, and a short discussion avoids
work on something that will not be merged. Small fixes need no issue.

## Setting up

You need Git, Docker with Compose, and Make.

```bash
git clone https://github.com/RAAPID-ORG/stacnotator.git
cd stacnotator
cp .env.example .env
make dev-init            # build, migrate, seed example campaigns
make dev-up              # frontend :5173, backend :8000, API docs :8000/api/docs
make pre-commit-install  # lint, format and secret checks on commit
```

The default configuration signs you in as a local administrator, so no Firebase or
Earth Engine account is needed. The [README](README.md#local-development) covers the
optional tiler, Earth Engine and Firebase setups.

If you cannot use Docker, `./start.sh` (`start.cmd` on Windows) runs the application
from conda-forge packages instead; see [Running without Docker](docs/development.md#running-without-docker).

To run tooling outside Docker, use Python 3.12 with [uv](https://docs.astral.sh/uv/)
in `backend/` and `sdk/`, and Node.js 22 in `frontend/`.

[docs/architecture.md](docs/architecture.md) gives an overview of the services, and
[AGENTS.md](AGENTS.md) describes the layout of the backend and frontend in detail.
It is written for coding agents but is the most complete map of the code for people
too.

## Making a change

1. Fork the repository and branch from `develop`: `feature/<topic>`, `fix/<topic>`,
   `refactor/<topic>` or `hotfix/<topic>`.
2. Make the change, with tests.
3. Run the checks below.
4. Open a pull request against `develop` and fill in the template.

`develop` is deployed to a test instance before it is merged into `main`, which is
production. See [docs/development.md](docs/development.md) for branching, CI and
deployment.

### Checks

Run the narrowest check while working and the full set before you push:

```bash
cd backend && uv run pytest tests/unit/test_campaign_schemas.py -v   # one backend test file
make test-backend                                                    # backend suite, seconds
cd frontend && npm run test                                          # frontend unit tests
cd frontend && npx playwright test explore-imagery                   # one end-to-end spec

make lint            # ruff and eslint
make format-check    # ruff format and prettier
make typecheck       # mypy and tsc
make ci-check        # everything CI runs, including all end-to-end specs
```

### Tests

- Pure logic goes into database-free unit tests in `backend/tests/unit/`. Code that
  needs the database is tested against a real PostgreSQL, not a mock.
- Frontend logic is tested with vitest; user flows with Playwright in
  `frontend/e2e/`. End-to-end specs must pass under parallelism: assert on what is
  rendered and on responses, not on store internals or tile requests.
- Test behaviour a user or caller depends on. Tests that only exercise mocks are
  not accepted, whoever or whatever wrote them.

### Conventions

- Code should read without explanatory comments: clear names, small functions.
  Comment only what the code cannot say, such as why a constraint exists.
- **Interface text is never written in components.** Every string goes into
  `frontend/src/shared/i18n/locales/` in both English and Spanish in the same pull
  request. See the Translations section of [AGENTS.md](AGENTS.md).
- **The API client is generated.** Do not edit `frontend/src/api/client/*.gen.ts`;
  run `make dev-openapi` with the backend running after changing an endpoint.
- **Database changes need a migration**: `make dev-migrate-create MSG="..."`, then
  review the generated file.
- New dependencies must carry a permissive licence (MIT, BSD, Apache-2.0, ISC or
  similar). GPL and AGPL packages are not accepted.
- Read [docs/ui.md](docs/ui.md) before styling a control.

### Changelog

If users or operators will notice the change, add a line under "Unreleased" in
[CHANGELOG.md](CHANGELOG.md) (or `sdk/CHANGELOG.md` for the SDK). How releases are
versioned and cut is in [docs/development.md](docs/development.md#releases).

### Commits and pull requests

- Keep a pull request to one topic. Unrelated fixes go into their own.
- Write the title as a sentence describing the outcome, for example "Reject stale
  annotation edits". It becomes a line in the release notes.
- If you used an AI assistant, you are responsible for the result: read every
  line, and make sure the tests check real behaviour.

## Review

A maintainer reviews every pull request, and CI has to pass before it is merged.
Changes under `.github/` and `deployment/azure/` always need an owner's review
because they run with deployment credentials. This is a small team, so a first
response can take a few days; a comment on the pull request after a week without
one is fine.

## Licence

STACNotator is released under the [MIT License](LICENSE). By submitting a
contribution you agree that it is licensed under the same terms, and you confirm
that you have the right to submit it.

## Contact

For questions that do not fit an issue, or to discuss a longer collaboration, write
to rsawahn@umd.edu.
