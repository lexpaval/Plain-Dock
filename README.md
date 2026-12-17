<div align="center">
  <img src="icon.png" width="128" height="128" alt="">
  <h1>Plain Dock</h1>
  <p>GNOME's own dash, shown as a dock on the desktop.</p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/desktop-dark.png">
  <img src="screenshots/desktop.png" alt="The dock below a calendar and a calculator, with a badge for two notifications">
</picture>

- It is the same dash as in the overview: pinned apps, running apps, menus,
  drag and drop and Show Apps all behave as they do there.
- It sits where the overview's dash sits, at the same size, so opening the
  overview hands over to it in place.
- Apps grow into it as they open and shrink away as they close, as in the
  overview's dash.
- It slides away when a window overlaps it, and comes back when none does.
- Push the pointer against the bottom edge to bring it up over a window.
- Nothing runs while no window moves.

Settings:

- Show on all monitors. Each dock hides on its own; in the overview the other
  monitors keep their dock, next to the overview's own dash.
- Only apps on the same monitor: each dock shows pinned apps and the apps with
  windows on its monitor; clicking an app goes to its window there.
- Only apps on the current workspace: the dock shows pinned apps and the
  apps with windows on the current workspace; clicking an app with none
  there opens a new window.
- Minimize on click: clicking the focused app minimizes its windows.
- Cycle windows on scroll: scrolling over an app goes through its windows.
- Notification badges, as a number or a dot: how many notifications the app
  has in GNOME's notification list.

<img src="screenshots/two-monitors.png" alt="A dock on each of two monitors">

<p align="center"><img src="screenshots/settings.png" width="610" alt="The settings window"></p>

GNOME Shell 46 to 51.

## Try it

```sh
make install
```

Log out and in (Wayland only loads extensions at login), then:

```sh
gnome-extensions enable plain-dock@lexpaval.com
```

To try a change without logging out, start a GNOME Shell in a window (GNOME 49
and later, needs mutter-devkit); it shares your settings:

```sh
make install
MUTTER_DEBUG_DUMMY_MODE_SPECS=1920x1080 dbus-run-session gnome-shell --devkit
```

## Test

```sh
make test                          # light
PD_SCHEME=prefer-dark make test    # dark
```

Starts a headless GNOME Shell with its own settings, so the running session is
not touched, with two monitors. The driver in `test/` moves windows, pushes the
pointer, opens the overview, sends notifications and changes the settings, then
prints PASS/FAIL per step and saves screenshots. Needs zenity, gnome-calculator
and notify-send.

`make gallery` takes the pictures in `screenshots/` the same way;
`screenshots/desktop.png` is the store's screenshot.

`make test-versions` runs the same test on GNOME 46 to 50, each in a podman
container of a distribution that ships it, Ubuntu 24.04 among them.

## License

GPL-2.0-or-later, as GNOME Shell.
