import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import Gvc from 'gi://Gvc';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import PangoCairo from 'gi://PangoCairo';
import PangoFc from 'gi://PangoFc';

import {MprisManager} from './mpris.js';
import {MaterialPlayerWidget} from './player.js';

export default class MaterialPlayerExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._mpris = new MprisManager((state) => this._onMprisUpdate(state));

        this._panelPlayer = null;
        this._quickSettingsMenu = null;
        this._quickSettingsMenuOpenId = 0;
        this._lockPlayer = null;
        this._nativeMediaHidden = false;
        this._nativeMediaVisibleId = 0;
        this._nativeMessageView = null;
        this._nativePlayerAddedId = 0;
        this._nativePlayerRemovedId = 0;
        this._nativeMediaRows = new Map();
        this._lockNotificationChildAddedId = 0;
        this._nativeLockMediaHidden = false;
        this._outputControl = null;
        this._outputControlSignalIds = [];
        this._outputSink = null;
        this._outputSinkSignalIds = [];
        this._outputDevice = {
            name: 'This PC',
            kind: 'computer',
            iconName: 'computer-symbolic',
        };
        this._googleSansEnabled = false;
        this._fontRefreshGeneration = 0;
        this._fontDirectory = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_data_dir(), 'fonts', 'material-player'])
        );
        this._fontFile = this._fontDirectory.get_child('GoogleSansFlex-VF.ttf');

        this._settingsChangedIds = [
            this._settings.connect('changed::enable-panel', () => this._syncLayout()),
            this._settings.connect('changed::panel-location', () => this._syncLayout()),
            this._settings.connect('changed::enable-lock-screen', () => this._syncLayout()),
            this._settings.connect('changed::hide-output-device', () => this._syncHideOutputDevice()),
            this._settings.connect('changed::use-google-sans', () => this._syncGoogleSans()),
        ];

        this._sessionModeId = Main.sessionMode.connect('updated', () => this._syncLayout());

        this._initOutputControl();
        this._syncGoogleSans();
        this._syncLayout();
    }

    _onMprisUpdate(state) {
        if (this._panelPlayer)
            this._panelPlayer.updateState(state);
        if (this._lockPlayer)
            this._lockPlayer.updateState(state);
    }

    _getNativePanelMedia() {
        return Main.panel.statusArea.dateMenu?._messageList?._mediaSection ?? null;
    }

    _getMessageView() {
        return Main.panel.statusArea.dateMenu?._messageList?._messageView ?? null;
    }

    _setNativeMessageVisible(message, visible) {
        if (!message)
            return;

        const row = message.get_parent() ?? message;
        if (visible) {
            const rowInfo = this._nativeMediaRows.get(row);
            if (rowInfo) {
                if (rowInfo.showId)
                    row.disconnect(rowInfo.showId);
                if (rowInfo.destroyId)
                    row.disconnect(rowInfo.destroyId);
                this._nativeMediaRows.delete(row);
            }
            if (typeof message._applyPolicy === 'function')
                message._applyPolicy();
            else
                message.show();
            if (row !== message)
                row.show();
            return;
        }

        if (!this._nativeMediaRows.has(row)) {
            const showId = row.connect('show', () => {
                if (this._nativeMediaHidden)
                    row.hide();
            });
            const destroyId = row.connect('destroy', () => this._nativeMediaRows.delete(row));
            this._nativeMediaRows.set(row, {message, showId, destroyId});
        }
        row.hide();
    }

    _setMediaMessagesVisible(container, visible) {
        if (!container)
            return;

        const messages = Array.isArray(container.messages)
            ? container.messages
            : container.get_children();
        for (const message of messages) {
            if (message.has_style_class_name?.('media-message'))
                this._setNativeMessageVisible(message, visible);
        }
    }

    _hideNativePanelMedia() {
        if (this._nativeMediaHidden)
            return;
        this._nativeMediaHidden = true;

        // GNOME 45-47: _mediaSection
        const nativeMedia = this._getNativePanelMedia();
        if (nativeMedia) {
            nativeMedia.hide();
            this._nativeMediaVisibleId = nativeMedia.connect('show', () => {
                if (this._nativeMediaHidden)
                    nativeMedia.hide();
            });
        }

        // GNOME 48-51 keeps MPRIS cards in MessageView.messages.
        const messageView = this._getMessageView();
        if (messageView) {
            this._nativeMessageView = messageView;
            this._setMediaMessagesVisible(messageView, false);

            const mediaSource = messageView._mediaSource;
            if (mediaSource) {
                this._nativePlayerAddedId = mediaSource.connect('player-added', (_source, player) => {
                    if (!this._nativeMediaHidden)
                        return;

                    const message = messageView._playerToMessage?.get(player) ??
                        messageView.messages?.find(item => item._player === player);
                    this._setNativeMessageVisible(message, false);
                });
                this._nativePlayerRemovedId = mediaSource.connect('player-removed', (_source, player) => {
                    const message = messageView._playerToMessage?.get(player) ??
                        Array.from(this._nativeMediaRows.values())
                            .find(rowInfo => rowInfo.message._player === player)?.message;
                    if (message)
                        this._nativeMediaRows.delete(message.get_parent() ?? message);
                });
            }
        }
    }

    _restoreNativePanelMedia() {
        const nativeMedia = this._getNativePanelMedia();
        if (this._nativeMediaVisibleId && nativeMedia) {
            nativeMedia.disconnect(this._nativeMediaVisibleId);
            this._nativeMediaVisibleId = 0;
        }

        const messageView = this._nativeMessageView ?? this._getMessageView();
        const mediaSource = messageView?._mediaSource;
        if (this._nativePlayerAddedId && mediaSource) {
            mediaSource.disconnect(this._nativePlayerAddedId);
            this._nativePlayerAddedId = 0;
        }
        if (this._nativePlayerRemovedId && mediaSource) {
            mediaSource.disconnect(this._nativePlayerRemovedId);
            this._nativePlayerRemovedId = 0;
        }

        this._nativeMediaHidden = false;
        if (nativeMedia)
            nativeMedia.show();
        for (const [row, rowInfo] of this._nativeMediaRows) {
            if (rowInfo.showId)
                row.disconnect(rowInfo.showId);
            if (rowInfo.destroyId)
                row.disconnect(rowInfo.destroyId);
            if (typeof rowInfo.message._applyPolicy === 'function')
                rowInfo.message._applyPolicy();
            else
                rowInfo.message.show();
            if (row !== rowInfo.message)
                row.show();
        }
        this._nativeMediaRows.clear();
        if (messageView)
            this._setMediaMessagesVisible(messageView, true);
        this._nativeMessageView = null;
    }

    _initOutputControl() {
        this._outputControl = new Gvc.MixerControl({name: 'Material Player Output Device'});
        this._outputControlSignalIds = [
            this._outputControl.connect('state-changed', () => this._syncOutputDevice()),
            this._outputControl.connect('default-sink-changed', () => this._syncOutputDevice()),
        ];
        this._outputControl.open();
        this._syncOutputDevice();
    }

    _getOutputDevice(sink) {
        if (!sink)
            return this._outputDevice;

        const name = String(sink.description || sink.get_description?.() || '');
        const formFactor = String(sink.get_form_factor?.() || '').toLowerCase();
        let portName = '';
        try {
            const port = sink.get_port?.();
            portName = `${port?.description || ''} ${port?.port || ''}`;
        } catch {
            // Some audio backends do not report an active port.
        }

        const details = `${name} ${formFactor} ${portName}`.toLowerCase();
        const isEarbuds = /(earbuds?|earphones?|\bbuds?\b|air ?pods?|in[- ]?ear|wf[- ]?\d{3,}|jabra elite|tws)/i.test(name);
        const isHeadphones = isEarbuds ||
            formFactor === 'headphone' ||
            formFactor === 'headset' ||
            /headphones?|headset/.test(details);
        const isMonitor = /\b(hdmi|display ?port|monitor|display)\b/.test(details);
        const isInternal = /(built[- ]?in|internal|onboard|motherboard|pci|analog|audio controller|sound card)/.test(details);
        const cleanName = name
            .replace(/\s*(?:digital\s+)?stereo(?:\s*\([^)]*\))?$/i, '')
            .replace(/\s*\(.*\)$/, '')
            .trim();

        if (isEarbuds) {
            return {name: cleanName || name, kind: 'earbuds', iconName: ''};
        }
        if (isHeadphones) {
            const genericInternalName = isInternal && /(built[- ]?in|internal|analog|audio controller|sound card)/i.test(name);
            return {
                name: genericInternalName ? 'Headphones' : (cleanName || name || 'Headphones'),
                kind: 'headphones',
                iconName: 'audio-headphones-symbolic',
            };
        }
        if (isMonitor)
            return {name: cleanName || name, kind: 'monitor', iconName: 'video-display-symbolic'};
        if (isInternal)
            return {name: 'This PC', kind: 'computer', iconName: 'computer-symbolic'};

        return {name: cleanName || name || 'This PC', kind: 'speakers', iconName: 'audio-speakers-symbolic'};
    }

    _syncOutputDevice() {
        if (!this._outputControl ||
            this._outputControl.get_state() !== Gvc.MixerControlState.READY)
            return;

        const sink = this._outputControl.get_default_sink();
        if (sink !== this._outputSink) {
            if (this._outputSink) {
                for (const id of this._outputSinkSignalIds)
                    this._outputSink.disconnect(id);
            }
            this._outputSink = sink;
            this._outputSinkSignalIds = [];
            if (sink) {
                for (const property of ['description', 'form-factor', 'port']) {
                    try {
                        this._outputSinkSignalIds.push(sink.connect(
                            `notify::${property}`,
                            () => this._syncOutputDevice()
                        ));
                    } catch {
                        // The property can be absent on some backends.
                    }
                }
            }
        }

        this._outputDevice = this._getOutputDevice(sink);
        for (const widget of [this._panelPlayer, this._lockPlayer])
            widget?.setAudioOutput(this._outputDevice);
    }

    _setPlayerFont(widget) {
        widget?.setGoogleSansEnabled(this._googleSansEnabled);
    }

    _syncHideOutputDevice() {
        const hidden = this._settings?.get_boolean('hide-output-device') ?? false;
        for (const widget of [this._panelPlayer, this._lockPlayer])
            widget?.setHideOutputDevice(hidden);
    }

    _refreshFontMap() {
        const generation = ++this._fontRefreshGeneration;
        try {
            const process = Gio.Subprocess.new(
                ['fc-cache', '-f', this._fontDirectory.get_path()],
                Gio.SubprocessFlags.NONE
            );
            process.wait_async(null, (proc, result) => {
                try {
                    proc.wait_finish(result);
                } catch (e) {
                    logError(e, 'MaterialPlayer: Failed to refresh the Google Sans font cache');
                }
                if (generation !== this._fontRefreshGeneration)
                    return;
                PangoFc.FontMap.prototype.config_changed.call(
                    PangoCairo.FontMap.get_default()
                );
                for (const widget of [this._panelPlayer, this._lockPlayer]) {
                    if (!widget)
                        continue;
                    this._setPlayerFont(widget);
                    widget.queue_relayout();
                }
            });
        } catch (e) {
            logError(e, 'MaterialPlayer: Could not start font cache refresh');
            PangoFc.FontMap.prototype.config_changed.call(
                PangoCairo.FontMap.get_default()
            );
        }
    }

    _syncGoogleSans() {
        const enabled = this._settings.get_boolean('use-google-sans');
        this._googleSansEnabled = enabled;
        let fontChanged = false;
        try {
            if (enabled && !this._fontFile.query_exists(null)) {
                if (!this._fontDirectory.query_exists(null))
                    this._fontDirectory.make_directory_with_parents(null);
                const sourceFont = Gio.File.new_for_path(
                    GLib.build_filenamev([this.path, 'fonts', 'GoogleSansFlex-VF.ttf'])
                );
                sourceFont.copy(this._fontFile, Gio.FileCopyFlags.NONE, null, null);
                fontChanged = true;
            } else if (!enabled && this._fontFile.query_exists(null)) {
                this._fontFile.delete(null);
                fontChanged = true;
            }
        } catch (e) {
            logError(e, 'MaterialPlayer: Failed to update the Google Sans font');
            this._googleSansEnabled = false;
        }

        for (const widget of [this._panelPlayer, this._lockPlayer])
            this._setPlayerFont(widget);
        if (fontChanged || enabled)
            this._refreshFontMap();
    }

    _destroyPanelPlayer() {
        if (this._quickSettingsMenu && this._quickSettingsMenuOpenId) {
            this._quickSettingsMenu.disconnect(this._quickSettingsMenuOpenId);
            this._quickSettingsMenuOpenId = 0;
            this._quickSettingsMenu = null;
        }

        if (this._panelPlayer) {
            this._panelPlayer.destroy();
            this._panelPlayer = null;
        }
    }

    _attachPanelPlayerToQuickSettings() {
        if (!this._panelPlayer || !this._quickSettingsMenu?.box)
            return;

        const container = this._quickSettingsMenu.box;
        const parent = this._panelPlayer.get_parent();
        if (parent === container || parent === this._quickSettingsMenu._grid)
            return;

        parent?.remove_child(this._panelPlayer);
        container.add_child(this._panelPlayer);
        container.queue_relayout();
    }

    _destroyLockPlayer() {
        if (this._lockPlayer) {
            this._lockPlayer.destroy();
            this._lockPlayer = null;
        }
        const dialog = Main.screenShield?._dialog;
        const lockNotifBox = dialog?._notificationsBox?._notificationBox ?? null;
        if (this._lockNotificationChildAddedId && lockNotifBox) {
            lockNotifBox.disconnect(this._lockNotificationChildAddedId);
            this._lockNotificationChildAddedId = 0;
        }
    }

    _syncPanel() {
        this._destroyPanelPlayer();

        const enablePanel = this._settings.get_boolean('enable-panel');
        if (!enablePanel) {
            this._restoreNativePanelMedia();
            return;
        }

        this._hideNativePanelMedia();

        const location = this._settings.get_string('panel-location');
        this._panelPlayer = new MaterialPlayerWidget(
            this._mpris,
            false,
            location === 'quick-settings',
            this.path,
            location === 'notification'
        );
        this._panelPlayer.setAudioOutput(this._outputDevice);
        this._panelPlayer.setHideOutputDevice(this._settings.get_boolean('hide-output-device'));
        this._setPlayerFont(this._panelPlayer);

        if (location === 'quick-settings') {
            const qsMenu = Main.panel.statusArea.quickSettings?.menu;
            if (qsMenu?.box) {
                this._quickSettingsMenu = qsMenu;
                this._quickSettingsMenuOpenId = qsMenu.connect(
                    'open-state-changed',
                    (_menu, isOpen) => {
                        if (!isOpen || !this._panelPlayer)
                            return;

                        this._attachPanelPlayerToQuickSettings();
                        if (this._refreshTimeoutId) {
                            GLib.source_remove(this._refreshTimeoutId);
                            this._refreshTimeoutId = 0;
                        }
                        this._refreshTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 260, () => {
                            this._refreshTimeoutId = 0;
                            if (this._quickSettingsMenu?.isOpen)
                                this._mpris?.refresh();
                            return GLib.SOURCE_REMOVE;
                        });
                    }
                );
                this._attachPanelPlayerToQuickSettings();
            }
        } else {
            const messageList = Main.panel.statusArea.dateMenu?._messageList;
            const nativeMedia = this._getNativePanelMedia();
            const listBox = messageList?._scrollView?.get_parent();
            if (nativeMedia && nativeMedia.get_parent()) {
                nativeMedia.get_parent().insert_child_above(this._panelPlayer, nativeMedia);
            } else if (listBox) {
                listBox.insert_child_at_index(this._panelPlayer, 0);
            } else if (messageList) {
                messageList.add_child(this._panelPlayer);
            }
        }

        this._panelPlayer.updateState(this._mpris.getActiveState());
    }

    _syncLockScreen() {
        this._destroyLockPlayer();

        const enableLock = this._settings.get_boolean('enable-lock-screen');
        const dialog = Main.screenShield?._dialog;
        const lockMedia = dialog?._notificationsBox?._mediaSection ?? null;
        const lockNotifBox = dialog?._notificationsBox?._notificationBox ?? null;

        if (!enableLock || !Main.sessionMode.isLocked || !dialog) {
            if (this._nativeLockMediaHidden) {
                if (lockMedia)
                    lockMedia.show();
                if (lockNotifBox)
                    this._setMediaMessagesVisible(lockNotifBox, true);
                this._nativeLockMediaHidden = false;
            }
            return;
        }

        this._nativeLockMediaHidden = true;
        if (lockMedia)
            lockMedia.hide();
        if (lockNotifBox) {
            this._setMediaMessagesVisible(lockNotifBox, false);
            this._lockNotificationChildAddedId = lockNotifBox.connect('child-added', (_actor, child) => {
                if (this._nativeLockMediaHidden && child.has_style_class_name?.('media-message'))
                    child.hide();
            });
        }

        this._lockPlayer = new MaterialPlayerWidget(this._mpris, true, false, this.path);
        this._lockPlayer.setAudioOutput(this._outputDevice);
        this._lockPlayer.setHideOutputDevice(this._settings.get_boolean('hide-output-device'));
        this._setPlayerFont(this._lockPlayer);
        const container = lockNotifBox ?? dialog._notificationsBox ?? dialog._clock?.get_parent();
        if (container)
            container.insert_child_at_index(this._lockPlayer, 0);

        this._mpris.refresh();
        this._lockPlayer.updateState(this._mpris.getActiveState());
    }

    _syncLayout() {
        this._syncPanel();
        this._syncLockScreen();
    }

    disable() {
        // This extension uses the 'unlock-dialog' session mode to display the
        // Material-style media player on the lock screen when enabled.
        if (this._refreshTimeoutId) {
            GLib.source_remove(this._refreshTimeoutId);
            this._refreshTimeoutId = 0;
        }
        if (this._settingsChangedIds) {
            for (const id of this._settingsChangedIds)
                this._settings.disconnect(id);
            this._settingsChangedIds = null;
        }

        if (this._sessionModeId) {
            Main.sessionMode.disconnect(this._sessionModeId);
            this._sessionModeId = 0;
        }

        this._destroyPanelPlayer();
        this._destroyLockPlayer();
        this._restoreNativePanelMedia();

        if (this._outputSink) {
            for (const id of this._outputSinkSignalIds)
                this._outputSink.disconnect(id);
            this._outputSink = null;
            this._outputSinkSignalIds = [];
        }
        if (this._outputControl) {
            for (const id of this._outputControlSignalIds)
                this._outputControl.disconnect(id);
            this._outputControl.close();
            this._outputControl = null;
            this._outputControlSignalIds = [];
        }

        if (this._mpris) {
            this._mpris.destroy();
            this._mpris = null;
        }

        this._settings = null;
    }
}
