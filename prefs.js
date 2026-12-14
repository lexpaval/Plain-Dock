// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const BADGE_STYLES = ['number', 'dot'];

export default class PlainDockPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(560, 460);

        const page = new Adw.PreferencesPage();
        window.add(page);

        const monitors = new Adw.PreferencesGroup({title: 'Monitors'});
        page.add(monitors);

        const allMonitors = new Adw.SwitchRow({title: 'Show on All Monitors'});
        settings.bind('all-monitors', allMonitors, 'active', Gio.SettingsBindFlags.DEFAULT);
        monitors.add(allMonitors);

        const isolate = new Adw.SwitchRow({
            title: 'Only Apps on the Same Monitor',
            subtitle: 'Each dock shows pinned apps and the apps with windows on its monitor',
        });
        settings.bind('isolate-monitors', isolate, 'active', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('all-monitors', isolate, 'sensitive', Gio.SettingsBindFlags.GET);
        monitors.add(isolate);

        const notifications = new Adw.PreferencesGroup({title: 'Notifications'});
        page.add(notifications);

        const badges = new Adw.SwitchRow({
            title: 'Notification Badges',
            subtitle: 'How many notifications an app has in the notification list',
        });
        settings.bind('notification-badges', badges, 'active', Gio.SettingsBindFlags.DEFAULT);
        notifications.add(badges);

        const style = new Adw.ComboRow({
            title: 'Badge Style',
            model: Gtk.StringList.new(['Number', 'Dot']),
        });
        const syncStyle = () => {
            style.selected = Math.max(0, BADGE_STYLES.indexOf(settings.get_string('badge-style')));
        };
        syncStyle();
        settings.connect('changed::badge-style', syncStyle);
        style.connect('notify::selected', () =>
            settings.set_string('badge-style', BADGE_STYLES[style.selected]));
        settings.bind('notification-badges', style, 'sensitive', Gio.SettingsBindFlags.GET);
        notifications.add(style);
    }
}
