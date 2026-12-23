# CLAUDE.md — soundbase-plugin-deity-theos

SoundBase plugin for Deity Theos transmitters and receivers, controlled over Bluetooth LE.

## Layout

- `main.js` — shell bootstrap. Never edit.
- `adapter.js` — contract-facing: `discoverDevices`, `createMonitoringAdapter`. Simulated units are
  listed as `sim:<model>` devices.
- `driver/protocol.js` — frames, blocks, value tables. Pure, no I/O.
- `driver/driver.js` — one unit: joins it as a one-node network, reads, writes. `openTcp()` for a
  simulated unit, `openBle()` for a real one.
- `driver/ble-hub.js` — owns the Bluetooth bridge child process, keeps the list of units heard
  advertising, hands out a link per unit.
- `driver/worker/theos-ble.swift` — the bridge itself (macOS, CoreBluetooth), JSON lines on stdio.
  Built to `bin/darwin/theos-ble` by `npm run build:ble`; the binary is committed.
- `driver/ble-rpc.js` — the same link shape over TCP, for simulated units.
- `driver/fake/` — the simulated unit, one per product for the "Simulated units" setting, and
  `fake-helper.mjs`, a stand-in for the bridge (`SB_DEITY_THEOS_MOCK=1`).
- `driver/models.js`, `driver/layouts.js` — products and cards; `npm run build:manifest` writes them
  into `soundbase-plugin.json`.

## Working rules

- Keep the working copy and `node_modules` outside iCloud Drive.
- `npm test` is offline and must stay green.
- A write sends a new block with the default values in `driver/protocol.js` and the one field changed,
  or for switches the block last read. Do not "tidy" the defaults.
- Settings are drop-downs with readable labels. No meter tick labels.
- Before shipping a card or layout change, reload the plugin in SoundBase and look at the card.
- No device research notes, bench details or personal information in this repository.

## Bluetooth

- macOS only lets a process use Bluetooth when the app that started it declares Bluetooth use.
  SoundBase does; a terminal or an editor usually does not, and the bridge is then killed on start.
  So the radio can only be exercised inside SoundBase; everything else is tested with the stand-in.
- Units are identified by the address in their advertisement, not by the macOS peripheral id.

## Not done

- Nothing has been run on hardware.
- Windows: no bridge.
