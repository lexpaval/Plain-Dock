// SPDX-License-Identifier: GPL-2.0-or-later
//
// Drives Plain Dock in the headless session test/run.sh starts: moves windows,
// pushes the pointer, opens the overview, writes result.txt and screenshots.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PACKAGE_VERSION} from 'resource:///org/gnome/shell/misc/config.js';

const SHELL = parseInt(PACKAGE_VERSION);

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');

const UUID = 'plain-dock@lexpaval.com';
const OUT = GLib.getenv('PD_OUT');
const lines = [];
let failures = 0;
let started = false;

function out(line) {
    lines.push(line);
    GLib.file_set_contents(`${OUT}/result.txt`, `${lines.join('\n')}\n`);
}

const wait = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

const ext = () => Main.extensionManager.lookup(UUID).stateObj;
const dock = () => ext()._docks[0];
// Where the dock is laid out: a constraint places it, not its x and y
const slotX = d => d._slot.get_allocation_box().x1;
const slotY = d => d._slot.get_allocation_box().y1;
const centred = d => slotX(d) === d.monitor.x + Math.floor((d.monitor.width - d._slot.width) / 2);

// Drag and drop picks with PickMode.ALL: no dock actor may be its target
function dockPicked(points) {
    const actors = ext()._docks.flatMap(d => [d._slot, d.dash]);
    return points.filter(([x, y]) => {
        const target = global.stage.get_actor_at_pos(Clutter.PickMode.ALL, x, y);
        return actors.some(a => a === target || a.contains(target));
    }).map(p => p.join(','));
}

function extents(actor) {
    const r = actor.get_transformed_extents();
    return [r.origin.x, r.origin.y, r.size.width, r.size.height].map(Math.round).join(',');
}

function check(label, ok, detail = '') {
    if (!ok)
        failures++;
    out(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
}

function expectDock(label, shown) {
    const d = dock();
    check(label, d._shown === shown && d.dash.visible === shown,
        `shown=${d._shown} revealed=${d.revealed} hover=${d.dash.hover} menu=${d.menuOpen}`);
}

async function shot(name) {
    const file = Gio.File.new_for_path(`${OUT}/${name}.png`);
    const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
    await new Shell.Screenshot().screenshot(false, stream);
    stream.close(null);
}

function launch(argv) {
    return new Promise(resolve => {
        const id = global.display.connect('window-created', (_display, win) => {
            global.display.disconnect(id);
            resolve(win);
        });
        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
    });
}

async function run(dir) {
    if (Main.layoutManager._startingUp)
        await new Promise(resolve => Main.layoutManager.connect('startup-complete', resolve));
    await wait(1500);
    // The startup animation leaves the overview open: the first close after
    // login is where the dock used to jump to the centre
    Main.overview.hide();
    await wait(50);
    const firstX = slotX(dock());
    await wait(1450);
    check('first overview close after login: the dock appears where it stays, centred',
        firstX === slotX(dock()) && centred(dock()), `x=${firstX}->${slotX(dock())}`);

    const m = Main.layoutManager.primaryMonitor;
    const overDock = width => [(m.width - width) / 2, m.height - 300];
    expectDock('empty desktop: dock shown', true);
    await shot('01-desktop');

    // A modal dialog, so it has no minimize: covered by the calculator below.
    const win = await launch(['zenity', '--text-info', '--title', 'Plain Dock test',
        '--filename', `${dir}/metadata.json`, '--width', '500', '--height', '400']);
    await wait(2000);
    win.move_resize_frame(true, 100, 100, 500, 400);
    await wait(1000);
    expectDock('window clear of the dock: shown', true);
    await shot('02-window-clear');

    win.move_frame(true, ...overDock(500));
    await wait(1000);
    expectDock('window over the dock: hidden', false);
    await shot('03-covered');
    const pickedHidden = dockPicked([[m.width / 2, m.height - 50], [m.width / 2, m.height / 2]]);
    check('hidden dock: nothing of it can be picked', pickedHidden.length === 0, pickedHidden.join(' '));

    // A hidden dash is shown only to be measured: never while a window moves
    let toggles = 0;
    const toggleId = dock().dash.connect('notify::visible', () => toggles++);
    for (let i = 0; i < 30; i++) {
        win.move_frame(true, overDock(500)[0] + (i % 2 ? 40 : -40), overDock(500)[1]);
        await wait(16);
    }
    await wait(500);
    dock().dash.disconnect(toggleId);
    expectDock('window moving over the hidden dock: still hidden', false);
    check('window moving over the hidden dock: the dock is not measured again', toggles === 0,
        `shown and hidden ${toggles} times`);

    // Its size is kept while hidden: a pinned app removed meanwhile must
    // still leave it centred at its new width when it comes back
    const favorites = global.settings.get_strv('favorite-apps');
    // Its kept size: while hidden, the slot is 0x0
    const [wideWidth] = dock()._size;
    const wideX = d => d.monitor.x + Math.floor((d.monitor.width - wideWidth) / 2);
    global.settings.set_strv('favorite-apps', favorites.slice(0, -1));
    await wait(1000);
    win.move_frame(true, 100, 100);
    await wait(1000);
    check('pinned app removed while hidden: back centred and narrower',
        dock()._shown && centred(dock()) && dock()._slot.width < wideWidth,
        `width=${wideWidth}->${dock()._slot.width} x=${slotX(dock())}`);
    global.settings.set_strv('favorite-apps', favorites);
    await wait(1000);
    check('pinned app back: centred and wider again',
        centred(dock()) && slotX(dock()) === wideX(dock()) && dock()._slot.width === wideWidth,
        `x=${slotX(dock())} width=${dock()._slot.width}`);

    // Icons coming and going: GNOME's animation, as in the overview
    const items = () => dock().dash._box.get_children().filter(item => item.child?.app);
    const settingsItem = () => items().find(item =>
        item.child.app.get_id() === favorites[favorites.length - 1]);
    // The scales each icon goes through: none between 0 and 1 when at once.
    // Sampling at a set time would miss a short animation on a slow frame.
    {
        const going = [], coming = [];
        const watch = (item, scales) => item.connect('notify::scale-x', () => scales.push(item.scale_x));
        const leaving = settingsItem();
        watch(leaving, going);
        global.settings.set_strv('favorite-apps', favorites.slice(0, -1));
        await wait(1000);
        const box = dock().dash._box;
        const addedId = box.connect('child-added', (_box, item) => watch(item, coming));
        global.settings.set_strv('favorite-apps', favorites);
        await wait(1000);
        box.disconnect(addedId);
        const midway = scales => scales.some(s => s > 0 && s < 1);
        const settled = !items().includes(leaving) && settingsItem()?.scale_x === 1;
        check('an icon shrinks away and grows in', midway(going) && midway(coming) && settled,
            `out=${going.length} in=${coming.join(',')}`);
    }

    win.move_frame(true, ...overDock(500));
    await wait(1000);

    win.move_frame(true, 20, m.height - 300);
    await wait(1000);
    expectDock('window low but beside the dock: shown', true);

    // Pointer: push against the bottom edge.
    // GNOME 46 has no stage context yet
    const seat = (global.stage.context?.get_backend() ?? Clutter.get_default_backend()).get_default_seat();
    const ptr = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const moveTo = async (x, y) => {
        for (let i = 0; i < 40; i++) {
            const [px, py] = global.get_pointer();
            if (Math.abs(px - x) < 2 && Math.abs(py - y) < 2)
                break;
            ptr.notify_relative_motion(GLib.get_monotonic_time(),
                Math.max(-200, Math.min(200, x - px)), Math.max(-200, Math.min(200, y - py)));
            await wait(16);
        }
    };
    const pushBottom = async () => {
        await moveTo(m.width / 2 + 300, m.height - 1);
        for (let i = 0; i < 30; i++) {
            ptr.notify_relative_motion(GLib.get_monotonic_time(), 0, 10);
            await wait(16);
        }
        await wait(500);
    };

    win.move_frame(true, ...overDock(500));
    await moveTo(m.width / 2 + 300, m.height / 2);
    await wait(1000);
    expectDock('covered again', false);
    await pushBottom();
    expectDock('after pushing the bottom edge: revealed', true);
    await shot('04-revealed');
    await moveTo(m.width / 2 + 300, m.height / 2);
    await wait(1500);
    expectDock('pointer left the revealed dock: hidden', false);

    await pushBottom();
    const icon = dock().dash._box.get_first_child().child;
    icon.popupMenu();
    await wait(300);
    await moveTo(m.width / 2 + 300, m.height / 2);
    await wait(1500);
    expectDock('app menu open, pointer away: kept', true);
    await shot('05-menu');
    icon._menu.close();
    await wait(1500);
    expectDock('app menu closed: hidden', false);

    win.move_frame(true, 100, 100);
    await wait(1000);
    expectDock('window moved away: shown', true);

    // GNOME 48 and older take which directions to maximize
    const both = SHELL < 49 ? [Meta.MaximizeFlags.BOTH] : [];
    win.maximize(...both);
    await wait(1200);
    expectDock('window maximized: hidden', false);
    win.unmaximize(...both);
    await wait(1200);
    win.move_frame(true, 100, 100);
    await wait(1000);
    expectDock('window unmaximized: shown', true);

    const calc = await launch(['gnome-calculator']);
    await wait(2500);
    calc.move_frame(true, ...overDock(400));
    await wait(1000);
    expectDock('normal window over the dock: hidden', false);
    calc.minimize();
    await wait(1000);
    expectDock('covering window minimized: shown', true);
    calc.unminimize();
    await wait(1000);
    expectDock('covering window restored: hidden', false);
    calc.delete(global.get_current_time());
    await wait(1000);
    expectDock('covering window closed: shown', true);

    win.move_frame(true, ...overDock(500));
    await wait(1000);
    const extra = await launch(['zenity', '--info', '--text', 'started while the dock is hidden']);
    await wait(2000);
    extra.move_frame(true, 100, 100);
    win.move_frame(true, 700, 300);
    await wait(50);
    const backX = slotX(dock());
    await wait(1000);
    check('app started while hidden: the dock comes back where it stays, centred',
        dock()._shown && backX === slotX(dock()) && centred(dock()),
        `x=${backX}->${slotX(dock())} width=${dock()._slot.width}`);
    extra.delete(global.get_current_time());
    await wait(1000);

    win.move_frame(true, ...overDock(500));
    await wait(1000);
    const wm = global.workspace_manager;
    wm.append_new_workspace(false, global.get_current_time());
    wm.get_workspace_by_index(1).activate(global.get_current_time());
    await wait(1200);
    expectDock('switched to an empty workspace: shown', true);
    wm.get_workspace_by_index(0).activate(global.get_current_time());
    await wait(1200);
    expectDock('back to the covered workspace: hidden', false);
    Main.overview.show();
    await wait(100);
    expectDock('overview opening over a covered dock: it stays hidden', false);
    await wait(1400);
    Main.overview.hide();
    await wait(100);
    expectDock('overview closing over a covered dock: it stays hidden', false);
    await wait(1400);
    win.move_frame(true, 100, 100);
    await wait(1000);

    const dockDash = extents(dock().dash._background);
    Main.overview.show();
    await wait(100);
    expectDock('overview opening: the shown dock stays on top', true);
    await shot('06a-overview-opening');
    await wait(1400);
    expectDock('overview open: dock hidden', false);
    check('overview with all monitors off: no dock on the second monitor, its layout untouched',
        ext()._docks.length === 1 && Main.layoutManager.monitors.length === 2 &&
        ext()._injections === null);
    const overviewPoints = [[m.width / 2, m.height / 2], [m.width / 2, m.height - 50], [200, 200], [m.width - 200, m.height / 2]];
    const pickedInOverview = dockPicked(overviewPoints);
    check('overview: drag and drop never finds the dock', pickedInOverview.length === 0, pickedInOverview.join(' '));

    // The case that broke: a window dragged onto another workspace's thumbnail
    const find = (actor, pred) => pred(actor)
        ? actor : actor.get_children().reduce((found, child) => found ?? find(child, pred), null);
    const center = actor => {
        const r = actor.get_transformed_extents();
        return [Math.round(r.origin.x + r.size.width / 2), Math.round(r.origin.y + r.size.height / 2)];
    };
    const preview = find(Main.layoutManager.overviewGroup, a =>
        a.constructor.name === 'WindowPreview' && a.metaWindow === win);
    const thumb = find(Main.layoutManager.overviewGroup, a =>
        a.constructor.name === 'WorkspaceThumbnail' && a.metaWorkspace?.index() === 1);
    // GNOME 48 and older drop a virtual pointer's drag (dnd.js: event is
    // null), with or without Plain Dock: the picks above cover those
    if (SHELL >= 49) {
        await moveTo(...center(preview));
        ptr.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(100);
        await moveTo(...center(thumb));
        await wait(300);
        ptr.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(1000);
        check('overview: a window dragged onto another workspace moves there',
            win.get_workspace().index() === 1,
            `preview=${!!preview} thumbnail=${!!thumb} workspace=${win.get_workspace().index()}`);
        win.change_workspace_by_index(0, false);
        await wait(500);
    }
    const overviewDash = extents(Main.overview.dash._background);
    check('overview dash where the dock was', dockDash === overviewDash,
        `dock ${dockDash}, overview ${overviewDash}`);
    await shot('06-overview');
    Main.overview.hide();
    await wait(100);
    expectDock('overview closing: the dock is back on top', true);
    await shot('06b-overview-closing');
    await wait(1400);
    expectDock('overview closed: shown', true);

    dock().dash.showAppsButton.checked = true;
    await wait(1500);
    check('dock Show Apps opens the app grid',
        Main.overview.visible && Main.overview.dash.showAppsButton.checked &&
        !dock().dash.showAppsButton.checked);
    await shot('07-app-grid');
    Main.overview.hide();
    await wait(1500);

    win.make_fullscreen();
    await wait(1200);
    check('fullscreen window: dock hidden', !dock()._slot.visible || !dock().dash.visible);
    win.unmake_fullscreen();
    await wait(1200);
    win.move_frame(true, 100, 100);
    await wait(1000);
    expectDock('fullscreen left: shown', true);

    // Notification badges.
    const settings = ext().getSettings();
    const calc2 = await launch(['gnome-calculator']);
    await wait(2500);
    calc2.move_frame(true, 700, 100);
    // GNOME drops an app's notifications when their sender exits, so the
    // sender waits until its notification is closed, as a running app would.
    const notify = text => Gio.Subprocess.new(['notify-send', '--wait', '-h',
        'string:desktop-entry:org.gnome.Calculator', 'Plain Dock test', text],
    Gio.SubprocessFlags.NONE);
    notify('first');
    notify('second');
    await wait(1500);
    const badgeOf = (d, id) => {
        const icon = d.dash.icons().find(i => i.app.get_id() === id);
        const badge = icon && d.dash._badges.get(icon);
        return badge?.visible ? badge.text ?? 'dot' : null;
    };
    const CALC = 'org.gnome.Calculator.desktop';
    check('two notifications: badge shows 2', badgeOf(dock(), CALC) === '2',
        `badge=${badgeOf(dock(), CALC)}`);
    await shot('08-badge-number');
    // A circle for one digit, a pill for more
    const badge = dock().dash._badges.get(dock().dash.icons()
        .find(i => i.app.get_id() === CALC));
    const sizes = [];
    for (const text of ['2', '12', '99+']) {
        badge.text = text;
        await wait(200);
        sizes.push([badge.width, badge.height]);
    }
    const [[w1, h1], [w2, h2], [w3, h3]] = sizes;
    check('one digit: a circle', w1 === h1, `${w1}x${h1}`);
    check('two digits and 99+: pills, same height', w2 > h2 && w3 > w2 &&
        h2 === h1 && h3 === h1, `${w2}x${h2} ${w3}x${h3}`);
    badge.text = '12';
    await wait(300);
    await shot('08b-badge-two-digits');
    badge.text = '2';
    settings.set_string('badge-style', 'dot');
    await wait(1000);
    check('dot style: badge is a dot', badgeOf(dock(), CALC) === 'dot',
        `badge=${badgeOf(dock(), CALC)}`);
    await shot('09-badge-dot');
    for (const source of Main.messageTray.getSources())
        [...source.notifications].forEach(n => n.destroy());
    await wait(1000);
    check('notifications cleared: no badge', badgeOf(dock(), CALC) === null);
    settings.set_string('badge-style', 'number');
    settings.set_boolean('notification-badges', false);
    notify('third');
    await wait(1000);
    check('badges off: no badge', badgeOf(dock(), CALC) === null);
    settings.set_boolean('notification-badges', true);
    await wait(1000);

    // All monitors.
    const second = Main.layoutManager.monitors.find(mon => mon.index !== m.index);
    settings.set_boolean('all-monitors', true);
    await wait(1500);
    const docks = () => ext()._docks;
    const shownList = () => docks().map(d => d._shown).join(',');
    check('all monitors: one dock each, the second monitor\'s overview leaves it room',
        docks().length === 2 && shownList() === 'true,true' && ext()._injections !== null,
        `docks=${docks().length} shown=${shownList()}`);
    check('second dock sits centred on the second monitor',
        docks()[1].monitor.index === second.index && centred(docks()[1]),
        extents(docks()[1].dash._background));
    win.move_frame(true, second.x + (second.width - 500) / 2, second.height - 300);
    await wait(1200);
    check('window over the second dock hides only that one', shownList() === 'true,false',
        `shown=${shownList()}`);
    await shot('10-two-monitors');
    // The second dock does what the overview's dash does on the primary
    const {overviewGroup, uiGroup} = Main.layoutManager;
    const inOverviewGroup = d => d._slot.get_parent() === overviewGroup &&
        d.dash.mapped && d.dash.translation_y === 0;
    Main.overview.show();
    await wait(100);
    check('overview opening: primary dock stays on top, the covered second is in place under the previews',
        shownList() === 'true,true' && inOverviewGroup(docks()[1]),
        `shown=${shownList()} parent=${docks()[1]._slot.get_parent()?.name} y=${docks()[1].dash.translation_y}`);
    await shot('10a-overview-two-monitors-opening');
    await wait(1400);
    check('overview open: primary hands over to the overview dash, the covered second stays under the previews',
        shownList() === 'false,true' && inOverviewGroup(docks()[1]),
        `shown=${shownList()} parent=${docks()[1]._slot.get_parent()?.name}`);
    const secondDisplay = find(overviewGroup, a =>
        a.constructor.name === 'SecondaryMonitorDisplay' && a._monitorIndex === second.index);
    const previewBottom = secondDisplay
        ? secondDisplay._workspacesView.get_transformed_extents().get_bottom_left().y : NaN;
    check('overview open: the second monitor\'s previews end above its dock',
        previewBottom <= slotY(docks()[1]),
        `previews end ${previewBottom}, dock at ${slotY(docks()[1])}`);
    await shot('10b-overview-two-monitors');
    // Through GNOME 50 the gaps between icons are non-reactive.
    const secondDock = center(docks()[1].dash.icons()[0]);
    const pickedOverview = dockPicked([...overviewPoints, [second.x + second.width / 2, second.height / 2]]);
    check('overview, two docks: drag and drop finds no dock away from the second one',
        pickedOverview.length === 0, pickedOverview.join(' '));
    const secondTarget = () => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...secondDock);
    check('overview: the covered second dock takes clicks', docks()[1]._slot.contains(secondTarget()));
    const dragIcon = docks()[1].dash.icons()[1];
    Main.overview.beginItemDrag(dragIcon);
    await wait(100);
    check('overview: the second dock takes app drops where it is',
        dockPicked([secondDock]).length === 1);
    Main.overview.endItemDrag(dragIcon);
    Main.overview.beginWindowDrag(win);
    await wait(100);
    check('overview: the second dock takes window drops where it is',
        dockPicked([secondDock]).length === 1);
    Main.overview.cancelledWindowDrag(win);
    Main.overview.endWindowDrag(win);
    await wait(100);
    check('overview: the second dock goes back under the previews after a drag',
        dockPicked([secondDock]).length === 0 && docks()[1]._slot.contains(secondTarget()));
    Main.overview.hide();
    await wait(100);
    check('overview closing: primary back at once, the covered second stays under the previews',
        shownList() === 'true,true' && inOverviewGroup(docks()[1]),
        `shown=${shownList()} parent=${docks()[1]._slot.get_parent()?.name}`);
    await wait(1400);
    check('overview closed: the covered second is hidden and back on top',
        shownList() === 'true,false' && docks()[1]._slot.get_parent() === uiGroup,
        `shown=${shownList()} parent=${docks()[1]._slot.get_parent()?.name}`);

    // Hold a swipe partway back to a fullscreen window, before 'hiding'.
    // Drive Shell's gesture handlers so the preview stops over the dock.
    win.make_fullscreen();
    await wait(1200);
    const tracker = {confirmSwipe() {}};
    const swipeTo = async progress => {
        Main.overview._gestureBegin(tracker);
        Main.overview._gestureUpdate(tracker, progress);
        await wait(200);
    };
    const finishSwipe = async target => {
        Main.overview._gestureEnd(tracker, 250, target);
        await wait(800);
    };
    await swipeTo(0.5);
    check('swipe into overview: the fullscreen preview uncovers the second dock',
        win.is_fullscreen() && win.get_monitor() === second.index && inOverviewGroup(docks()[1]));
    await finishSwipe(1);
    await moveTo(...secondDock);
    await swipeTo(0.2);
    const fullscreenPreview = find(overviewGroup, a =>
        a.constructor.name === 'WindowPreview' && a.metaWindow === win);
    check('swipe out before release: the fullscreen preview covers the second dock',
        Main.overview.visibleTarget && inOverviewGroup(docks()[1]) &&
        fullscreenPreview?.contains(secondTarget()));
    // The primary has no window: the desktop growing back covers the dash
    check('swipe out before release: the uncovered primary dock is back',
        docks()[0]._shown && docks()[0].dash.mapped, `shown=${shownList()}`);
    await shot('10c-fullscreen-swipe');
    await finishSwipe(1);
    check('swipe cancelled: the second dock takes clicks again',
        docks()[1]._slot.contains(secondTarget()));
    check('swipe cancelled: the primary dock hands over to the overview dash again',
        shownList() === 'false,true', `shown=${shownList()}`);
    await swipeTo(0.2);
    await finishSwipe(0);
    check('swipe completed: the second dock is hidden behind the fullscreen window',
        !Main.overview.visible && !docks()[1].dash.mapped && docks()[1]._slot.get_parent() === uiGroup);
    await moveTo(m.width / 2, m.height / 2);
    win.unmake_fullscreen();
    await wait(1200);
    win.move_frame(true, 100, 100);
    await wait(1000);

    // Only this monitor's apps.
    settings.set_boolean('isolate-monitors', true);
    win.move_frame(true, second.x + 100, 100);
    await wait(1500);
    const apps = d => d.dash.icons().map(i => i.app.get_id());
    const zenity = Shell.WindowTracker.get_default().get_window_app(win).get_id();
    const where = () => `primary=[${apps(docks()[0]).filter(a => [CALC, zenity].includes(a))}] second=[${apps(docks()[1]).filter(a => [CALC, zenity].includes(a))}]`;
    const dotOf = (d, id) => d.dash.icons().find(i => i.app.get_id() === id)?._dot.visible;
    check('isolated: the window\'s app is only on its monitor\'s dock',
        !apps(docks()[0]).includes(zenity) && apps(docks()[1]).includes(zenity), where());
    check('isolated: pinned Calculator shows running only where its window is',
        dotOf(docks()[0], CALC) === true && dotOf(docks()[1], CALC) === false,
        `primary dot=${dotOf(docks()[0], CALC)} second dot=${dotOf(docks()[1], CALC)}`);
    await shot('11-isolated');
    win.move_frame(true, 100, 100);
    await wait(1500);
    check('window moved to the primary: its app follows',
        apps(docks()[0]).includes(zenity) && !apps(docks()[1]).includes(zenity), where());

    // Minimize on click and cycle on scroll, here with each monitor's own apps
    const calcIcon = () => docks()[0].dash.icons().find(i => i.app.get_id() === CALC);
    const focus = () => global.display.focus_window;
    const title = w => w?.get_title() ?? 'none';
    const scrollOverCalc = async direction => {
        const r = calcIcon().get_transformed_extents();
        await moveTo(r.origin.x + r.size.width / 2, r.origin.y + r.size.height / 2);
        await wait(300);
        ptr.notify_discrete_scroll(GLib.get_monotonic_time(), direction, Clutter.ScrollSource.WHEEL);
        await wait(800);
    };
    Main.activateWindow(calc2);
    await wait(500);
    calcIcon().activate(Clutter.BUTTON_PRIMARY);
    await wait(800);
    check('minimize on click off: a click on the focused app keeps its window',
        !calc2.minimized && focus() === calc2, `minimized=${calc2.minimized} focus=${title(focus())}`);
    settings.set_boolean('minimize-on-click', true);
    await wait(1500);
    calcIcon().activate(Clutter.BUTTON_PRIMARY);
    await wait(800);
    check('minimize on click: a click on the focused app minimizes it', calc2.minimized);
    calcIcon().activate(Clutter.BUTTON_PRIMARY);
    await wait(800);
    check('minimize on click: a click on the minimized app brings it back',
        !calc2.minimized && focus() === calc2, `minimized=${calc2.minimized} focus=${title(focus())}`);
    settings.set_boolean('minimize-on-click', false);
    await wait(1500);

    const calcApp = calcIcon().app;
    if (calcApp.can_open_new_window()) {
        const created = new Promise(resolve => {
            const id = global.display.connect('window-created', (_display, w) => {
                global.display.disconnect(id);
                resolve(w);
            });
        });
        calcApp.open_new_window(-1);
        const calc3 = await created;
        await wait(2500);
        calc3.move_frame(true, 1200, 100);
        Main.activateWindow(calc2);
        await wait(800);
        await scrollOverCalc(Clutter.ScrollDirection.DOWN);
        check('cycle on scroll off: a scroll over the app changes nothing', focus() === calc2,
            `focus=${title(focus())}`);
        settings.set_boolean('cycle-on-scroll', true);
        await wait(1500);
        await scrollOverCalc(Clutter.ScrollDirection.DOWN);
        check('cycle on scroll: a scroll over the app goes to its next window', focus() === calc3,
            `focus=${title(focus())}`);
        await scrollOverCalc(Clutter.ScrollDirection.UP);
        check('cycle on scroll: a scroll back goes to the previous one', focus() === calc2,
            `focus=${title(focus())}`);
        settings.set_boolean('cycle-on-scroll', false);
        await moveTo(m.width / 2, m.height / 2);
        calc3.delete(global.get_current_time());
        await wait(1500);
    } else {
        check('cycle on scroll: Calculator opens a second window', false);
    }

    // Only the current workspace's apps, here with each monitor's own apps
    const nextWindow = () => new Promise(resolve => {
        const id = global.display.connect('window-created', (_display, w) => {
            global.display.disconnect(id);
            resolve(w);
        });
    });
    const toWorkspace = async index => {
        wm.get_workspace_by_index(index).activate(global.get_current_time());
        await wait(1200);
    };
    Main.activateWindow(win);
    win.change_workspace_by_index(1, false);
    await wait(1000);
    check('workspaces not isolated: an app on another workspace stays listed',
        apps(docks()[0]).includes(zenity), where());
    settings.set_boolean('isolate-workspaces', true);
    await wait(1500);
    check('workspaces isolated: an app on another workspace leaves the dock',
        !apps(docks()[0]).includes(zenity) && dotOf(docks()[0], CALC) === true,
        `${where()} calc dot=${dotOf(docks()[0], CALC)}`);
    await toWorkspace(1);
    check('on its workspace: the app is back, pinned Calculator shows not running there',
        apps(docks()[0]).includes(zenity) && dotOf(docks()[0], CALC) === false,
        `${where()} calc dot=${dotOf(docks()[0], CALC)}`);
    const created = nextWindow();
    calcIcon().activate(Clutter.BUTTON_PRIMARY);
    const calc4 = await Promise.race([created, wait(4000).then(() => null)]);
    await wait(1500);
    check('a click on an app with no window here opens one here',
        calc4?.get_workspace()?.index() === 1 && wm.get_active_workspace_index() === 1 &&
        dotOf(docks()[0], CALC) === true,
        `window=${!!calc4} on=${calc4?.get_workspace()?.index()} active=${wm.get_active_workspace_index()}`);
    calc4?.delete(global.get_current_time());
    await wait(1000);
    win.change_workspace_by_index(0, false);
    await toWorkspace(0);
    check('window moved back: its app follows', apps(docks()[0]).includes(zenity), where());
    // The other monitor's dock stays in the overview: its apps follow the
    // workspace there too. All monitors' apps, so it lists the window.
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    mutter.set_boolean('workspaces-only-on-primary', false);
    settings.set_boolean('isolate-monitors', false);
    win.move_frame(true, second.x + (second.width - 500) / 2, second.height - 300);
    await wait(1500);
    Main.overview.show();
    await wait(1500);
    check('overview: the other monitor\'s dock lists the workspace\'s apps',
        apps(docks()[1]).includes(zenity), where());
    await toWorkspace(1);
    check('overview: switching workspace there relists it',
        !apps(docks()[1]).includes(zenity), where());
    check('overview: the empty workspace keeps the second dock on top',
        docks()[1]._slot.get_parent() === uiGroup);
    const source = docks()[1].dash.icons()[0];
    Main.overview.beginItemDrag(source);
    await toWorkspace(0);
    check('overview: and back', apps(docks()[1]).includes(zenity), where());
    check('overview: the newly covered second dock still takes drops during a drag',
        inOverviewGroup(docks()[1]) && dockPicked([center(source)]).length === 1);
    Main.overview.endItemDrag(source);
    Main.overview.hide();
    await wait(1500);
    win.move_frame(true, 100, 100);
    mutter.reset('workspaces-only-on-primary');
    settings.set_boolean('isolate-workspaces', false);
    await wait(1500);
    calc2.delete(global.get_current_time());
    await wait(1000);

    // Settings window.
    // From outside: the shell must not block on its own D-Bus service.
    Gio.Subprocess.new(['gnome-extensions', 'prefs', UUID], Gio.SubprocessFlags.NONE);
    await wait(4000);
    const prefs = global.display.list_all_windows().find(w => w.get_wm_class()?.includes('Extensions'));
    check('settings window opens', !!prefs, prefs?.get_wm_class());
    if (prefs) {
        prefs.move_frame(true, 300, 150);
        await wait(800);
        await shot('12-settings');
        prefs.delete(global.get_current_time());
        await wait(800);
    }

    const ui = Main.layoutManager.uiGroup;
    const before = ui.get_n_children();
    Main.extensionManager.disableExtension(UUID);
    await wait(1000);
    const disabled = ui.get_n_children();
    Main.extensionManager.enableExtension(UUID);
    await wait(1500);
    check('disable removes its actors, enable restores them',
        disabled < before && ui.get_n_children() === before,
        `${before} -> ${disabled} -> ${ui.get_n_children()}`);
    expectDock('re-enabled: shown', true);

    out(failures ? `${failures} FAILED` : 'ALL PASSED');
    win.delete(global.get_current_time());
    await wait(500);
}

export default class TestDriver extends Extension {
    enable() {
        // GNOME re-enables extensions enabled after one it disables: run once.
        if (started)
            return;
        started = true;
        run(Main.extensionManager.lookup(UUID).path)
            .catch(e => out(`ERROR ${e}\n${e.stack}`))
            .finally(() => global.context.terminate());
    }

    disable() {}
}
