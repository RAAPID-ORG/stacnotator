## What and why

<!-- What this changes and the problem it solves. Link the issue: "Closes #123". -->

## How it was checked

<!-- Tests added or run, and anything you verified by hand. -->

## Checklist

- [ ] The pull request targets `develop`
- [ ] Tests cover the changed behaviour, or the description says why none are needed
- [ ] `make lint`, `make format-check` and `make typecheck` pass
- [ ] New or changed UI text is in both the `en` and `es` locale files
- [ ] `frontend/src/api/client/` was regenerated with `make dev-openapi` if the API changed
- [ ] A database change comes with an Alembic migration
- [ ] `CHANGELOG.md` has an entry under "Unreleased" for a change users or operators will notice
- [ ] Documentation is updated where behaviour, configuration or deployment changed
