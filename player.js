import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import Soup from 'gi://Soup?version=3.0';

const artworkSession = new Soup.Session();
const PLAY_BUTTON_TONES = [
    'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink',
];
const ACCENT_COLORS = {
    red: [242 / 255, 184 / 255, 181 / 255],
    orange: [255 / 255, 221 / 255, 182 / 255],
    yellow: [243 / 255, 229 / 255, 171 / 255],
    green: [183 / 255, 228 / 255, 199 / 255],
    cyan: [176 / 255, 233 / 255, 228 / 255],
    blue: [184 / 255, 199 / 255, 255 / 255],
    purple: [208 / 255, 188 / 255, 255 / 255],
    pink: [245 / 255, 213 / 255, 235 / 255],
};

export const MaterialPlayerWidget = GObject.registerClass(
class MaterialPlayerWidget extends St.Widget {
    _init(mprisManager, lockScreen = false, quickSettings = false, extensionPath = '', notificationPanel = false) {
        const styleClasses = ['material-player-card'];
        if (lockScreen)
            styleClasses.push('material-player-card-lock-screen');
        if (quickSettings)
            styleClasses.push('material-player-card-quick-settings');
        if (notificationPanel)
            styleClasses.push('material-player-card-notification');

        super._init({
            style_class: styleClasses.join(' '),
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            reactive: true,
            visible: false,
        });

        this._mpris = mprisManager;
        this._extensionPath = extensionPath;
        this._state = null;
        this._isDragging = false;
        this._dragFraction = 0;
        this._wavePhase = 0;
        this._timerId = 0;
        this._lastTimerTickUs = 0;
        this._currentArtUrl = null;
        this._artworkGeneration = 0;
        this._artworkCancellable = null;
        this._accentColor = ACCENT_COLORS.yellow;

        // Background album art layer
        this._bgBox = new St.Widget({
            style_class: 'material-player-bg',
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

        this.connect('destroy', () => {
            this._stopTimer();
            this._cancelArtworkLoad();
        });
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

        this._devicePill = new St.BoxLayout({
            style_class: 'material-player-device-pill',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._deviceIcon = new St.Icon({
            style_class: 'material-player-device-icon',
            icon_name: 'computer-symbolic',
        });
        this._devicePill.add_child(this._deviceIcon);
        this._deviceLabel = new St.Label({
            text: 'This device',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._deviceLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._devicePill.add_child(this._deviceLabel);
        topRow.add_child(this._devicePill);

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
            x_expand: true,
        });
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._titleLabel.clutter_text.line_wrap = false;

        this._artistLabel = new St.Label({
            style_class: 'material-player-artist',
            text: '',
            x_expand: true,
        });
        this._artistLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._artistLabel.clutter_text.line_wrap = false;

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
            const pad = 6;
            this._dragFraction = Math.max(0, Math.min(1, (localX - pad) / (width - pad * 2)));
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
        cr.setSourceRGBA(...this._accentColor, 0.95);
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

        this._updateAppIcon(state.desktopEntry);

        if (state.artUrl !== this._currentArtUrl) {
            this._currentArtUrl = state.artUrl || '';
            if (this._currentArtUrl) {
                this._bgBox.style = `background-image: url("${this._currentArtUrl}");`;
                this._loadArtworkTone(this._currentArtUrl);
            } else {
                this._bgBox.style = '';
                this._cancelArtworkLoad();
                this._setPlayButtonTone('yellow');
            }
        }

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

    setHideOutputDevice(hidden) {
        if (this._devicePill)
            this._devicePill.visible = !hidden;
    }

    setAudioOutput(device) {
        const output = device ?? {
            name: 'This PC',
            kind: 'computer',
            iconName: 'computer-symbolic',
        };
        this._deviceLabel.text = output.name || 'This PC';

        if (output.kind === 'earbuds' && this._extensionPath) {
            const iconFile = Gio.File.new_for_path(
                GLib.build_filenamev([this._extensionPath, 'icons', 'earbuds-symbolic.svg'])
            );
            this._deviceIcon.gicon = new Gio.FileIcon({file: iconFile});
            this._deviceIcon.icon_name = null;
        } else {
            this._deviceIcon.gicon = null;
            this._deviceIcon.icon_name = output.iconName || 'computer-symbolic';
        }
    }

    setGoogleSansEnabled(enabled) {
        const fontStyle = enabled ? 'font-family: "Google Sans Flex";' : '';
        for (const label of [this._titleLabel, this._artistLabel, this._deviceLabel]) {
            label.style = fontStyle;
            label.queue_relayout();
        }
    }

    _cancelArtworkLoad() {
        this._artworkGeneration++;
        this._artworkCancellable?.cancel();
        this._artworkCancellable = null;
    }

    _loadArtworkTone(uri) {
        this._cancelArtworkLoad();
        const generation = this._artworkGeneration;
        const cancellable = new Gio.Cancellable();
        this._artworkCancellable = cancellable;

        const decode = (stream) => {
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                stream,
                32,
                32,
                true,
                cancellable,
                (_source, result) => {
                    try {
                        const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(result);
                        if (generation === this._artworkGeneration)
                            this._setPlayButtonTone(this._dominantArtworkTone(pixbuf));
                    } catch {
                        if (generation === this._artworkGeneration)
                            this._setPlayButtonTone('yellow');
                    }
                }
            );
        };

        if (/^https?:\/\//i.test(uri)) {
            const message = Soup.Message.new('GET', uri);
            if (!message) {
                this._setPlayButtonTone('yellow');
                return;
            }
            artworkSession.send_and_read_async(
                message,
                GLib.PRIORITY_DEFAULT,
                cancellable,
                (session, result) => {
                    try {
                        const bytes = session.send_and_read_finish(result);
                        if (message.get_status() < 200 || message.get_status() >= 300)
                            throw new Error(`Artwork request returned ${message.get_status()}`);
                        decode(Gio.MemoryInputStream.new_from_bytes(bytes));
                    } catch {
                        if (generation === this._artworkGeneration)
                            this._setPlayButtonTone('yellow');
                    }
                }
            );
            return;
        }

        const file = uri.startsWith('file:')
            ? Gio.File.new_for_uri(uri)
            : Gio.File.new_for_path(uri);
        file.read_async(GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
            try {
                decode(source.read_finish(result));
            } catch {
                if (generation === this._artworkGeneration)
                    this._setPlayButtonTone('yellow');
            }
        });
    }

    _dominantArtworkTone(pixbuf) {
        const weights = Object.fromEntries(PLAY_BUTTON_TONES.map(tone => [tone, 0]));
        const pixels = pixbuf.get_pixels();
        const channels = pixbuf.get_n_channels();
        const rowstride = pixbuf.get_rowstride();
        const width = pixbuf.get_width();
        const height = pixbuf.get_height();
        let coloredPixels = 0;

        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const offset = y * rowstride + x * channels;
                const red = pixels[offset] / 255;
                const green = pixels[offset + 1] / 255;
                const blue = pixels[offset + 2] / 255;
                const max = Math.max(red, green, blue);
                const min = Math.min(red, green, blue);
                const delta = max - min;
                const saturation = max === 0 ? 0 : delta / max;
                if (saturation < 0.15 || max < 0.14)
                    continue;

                let hue = 0;
                if (delta !== 0) {
                    if (max === red)
                        hue = 60 * (((green - blue) / delta) % 6);
                    else if (max === green)
                        hue = 60 * ((blue - red) / delta + 2);
                    else
                        hue = 60 * ((red - green) / delta + 4);
                }
                if (hue < 0)
                    hue += 360;

                let tone;
                if (hue < 15 || hue >= 345)
                    tone = 'red';
                else if (hue < 45)
                    tone = 'orange';
                else if (hue < 70)
                    tone = 'yellow';
                else if (hue < 165)
                    tone = 'green';
                else if (hue < 200)
                    tone = 'cyan';
                else if (hue < 255)
                    tone = 'blue';
                else if (hue < 315)
                    tone = 'purple';
                else
                    tone = 'pink';

                weights[tone]++;
                coloredPixels++;
            }
        }

        if (coloredPixels < width * height * 0.18)
            return 'yellow';

        return PLAY_BUTTON_TONES.reduce(
            (dominant, tone) => weights[tone] > weights[dominant] ? tone : dominant,
            'yellow'
        );
    }

    _setPlayButtonTone(tone) {
        for (const existingTone of PLAY_BUTTON_TONES)
            this.remove_style_class_name(`tone-${existingTone}`);
        this.add_style_class_name(`tone-${tone}`);
        this._accentColor = ACCENT_COLORS[tone] ?? ACCENT_COLORS.yellow;
        this._progressArea.queue_repaint();
    }

    _updateAppIcon(desktopEntry) {
        let appIcon = null;
        if (desktopEntry) {
            const appKey = desktopEntry.toLowerCase().replace(/\.desktop$/, '');
            const appInfo = Gio.AppInfo.get_all().find(info => {
                const appId = (info.get_id() || '').toLowerCase().replace(/\.desktop$/, '');
                return appId === appKey ||
                    appId.startsWith(`${appKey}_`) ||
                    appId.startsWith(`${appKey}-`);
            });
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

    _startTimer() {
        if (this._timerId)
            return;
        this._lastTimerTickUs = GLib.get_monotonic_time();
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 33, () => {
            if (!this._state || this._state.status !== 'Playing') {
                this._timerId = 0;
                return GLib.SOURCE_REMOVE;
            }

            const nowUs = GLib.get_monotonic_time();
            const elapsedUs = Math.max(0, nowUs - this._lastTimerTickUs);
            this._lastTimerTickUs = nowUs;
            if (!this._isDragging) {
                this._state.positionUs += elapsedUs;
                if (this._state.lengthUs > 0)
                    this._state.positionUs = Math.min(this._state.positionUs, this._state.lengthUs);
                this._wavePhase += elapsedUs / 1000000 * 0.9;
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
