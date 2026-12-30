![STACNotator: satellite imagery annotation, with the application's logo and real Sentinel-2 imagery of irrigated Kansas farmland](docs/assets/stacnotator-banner.jpg)

[![CI](https://github.com/RAAPID-ORG/stacnotator/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/RAAPID-ORG/stacnotator/actions/workflows/ci.yml?query=branch%3Adevelop)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange.svg)](#project-maturity)
[![Local setup: macOS | Linux](https://img.shields.io/badge/local%20setup-macOS%20%7C%20Linux-lightgrey.svg)](#local-development)
[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.23807896.svg)](https://doi.org/10.5281/zenodo.23807896)

[Features](#features) | [Quick start](#quick-start-without-docker) | [Local development](#local-development) | [Deployment](#deployment) | [Documentation](#documentation) | [Contributing](#contributing) | [Citation](#citation)

> [!IMPORTANT]
> STACNotator is under active development and is **alpha software**. Features,
> APIs, and configuration may change, and the documentation is still evolving.
> Evaluate it with your own imagery and workflows before relying on it, and
> back up your data before upgrading. Support for STAC catalogs other than
> Microsoft Planetary Computer is experimental.

## Overview

STACNotator is an open-source web application from [NASA Harvest](https://nasaharvest.org/)
for annotating satellite imagery time series collaboratively. It connects to
[SpatioTemporal Asset Catalogs (STAC)](https://stacspec.org/), brings imagery from
different dates into a shared workspace, and lets people label locations, mark dates on time series, or draw features on a
map.

STACNotator was developed and codesigned with multiple organizations working in the EO space and aims to solve previous pain points, such as imagery preloading and keyboard-driven navigation to keep annotation fast and smooth across dates and visualizations, without requiring any preprocessing. Imagery is streamed from supported catalogs and tile services.

It is intended for building reference datasets for remote sensing, including crop mapping, land-cover classification, and for model evaluation.

## Features

https://github.com/user-attachments/assets/60cf86bb-65f5-454a-ba92-8ad50341d388

| Feature                          | Description                                                                                                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compare imagery over time        | Browse STAC collections as dated slices, switch between visualizations such as true color, false color and NDVI, and arrange synchronized imagery windows.           |
| Label locations or draw features | Classify predefined points and polygons, or draw points, lines and polygons while exploring. Add confidence scores, comments and campaign-specific forms.            |
| Answer on the time series        | Chart Sentinel-2, Landsat and MODIS indices for a point or polygon through Earth Engine, and mark dates and periods directly on the chart.                           |
| Organize annotation work         | Group campaigns into projects and organizations, upload task locations or sample them at random or on a grid, assign work and track progress.                        |
| Review labels                    | Collect several answers per task, assign reviewers, flag annotations, measure agreement between annotators, and decide whose answers count toward completion.        |
| Bring your own layers            | Add Planet Basemaps, XYZ imagery, prediction rasters as COG overlays and PMTiles vector layers. Some sources need credentials or a hosted tiler.                     |
| Check labels with embeddings     | Compare each label with its nearest neighbours in AlphaEarth embeddings to find likely mistakes. Needs Earth Engine credentials.                                     |
| Connect research workflows       | Export annotations as CSV or GeoJSON, or use the Python SDK for active-learning workflows: read labels, create new tasks and register model predictions as overlays. |
| Share maps                       | Publish visualizers with imagery and overlays, optionally open to people without an account. Check provider licenses before publishing.                              |
| Agentic Labeling MCP                       | MCP Server to allow swarms of VLLM agents to connect to the platform and label tasks.                   |

The interface supports English and Spanish, keyboard-driven annotation, and
saved workspace layouts, including pop-out windows for multiple monitors.
See the [full feature overview](docs/features.md) for details.

## Quick start without Docker

To try STACNotator on your own computer, get the code:

```bash
git clone https://github.com/RAAPID-ORG/stacnotator.git
cd stacnotator
```

Then start it:

- **Linux (glibc) or macOS 13.3 or later:** run `./start.sh`. It needs curl.
- **Windows 10 or 11 (64-bit Intel or AMD):** double-click `start.cmd`, or run
  `.\start.cmd` in a terminal.

The first run downloads PostgreSQL with PostGIS and pgvector, Python and Node.js,
mostly from [conda-forge](https://conda-forge.org/), installs the application's packages,
creates two sample campaigns and opens http://localhost:5173. It takes a few
minutes and about 2.5 GB of disk space. You do not need conda or administrator
rights.

Press Ctrl+C to stop, and start it again to continue where you left off.
After a `git pull`, the next start updates the packages and the database.

Programs and data are stored in `.local/` inside the repository. Delete
`.local/data` to start over with new sample campaigns, or `.local/` and
`frontend/node_modules/` to uninstall. Both delete your annotations, so export
them first.

This setup has one built-in administrator, is reachable only from your computer,
and shows Microsoft Planetary Computer imagery. The optional tiler needs the
Docker setup below. The
[development guide](docs/development.md#running-without-docker) covers other ports
and Earth Engine.

## Local development

The development stack runs the frontend, backend, and database in Docker, with
hot reloading. It is tested on macOS and Linux. You need Git, Make, and Docker
with the Compose plugin (`docker compose version` must work):

- **macOS:** [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/).
  Git and Make come with the Xcode Command Line Tools (`xcode-select --install`).
- **Linux:** [Docker Engine](https://docs.docker.com/engine/install/) with the
  [Compose plugin](https://docs.docker.com/compose/install/linux/), and your user
  in the `docker` group so that `docker` runs
  [without sudo](https://docs.docker.com/engine/install/linux-postinstall/).
  Install Make from your package manager if it is missing, for example
  `sudo apt install make`.

Allow at least 4 GB of RAM for Docker, and keep ports 5173, 8000 and 5433 free.

```bash
git clone https://github.com/RAAPID-ORG/stacnotator.git
cd stacnotator
cp .env.example .env

make dev-init
make dev-up
```

`make dev-init` is the one-time setup. It builds the images, starts the stack
in the background, runs the database migrations and creates two sample
campaigns. The first run takes a few minutes and needs internet access, because
the sample imagery is registered with Microsoft Planetary Computer. `make dev-up`
then attaches to the running stack and shows its logs; on later days it is the
only command you need.

The default configuration uses a built-in local administrator, so you do not
need Firebase or Earth Engine to try the application. Open
http://localhost:5173 once the stack is up, accept the terms of service shown on
the first visit, and open the sample project under **Projects**.

Stop the stack with `make dev-down`. Data remains in Docker volumes. The
[development guide](docs/development.md) lists the everyday commands, the
checks to run before pushing, and how to use Firebase sign-in in the
development stack.

> [!WARNING]
> Only use this setup for local development. Refer to the [deployment docs](deployment/README.md) for deployment in production and shared environments.

### Optional features: custom imagery and time series

Neither is needed for the steps above: without them you can create campaigns
on Planetary Computer imagery and label them.

**Custom imagery.** Without further setup STACNotator shows imagery from
Microsoft Planetary Computer, which hosts its own tile service, and only with
**first-valid compositing**. Other public STAC catalogs, other compositing or
masking, and custom COG overlays need the optional
[stacnotator-tiler](https://github.com/RAAPID-ORG/stacnotator-tiler) service.
The tiler repository is not public yet, so Docker cannot fetch it by itself:
clone it next to this repository with your GitHub access and point
`TILER_CONTEXT` at it. Then add these settings to `.env`:

```dotenv
COMPOSE_PROFILES=tiler
TILERS={"hosted":{"url":"http://localhost:8083","internal_url":"http://tiler:8000","allows_ingest":true}}
DEFAULT_TILER=hosted
TILER_CONTEXT=../stacnotator-tiler
```

Run `make dev-init` again to build and start the additional services. This also
allows the development organization to use the new tiler, and recreates the two
sample campaigns; campaigns you created yourself are kept.

**Time series and embeddings.** Both need an
[Earth Engine service account](https://developers.google.com/earth-engine/guides/service_account).
Set `EE_SERVICE_ACCOUNT` to the account's email address and
`EE_PRIVATE_KEY_PATH_HOST` to the absolute path of its JSON key file in `.env`,
then run `make dev-init` again; the sample campaigns then get an NDVI time
series. The key file must be in a folder that Docker can read: on macOS that is
anywhere under your home folder with Docker Desktop's defaults.

## Deployment

To host STACNotator for a team, follow the [deployment guide](deployment/README.md): it sets up Firebase
for sign-in, deploys the application either with
[Docker Compose on any server](deployment/compose/README.md) or on
[Azure](deployment/azure/README.md), creates the first administrator, and shows
how to limit who can register. Currently, the deployment instructions are updated and maintained reliably only for Azure deployments.

## Documentation

| Guide                                                             | Contents                                                                                                       |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [Architecture](docs/architecture.md)                              | FastAPI backend, React/Vite/OpenLayers frontend, PostgreSQL with PostGIS and pgvector, and the optional tiler. |
| [Features](docs/features.md)                                      | Campaigns, imagery, annotation, review, and visualizers.                                                       |
| [Development](docs/development.md)                                | Development stack and commands, repository workflow, checks, CI, and releases.                                 |
| [Deployment](deployment/README.md)                                | Hosting for a team: Firebase sign-in, Docker Compose or Azure, first administrator, and sign-up control.       |
| [Tile serving](docs/tile-serving.md) and [tilers](docs/tilers.md) | Imagery providers, compositing, access control, and deployment topology.                                       |
| [Labelling policy](docs/labelling-policy.md)                      | Who can annotate, review, and contribute to task completion.                                                   |
| [Python SDK](sdk/README.md)                                       | Installation, annotation access, and active-learning examples.                                                 |
| [Agentic labelling](docs/agentic-labelling.md)                    | Agent setup and MCP integration.                                                                               |
| [Changelog](CHANGELOG.md)                                         | What changed in each version.                                                                                  |

Application code lives in `backend/` and `frontend/`, database image
configuration in `db/`, and the Python client in `sdk/`. Development and
production Compose files are at the repository root; hosting instructions
are under `deployment/`.

## Contributing

Bug reports, feature proposals, documentation improvements, and code
contributions are welcome. [Open an issue](https://github.com/RAAPID-ORG/stacnotator/issues)
to discuss a substantial change before implementing it, and read
[CONTRIBUTING.md](CONTRIBUTING.md) for the contribution process. Pull requests
target `develop`.

Report security problems privately using [SECURITY.md](SECURITY.md), not in
a public issue.

## License

STACNotator is released under the [MIT License](LICENSE). Imagery and other
data accessed through the application remain subject to their providers'
licenses and terms.

## Citation

If you use STACNotator in your research, please cite the software:

```bibtex
@software{stacnotator,
  author    = {Sawahn, Rohan and Humber, Michael and Sanchez Galvez, Antonio},
  title     = {{STACNotator}: A {STAC}-native platform for annotating satellite imagery time series},
  year      = {2026},
  publisher = {Zenodo},
  doi       = {10.5281/zenodo.23807896},
  url       = {https://doi.org/10.5281/zenodo.23807896}
}
```

This DOI represents all versions. For reproducibility, cite the specific version
you used via its version DOI on [Zenodo](https://doi.org/10.5281/zenodo.23807896).
Citation metadata is also available in [CITATION.cff](CITATION.cff).
