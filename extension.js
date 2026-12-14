// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Dash} from 'resource:///org/gnome/shell/ui/dash.js';
import {MonitorConstraint, PressureBarrier} from 'resource:///org/gnome/shell/ui/layout.js';
import {ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/overview.js';

// The overview's own ratio (overviewControls.js): the same icon size lets its
// dash take over from the dock in place
const DASH_MAX_HEIGHT_RATIO = 0.16;

// The hot corner's values
const PRESSURE_THRESHOLD = 100;
const PRESSURE_TIMEOUT = 1000;

// Grace after the pointer leaves a revealed dock, so a slip of a few pixels
// does not slide it away
const HIDE_DELAY = 500;

// Tooltips, notifications and drag icons are left out: too short-lived to
// slide the dock away for
const COVERING_TYPES = new Set([
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
    Meta.WindowType.TOOLBAR,
    Meta.WindowType.MENU,
    Meta.WindowType.DROPDOWN_MENU,
    Meta.WindowType.POPUP_MENU,
    Meta.WindowType.COMBO,
]);

// A subclass, since only a Dash can override what its app menus do
const DockDash = GObject.registerClass(
class DockDash extends Dash {
    _init(dock) {
        this._dock = dock;
        super._init();
    }

    _itemMenuStateChanged(item, opened) {
        super._itemMenuStateChanged(item, opened);
        // The pointer is on the menu, off the dock: hold the dock until it closes
        this._dock.menuOpen = opened;
        if (!opened)
            this._dock.scheduleHide(HIDE_DELAY);
    }
});

class Dock {
    constructor(ext, monitor) {
        this.ext = ext;
        this.monitor = monitor;
        this.revealed = false;
        this.menuOpen = false;
        this._shown = null;
        this._hideId = 0;
        this._barrier = null;
        this._destroyed = false;

        this.dash = new DockDash(this);
        this.dash.track_hover = true;

        // The slot clips the dash, so it slides in and out at the screen edge
        this._slot = new St.Bin({
            child: this.dash,
            clip_to_allocation: true,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
        });
        this._holder = new St.Widget({layout_manager: new Clutter.BinLayout()});
        this._holder.add_constraint(new MonitorConstraint({index: monitor.index}));
        this._holder.add_child(this._slot);
        Main.layoutManager.addChrome(this._holder, {trackFullscreen: true});

        // At shell shutdown the stage goes before the extension is disabled
        this._holder.connect('destroy', () => (this._destroyed = true));

        this.dash.showAppsButton.connectObject('notify::checked', button => {
            if (!button.checked)
                return;
            button.checked = false;
            Main.overview.showApps();
        }, this);

        this.dash.connectObject(
            'notify::hover', () => {
                if (this.dash.hover)
                    this._cancelHide();
                else
                    this.scheduleHide(HIDE_DELAY);
            },
            'notify::width', () => ext.queueSync(),
            'notify::height', () => ext.queueSync(),
            this);

        this._pressure = new PressureBarrier(
            PRESSURE_THRESHOLD, PRESSURE_TIMEOUT, Shell.ActionMode.NORMAL);
        this._pressure.connect('trigger', () => {
            if (this._shown || Main.overview.visible)
                return;
            this.revealed = true;
            this.sync(true);
            this.scheduleHide(PRESSURE_TIMEOUT);
        });

        // A barrier on an edge another monitor continues below would stop the
        // pointer crossing over
        const {x, y, width, height} = monitor;
        const bottom = y + height;
        const below = Main.layoutManager.monitors.some(m =>
            m.y === bottom && m.x < x + width && m.x + m.width > x);
        if (!below) {
            this._barrier = new Meta.Barrier({
                backend: global.backend,
                x1: x, y1: bottom,
                x2: x + width, y2: bottom,
                directions: Meta.BarrierDirection.NEGATIVE_Y,
            });
            this._pressure.addBarrier(this._barrier);
        }

        this.updateSize();
    }

    destroy() {
        this._cancelHide();
        if (this._barrier) {
            this._pressure.removeBarrier(this._barrier);
            this._barrier.destroy();
        }
        this._pressure.destroy();
        this._holder.destroy();
    }

    updateSize() {
        if (this._destroyed)
            return;
        const {monitor} = this;
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const height = monitor.height - (workArea.y - monitor.y);
        this.dash.setMaxSize(monitor.width, Math.round(height * DASH_MAX_HEIGHT_RATIO));
    }

    scheduleHide(delay) {
        this._cancelHide();
        this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._hideId = 0;
            if (!this.dash.hover && !this.menuOpen) {
                this.revealed = false;
                this.sync(true);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelHide() {
        if (this._hideId) {
            GLib.source_remove(this._hideId);
            this._hideId = 0;
        }
    }

    sync(animate, windows = this.ext.coveringWindows()) {
        if (this._destroyed)
            return;

        // The dock's place when shown, also while it is hidden
        const {monitor} = this;
        const [, width] = this._slot.get_preferred_width(-1);
        const [, height] = this._slot.get_preferred_height(width);
        const left = monitor.x + Math.floor((monitor.width - width) / 2);
        const bottom = monitor.y + monitor.height;
        const covered = windows.some(win => {
            const r = win.get_frame_rect();
            return r.x < left + width && r.x + r.width > left &&
                r.y < bottom && r.y + r.height > bottom - height;
        });

        const show = !Main.overview.visible &&
            (this.revealed || this.dash.hover || this.menuOpen || !covered);
        if (show === this._shown)
            return;
        this._shown = show;

        const {dash} = this;
        const translationY = show ? 0 : dash.get_preferred_height(-1)[1];
        dash.remove_transition('translation-y');

        if (!animate) {
            dash.translation_y = translationY;
            this._slot.visible = show;
            return;
        }

        this._slot.show();
        dash.ease({
            translation_y: translationY,
            duration: ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!show)
                    this._slot.hide();
            },
        });
    }
}

export default class PlainDock extends Extension {
    enable() {
        this._docks = [];
        this._windows = new Set();
        this._laterId = 0;

        Main.layoutManager.connectObject('monitors-changed', () => this._build(), this);

        // The overview's dash sits where the primary dock is and takes over
        Main.overview.connectObject(
            'showing', () => {
                for (const dock of this._docks) {
                    dock.revealed = false;
                    dock.sync(false);
                }
            },
            'hidden', () => this._docks.forEach(dock => dock.sync(false)),
            this);

        global.display.connectObject(
            'workareas-changed', () => this._docks.forEach(dock => dock.updateSize()),
            'window-created', (_display, win) => {
                this._trackWindow(win);
                this.queueSync();
            },
            this);
        global.workspace_manager.connectObject('active-workspace-changed',
            () => this.queueSync(), this);

        for (const actor of global.get_window_actors())
            this._trackWindow(actor.meta_window);

        this._build();
    }

    disable() {
        this._teardown();
        if (this._laterId) {
            global.compositor.get_laters().remove(this._laterId);
            this._laterId = 0;
        }

        for (const win of this._windows)
            win.disconnectObject(this);
        this._windows = null;

        global.workspace_manager.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
    }

    _build() {
        this._teardown();

        const monitor = Main.layoutManager.primaryMonitor;
        this._docks = monitor ? [new Dock(this, monitor)] : [];

        const windows = this.coveringWindows();
        for (const dock of this._docks)
            dock.sync(false, windows);
    }

    _teardown() {
        for (const dock of this._docks)
            dock.destroy();
        this._docks = [];
    }

    _trackWindow(win) {
        if (this._windows.has(win))
            return;
        this._windows.add(win);

        const queueSync = () => this.queueSync();
        win.connectObject(
            'position-changed', queueSync,
            'size-changed', queueSync,
            'shown', queueSync,
            'workspace-changed', queueSync,
            'notify::minimized', queueSync,
            'unmanaged', () => {
                win.disconnectObject(this);
                this._windows.delete(win);
                this.queueSync();
            },
            this);
    }

    coveringWindows() {
        return global.workspace_manager.get_active_workspace().list_windows()
            .filter(win => COVERING_TYPES.has(win.get_window_type()) &&
                win.showing_on_its_workspace());
    }

    // Windows move in bursts: one check per frame covers a whole drag
    queueSync() {
        if (this._laterId)
            return;
        this._laterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._laterId = 0;
                const windows = this.coveringWindows();
                for (const dock of this._docks)
                    dock.sync(true, windows);
                return GLib.SOURCE_REMOVE;
            });
    }
}
