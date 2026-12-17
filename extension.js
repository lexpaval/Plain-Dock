// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Dash} from 'resource:///org/gnome/shell/ui/dash.js';
import {PressureBarrier} from 'resource:///org/gnome/shell/ui/layout.js';
// Whole modules, not names, for what only a setting or a detail needs: a
// name GNOME drops would fail the import and take the whole dock down
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Overview from 'resource:///org/gnome/shell/ui/overview.js';
import * as OverviewControls from 'resource:///org/gnome/shell/ui/overviewControls.js';
import * as WorkspacesView from 'resource:///org/gnome/shell/ui/workspacesView.js';

// The overview's own duration, for the dock's slide
const ANIMATION_TIME = Overview.ANIMATION_TIME ?? 250;

// The overview's own ratio (overviewControls.js): the same icon size lets its
// dash take over from the dock in place
const DASH_MAX_HEIGHT_RATIO = 0.16;

// The hot corner's values
const PRESSURE_THRESHOLD = 100;
const PRESSURE_TIMEOUT = 1000;

// Grace after the pointer leaves a revealed dock, so a slip of a few pixels
// does not slide it away
const HIDE_DELAY = 500;

// One window per scroll step: a touchpad sends a stream of small ones
const SCROLL_INTERVAL = 250;

// Icons that come and go at once, beyond which none animates: a workspace
// switch that relists the dock does not set every icon moving
const ANIMATED_CHANGES = 2;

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

// Keeps an actor at the bottom centre of a monitor at whatever size it gets,
// in the same layout pass, as GNOME's MonitorConstraint keeps one on a monitor
const BottomCentre = GObject.registerClass(
class BottomCentre extends Clutter.Constraint {
    _init(monitor) {
        super._init();
        this._monitor = monitor;
    }

    vfunc_update_allocation(_actor, box) {
        const {x, y, width, height} = this._monitor;
        const [w, h] = box.get_size();
        box.set_origin(x + Math.floor((width - w) / 2), y + height - h);
    }
});

// A subclass, since only a Dash can override which running apps it lists,
// how it builds app icons and what its app menus do. Dash internals are
// touched only for the settings that need them, and checked before use:
// should GNOME change them, a setting stops working, not the dock.
const DockDash = GObject.registerClass(
class DockDash extends Dash {
    _init(dock) {
        this._dock = dock;
        this._badges = new WeakMap();
        this._removed = null;
        this._filled = false;
        super._init();

        if (dock.ext.isolate && this._appSystem) {
            const appSystem = this._appSystem;
            this._appSystem = {
                get_running: () => appSystem.get_running().filter(app =>
                    dock.windowsOf(app).length > 0),
            };
        }
    }

    _createAppItem(app) {
        const item = super._createAppItem(app);
        const icon = item.child;
        const dock = this._dock;
        if (!icon?.app)
            return item;

        if (dock.ext.isolate && icon._dot) {
            // Running dot goes by this monitor's windows only
            icon._updateRunningStyle = () => {
                icon._dot.visible = dock.windowsOf(app).length > 0;
            };
            icon._updateRunningStyle();
        }

        // Middle and Ctrl clicks stay GNOME's: they open a new window
        if (dock.ext.isolate || dock.ext.minimizeOnClick) {
            const activate = icon.activate.bind(icon);
            icon.activate = button => {
                const event = Clutter.get_current_event();
                const ctrl = event && (event.get_state() & Clutter.ModifierType.CONTROL_MASK);
                if (button === Clutter.BUTTON_MIDDLE || ctrl || !dock.click(app))
                    activate(button);
            };
        }

        // On the icon itself: older GNOME passes no scroll on to the dash
        if (dock.ext.cycleOnScroll)
            icon.connectObject('scroll-event', (_icon, event) => dock.scroll(app, event), this);

        if (dock.ext.badgeStyle)
            this.updateBadge(icon);

        // GNOME destroys an icon that leaves outside the overview: held back
        // for _redisplay(), which decides how it goes. Marked as leaving, so
        // GNOME's icon size and separator leave it out meanwhile.
        if (typeof item.animateOutAndDestroy === 'function') {
            const destroy = item.destroy.bind(item);
            item.destroy = () => {
                if (!this._removed || item.animatingOut) {
                    destroy();
                    return;
                }
                item.animatingOut = true;
                this._removed.push(item);
            };
        }
        return item;
    }

    // GNOME's animation for icons coming and going, which it runs only in the
    // overview: on the desktop too, while the dock is in view and not
    // sliding, as GNOME's waits for the overview to stop moving. Its duration
    // follows GNOME's: none with Reduce Animation on.
    _redisplay() {
        const box = this._box;
        if (!box || Main.overview.visible) {
            super._redisplay();
            return;
        }
        // GNOME would take an icon still shrinking away for one listed
        for (const item of box.get_children()) {
            if (item.animatingOut)
                item.destroy();
        }
        // Not on the first fill, where every icon would grow in at once
        const animate = this._filled && this.mapped && !this.get_transition('translation-y');
        this._filled = true;
        if (!animate) {
            super._redisplay();
            return;
        }

        const before = new Set(box.get_children());
        this._removed = [];
        let removed;
        try {
            super._redisplay();
        } finally {
            removed = this._removed;
            this._removed = null;
        }
        const added = box.get_children().filter(item => !before.has(item) && item.child?.app);
        const few = added.length + removed.length <= ANIMATED_CHANGES;
        for (const item of removed) {
            if (few)
                item.animateOutAndDestroy();
            else
                item.destroy();
        }
        // GNOME showed them at once
        if (few) {
            for (const item of added) {
                item.set({scale_x: 0, scale_y: 0, opacity: 0});
                item.show(true);
            }
        }
    }

    _itemMenuStateChanged(item, opened) {
        super._itemMenuStateChanged(item, opened);
        // The pointer is on the menu, off the dock: hold the dock until it closes
        this._dock.menuOpen = opened;
        if (!opened)
            this._dock.scheduleHide(HIDE_DELAY);
    }

    icons() {
        return (this._box?.get_children() ?? []).map(item => item.child).filter(icon => icon?.app);
    }

    updateBadge(icon) {
        const count = this._dock.ext.notificationCount(icon.app);
        let badge = this._badges.get(icon);
        if (!count || !icon._iconContainer) {
            badge?.hide();
            return;
        }

        if (!badge) {
            const params = {
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.START,
            };
            badge = this._dock.ext.badgeStyle === 'dot'
                ? new St.Widget({style_class: 'plain-dock-badge-dot', ...params})
                : new St.Label({style_class: 'plain-dock-badge', ...params});
            // Digits centred in the badge's 18 px height
            if (badge instanceof St.Label)
                badge.clutter_text.y_align = Clutter.ActorAlign.CENTER;
            icon._iconContainer.add_child(badge);
            this._badges.set(icon, badge);
        }
        if (badge instanceof St.Label)
            badge.text = count > 99 ? '99+' : `${count}`;
        badge.show();
    }
});

class Dock {
    constructor(ext, monitor) {
        this.ext = ext;
        this.monitor = monitor;
        this.primary = monitor.index === Main.layoutManager.primaryIndex;
        this.revealed = false;
        this.menuOpen = false;
        this._shown = null;
        this._hideId = 0;
        this._scrolledAt = 0;
        this._barrier = null;
        // The dash's last measured [width, height]: null to measure it again
        this._size = null;
        this._destroyed = false;

        this.dash = new DockDash(this);
        this.dash.track_hover = true;

        // The slot clips the dash, so it slides in and out at the screen edge.
        // Sized to the dash, it is 0x0 while the dash is hidden: drag and drop
        // picks every actor, reactive or not, and must not find the dock.
        this._slot = new St.Bin({child: this.dash, clip_to_allocation: true});
        this._slot.add_constraint(new BottomCentre(monitor));
        Main.layoutManager.addChrome(this._slot, {trackFullscreen: true});

        if (!this.primary) {
            // Drops pick even the non-reactive monitor above the dash.
            // Raise the dock for a drag without unmapping the drag source.
            this._dragging = false;
            const raise = () => this._setDragging(true);
            const lower = () => this._setDragging(false);
            Main.overview.connectObject(
                'item-drag-begin', raise,
                'item-drag-end', lower,
                'item-drag-cancelled', lower,
                'window-drag-begin', raise,
                'window-drag-end', lower,
                'window-drag-cancelled', lower,
                this._slot);
        }

        // At shell shutdown the stage goes before the extension is disabled
        this._slot.connectObject('destroy', () => (this._destroyed = true), this);

        this.dash.showAppsButton?.connectObject('notify::checked', button => {
            if (!button.checked)
                return;
            button.checked = false;
            Main.overview.showApps();
        }, this);

        // A resized dock may now be covered, or no longer
        const resize = () => !this._destroyed && ext.queueSync();
        this.dash.connectObject(
            'notify::hover', () => {
                if (this.dash.hover)
                    this.cancelHide();
                else
                    this.scheduleHide(HIDE_DELAY);
            },
            'notify::width', resize,
            'notify::height', resize,
            this);

        this._pressure = new PressureBarrier(
            PRESSURE_THRESHOLD, PRESSURE_TIMEOUT, Shell.ActionMode.NORMAL);
        this._pressure.connectObject('trigger', () => {
            if (this._shown || Main.overview.visible)
                return;
            this.revealed = true;
            this.sync(true);
            this.scheduleHide(PRESSURE_TIMEOUT);
        }, this);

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
        this.cancelHide();
        if (this._barrier) {
            this._pressure.removeBarrier(this._barrier);
            this._barrier.destroy();
        }
        this._pressure.disconnectObject(this);
        this._pressure.destroy();
        this._pressure = null;
        this._slot.destroy();
        this._slot = null;
    }

    updateSize() {
        if (this._destroyed)
            return;
        const {monitor} = this;
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const height = monitor.height - (workArea.y - monitor.y);
        this.dash.setMaxSize(monitor.width, Math.round(height * DASH_MAX_HEIGHT_RATIO));
        this._size = null;
    }

    // What the overview leaves free for the dock at the bottom of its monitor
    get height() {
        return this._size?.[1] ?? 0;
    }

    // Keep a covered dock below the previews throughout the overview. On a
    // swipe back to the desktop, 'hiding' comes only when the fingers lift.
    _setUnderOverview(under) {
        const {overviewGroup} = Main.layoutManager;
        const slot = this._slot;
        if (under === (slot.get_parent() === overviewGroup))
            return;
        if (under) {
            Main.layoutManager.removeChrome(slot);
            // A workspace switch can bring the dock here mid-drag.
            overviewGroup.insert_child_at_index(slot, this._dragging ? -1 : 0);
            slot.show();
        } else {
            overviewGroup.remove_child(slot);
            Main.layoutManager.addChrome(slot, {trackFullscreen: true});
        }
    }

    _setDragging(dragging) {
        this._dragging = dragging;
        const {overviewGroup} = Main.layoutManager;
        if (this._slot.get_parent() !== overviewGroup)
            return;
        if (dragging)
            overviewGroup.set_child_above_sibling(this._slot, null);
        else
            overviewGroup.set_child_below_sibling(this._slot, null);
    }

    scroll(app, event) {
        // Wheels and touchpads send smooth scrolls along with whole steps:
        // the steps alone, as GNOME's workspace scrolling does
        const {UP, LEFT, SMOOTH} = Clutter.ScrollDirection;
        const direction = event.get_scroll_direction();
        if (direction === SMOOTH)
            return Clutter.EVENT_PROPAGATE;
        const step = direction === UP || direction === LEFT ? -1 : 1;
        const now = GLib.get_monotonic_time() / 1000;
        if (now - this._scrolledAt >= SCROLL_INTERVAL) {
            this._scrolledAt = now;
            this._cycle(app, step);
        }
        return Clutter.EVENT_STOP;
    }

    // A plain click on an app: minimizes it if it has focus. Isolated, it
    // goes to the app's last used window the dock lists; with none on this
    // workspace, a new window opens here, as the app shows as not running
    // here. Otherwise GNOME's. Returns whether it acted.
    click(app) {
        const {ext} = this;
        if (ext.minimizeOnClick) {
            const windows = this.windowsOf(app, true);
            if (windows.includes(global.display.focus_window)) {
                windows.forEach(win => win.minimize());
                return true;
            }
        }
        if (!ext.isolate)
            return false;
        const [win] = this.windowsOf(app);
        if (win) {
            Main.activateWindow(win);
            return true;
        }
        if (ext.isolateWorkspaces && app.state === Shell.AppState.RUNNING && app.can_open_new_window()) {
            app.open_new_window(-1);
            Main.overview.hide();
            return true;
        }
        return false;
    }

    // To the app's next or previous window, in the order they opened so that
    // it goes round all of them; to its last used one if it has no focus
    _cycle(app, step) {
        const windows = this.windowsOf(app, true);
        if (!windows.length)
            return;
        const lastUsed = windows[0];
        windows.sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
        const focused = windows.indexOf(global.display.focus_window);
        Main.activateWindow(focused < 0
            ? lastUsed : windows[(focused + step + windows.length) % windows.length]);
    }

    // The app's windows this dock lists, the last used first: on its monitor
    // and on the current workspace when the settings isolate them, or here,
    // on the current workspace in any case
    windowsOf(app, here = false) {
        const {isolateMonitors, isolateWorkspaces} = this.ext;
        const workspace = (here || isolateWorkspaces) && global.workspace_manager.get_active_workspace();
        return app.get_windows().filter(win => !win.skip_taskbar &&
            (!isolateMonitors || win.get_monitor() === this.monitor.index) &&
            (!workspace || win.located_on_workspace(workspace)));
    }

    scheduleHide(delay) {
        this.cancelHide();
        this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._hideId = 0;
            if (!this.dash.hover && !this.menuOpen) {
                this.revealed = false;
                this.sync(true);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    cancelHide() {
        if (this._hideId) {
            GLib.source_remove(this._hideId);
            this._hideId = 0;
        }
    }

    // Where the dock is when shown, also while it is hidden: BottomCentre puts
    // it there. St styles a widget only while it is mapped, and unstyled
    // icons measure without their image: a hidden dash is shown for the
    // measurement, before anything is painted. That costs a relayout, so a
    // hidden dash keeps its last size until it is about to appear: GNOME
    // holds back its redisplay until then anyway.
    _rect(remeasure = false) {
        const {monitor, dash} = this;
        if (dash.visible || remeasure || !this._size) {
            const hidden = !dash.visible;
            if (hidden)
                dash.show();
            const [, width] = dash.get_preferred_width(-1);
            const [, height] = dash.get_preferred_height(width);
            if (hidden)
                dash.hide();
            this._size = [width, height];
        }
        const [width, height] = this._size;
        const left = monitor.x + Math.floor((monitor.width - width) / 2);
        const top = monitor.y + monitor.height - height;
        return [left, top, width, height];
    }

    sync(animate, windows = this.ext.coveringWindows()) {
        if (this._destroyed)
            return;

        const {dash} = this;
        const inOverview = Main.overview.visible;
        const moving = this.ext.overviewMoving;
        // In the overview the primary dock leaves its place to the overview's
        // dash, but covers it as on the desktop while the overview opens and
        // closes, or a swipe leaves it, as the dash lines up with it only once
        // the overview is open.
        // The others stay throughout, as GNOME has no dash there.
        const decide = remeasure => {
            const [left, top, width, height] = this._rect(remeasure);
            const covered = windows.some(win => {
                const r = win.get_frame_rect();
                return r.x < left + width && r.x + r.width > left &&
                    r.y < top + height && r.y + r.height > top;
            });
            const desktop = this.revealed || dash.hover || this.menuOpen || !covered;
            const shown = inOverview && !(this.primary && moving) ? !this.primary : desktop;
            return [shown, height, covered];
        };
        let [show, height, covered] = decide(false);
        // A hidden dock's size is from before it hid: measured again before it
        // appears, as its icons may have changed meanwhile
        if (show && !dash.visible)
            [show, height, covered] = decide(true);
        if (!this.primary)
            this._setUnderOverview(inOverview && covered);
        if (show === this._shown)
            return;
        this._shown = show;

        dash.remove_transition('translation-y');

        if (!animate) {
            dash.translation_y = show ? 0 : height;
            dash.visible = show;
            return;
        }

        // Hidden only after sliding out: the slot keeps its size until then.
        // The overview's curves: sine coming in, quad going out.
        dash.show();
        dash.ease({
            translation_y: show ? 0 : height,
            duration: ANIMATION_TIME,
            mode: show ? Clutter.AnimationMode.EASE_OUT_SINE : Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!show)
                    dash.hide();
            },
        });
    }
}

export default class PlainDock extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._docks = [];
        this._injections = null;
        this._windows = new Set();
        this._laterId = 0;
        this.overviewMoving = false;
        this._overviewState = null;
        this._buildPending = false;
        this._refreshPending = false;

        // Settings change rarely: rebuilding the docks is all it takes. Queued,
        // so a burst of changes rebuilds once, a frame later.
        const queueBuild = () => {
            this._buildPending = true;
            this.queueSync();
        };
        this._settings.connectObject('changed', queueBuild, this);
        Main.layoutManager.connectObject('monitors-changed', queueBuild, this);

        // The docks change place at once at each step, as the overview's dash
        // does: it never slides
        const overviewSync = moving => {
            this.overviewMoving = moving;
            this._syncAll(false);
        };
        // A swipe back to the desktop sends 'hiding' only when the fingers
        // lift. Until then the desktop grows back over the overview's dash:
        // the primary dock comes back as soon as the swipe leaves the
        // window picker, and goes again if the swipe returns to it.
        const picker = OverviewControls.ControlsState?.WINDOW_PICKER;
        const followSwipe = () => {
            const state = Main.overview._overview?.controls?._stateAdjustment;
            if (picker === undefined || typeof state?.value !== 'number')
                return;
            this._overviewState = state;
            state.connectObject('notify::value', () => {
                const leaving = state.value < picker;
                if (leaving !== this.overviewMoving)
                    overviewSync(leaving);
            }, this);
        };
        const unfollowSwipe = () => {
            this._overviewState?.disconnectObject(this);
            this._overviewState = null;
        };
        Main.overview.connectObject(
            'showing', () => {
                for (const dock of this._docks) {
                    dock.revealed = false;
                    dock.cancelHide();
                }
                overviewSync(true);
            },
            'shown', () => {
                overviewSync(false);
                if (!this._overviewState)
                    followSwipe();
            },
            'hiding', () => {
                unfollowSwipe();
                overviewSync(true);
            },
            'hidden', () => {
                unfollowSwipe();
                overviewSync(false);
            },
            this);

        // Isolated docks relist their apps when what they list changes. A new
        // window counts once it is shown.
        const monitorChanged = (_display, _index, win) =>
            this.isolateMonitors && this._windows.has(win) && this.queueSync(true);
        global.display.connectObject(
            'workareas-changed', () => this._docks.forEach(dock => dock.updateSize()),
            'window-created', (_display, win) => this._trackWindow(win),
            'window-entered-monitor', monitorChanged,
            'window-left-monitor', monitorChanged,
            this);
        global.workspace_manager.connectObject('active-workspace-changed',
            () => this.queueSync(this.isolateWorkspaces), this);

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
        this._overviewState?.disconnectObject(this);
        this._overviewState = null;
        Main.overview.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._settings = null;
    }

    _build() {
        this._teardown();

        const settings = this._settings;
        const allMonitors = settings.get_boolean('all-monitors');
        this.isolateMonitors = allMonitors && settings.get_boolean('isolate-monitors');
        this.isolateWorkspaces = settings.get_boolean('isolate-workspaces');
        this.isolate = this.isolateMonitors || this.isolateWorkspaces;
        this.minimizeOnClick = settings.get_boolean('minimize-on-click');
        this.cycleOnScroll = settings.get_boolean('cycle-on-scroll');
        this.badgeStyle = settings.get_boolean('notification-badges')
            ? settings.get_string('badge-style') : null;

        // Only watched with badges on
        if (this.badgeStyle) {
            Main.messageTray.connectObject(
                'source-added', (_tray, source) => this._trackSource(source),
                'source-removed', (_tray, source) => {
                    source.disconnectObject(this);
                    this._updateBadges();
                },
                this);
            for (const source of Main.messageTray.getSources())
                this._trackSource(source);
        }

        const {monitors, primaryMonitor} = Main.layoutManager;
        this._docks = (allMonitors ? monitors : [primaryMonitor])
            .filter(Boolean)
            .map(monitor => new Dock(this, monitor));
        if (this._docks.some(dock => !dock.primary))
            this._leaveRoomInOverview();

        const windows = this.coveringWindows();
        for (const dock of this._docks)
            dock.sync(false, windows);
    }

    _teardown() {
        this._injections?.clear();
        this._injections = null;
        for (const dock of this._docks)
            dock.destroy();
        this._docks = [];

        Main.messageTray.disconnectObject(this);
        for (const source of Main.messageTray.getSources())
            source.disconnectObject(this);
    }

    // The overview leaves room for the docks on the other monitors, as it does
    // for its dash on the primary. Only while there are such docks.
    _leaveRoomInOverview() {
        const display = WorkspacesView.SecondaryMonitorDisplay?.prototype;
        const hidden = OverviewControls.ControlsState?.HIDDEN;
        if (typeof display?._getWorkspacesBoxForState !== 'function' || hidden === undefined)
            return;
        const docks = this._docks;
        this._injections = new InjectionManager();
        // (state, contentBox, padding, thumbnailsHeight, spacing) since GNOME 40
        this._injections.overrideMethod(display, '_getWorkspacesBoxForState', original =>
            function (state, box, ...args) {
                const workspaceBox = original.call(this, state, box, ...args);
                const dock = docks.find(d => d.monitor.index === this._monitorIndex);
                // Other arguments mean GNOME changed: its own layout then
                if (state !== hidden && dock?.height &&
                    box instanceof Clutter.ActorBox && workspaceBox instanceof Clutter.ActorBox) {
                    const spacing = args[2] || 0;
                    workspaceBox.y2 = Math.max(workspaceBox.y1,
                        Math.min(workspaceBox.y2, box.get_height() - dock.height - spacing));
                }
                return workspaceBox;
            });
    }

    // Only windows that can cover the dock: tooltips, drag icons and the like
    // cost nothing
    _trackWindow(win) {
        if (this._windows.has(win) || !COVERING_TYPES.has(win.get_window_type()))
            return;
        this._windows.add(win);

        const queueSync = () => this.queueSync();
        const queueRefresh = () => this.queueSync(this.isolateWorkspaces);
        win.connectObject(
            'position-changed', queueSync,
            'size-changed', queueSync,
            'shown', queueRefresh,
            'workspace-changed', queueRefresh,
            'notify::minimized', queueSync,
            'unmanaged', () => {
                win.disconnectObject(this);
                this._windows.delete(win);
                this.queueSync(this.isolateWorkspaces);
            },
            this);
    }

    _trackSource(source) {
        source.connectObject('notify::count', () => this._updateBadges(), this);
        this._updateBadges();
    }

    _updateBadges() {
        for (const dock of this._docks) {
            for (const icon of dock.dash.icons())
                dock.dash.updateBadge(icon);
        }
    }

    // GTK and freedesktop sources both carry the app's id in their policy
    notificationCount(app) {
        const Policy = MessageTray.NotificationApplicationPolicy;
        if (!Policy)
            return 0;
        return Main.messageTray.getSources()
            .filter(source => source.policy instanceof Policy &&
                `${source.policy.id}.desktop` === app.get_id())
            .reduce((sum, source) => sum + source.count, 0);
    }

    coveringWindows() {
        return global.workspace_manager.get_active_workspace().list_windows()
            .filter(win => COVERING_TYPES.has(win.get_window_type()) &&
                win.showing_on_its_workspace());
    }

    // Windows move in bursts: one check per frame covers a whole drag. With
    // refresh, the docks also relist their apps then. A workspace change in
    // the overview can change which secondary docks the windows will cover.
    queueSync(refresh = false) {
        if (refresh)
            this._refreshPending = true;
        if (this._laterId ||
            (Main.overview.visible && !this._refreshPending && this._docks.length === 1))
            return;
        this._laterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                this._laterId = 0;
                this._syncAll(!Main.overview.visible);
                return GLib.SOURCE_REMOVE;
            });
    }

    _refresh() {
        this._refreshPending = false;
        for (const dock of this._docks) {
            dock.dash._queueRedisplay?.();
            for (const icon of dock.dash.icons())
                icon._updateRunningStyle?.();
        }
    }

    _syncAll(animate) {
        if (this._buildPending) {
            this._buildPending = false;
            this._build();
        }
        if (this._refreshPending)
            this._refresh();
        const windows = this.coveringWindows();
        for (const dock of this._docks)
            dock.sync(animate, windows);
    }
}
