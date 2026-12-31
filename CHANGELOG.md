# Changelog

Changes that users and operators of STACNotator will notice. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); what counts as a breaking
change before 1.0 is described in [docs/development.md](docs/development.md#releases).

Each [GitHub release](https://github.com/RAAPID-ORG/stacnotator/releases) also lists
every merged pull request. The Python SDK is versioned on its own; see
[sdk/CHANGELOG.md](sdk/CHANGELOG.md).

## [Unreleased]

### Added

- `./start.sh` on Linux and macOS, and `start.cmd` on Windows, install and run
  STACNotator with one command and without Docker.
- Agentic labelling: agents are annotator users that label through the SDK's MCP
  server, with plugins for Claude Code, Codex and GitHub Copilot CLI, and an Agents
  page to watch and take over their work.
- Spanish translation and a language switch.
- Planet scene search from the annotator's position, next to Planet Basemaps.
- Zonal time series for polygon tasks and custom spectral indices.
- Undo and redo, shape comments and browsing of existing annotations in Explore.
- Grid sampling for task generation, duplicating selected tasks into a task set,
  and duplicating a campaign into another project.
- Reviewer assignment for selected tasks and an Any/All user filter.
- Invite-only registration: `REGISTRATION_MODE=invite` admits only invited emails
  and the configured domains and addresses, and `python -m src.auth.grant_admin`
  makes the first platform admin.
- STAC imagery and overlays read from private Azure storage.
- Visualization editing with live preview, and band selection from any asset.
- Adjustable spacing between layout panels.

### Changed

- Agreement statistics are computed in the backend itself. The `krippendorff`
  package, the only GPL-licensed dependency, is no longer installed.
- Tile sessions are scoped to one campaign or visualizer instead of listing every
  campaign a user can see.
- Explore reopens where the annotator left it.
- The development tiler reads local COGs only from the folder set as `COG_DIR`; the
  repository's `cogs/` folder is gone. Set `COG_DIR=./cogs` to keep using yours.
- Time series use daily UTC dates, and chart navigation follows the imagery.
- The sidebar follows the organization, project and campaign hierarchy.
- Exports and application logs protect annotator privacy.
- Deployments run on GitHub-hosted runners.

### Fixed

- Random sampling is uniform by area instead of oversampling high latitudes. The same
  seed now gives different points than before.
- Stale annotation edits are rejected instead of overwriting newer answers.
- Agreement is counted only among annotators who answered a task.
- Landsat Collection 2 searches on Planetary Computer send `filter-lang`.
- Assignment CSV files saved by Excel are accepted.
- Failed and interrupted imagery refreshes are reported in campaign settings.
- Guided tour popups stay within the window on small screens and scroll when long.

### Security

- Dependency updates for reported vulnerabilities in backend and frontend packages.
- Fixes for findings from CodeQL code scanning.

## [0.1.0] - 2026-10-30

First tagged release, archived on Zenodo
([10.5281/zenodo.23807896](https://doi.org/10.5281/zenodo.23807896)).
