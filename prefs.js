import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import Adw from 'gi://Adw';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class MaterialPlayerPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'multimedia-player-symbolic',
        });
        window.add(page);

        // Panel group
        const panelGroup = new Adw.PreferencesGroup({
            title: 'Top Bar & Panel',
            description: 'Configure the Material-style media player on the top bar.',
        });
        page.add(panelGroup);

        const panelSwitch = new Adw.SwitchRow({
            title: 'Enable Material Player on Panel',
            subtitle: 'Turn off to revert the panel player to GNOME’s native style.',
        });
        panelGroup.add(panelSwitch);

        settings.bind(
            'enable-panel',
            panelSwitch,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );

        const locationModel = new Gtk.StringList();
        locationModel.append('Notification Panel (beside calendar)');
        locationModel.append('Quick Settings (below quick panel buttons)');

        const locationRow = new Adw.ComboRow({
            title: 'Panel Location',
            subtitle: 'Moving to Quick Settings hides the player on the notification panel.',
            model: locationModel,
        });
        panelGroup.add(locationRow);

        const syncLocationFromSettings = () => {
            const loc = settings.get_string('panel-location');
            locationRow.selected = loc === 'quick-settings' ? 1 : 0;
        };
        syncLocationFromSettings();

        locationRow.connect('notify::selected', () => {
            const loc = locationRow.selected === 1 ? 'quick-settings' : 'notification';
            if (settings.get_string('panel-location') !== loc) {
                settings.set_string('panel-location', loc);
            }
        });

        settings.connect('changed::panel-location', syncLocationFromSettings);

        settings.bind(
            'enable-panel',
            locationRow,
            'sensitive',
            Gio.SettingsBindFlags.DEFAULT
        );

        // Lock screen group
        const lockGroup = new Adw.PreferencesGroup({
            title: 'Lock Screen',
            description: 'Configure the Material-style media player on the lock screen.',
        });
        page.add(lockGroup);

        const lockSwitch = new Adw.SwitchRow({
            title: 'Enable Material Player on Lock Screen',
            subtitle: 'Turn off to revert the lock screen player to GNOME’s native style.',
        });
        lockGroup.add(lockSwitch);

        settings.bind(
            'enable-lock-screen',
            lockSwitch,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );

        const appearanceGroup = new Adw.PreferencesGroup({
            title: 'Appearance',
            description: 'Choose the typeface used by the Material Player.',
        });
        page.add(appearanceGroup);

        const fontSwitch = new Adw.SwitchRow({
            title: 'Use Google Sans',
            subtitle: 'Use Google Sans Flex for player text.',
        });
        appearanceGroup.add(fontSwitch);

        settings.bind(
            'use-google-sans',
            fontSwitch,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
    }
}
