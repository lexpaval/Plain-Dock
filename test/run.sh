#!/bin/bash
# Runs Plain Dock in a headless GNOME Shell with its own settings and data
# folders, so the running session is not touched. Results and screenshots go
# to the output folder (default: a new temporary folder).
#
#   test/run.sh [output folder]        light theme
#   PD_SCHEME=prefer-dark test/run.sh  dark theme
#
# Two 1920x1080 monitors. Needs zenity, gnome-calculator and notify-send.
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$(mktemp -d)}
# The extension that drives the session: the test, or test/gallery.sh's
export PD_DRIVER=${PD_DRIVER:-plain-dock-test@local}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

glib-compile-schemas "$repo/schemas"
mkdir -p "$out" "$work/data/gnome-shell/extensions" "$work/config" "$work/cache"
ln -s "$repo" "$work/data/gnome-shell/extensions/plain-dock@lexpaval.com"
ln -s "$repo/test/$PD_DRIVER" "$work/data/gnome-shell/extensions/$PD_DRIVER"
rm -f "$out"/*.png "$out/result.txt"

export XDG_DATA_HOME=$work/data XDG_CONFIG_HOME=$work/config XDG_CACHE_HOME=$work/cache
export PD_OUT=$out PD_SCHEME=${PD_SCHEME:-default}
unset WAYLAND_DISPLAY DISPLAY

dbus-run-session -- bash -c '
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "[\"plain-dock@lexpaval.com\", \"$PD_DRIVER\"]"
gsettings set org.gnome.shell welcome-dialog-last-shown-version "999"
gsettings set org.gnome.desktop.interface enable-hot-corners false
# The same pinned apps on every GNOME version: Calculator must be one
gsettings set org.gnome.shell favorite-apps "[\"org.gnome.Calculator.desktop\", \"org.gnome.Settings.desktop\"]"
# Fixed workspaces, so the overview shows its thumbnails as drop targets
gsettings set org.gnome.mutter dynamic-workspaces false
gsettings set org.gnome.desktop.wm.preferences num-workspaces 4
gsettings set org.gnome.desktop.interface color-scheme "$PD_SCHEME"
# The settings window is D-Bus activated: before GNOME 49 it is not told the display
gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
    --method org.freedesktop.DBus.UpdateActivationEnvironment "{\"WAYLAND_DISPLAY\": \"plain-dock-test\"}" > /dev/null
timeout -k 10 300 gnome-shell --headless --wayland --no-x11 --wayland-display plain-dock-test \
    --virtual-monitor 1920x1080 --virtual-monitor 1920x1080 --force-animations
' > "$out/shell.log" 2>&1 || true

cat "$out/result.txt"
grep -E 'JS (ERROR|WARNING)' "$out/shell.log" || true
echo "Screenshots and log: $out"
grep -q '^ALL PASSED$' "$out/result.txt"
