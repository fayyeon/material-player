import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const MPRIS_ROOT_IFACE = 'org.mpris.MediaPlayer2';
const PROPS_IFACE = 'org.freedesktop.DBus.Properties';

export class MprisManager {
    constructor(onUpdate) {
        this._onUpdate = onUpdate;
        this._players = new Map();
        this._activeBusName = null;
        this._dbusProxy = null;
        this._nameOwnerSignalId = null;
        this._initDBus();
        this._positionTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            const entry = this._players.get(this._activeBusName);
            if (entry)
                this._queryPosition(entry);
            return GLib.SOURCE_CONTINUE;
        });
    }

    _initDBus() {
        this._dbusProxy = Gio.DBusProxy.new_for_bus_sync(
            Gio.BusType.SESSION,
            Gio.DBusProxyFlags.NONE,
            null,
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            null
        );

        this._nameOwnerSignalId = this._dbusProxy.connectSignal(
            'NameOwnerChanged',
            (_proxy, _sender, [name, _oldOwner, newOwner]) => {
                if (!name.startsWith(MPRIS_PREFIX))
                    return;
                if (newOwner)
                    this._addPlayer(name);
                else
                    this._removePlayer(name);
            }
        );

        try {
            const [names] = this._dbusProxy.call_sync(
                'ListNames',
                null,
                Gio.DBusCallFlags.NONE,
                -1,
                null
            ).deep_unpack();

            for (const name of names) {
                if (name.startsWith(MPRIS_PREFIX))
                    this._addPlayer(name);
            }
        } catch (e) {
            logError(e, 'MaterialPlayer: Failed to list D-Bus names');
        }
    }

    refresh() {
        this._dbusProxy.call(
            'ListNames',
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (proxy, result) => {
                try {
                    const [names] = proxy.call_finish(result).deep_unpack();
                    for (const name of names) {
                        if (name.startsWith(MPRIS_PREFIX))
                            this._addPlayer(name);
                    }
                } catch (e) {
                    logError(e, 'MaterialPlayer: Failed to refresh D-Bus names');
                }

                this._pickActivePlayer();
                const entry = this._players.get(this._activeBusName);
                if (entry)
                    this._queryPosition(entry);
                this._onUpdate(this.getActiveState());
            }
        );
    }

    _addPlayer(busName) {
        if (this._players.has(busName))
            return;

        try {
            const playerProxy = Gio.DBusProxy.new_for_bus_sync(
                Gio.BusType.SESSION,
                Gio.DBusProxyFlags.NONE,
                null,
                busName,
                MPRIS_PATH,
                MPRIS_PLAYER_IFACE,
                null
            );

            const rootProxy = Gio.DBusProxy.new_for_bus_sync(
                Gio.BusType.SESSION,
                Gio.DBusProxyFlags.NONE,
                null,
                busName,
                MPRIS_PATH,
                MPRIS_ROOT_IFACE,
                null
            );

            const propsSignalId = Gio.DBus.session.signal_subscribe(
                busName,
                PROPS_IFACE,
                'PropertiesChanged',
                MPRIS_PATH,
                null,
                Gio.DBusSignalFlags.NONE,
                () => {
                    this._pickActivePlayer();
                    const activeEntry = this._players.get(this._activeBusName);
                    if (activeEntry)
                        this._queryPosition(activeEntry);
                    this._onUpdate(this.getActiveState());
                }
            );

            const seekedSignalId = playerProxy.connectSignal('Seeked', () => {
                const entry = this._players.get(busName);
                if (entry)
                    this._queryPosition(entry);
                this._onUpdate(this.getActiveState());
            });

            this._players.set(busName, {
                busName,
                playerProxy,
                rootProxy,
                propsSignalId,
                seekedSignalId,
                positionUs: 0,
                positionTimestampUs: GLib.get_monotonic_time(),
                positionRequestPending: false,
                positionQueryGeneration: 0,
            });

            this._pickActivePlayer();
            this._queryPosition(this._players.get(busName));
            this._onUpdate(this.getActiveState());
        } catch (e) {
            logError(e, `MaterialPlayer: Failed to connect to ${busName}`);
        }
    }

    _removePlayer(busName) {
        const entry = this._players.get(busName);
        if (!entry)
            return;

        if (entry.propsSignalId)
            Gio.DBus.session.signal_unsubscribe(entry.propsSignalId);
        if (entry.seekedSignalId)
            entry.playerProxy.disconnectSignal(entry.seekedSignalId);

        this._players.delete(busName);
        if (this._activeBusName === busName)
            this._activeBusName = null;

        this._pickActivePlayer();
        this._onUpdate(this.getActiveState());
    }

    _pickActivePlayer() {
        if (this._players.size === 0) {
            this._activeBusName = null;
            return;
        }

        // Prefer a currently Playing player
        for (const [busName, entry] of this._players.entries()) {
            const status = this._getProp(entry.playerProxy, 'PlaybackStatus');
            if (status === 'Playing') {
                this._activeBusName = busName;
                return;
            }
        }

        // Keep current if still present, otherwise pick first available
        if (!this._activeBusName || !this._players.has(this._activeBusName))
            this._activeBusName = this._players.keys().next().value;
    }

    _getProp(proxy, name) {
        try {
            const variant = proxy.get_cached_property(name);
            return variant ? variant.deep_unpack() : null;
        } catch {
            return null;
        }
    }

    _unpack(value) {
        if (value === null || value === undefined)
            return value;

        if (typeof value.get_type_string === 'function') {
            if (value.get_type_string() === 'v')
                return this._unpack(value.get_variant());

            return this._unpack(value.deep_unpack());
        }

        if (Array.isArray(value))
            return value.map(item => this._unpack(item));
        if (typeof value === 'object') {
            return Object.fromEntries(
                Object.entries(value).map(([key, item]) => [key, this._unpack(item)])
            );
        }
        return value;
    }

    _queryPosition(entry) {
        if (!entry || entry.positionRequestPending)
            return;

        entry.positionRequestPending = true;
        const generation = entry.positionQueryGeneration;
        Gio.DBus.session.call(
            entry.busName,
            MPRIS_PATH,
            PROPS_IFACE,
            'Get',
            new GLib.Variant('(ss)', [MPRIS_PLAYER_IFACE, 'Position']),
            new GLib.VariantType('(v)'),
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (connection, result) => {
                if (generation !== entry.positionQueryGeneration)
                    return;
                entry.positionRequestPending = false;
                try {
                    const reply = connection.call_finish(result);
                    const positionUs = Number(reply.deep_unpack()[0].deep_unpack());
                    if (!Number.isFinite(positionUs))
                        return;

                    entry.positionUs = positionUs;
                    entry.positionTimestampUs = GLib.get_monotonic_time();
                    if (this._players.get(entry.busName) === entry &&
                        this._activeBusName === entry.busName)
                        this._onUpdate(this.getActiveState());
                } catch {
                    // Some players do not expose Position even when seekable.
                }
            }
        );
    }

    getActiveState() {
        if (!this._activeBusName || !this._players.has(this._activeBusName))
            return null;

        const entry = this._players.get(this._activeBusName);
        const {playerProxy, rootProxy} = entry;

        const metadata = this._unpack(this._getProp(playerProxy, 'Metadata')) || {};
        const status = this._getProp(playerProxy, 'PlaybackStatus') || 'Stopped';
        const shuffle = Boolean(this._getProp(playerProxy, 'Shuffle'));
        const loopStatus = this._getProp(playerProxy, 'LoopStatus') || 'None';
        const canGoNext = this._getProp(playerProxy, 'CanGoNext') !== false;
        const canGoPrevious = this._getProp(playerProxy, 'CanGoPrevious') !== false;
        const canSeek = this._getProp(playerProxy, 'CanSeek') !== false;

        const title = metadata['xesam:title'] || 'Unknown Track';
        const artistRaw = metadata['xesam:artist'];
        const artist = Array.isArray(artistRaw)
            ? artistRaw.join(', ')
            : (artistRaw || 'Unknown Artist');
        const artUrl = metadata['mpris:artUrl'] || '';
        const lengthUs = Number(metadata['mpris:length'] || 0);
        const trackId = metadata['mpris:trackid'] || '/org/mpris/MediaPlayer2/TrackList/NoTrack';
        const elapsedUs = status === 'Playing'
            ? Math.max(0, GLib.get_monotonic_time() - entry.positionTimestampUs)
            : 0;
        const positionUs = Math.min(
            lengthUs || Number.MAX_SAFE_INTEGER,
            entry.positionUs + elapsedUs
        );

        const identity = this._getProp(rootProxy, 'Identity') || 'Media Player';
        const desktopEntry = this._getProp(rootProxy, 'DesktopEntry') || '';

        return {
            busName: this._activeBusName,
            title,
            artist,
            artUrl,
            status,
            shuffle,
            loopStatus,
            canGoNext,
            canGoPrevious,
            canSeek,
            lengthUs,
            positionUs,
            trackId,
            identity,
            desktopEntry,
        };
    }

    _callPlayer(method, params = null) {
        const entry = this._players.get(this._activeBusName);
        if (!entry)
            return;
        try {
            entry.playerProxy.call(
                method,
                params,
                Gio.DBusCallFlags.NONE,
                -1,
                null,
                null
            );
        } catch (e) {
            logError(e, `MaterialPlayer: Failed calling ${method}`);
        }
    }

    playPause() {
        this._callPlayer('PlayPause');
    }

    next() {
        this._callPlayer('Next');
    }

    previous() {
        this._callPlayer('Previous');
    }

    toggleShuffle() {
        const entry = this._players.get(this._activeBusName);
        if (!entry)
            return;
        const current = Boolean(this._getProp(entry.playerProxy, 'Shuffle'));
        try {
            Gio.DBus.session.call(
                entry.busName,
                MPRIS_PATH,
                PROPS_IFACE,
                'Set',
                new GLib.Variant('(ssv)', [
                    MPRIS_PLAYER_IFACE,
                    'Shuffle',
                    new GLib.Variant('b', !current),
                ]),
                null,
                Gio.DBusCallFlags.NONE,
                -1,
                null,
                null
            );
        } catch (e) {
            logError(e, 'MaterialPlayer: Failed toggling Shuffle');
        }
    }

    cycleLoop() {
        const entry = this._players.get(this._activeBusName);
        if (!entry)
            return;
        const current = this._getProp(entry.playerProxy, 'LoopStatus') || 'None';
        const order = ['None', 'Playlist', 'Track'];
        const nextLoop = order[(order.indexOf(current) + 1) % order.length];
        try {
            Gio.DBus.session.call(
                entry.busName,
                MPRIS_PATH,
                PROPS_IFACE,
                'Set',
                new GLib.Variant('(ssv)', [
                    MPRIS_PLAYER_IFACE,
                    'LoopStatus',
                    new GLib.Variant('s', nextLoop),
                ]),
                null,
                Gio.DBusCallFlags.NONE,
                -1,
                null,
                null
            );
        } catch (e) {
            logError(e, 'MaterialPlayer: Failed cycling LoopStatus');
        }
    }

    seekToFraction(fraction) {
        const entry = this._players.get(this._activeBusName);
        if (!entry)
            return;
        const state = this.getActiveState();
        if (!state || !state.lengthUs || !state.canSeek)
            return;
        const clamped = Math.max(0, Math.min(1, fraction));
        const targetUs = Math.floor(clamped * state.lengthUs);
        entry.positionQueryGeneration++;
        entry.positionRequestPending = false;
        entry.positionUs = targetUs;
        entry.positionTimestampUs = GLib.get_monotonic_time();
        this._onUpdate(this.getActiveState());
        this._callPlayer(
            'SetPosition',
            new GLib.Variant('(ox)', [state.trackId, targetUs])
        );
    }

    destroy() {
        if (this._positionTimerId) {
            GLib.source_remove(this._positionTimerId);
            this._positionTimerId = 0;
        }
        if (this._nameOwnerSignalId && this._dbusProxy) {
            this._dbusProxy.disconnectSignal(this._nameOwnerSignalId);
            this._nameOwnerSignalId = null;
        }
        for (const busName of Array.from(this._players.keys()))
            this._removePlayer(busName);
    }
}
