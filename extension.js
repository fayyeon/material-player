import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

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
        this._lockNotificationChildAddedId = 0;
        this._nativeLockMediaHidden = false;

        this._settingsChangedIds = [
            this._settings.connect('changed::enable-panel', () => this._syncLayout()),
            this._settings.connect('changed::panel-location', () => this._syncLayout()),
            this._settings.connect('changed::enable-lock-screen', () => this._syncLayout()),
        ];

        this._sessionModeId = Main.sessionMode.connect('updated', () => this._syncLayout());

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

    _setMediaMessagesVisible(container, visible) {
        if (!container)
            return;

        const children = Array.isArray(container.messages)
            ? container.messages
            : container.get_children();
        for (const child of children) {
            if (child.has_style_class_name?.('media-message')) {
                if (visible)
                    child.show();
                else
                    child.hide();
            }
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
                    message?.hide();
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

        this._nativeMediaHidden = false;
        if (nativeMedia)
            nativeMedia.show();
        if (messageView)
            this._setMediaMessagesVisible(messageView, true);
        this._nativeMessageView = null;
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
        if (parent !== container) {
            parent?.remove_child(this._panelPlayer);
            container.add_child(this._panelPlayer);
            container.queue_relayout();
        }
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
        this._panelPlayer = new MaterialPlayerWidget(this._mpris);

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
                        this._mpris.refresh();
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

        this._lockPlayer = new MaterialPlayerWidget(this._mpris, true);
        const container = lockNotifBox ?? dialog._notificationsBox ?? dialog._clock?.get_parent();
        if (container)
            container.insert_child_at_index(this._lockPlayer, 0);

        this._lockPlayer.updateState(this._mpris.getActiveState());
    }

    _syncLayout() {
        this._syncPanel();
        this._syncLockScreen();
    }

    disable() {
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

        if (this._mpris) {
            this._mpris.destroy();
            this._mpris = null;
        }

        this._settings = null;
    }
}
