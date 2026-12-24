#!/usr/bin/env bash
#
# Writes a release version into every file that carries one:
#   backend/pyproject.toml + uv.lock, CITATION.cff, CHANGELOG.md
# Usage: scripts/prepare-release.sh 0.2.0   (see docs/releasing.md)
set -euo pipefail

version="${1:-}"
if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "usage: $0 X.Y.Z" >&2
    exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
today="$(date -u +%F)"

if grep -q "^## \[$version\]" CHANGELOG.md; then
    echo "CHANGELOG.md already has a section for $version" >&2
    exit 1
fi
if ! awk '/^## \[Unreleased\]/{f=1;next} /^## \[/{f=0} f&&/^- /{found=1} END{exit !found}' CHANGELOG.md; then
    echo "CHANGELOG.md has no entries under Unreleased" >&2
    exit 1
fi

(cd backend && uv version --frozen "$version" >/dev/null && uv lock --quiet)
sed -i -E "s/^version: .*/version: \"$version\"/; s/^date-released: .*/date-released: \"$today\"/" CITATION.cff
sed -i "s/^## \[Unreleased\]$/## [Unreleased]\n\n## [$version] - $today/" CHANGELOG.md

echo "Prepared $version. Review the diff, then follow docs/releasing.md."
