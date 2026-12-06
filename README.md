<div align="center">

# **Material Player**
Google's Material Expressive-style player extension for GNOME.
</div>

## Features
- ⏯️ Bring the player to the quick settings panel or leave it on the notification panel.
- 🔒 Bring the player to the lock screen.
- 🗛 Google Sans Flex font support.
- 🤝 Support integration with [Material Panel](https://github.com/fayyeon/material-panel).

## Install

Clone the repository into your GNOME Shell extensions directory, compile the settings schema, then enable the extension:

```sh
mkdir -p "$HOME/.local/share/gnome-shell/extensions"
git clone https://github.com/fayyeon/material-player.git \
  "$HOME/.local/share/gnome-shell/extensions/material-player@fayyeon.github.io"
glib-compile-schemas \
  "$HOME/.local/share/gnome-shell/extensions/material-player@fayyeon.github.io/schemas"
gnome-extensions enable material-player@fayyeon.github.io
```

Reload the shell by signing out and login back to load the extension. Open GNOME Extensions and select **Material Player** to configure it. Supports GNOME Shell 45–51.

## Files

- `extension.js` adds the player to GNOME Shell and manages its panel, Quick Settings, and lock-screen placement.
- `player.js` builds the player card, album-art colors, audio-output indicator, playback controls, and seek bar.
- `mpris.js` reads playback metadata and sends media controls through MPRIS.
- `prefs.js` provides the extension settings page.
- `schemas/org.gnome.shell.extensions.material-player.gschema.xml` defines the saved settings.
- `stylesheet.css` styles the player and its controls.
- `metadata.json` contains the extension ID and GNOME Shell compatibility list.
- `icons/earbuds-symbolic.svg` supplies the output icon.
- `fonts/GoogleSansFlex-VF.ttf` and `fonts/OFL.txt` provide the optional Google Sans Flex typeface and its license.

## License
Licensed under the [GNU General Public License v3.0](LICENSE).
