<div align="center">

<img src="docs/screenshots/banner.jpg" alt="SmartMood: six lamps, each lit in the color of its own mood, next to the Auracover window" width="100%">

# Auracover

**Your lights hear the music. When it stops, they read the room.**

[![Windows](https://img.shields.io/badge/Windows-10%20·%2011-2f6bff?style=flat-square)](#install)
[![Protocols](https://img.shields.io/badge/Matter%20·%20Thread%20·%20Zigbee%20·%20Wi--Fi-lamps-ff1fa0?style=flat-square)](#which-lamps-work)
[![Version](https://img.shields.io/badge/version-3.0.1-ff8a10?style=flat-square)](CHANGELOG.md)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-white?style=flat-square)](LICENSE)
[![Cloud](https://img.shields.io/badge/cloud-0-3ddc97?style=flat-square)](#privacy)

[SmartMood](#smartmood) · [Screen](#the-screen-without-edges) · [Room](#your-room-from-above) · [Lamps](#which-lamps-work) · [Install](#install) · [Inside SmartMood](#inside-smartmood) · [Development](#development)

</div>

---

Put on a heavy track and the room turns red. Switch to a piano piece and it melts into pastels. Stop the music, start a game, and the light sinks into a deep blue that stays out of your way. You did not touch a thing.

Auracover drives smart lamps straight from your PC, with no hub, no cloud and no account. It lives in the tray, finds your lamps by itself after a power cut, and carries what happens on your screen and in your speakers onto the walls.

<p align="center">
  <img src="docs/screenshots/tour.webp" alt="Screen, music, presets and the room plan in motion" width="100%">
</p>

## SmartMood

Most music lights know one trick: louder means brighter. SmartMood listens to *what kind* of music is playing, picks the palette and keeps the beat. Volume does not matter, a quiet song moves the light just as clearly as a loud one.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/music.jpg" alt="SmartMood recognized fast, aggressive music"></td>
    <td width="50%"><img src="docs/screenshots/calm.jpg" alt="SmartMood recognized quiet, slow music"></td>
  </tr>
  <tr>
    <td align="center"><sub>Phonk at 145 beats per minute: Rage</sub></td>
    <td align="center"><sub>Quiet piano: Tender</sub></td>
  </tr>
</table>

| | Mood | When | The light |
|:-:|---|---|---|
| Music | **Rage** | Fast and hard | Red, flashing on every beat |
| | **Drive** | A dance beat | Neon |
| | **Groove** | Rap and thick bass | Violet with fire |
| | **Tender** | Quiet and slow | Bright pastels |
| | **Ambient** | No beat at all | Cold steel |
| No music | **Game** | Hands busy, the PC makes sounds | Deep blue, loud sounds a touch brighter |
| | **Work** | Hands busy, silence | Steady and cool, nothing flickers |
| | **Rest** | Hands free | Warm dusk |

Music always wins: mouse clicks, gunshots and voices are not mistaken for a song. [How it tells them apart](#inside-smartmood) is further down.

Want to be in charge? Pick up to six colors of your own and one of three effects: **Pulse** flashes on every beat, **Equalizer** gives each lamp its own band, **Wave** sends each beat from the monitor across the room.

## The screen without edges

In films, games and videos the lamps repeat the color of the picture. You decide where that color comes from:

| Algorithm | What it does | Best for |
|---|---|---|
| **Immerse** | Takes the main color of the whole picture | Films and series |
| **Focus** | Looks only at the middle of the picture | Games and close-ups |
| **Anchor** | Watches a point you place, one per lamp | A health bar, a scoreboard, a corner of the map |
| **Expand** | Each lamp continues the screen edge nearest to it | Several lamps around the monitor |

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/screen.jpg" alt="Expand: lamps on the left are blue and on the right red, as on the screen"></td>
    <td width="50%"><img src="docs/screenshots/anchor.jpg" alt="Anchor: every lamp has its own point on the screen"></td>
  </tr>
  <tr>
    <td align="center"><sub>Expand: the room continues the picture</sub></td>
    <td align="center"><sub>Anchor: every lamp has a point of its own</sub></td>
  </tr>
</table>

There are four speeds, from Calm for reading to Ultra, which reads the screen 30 times a second and matches its pace to how fast each lamp answers. On the way from red to green a lamp dips through a short dimming instead of flashing white or yellow.

## Your room, from above

Place the lamps around your desk the way they stand in real life. That decides which screen edge each lamp gets and in what order a wave travels through them.

<p align="center">
  <img src="docs/screenshots/room.jpg" alt="Room plan from above: a desk with a monitor and four lamps" width="100%">
</p>

## Color, white light and presets

Turn the knob for hue, move RGB like faders on a mixing desk. Click a single lamp and it gets a color of its own. Eleven presets are built in: Candy Land, MoonWalk, Lava Love, Dark Fantasy, Cyberpunk, King Gold, Aurora Veil, Deep Ocean, Campfire, Neon Rain, Sakura Drift. Build more in the editor from colors, fades, holds, flicker and loops.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/color.jpg" alt="A separate color for every lamp"></td>
    <td width="50%"><img src="docs/screenshots/editor.jpg" alt="Preset editor"></td>
  </tr>
  <tr>
    <td align="center"><sub>A color of its own for every lamp</sub></td>
    <td align="center"><sub>Preset editor</sub></td>
  </tr>
</table>

## Small things you get used to

- Swing a lamp in the window with the mouse. Pull it down, and the real one switches off.
- `Ctrl+Alt+P` turns the lights on and off from any app, even from inside a game.
- When the PC sleeps or shuts down, the lamps go to white light, turn off or stay as they are.
- Switched a lamp off by voice or from your phone? Auracover will not switch it back on.
- The interface speaks English and Russian: **Settings → Language**.

## Which lamps work

Any bulb or strip that can change color and connects in one of these ways:

| Connection | Supported | What you need |
|---|---|---|
| **Matter over Wi-Fi** | Any color Matter lamp, for example Yandex YNDX-00558 | The code on the lamp and Bluetooth on the PC, or a code from an app that already has the lamp |
| **Matter over Thread** | Any color Matter over Thread lamp | A Thread border router: HomePod, Nest Hub or Home Assistant |
| **Zigbee, USB stick** | IKEA, Innr, Aqara, Philips Hue and others | A stick with a Silicon Labs or Texas Instruments chip: Sonoff, SMLIGHT, ConBee |
| **Zigbee, Hue bridge** | Everything connected to the bridge | A Philips Hue bridge on the same network |
| **Zigbee2MQTT** | Everything Zigbee2MQTT sees | The address of the MQTT broker |
| **Regular 2.4 GHz Wi-Fi** | WiZ, Yeelight, LIFX, Govee, WLED | Nothing, the app finds them. Yeelight and Govee need LAN control turned on in their own app. Yeelight lights with a separate colored backlight, such as monitor light bars, are not supported yet |
| **Tuya and Smart Life** | Lamps of many brands built on Tuya | The local key of the lamp from iot.tuya.com |

<p align="center">
  <img src="docs/screenshots/add.jpg" alt="Finding regular Wi-Fi lamps on the network" width="100%">
</p>

> [!NOTE]
> Matter over Wi-Fi has been tested on a real lamp. The other protocols follow their public descriptions and have been tested against emulators. If your lamp misbehaves, open an [issue](https://github.com/A01L/auracover/issues) and attach the log: **Settings → Open the log**.

## Install

1. Download `AuracoverSetup.exe` from [Releases](https://github.com/A01L/auracover/releases) and run it. No administrator rights needed.
2. Windows may warn about an unknown publisher, because the app has no paid signature. Choose **More info → Run anyway**.
3. Add a lamp. From then on, the app starts with Windows and connects by itself.

Updates install over the old version and keep your lamps and settings.

## Inside SmartMood

SmartMood answers two questions: is music playing right now, and if not, what is the person doing? Music always comes first.

```mermaid
flowchart TD
    A[PC sound] --> B{Is it music?}
    B -- yes --> C[Character: tempo, beats, bass, noise]
    C --> D[Rage · Drive · Groove · Tender · Ambient]
    B -- no --> E{Mouse and keyboard busy?}
    E -- yes, and the PC makes sounds --> F[Game]
    E -- yes, and it is quiet --> G[Work]
    E -- no --> H[Rest]
```

### Telling music from everything else

Sound is cut into 11 ms steps, and each one goes through a Fourier transform. It counts as music if at least one of these holds:

- **Notes are being held.** Twelve times a second the app looks for narrow peaks in the spectrum and checks whether they are still in the same place a quarter of a second later. Notes stay put, a voice slides, gunshots and footsteps have hardly any peaks.
- **There is a steady beat without gaps.** The envelope of the beats is compared with itself, shifted in time. If it matches at some tempo between 62 and 186 beats per minute and the sound barely stops, that is rhythm.

Both values are multiplied by the share of time when there is any sound at all. That is why regular footsteps in a game do not become music: there is silence between them. Clicks of your real mouse and keys do not interfere either, because the app hears only what the PC plays and never uses the microphone. It takes about a second of clear evidence to decide that music is on, and four seconds to decide that it is over, so a pause inside a song survives.

### Five musical moods

Four signs add up to an energy between 0 and 1:

| Sign | Weight |
|---|---|
| Beats per second | 0.35 |
| How sharp the beats are | 0.25 |
| How much noise and distortion there is | 0.20 |
| Tempo, if it is known with confidence | 0.20 |

| Mood | Condition | Light |
|---|---|---|
| **Rage** | High energy and a tempo above 136, or very sharp beats | Red and crimson, a new color every 2 beats |
| **Drive** | High energy, a steady dance tempo | Neon, a new color every 4 beats |
| **Groove** | Medium energy, or a slow rhythm with thick bass | Violet, orange, blue |
| **Tender** | Low energy | Bright pastels flowing into each other |
| **Ambient** | Almost no beats | Steel and dark cold tones |

Volume is not part of the formula: every band is measured against its own recent peak.

### When there is no music

Twice a second the app asks Windows how long ago the mouse or keyboard was touched. The answer is a single number, seconds since the last touch. You count as busy when touches come almost without a break for several seconds, and as free after about 15–20 seconds without them. An occasional scroll does not interrupt your rest.

| Mood | Condition | Light |
|---|---|---|
| **Game** | Hands busy and the PC makes sounds | Deep blue, a touch brighter on loud sounds, at most once in 0.7 seconds |
| **Work** | Hands busy and it is quiet | Steady and cool, nothing flickers |
| **Rest** | Hands free | Warm dusk |

<p align="center">
  <img src="docs/screenshots/play.jpg" alt="SmartMood without music: a game is on, the light is deep blue" width="100%">
</p>

The mood does not twitch: a new one has to be confirmed three times in a row and then stays for at least five seconds. In the first seconds of a song the decision is made faster.

## Privacy

- A frame of the screen shrinks to 64×36 dots, and sound becomes a handful of numbers. Both live in memory for a fraction of a second and are never written to disk or sent anywhere.
- The app does not know which keys you press. There is no keyboard hook in it, only the number of seconds since the last touch.
- Windows encrypts lamp keys and bridge passwords. The Wi-Fi password is handed to the lamp during pairing and is not stored.
- Auracover does not go online. It controls lamps over your local network.

## How it works

- **One lamp, one conductor.** Each lamp has its own `Director`, which knows how fast the lamp answers and does not let commands pile up. The frame, the music, the preset clock and the mode are shared and held by `Show`.
- **One language for all protocols.** Every driver understands `set(color, seconds)` and `off()` and reports its connection. The lamp does the smooth fade itself, and if it cannot, the driver steps for it.
- **Quick to come back.** A lost lamp is noticed within seconds and searched for again, even if the router gave it a new address.
- **The lamp in the window is rendered.** It comes from Blender in layers: room, light on the walls, body, glow. The layers are combined live in the same color that was sent to the real lamp.
- **Light on the PC.** Protocol modules load only when needed. A closed window takes no memory, and capture runs only in the screen and music modes.

## Project structure

```
auracover/
├── src/                  # Main process
│   ├── main.mjs          # Window, tray, autostart, hotkey, capture
│   ├── lamps/            # Drivers: matter, wifi, tuya, hue, z2m, zigbee, and the lamp registry
│   ├── show.mjs          # All lamps together: mode, clock, frame, music
│   ├── director.mjs      # One lamp: modes, clean transitions, command pace
│   ├── zones.mjs         # Screen algorithms: which lamp looks where
│   ├── color.mjs         # Choosing a color from a frame
│   ├── audio.mjs         # Equalizer, beats, tempo, music versus speech and noise
│   ├── music.mjs         # SmartMood, palettes and effects
│   ├── scenes.mjs        # Built-in presets
│   ├── settings.mjs      # Settings and migration from older versions
│   └── i18n.mjs, ru.mjs  # Languages
├── ui-src/               # Window code: panels with liquid gaps, 3D lamps, room plan
├── ui/                   # Markup, styles, images, the Onest typeface
├── blender/              # Scenes: lamp, controls, icon, room, banner
├── build/                # Bundling and the installer
└── docs/screenshots/     # Images for this page
```

## Development

You need Windows and Node.js 22.13 or newer. Double-click `build.cmd` to install the packages, build `dist\AuracoverSetup.exe` and run it. To start the app without building an installer:

```bash
git clone https://github.com/A01L/auracover.git
cd auracover
npm ci
node node_modules/electron/install.js
npm start
```

npm install scripts are turned off in `.npmrc`, because ready-made Windows modules already come inside the packages.

Good to know:

- Comments in the code are in Russian.
- To add a Wi-Fi brand, write a class with `ping()` and `send()` in `src/lamps/wifi.mjs` and register its discovery in `FAMILIES`.
- Moods and palettes live in `MOODS` in `src/music.mjs`, presets in `SYSTEM_SCENES` in `src/scenes.mjs`.
- To add a language, copy `src/ru.mjs`, translate the values, and register it in `src/i18n.mjs`: `LANGUAGES`, `DICTIONARIES` and the word forms in `FORMS`.
- `build/notices.mjs` collects the license texts of all bundled libraries on every build. If it lists a library without its own license file, add the text to `build/licenses/`.
- Interface images are made from renders: `blender/lamp.py`, then `blender/export.py ui`.
- App data lives in `%APPDATA%\Auracover`. The `matter` folder holds the lamp keys: without it, the lamps have to be paired again.

## Author

**A01L** · [github.com/A01L](https://github.com/A01L)

Found a bug or have an idea? Open an [issue](https://github.com/A01L/auracover/issues).

## License

Copyright © 2026 A01L.

Auracover is free software under the [GNU General Public License, version 3](LICENSE). You may use, study, change and share it, also commercially. If you distribute your own version, you must publish its source code under the same license. The program comes without any warranty.

The licenses of the libraries inside are listed in `THIRD-PARTY-LICENSES.txt` next to the installed program and in **Settings → Licenses**. The [Onest](https://github.com/googlefonts/onest) typeface is distributed under the SIL OFL. Lamp brand names belong to their owners, who are not affiliated with this project.
