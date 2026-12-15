#!/bin/bash
# Stages and takes the pictures in screenshots/ in test/run.sh's headless
# session: the desktop in both themes, two monitors and the settings window.
# The store's screenshot is screenshots/desktop.png.
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir -p "$repo/screenshots"
for scheme in default prefer-dark; do
    PD_DRIVER=plain-dock-gallery@local PD_SCHEME=$scheme "$repo/test/run.sh" "$work/$scheme" > /dev/null ||
        { cat "$work/$scheme/result.txt"; exit 1; }
    cp "$work/$scheme"/*.png "$repo/screenshots/"
done
ls "$repo/screenshots"
