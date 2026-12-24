#!/usr/bin/env bash
# Prints the body of one version's section of a changelog.
# Usage: scripts/changelog-section.sh 0.2.0 [CHANGELOG.md]
set -euo pipefail
version="${1:?version required}"
file="${2:-CHANGELOG.md}"
awk -v header="## [$version]" '
    index($0, header) == 1 { found = 1; printing = 1; next }
    printing && /^## \[/ { printing = 0 }
    printing { print }
    END { exit !found }
' "$file"
