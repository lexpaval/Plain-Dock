#!/bin/bash
# Runs test/run.sh on the older GNOME Shell versions Plain Dock supports, each
# in a container of a distribution that ships it, all at once. Results and
# screenshots go to one folder per version (default: a new temporary folder).
#
#   test/versions.sh [output folder]
#
# Needs podman. The first run downloads and builds the images, a few GB.
set -uo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$(mktemp -d)}
context=$(mktemp -d)
trap 'rmdir "$context"' EXIT

declare -A images=(
    [46-ubuntu]=docker.io/library/ubuntu:24.04
    [46]=registry.fedoraproject.org/fedora:40
    [47]=registry.fedoraproject.org/fedora:41
    [48]=registry.fedoraproject.org/fedora:42
    [49]=registry.fedoraproject.org/fedora:43
    [50]=registry.fedoraproject.org/fedora:44
)
apt='apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends
    gnome-shell gnome-shell-extension-prefs gnome-calculator gnome-control-center zenity
    libnotify-bin dbus dbus-user-session libglib2.0-bin libgl1-mesa-dri fonts-cantarell
    adwaita-icon-theme librsvg2-common procps && apt-get clean'
dnf='dnf install -y --setopt=strict=False --setopt=install_weak_deps=False
    gnome-shell gnome-calculator zenity libnotify mesa-dri-drivers dbus-daemon glib2
    adwaita-sans-fonts abattis-cantarell-fonts abattis-cantarell-vf-fonts procps-ng && dnf clean all'

run() {
    local version=$1 base=${images[$1]} install=$dnf
    [[ $base == *ubuntu* ]] && install=$apt
    mkdir -p "$out/$version"
    printf 'FROM %s\nRUN %s\n' "$base" "${install//$'\n'/ \\$'\n'}" |
        podman build -q -t "plain-dock-test:$version" -f - "$context" > "$out/$version.log" 2>&1 ||
        { echo 'image build failed' > "$out/$version/result.txt"; return; }
    # No systemd in the container: a system bus, and no logind seats so the
    # shell does without a login manager
    timeout 480 podman run --rm --security-opt label=disable --tmpfs /run/systemd:notmpcopyup \
        -v "$repo:/repo" -v "$out/$version:/out" -e XDG_RUNTIME_DIR=/tmp/rt "plain-dock-test:$version" \
        bash -c 'mkdir -m 700 /tmp/rt; mkdir -p /run/dbus; dbus-daemon --system --fork; /repo/test/run.sh /out' \
        >> "$out/$version.log" 2>&1
}

for version in "${!images[@]}"; do
    run "$version" &
done
wait

failed=0
for version in $(printf '%s\n' "${!images[@]}" | sort); do
    result=$(tail -n 1 "$out/$version/result.txt" 2>/dev/null || echo 'no result')
    printf '%-10s %s\n' "$version" "$result"
    [[ $result == 'ALL PASSED' ]] || failed=1
done
echo "Screenshots and logs: $out"
exit $failed
