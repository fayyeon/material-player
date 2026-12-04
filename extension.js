import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {MprisManager} from './mpris.js';
import {MaterialPlayerWidget} from './player.js';

export default class MaterialPlayerExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._mpris = new MprisManager((state) => this._onMprisUpdate(state));

        this._panelPlayer = null;
        this._lockPlayer = null;
        this._nativeMediaHidden = false;
        this._nativeMediaVisibleId = 0;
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

    _hideNativePanelMedia() {
        const nativeMedia = this._getNativePanelMedia();
        if (!nativeMedia || this._nativeMediaHidden)
            return;

        this._nativeMediaHidden = true;
        nativeMedia.hide();
        this._nativeMediaVisibleId = nativeMedia.connect('show', () => {
            if (this._nativeMediaHidden)
                nativeMedia.hide();
        });
    }

    _restoreNativePanelMedia() {
        const nativeMedia = this._getNativePanelMedia();
        if (this._nativeMediaVisibleId && nativeMedia) {
            nativeMedia.disconnect(this._nativeMediaVisibleId);
            this._nativeMediaVisibleId = 0;
        }
        this._nativeMediaHidden = false;
        if (nativeMedia)
            nativeMedia.show();
    }

    _destroyPanelPlayer() {
        if (this._panelPlayer) {
            this._panelPlayer.destroy();
            this._panelPlayer = null;
        }
    }

    _destroyLockPlayer() {
        if (this._lockPlayer) {
            this._lockPlayer.destroy();
            this._lockPlayer = null;
        }
    }

    _syncPanel() {
        this._destroyPanelPlayer();

        const enablePanel = this._settings.get_boolean('enable-panel');
        if (!enablePanel) {
            this._restoreNativePanelMedia();
            return;
        }

        // Hide native notification panel media player in both panel modes
        // ("moving will hide the player on notification panel")
        this._hideNativePanelMedia();

        const location = this._settings.get_string('panel-location');
        this._panelPlayer = new MaterialPlayerWidget(this._mpris);

        if (location === 'quick-settings') {
            const qsMenu = Main.panel.statusArea.quickSettings?.menu;
            if (qsMenu?.box)
                qsMenu.box.add_child(this._panelPlayer);
        } else {
            const messageList = Main.panel.statusArea.dateMenu?._messageList;
            const nativeMedia = this._getNativePanelMedia();
            if (messageList && nativeMedia && nativeMedia.get_parent()) {
                nativeMedia.get_parent().insert_child_above(this._panelPlayer, nativeMedia);
            } else if (messageList?._scrollView?.child) {
                messageList._scrollView.child.add_child(this._panelPlayer);
            }
        }

        this._panelPlayer.updateState(this._mpris.getActiveState());
    }

    _syncLockScreen() {
        this._destroyLockPlayer();

        const enableLock = this._settings.get_boolean('enable-lock-screen');
        const dialog = Main.screenShield?._dialog;
        const lockMedia = dialog?._notificationsBox?._mediaSection ?? null;

        if (!enableLock || !Main.sessionMode.isLocked || !dialog) {
            if (this._nativeLockMediaHidden && lockMedia) {
                lockMedia.show();
                this._nativeLockMediaHidden = false;
            }
            return;
        }

        if (lockMedia) {
            lockMedia.hide();
            this._nativeLockMediaHidden = true;
        }

        this._lockPlayer = new MaterialPlayerWidget(this._mpris);
        const container = dialog._notificationsBox ?? dialog._clock?.get_parent();
        if (container)
            container.add_child(this._lockPlayer);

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
