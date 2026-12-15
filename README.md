<div align="center">
  <img src="icon.png" width="128" height="128" alt="">
  <h1>Plain Dock</h1>
  <p>GNOME's own dash, shown as a dock on the desktop.</p>
</div>

- It is the same dash as in the overview: pinned apps, running apps, menus,
  drag and drop and Show Apps all behave as they do there.
- It sits where the overview's dash sits, at the same size, so opening the
  overview hands over to it in place.
- It slides away when a window overlaps it, and comes back when none does.
- Push the pointer against the bottom edge to bring it up over a window.
- Nothing runs while no window moves.

Settings:

- Show on all monitors. Each dock hides on its own; in the overview the other
  monitors keep their dock, next to the overview's own dash.
- Only apps on the same monitor: each dock shows pinned apps and the apps with
  windows on its monitor; clicking an app goes to its window there.
- Notification badges, as a number or a dot: how many notifications the app
  has in GNOME's notification list.

GNOME Shell 46 to 51.

## Try it

```sh
glib-compile-schemas schemas
ln -s "$PWD" ~/.local/share/gnome-shell/extensions/plain-dock@lexpaval.com
```

Log out and in (Wayland only finds new extensions at login), then:

```sh
gnome-extensions enable plain-dock@lexpaval.com
```

After a code change, log out and in again.

## Test

```sh
test/run.sh                         # light
PD_SCHEME=prefer-dark test/run.sh   # dark
```

Starts a headless GNOME Shell with its own settings, so the running session is
not touched, with two monitors. The driver in `test/` moves windows, pushes the
pointer, opens the overview, sends notifications and changes the settings, then
prints PASS/FAIL per step and saves screenshots. Needs zenity, gnome-calculator
and notify-send.

`test/versions.sh` runs the same test on GNOME 46 to 50, each in a podman
container of a distribution that ships it, Ubuntu 24.04 among them.

## License

GPL-2.0-or-later, as GNOME Shell.
