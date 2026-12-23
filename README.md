# SoundBase plugin: Deity Theos

Deity Theos wireless transmitters and receivers as SoundBase devices, over Bluetooth LE.

| Product | Kind | Channels |
|---|---|---|
| DBTX, DBTX+, DLTX, DXTX | transmitter | 1 |
| DRX | receiver | 1 |
| D2RX | receiver | 2 |
| D4RX | receiver | 4 |

## What a card shows

- **Transmitter:** frequency, RF and audio level, mute, sleep, RF power, gain, low cut, battery with remaining time.
- **Receiver:** per channel, frequency, RF and audio level, channel off, output, gain, battery.

## Settings

- **Transmitter:** name, mute, frequency, RF power, gain, low cut, sleep.
- **Receiver:** name; per channel, frequency, channel on/off, output, output gain.

Choices and limits (RF power steps, low cut steps, frequency and gain range) are the ones each unit reports.

## Requirements

- macOS 13 or later, with Bluetooth. Windows is not supported in this version.
- The first time the plugin searches, macOS asks whether SoundBase may use Bluetooth. Allow it.

## Connecting

Units in Bluetooth range are listed by name, model and address. Nothing is paired in macOS.

Each unit is joined to a network of its own when it is first connected. A unit that already belongs to a
network made in Sidus Audio is refused unless **Take over units from another network** is turned on in the
plugin settings; the unit is then removed from that network first, and Sidus Audio will show it as no
longer in its network.

Only one controller can be connected to a unit at a time: close Sidus Audio, or disconnect the unit there.

## Status

**This version has not been run against hardware.** It is tested against simulated units only.

## Testing on hardware

1. Install the plugin, open **Plugins**, select **Deity Theos**, **Settings**, and turn on **Diagnostic log**.
2. Switch a unit on near the computer. It should appear in the device list within a few seconds.
3. Connect it and try each setting.
4. Send back the plugin log (**Plugins**, **Deity Theos**, **Logs**). It holds every frame sent and
   received, the unit's advertised identity, and what the Bluetooth link reported on connecting.

If macOS refuses to run the Bluetooth bridge because the plugin folder was downloaded, clear the download
mark on the folder: `xattr -dr com.apple.quarantine <plugin folder>`.

## Development

```sh
npm install
npm test            # protocol, driver, adapter, Bluetooth path and manifest, all offline
npm run doctor
npm run smoke
npm run build:manifest   # after changing driver/models.js or driver/layouts.js
npm run build:ble        # rebuilds bin/darwin/theos-ble (needs the Xcode command line tools)
```
