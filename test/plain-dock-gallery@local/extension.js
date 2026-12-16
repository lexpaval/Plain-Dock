// SPDX-License-Identifier: GPL-2.0-or-later
//
// Stages Plain Dock's screenshots in the headless session test/run.sh starts,
// for test/gallery.sh: a desktop with a badge, two monitors and the settings.
// Only apps that keep to the session's own folders are opened: Firefox and
// Files would show the real profile and home folder, so they are only pinned.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PACKAGE_VERSION} from 'resource:///org/gnome/shell/misc/config.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');
Gio._promisify(Shell.Screenshot.prototype, 'screenshot_area');
Gio._promisify(Shell.Screenshot.prototype, 'screenshot_window');

const UUID = 'plain-dock@lexpaval.com';
const OUT = GLib.getenv('PD_OUT');
const DARK = GLib.getenv('PD_SCHEME') === 'prefer-dark';
// GNOME 48 and older take which directions to unmaximize
const MAXIMIZED = parseInt(PACKAGE_VERSION) < 49 ? [Meta.MaximizeFlags.BOTH] : [];
const lines = [];
let started = false;

function out(line) {
    lines.push(line);
    GLib.file_set_contents(`${OUT}/result.txt`, `${lines.join('\n')}\n`);
}

const wait = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

function launch(argv) {
    return new Promise(resolve => {
        const id = global.display.connect('window-created', (_display, win) => {
            global.display.disconnect(id);
            resolve(win);
        });
        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
    });
}

async function shot(name, take) {
    const file = Gio.File.new_for_path(`${OUT}/${name}.png`);
    const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
    await take(new Shell.Screenshot(), stream);
    stream.close(null);
    out(`SHOT ${name}`);
}

async function run(dir) {
    if (Main.layoutManager._startingUp)
        await new Promise(resolve => Main.layoutManager.connect('startup-complete', resolve));
    await wait(1500);
    Main.overview.hide();
    new Gio.Settings({schema_id: 'org.gnome.shell'}).set_strv('favorite-apps', [
        'org.mozilla.firefox.desktop', 'org.gnome.Nautilus.desktop', 'org.gnome.Calendar.desktop',
        'org.gnome.TextEditor.desktop', 'org.gnome.Software.desktop', 'org.gnome.Calculator.desktop',
    ]);
    await wait(1500);

    // The desktop: two windows clear of the dock, two notifications on Software,
    // which sends them for updates even with no window open
    const m = Main.layoutManager.primaryMonitor;
    const place = (win, x, y, width, height) => {
        win.unmaximize(...MAXIMIZED);
        win.move_resize_frame(true, x, y, width, height);
    };
    const calendar = await launch(['gnome-calendar']);
    await wait(3000);
    place(calendar, m.x + 200, m.y + 110, 1060, 740);
    const calc = await launch(['gnome-calculator']);
    await wait(2500);
    calc.move_frame(true, m.x + 1320, m.y + 190);
    Main.messageTray.bannerBlocked = true;
    for (const text of ['Updates are ready to install', 'Firefox was updated']) {
        Gio.Subprocess.new(['notify-send', '--wait', '-h', 'string:desktop-entry:org.gnome.Software',
            'Software', text], Gio.SubprocessFlags.NONE);
    }
    await wait(2000);
    await shot(DARK ? 'desktop-dark' : 'desktop', (s, stream) =>
        s.screenshot_area(m.x, m.y, m.width, m.height, stream));
    if (DARK)
        return;

    // A dock on each monitor
    const settings = Main.extensionManager.lookup(UUID).stateObj.getSettings();
    const second = Main.layoutManager.monitors.find(mon => mon !== m);
    const clocks = await launch(['gnome-clocks']);
    await wait(3000);
    place(clocks, second.x + 460, second.y + 150, 1000, 680);
    settings.set_boolean('all-monitors', true);
    await wait(2000);
    await shot('two-monitors', (s, stream) => s.screenshot(false, stream));
    settings.set_boolean('all-monitors', false);
    clocks.delete(global.get_current_time());

    // The settings window, on its own
    Gio.Subprocess.new(['gnome-extensions', 'prefs', UUID], Gio.SubprocessFlags.NONE);
    await wait(4000);
    const prefs = global.display.list_all_windows().find(w => w.get_wm_class()?.includes('Extensions'));
    prefs.activate(global.get_current_time());
    await wait(800);
    await shot('settings', (s, stream) => s.screenshot_window(true, false, stream));
}

export default class GalleryDriver extends Extension {
    enable() {
        // GNOME re-enables extensions enabled after one it disables: run once
        if (started)
            return;
        started = true;
        run(Main.extensionManager.lookup(UUID).path)
            .then(() => out('ALL PASSED'))
            .catch(e => out(`ERROR ${e}\n${e.stack}`))
            .finally(() => global.context.terminate());
    }

    disable() {}
}
