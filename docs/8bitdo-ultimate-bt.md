# 8BitDo Ultimate Bluetooth (first generation)

Original Ultimate Bluetooth with charging dock, two rear paddles and a
Bluetooth/2.4 GHz switch. Not Ultimate 2, the Xbox-layout Ultimate 2.4G or BLE.

## Evidence and scope

- Wired controller firmware 1.11: mode switching, version query, 1652/1940-byte
  reads and 12-byte diagnostic responses verified on Linux.
- Receiver firmware 1.04: mode switching verified on Linux; successful
  1652-byte reads and 24-byte diagnostic replies captured in Ultimate Software
  V1 on Windows. The receiver can initially return erased data and its response
  CRC is unreliable. Delayed retries still need Linux hardware validation.
  Unknown command 0x14 is not sent.
- Both transports re-enumerate from 2dc8:3106 to 2dc8:6007. Receiver idle 3109
  is not a controller configuration endpoint. Product strings and provenance
  matter because PIDs are shared; do not identify a device by PID alone.
- Native host mode switch: play the five rumble pairs at roughly 16 ms intervals
  via XInput/evdev (Linux xpad magnitudes shifted left by 8). Observe same-port
  re-enumeration, retry at most three times. No driver detachment required in
  our hardware tests. The protocol package does not control USB devices.
- Use an exclusive HID handle that includes the report ID in both directions.
  On Linux keep a matching input node open. WebHID's report ID is separate from
  its payload; adapters must add/remove the report ID accordingly.
- The captured software exit command is available, but a successful native
  exit must be verified by observing XInput re-enumeration. Reconnect if needed.
- Wired diagnostics expose a battery candidate. Charging state, discharge
  behavior, and receiver telemetry are not established. Diagnostic axes are
  eight-bit, not raw Hall sensor readings.
- No persistent writes, calibration, factory reset, firmware modification,
  gyro, or extended macro/rumble interpretation. The pure mapping edit helper
  is for developing lossless record edits, not sending them. Record checksum
  is opaque. Preserve unknown bytes.

## API

Import from `@openmouse/controller-protocol/8bitdo`. The host supplies an
`UltimateBtHidTransport` with bounded exchange and send operations.
`UltimateBtSession` serializes operations, validates wired chunk CRCs and
echoed offset/length/total, and requires two matching initialized receiver
snapshots. The Bridge and frontend are separate integration steps.

Profile slot flags and mode are decoded separately from the active slot;
values 3–6 are treated as no custom profile. Output mapping codes are raw
integers; physical face-button labels are Nintendo-layout, not Xbox output
names. Stick and trigger ranges are raw firmware units, not percentages.

## Linux hardware validation

Build the package, enter PID 6007 via the separately validated native force
feedback switch, then run `node tools/validate-ultimate-bt.mjs --out /tmp/ultimate-bt --seconds 10`.
The validator requires access to the matching hidraw and input nodes. It only
sends version, read, report-state, diagnostics and exit commands. Default
behavior exits to XInput (verify enumeration); `--stay` leaves config mode
active for further tests. `--extended` is wired-only. Capture folders contain
real device configuration and raw HID replies, so keep them outside the repo.

Related independent research:
- https://github.com/s8n/ultimatecontroller-rs
- https://github.com/MiguelSanzBr/8bitdo-ultimate2-linux/blob/main/docs/ULTIMATE_BT.md

Tests use an individual captured diagnostic report and synthetic profiles,
not proprietary firmware, full captures, serial numbers or personal settings.
