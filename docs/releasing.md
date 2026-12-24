# Releasing

How STACNotator versions are numbered, what a release consists of, and the steps to
cut one. Branching, CI and deployment are in [development.md](development.md).

## What is released

| Artifact                                        | Version                                  | Tag          | Published by                        |
| ----------------------------------------------- | ---------------------------------------- | ------------ | ----------------------------------- |
| Application (backend, frontend, database image) | `backend/pyproject.toml`, `CITATION.cff` | `vX.Y.Z`     | `.github/workflows/release.yml`     |
| Python SDK (`stacnotator-sdk`)                  | `sdk/pyproject.toml`                     | `sdk-vX.Y.Z` | `.github/workflows/release-sdk.yml` |

An application release is a tag on `main`, a GitHub release with notes, a backend
image at `ghcr.io/raapid-org/stacnotator-backend:X.Y.Z`, and a Zenodo archive with
its own version DOI. The frontend is not published as an image: its API address and
sign-in configuration are compiled in, so operators build it for their deployment
(`docker-compose.prod.yml`, or `deployment/azure/deploy.sh`).

The tiler is released from its own repository. Each application release names the
tiler version it was tested with in its changelog section when that changes.

A release does not deploy anything. The project's own production instance deploys on
every push to `main`; the tag is set afterwards, on a commit that is already running.

## Versioning

Versions follow [Semantic Versioning](https://semver.org/). Until 1.0 the project is
alpha: a minor version (`0.2.0` to `0.3.0`) may contain breaking changes, a patch
version (`0.2.0` to `0.2.1`) may not.

A change is breaking for the application when an operator or integrator has to act:

- an environment variable is renamed, removed, or becomes required
- a database migration cannot be applied by `alembic upgrade head` alone, or cannot
  be downgraded
- an `/api` endpoint that the SDK, the MCP server or exports rely on changes shape
- export columns or GeoJSON properties are renamed or removed
- a newer tiler version becomes required

Every breaking change gets an "Upgrade notes" subsection in its changelog section
saying what to do.

The SDK is breaking when a public function, its arguments or its returned columns
change, or when it stops working against the oldest application version its
changelog names as supported.

## Changelog

`CHANGELOG.md` (and `sdk/CHANGELOG.md`) is written for users and operators, not as a
list of commits. A pull request that changes something they will notice adds a line
under "Unreleased" in the matching group: Added, Changed, Deprecated, Removed, Fixed,
Security. Refactors, tests and CI changes stay out.

The GitHub release adds the full list of merged pull requests below the changelog
section, grouped by label (`.github/release.yml`).

## Cutting an application release

1. On a branch from `develop`, write the version into the repository:

   ```bash
   make release-prepare VERSION=0.2.0
   ```

   This sets the version in `backend/pyproject.toml`, `backend/uv.lock` and
   `CITATION.cff`, and turns the "Unreleased" changelog section into the section
   for that version. Read the section once more as a user would, and add upgrade
   notes if the release needs them.

2. Open a pull request into `develop`, then merge `develop` into `main` as usual.
   The pull request into `main` runs the full suite, including Playwright.

3. Wait for the production deployment from `main` to report healthy.

4. Tag the merge commit on `main` and push the tag:

   ```bash
   git checkout main && git pull
   git tag -a v0.2.0 -m "STACNotator 0.2.0"
   git push origin v0.2.0
   ```

5. The `Release` workflow checks that the tag is on `main` and matches the versions
   from step 1, pushes the backend image, and creates the GitHub release. If a check
   fails nothing is published: fix the cause, delete the tag, and tag again.

6. Zenodo archives the GitHub release within a few minutes. Confirm the new version
   appears under the [concept DOI](https://doi.org/10.5281/zenodo.23807896).

A fix for a released version is a normal `hotfix/*` branch through `develop` and
`main`, released as the next patch version. Older versions are not maintained.

## Cutting an SDK release

1. Set the version in `sdk/pyproject.toml`, run `uv lock` in `sdk/`, and move the
   "Unreleased" entries of `sdk/CHANGELOG.md` into a section for the version.
2. Merge through `develop` into `main`.
3. Tag and push: `git tag -a sdk-v0.3.0 -m "stacnotator-sdk 0.3.0" && git push origin sdk-v0.3.0`.
4. The `Release SDK` workflow runs the SDK tests, builds the wheel and source
   distribution, and publishes them to PyPI after approval of the `pypi` environment.

## One-time setup

These exist outside the repository and have to be configured once by an owner.

- **Tag protection.** A tag ruleset restricting who may create `v*` and `sdk-v*`
  tags, since pushing one publishes.
- **Container registry.** After the first release, set the
  `stacnotator-backend` package visibility to public in the organization's package
  settings.
- **PyPI.** Register a [trusted publisher](https://docs.pypi.org/trusted-publishers/)
  for the project `stacnotator-sdk`: repository `RAAPID-ORG/stacnotator`, workflow
  `release-sdk.yml`, environment `pypi`. For the first upload use PyPI's "pending
  publisher" form. Create the `pypi` GitHub Environment with required reviewers.
- **Zenodo.** The repository is enabled in the Zenodo GitHub integration of the
  account that owns the concept DOI. `CITATION.cff` supplies the metadata.
