import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

export const MaterialPlayerWidget = GObject.registerClass(
class MaterialPlayerWidget extends St.Widget {
    _init(mprisManager, lockScreen = false) {
        super._init({
            style_class: lockScreen
                ? 'material-player-card material-player-card-lock-screen'
                : 'material-player-card',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            reactive: true,
            visible: false,
        });

        this._mpris = mprisManager;
        this._state = null;
        this._isDragging = false;
        this._dragFraction = 0;
        this._wavePhase = 0;
        this._timerId = 0;
        this._artUrl = '';
        this._coverActor = null;

        // Background album art layer
        this._bgBox = new St.Widget({
            style_class: 'material-player-bg',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        this.add_child(this._bgBox);

        // Dark gradient scrim + content container
        this._scrim = new St.BoxLayout({
            style_class: 'material-player-scrim',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this.add_child(this._scrim);

        this._buildTopRow();
        this._buildMiddleRow();
        this._buildControlsRow();

        this.connect('destroy', () => this._stopTimer());
    }

    _buildTopRow() {
        const topRow = new St.BoxLayout({
            style_class: 'material-player-top-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._appIcon = new St.Icon({
            style_class: 'material-player-app-icon',
            icon_name: 'audio-x-generic-symbolic',
            icon_size: 16,
        });
        topRow.add_child(this._appIcon);

        const spacer = new St.Widget({x_expand: true});
        topRow.add_child(spacer);

        const devicePill = new St.BoxLayout({
            style_class: 'material-player-device-pill',
            y_align: Clutter.ActorAlign.CENTER,
        });
        devicePill.add_child(new St.Icon({
            style_class: 'material-player-device-icon',
            icon_name: 'audio-speakers-symbolic',
        }));
        this._deviceLabel = new St.Label({
            text: 'This device',
            y_align: Clutter.ActorAlign.CENTER,
        });
        devicePill.add_child(this._deviceLabel);
        topRow.add_child(devicePill);

        this._scrim.add_child(topRow);
    }

    _buildMiddleRow() {
        const middleRow = new St.BoxLayout({
            style_class: 'material-player-middle-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const textCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._titleLabel = new St.Label({
            style_class: 'material-player-title',
            text: '',
        });
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        this._artistLabel = new St.Label({
            style_class: 'material-player-artist',
            text: '',
        });
        this._artistLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        textCol.add_child(this._titleLabel);
        textCol.add_child(this._artistLabel);
        middleRow.add_child(textCol);

        this._playIcon = new St.Icon({
            style_class: 'material-player-play-icon',
            icon_name: 'media-playback-start-symbolic',
        });
        this._playBtn = new St.Button({
            style_class: 'material-player-play-btn',
            child: this._playIcon,
            can_focus: true,
        });
        this._playBtn.connect('clicked', () => this._mpris.playPause());
        middleRow.add_child(this._playBtn);

        this._scrim.add_child(middleRow);
    }

    _buildControlsRow() {
        const row = new St.BoxLayout({
            style_class: 'material-player-controls-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._prevBtn = this._makeCtrlButton('media-skip-backward-symbolic', () => {
            this._mpris.previous();
        });
        row.add_child(this._prevBtn);

        this._progressArea = new St.DrawingArea({
            style_class: 'material-player-progress',
            x_expand: true,
            reactive: true,
        });
        this._progressArea.connect('repaint', (area) => this._drawProgress(area));
        this._progressArea.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY ||
                !this._state || !this._state.lengthUs || !this._state.canSeek)
                return Clutter.EVENT_PROPAGATE;
            this._isDragging = true;
            this._updateDragFromEvent(event);
            return Clutter.EVENT_STOP;
        });
        this._progressArea.connect('motion-event', (_actor, event) => {
            if (!this._isDragging)
                return Clutter.EVENT_PROPAGATE;
            this._updateDragFromEvent(event);
            return Clutter.EVENT_STOP;
        });
        this._progressArea.connect('button-release-event', (_actor, event) => {
            if (!this._isDragging)
                return Clutter.EVENT_PROPAGATE;
            this._updateDragFromEvent(event);
            this._isDragging = false;
            this._mpris.seekToFraction(this._dragFraction);
            return Clutter.EVENT_STOP;
        });
        row.add_child(this._progressArea);

        this._nextBtn = this._makeCtrlButton('media-skip-forward-symbolic', () => {
            this._mpris.next();
        });
        row.add_child(this._nextBtn);

        this._shuffleBtn = this._makeCtrlButton('media-playlist-shuffle-symbolic', () => {
            this._mpris.toggleShuffle();
        });
        row.add_child(this._shuffleBtn);

        this._loopBtn = this._makeCtrlButton('media-playlist-repeat-symbolic', () => {
            this._mpris.cycleLoop();
        });
        row.add_child(this._loopBtn);

        this._scrim.add_child(row);
    }

    _makeCtrlButton(iconName, onClick) {
        const icon = new St.Icon({
            style_class: 'material-player-ctrl-icon',
            icon_name: iconName,
        });
        const btn = new St.Button({
            style_class: 'material-player-ctrl-btn',
            child: icon,
            can_focus: true,
        });
        btn.connect('clicked', onClick);
        return btn;
    }

    _updateDragFromEvent(event) {
        const [x, y] = event.get_coords();
        const [ok, localX] = this._progressArea.transform_stage_point(x, y);
        const width = this._progressArea.get_width();
        if (ok && width > 0) {
            this._dragFraction = Math.max(0, Math.min(1, localX / width));
            this._progressArea.queue_repaint();
        }
    }

    _drawProgress(area) {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        const midY = height / 2;
        const pad = 6;
        const trackW = Math.max(1, width - pad * 2);

        let fraction = 0;
        if (this._isDragging) {
            fraction = this._dragFraction;
        } else if (this._state && this._state.lengthUs > 0) {
            fraction = Math.max(0, Math.min(1, this._state.positionUs / this._state.lengthUs));
        }

        const thumbX = pad + trackW * fraction;
        const isPlaying = this._state && this._state.status === 'Playing';

        // Remaining track (straight line)
        cr.setLineWidth(2.5);
        cr.setSourceRGBA(1, 1, 1, 0.28);
        cr.moveTo(thumbX, midY);
        cr.lineTo(pad + trackW, midY);
        cr.stroke();

        // Elapsed track (squiggly wave when playing, straight when paused)
        cr.setLineWidth(3.0);
        cr.setSourceRGBA(0.95, 0.90, 0.67, 0.95);
        cr.moveTo(pad, midY);
        if (isPlaying && thumbX > pad + 2) {
            const amp = 3.2;
            const freq = 0.28;
            for (let x = pad; x <= thumbX; x += 2) {
                const y = midY + Math.sin((x - pad) * freq + this._wavePhase) * amp;
                cr.lineTo(x, y);
            }
        } else {
            cr.lineTo(thumbX, midY);
        }
        cr.stroke();

        // Vertical pill thumb
        cr.setLineWidth(3.5);
        cr.setLineCap(1); // CAIRO_LINE_CAP_ROUND
        cr.setSourceRGBA(1, 1, 1, 0.98);
        cr.moveTo(thumbX, midY - 6);
        cr.lineTo(thumbX, midY + 6);
        cr.stroke();

        cr.$dispose();
    }

    updateState(state) {
        this._state = state;

        if (!state || state.status === 'Stopped') {
            this.visible = false;
            this._stopTimer();
            return;
        }

        this.visible = true;
        this._titleLabel.text = state.title;
        this._artistLabel.text = state.artist;
        this._deviceLabel.text = state.identity || 'This device';

        this._updateAppIcon(state.desktopEntry);
        this._updateCover(state.artUrl);

        const isPlaying = state.status === 'Playing';
        this._playIcon.icon_name = isPlaying
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';

        if (isPlaying)
            this._playBtn.remove_style_class_name('paused');
        else
            this._playBtn.add_style_class_name('paused');

        this._prevBtn.reactive = state.canGoPrevious;
        this._nextBtn.reactive = state.canGoNext;

        if (state.shuffle)
            this._shuffleBtn.add_style_class_name('active');
        else
            this._shuffleBtn.remove_style_class_name('active');

        const loopIcon = this._loopBtn.child;
        if (state.loopStatus === 'Track') {
            loopIcon.icon_name = 'media-playlist-repeat-song-symbolic';
            this._loopBtn.add_style_class_name('active');
        } else if (state.loopStatus === 'Playlist') {
            loopIcon.icon_name = 'media-playlist-repeat-symbolic';
            this._loopBtn.add_style_class_name('active');
        } else {
            loopIcon.icon_name = 'media-playlist-repeat-symbolic';
            this._loopBtn.remove_style_class_name('active');
        }

        if (isPlaying)
            this._startTimer();
        else
            this._stopTimer();

        this._progressArea.queue_repaint();
    }

    _updateAppIcon(desktopEntry) {
        let appIcon = null;
        if (desktopEntry) {
            const desktopFile = desktopEntry.endsWith('.desktop')
                ? desktopEntry
                : `${desktopEntry}.desktop`;
            const appInfo = Gio.DesktopAppInfo.new(desktopFile);
            appIcon = appInfo?.get_icon() ?? null;
            if (!appIcon) {
                try {
                    appIcon = Gio.ThemedIcon.new(desktopEntry);
                } catch {
                    appIcon = null;
                }
            }
        }

        if (appIcon) {
            this._appIcon.gicon = appIcon;
            this._appIcon.icon_name = null;
        } else {
            this._appIcon.gicon = null;
            this._appIcon.icon_name = 'audio-x-generic-symbolic';
        }
    }

    _updateCover(artUrl) {
        if (artUrl === this._artUrl)
            return;

        this._artUrl = artUrl || '';
        if (this._coverActor) {
            this._coverActor.destroy();
            this._coverActor = null;
        }
        if (!this._artUrl)
            return;

        try {
            const file = this._artUrl.startsWith('/')
                ? Gio.File.new_for_path(this._artUrl)
                : Gio.File.new_for_uri(this._artUrl);
            this._coverActor = St.TextureCache.get_default().load_file_async(
                file,
                512,
                512,
                1,
                1
            );
            this._coverActor.x_expand = true;
            this._coverActor.y_expand = true;
            this._coverActor.set_content_gravity(Clutter.ContentGravity.RESIZE_ASPECT_FILL);
            this._bgBox.add_child(this._coverActor);
        } catch (error) {
            this._coverActor = null;
            logError(error, 'MaterialPlayer: Failed to load album artwork');
        }
    }

    _startTimer() {
        if (this._timerId)
            return;
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            if (!this._state || this._state.status !== 'Playing') {
                this._timerId = 0;
                return GLib.SOURCE_REMOVE;
            }
            if (!this._isDragging) {
                this._state.positionUs += 500000;
                this._wavePhase += 0.45;
                this._progressArea.queue_repaint();
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopTimer() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
    }
});
