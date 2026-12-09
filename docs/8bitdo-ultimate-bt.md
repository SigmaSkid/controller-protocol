# 8BitDo Ultimate Bluetooth (first generation)

Original Ultimate Bluetooth with charging dock, two rear paddles and a
Bluetooth/2.4 GHz switch. Not Ultimate 2, the Xbox-layout Ultimate 2.4G or BLE.

## Evidence and scope

- Wired controller firmware 1.11: mode switching, version query, 1652/1940-byte
  reads and 12-byte diagnostic responses verified on Linux, including the
  TypeScript validator: 1940 bytes, all three profiles, 246 diagnostic samples.
- Receiver firmware 1.04: mode switching verified on Linux; successful
  1652-byte reads and 24-byte diagnostic replies captured in Ultimate Software
  V1 on Windows. The receiver can initially return erased data and its response
  CRC is unreliable. Linux testing returned 25 identical erased headers in
  20 seconds. Opt-in Windows-mode initialization (0x14 sub 3, empty payload
  CRC FFFF) reproduces the Windows trace and succeeded on Linux: 1652-byte
  stable readback, three matching profiles, 267 live samples and automatic
  same-port XInput restoration. The opt-in remains until more testing.
  Controller firmware dispatch at 0x0101f02c selects mode and reloads profile
  data; receiver status 05 is not a success guarantee. Accept only stable
  initialized mode-3 readback after the command.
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
- Profile-1 P1 A/B remaps on wired firmware 1.11 and receiver firmware 1.04
  passed full staged readback, commit and independent wired readback after
  reconnect. The original mapping was restored and committed. Ordinary
  mapping edits preserve the opaque record checksum on these firmware versions.
  Both preserve the opaque record checksum and unrelated bytes, check the
  complete accessible record before staging, before committing and afterward.
  Receiver verification uses two snapshots because its CRC is unreliable.
  No calibration, factory reset, firmware modification, gyro, or extended
  macro/rumble interpretation. Other profile fields require hardware validation.

## API

Import from `@openmouse/controller-protocol/8bitdo`. The host supplies an
`UltimateBtHidTransport` with bounded exchange and send operations.
`UltimateBtSession` serializes operations, validates wired chunk CRCs and
echoed offset/length/total, and requires two matching initialized receiver
snapshots. The Bridge and frontend are separate integration steps.
The lossless `editUltimateBtProfiles` editor accepts mapping, motor level,
and raw stick/trigger range edits in enabled Windows-mode slots.
`writeProfileEdits(snapshot.raw, edits)` requires a snapshot from this same
session (1940 bytes wired, 1652 receiver), supported firmware, fresh baseline
readback, staged verification, commit and post-commit verification. The
caller must save the original snapshot before writing. A failed staging or
commit invalidates further writes in that session. The standalone guarded
P1 validator retains its independent wired-reference requirement for testing.
Only P1 A/B changes have been hardware-tested so far; the remaining
mapping choices, motor and range writes are not yet hardware-validated.

Profile slot flags and mode are decoded separately from the active slot;
values 3–6 are treated as no custom profile. Output mapping codes are raw
integers; physical face-button labels are Nintendo-layout, not Xbox output
names. Stick and trigger ranges are raw firmware units, not percentages.

## Linux hardware validation

Build the package, enter PID 6007 via the separately validated native force
feedback switch, then run `node tools/validate-ultimate-bt.mjs --out /tmp/ultimate-bt --seconds 10`.
The validator requires access to the matching hidraw and input nodes. It only
sends version, read, report-state, diagnostics and exit commands by default.
Opt-in `--receiver-windows-init` additionally sends the captured mode selector
only after detecting the erased receiver record; it may reload working profile
state. No write or commit commands are sent in normal validation. Default behavior exits and waits
up to six seconds for same-port XInput re-enumeration; `--stay` leaves config mode
active for further tests. `--extended` is wired-only. Capture folders contain
real device configuration and raw HID replies, so keep them outside the repo.

Related independent research:
- https://github.com/s8n/ultimatecontroller-rs
- https://github.com/MiguelSanzBr/8bitdo-ultimate2-linux/blob/main/docs/ULTIMATE_BT.md

Tests use an individual captured diagnostic report and synthetic profiles,
not proprietary firmware, full captures, serial numbers or personal settings.

## Experimental wired write validation

Only with explicit `--extended --expect-p1 0x1000 --write-p1 0x2000` (or reverse), wired firmware 1.11, no live diagnostics. A private baseline is saved before writing. Reconnect and validate using `--extended --expect-p1 0x2000` before restoring with the reverse arguments. If any stage fails, do not retry blindly; inspect the saved configuration and packet log. The 1652-byte transfer and commit format match the Windows trace and controller firmware dispatcher; the opaque record checksum is preserved, not recomputed. Wired forward write survived physical reconnect; reverse write passed commit and full readback and the subsequent receiver read matched the saved wired reference.

## Experimental receiver write validation

Use `--receiver-windows-init --wired-reference FILE --expect-p1 0x1000 --write-p1 0x2000` on receiver firmware 1.04, with the original 1940-byte wired reference from the same controller. The validator compares the complete standard prefix except the volatile active slot. The session checks firmware, requires two matching snapshots at each stage, and does not commit if staged reads disagree. This stricter staging check passed receiver firmware 1.04, and the changed mapping was confirmed through direct wired configuration readback before restoration. Exit verification polls the USB port even if a report-state ACK was lost; successful re-enumeration does not establish that a failed write was safe.

## Browser-native validation (no Bridge)

Run `npm run build` and `python -m http.server 8765 --bind 127.0.0.1` from
the repository root. Open http://localhost:8765/tools/validate-ultimate-bt-browser.html
in Chromium. Use one controller, close competing software, press a gamepad
button to expose it to the page, then send one handshake. The Gamepad API
preempts longer dual-rumble effects at 16 ms intervals, avoiding automatic
motor stops between individual values. Start with Linux exact 16-bit
scaling and reset; alternative scaling and stop method are diagnostic controls.
Gamepad disconnect alone is not proof; verify PID 6007 and choose the
configuration HID interface in a separate user gesture. Read profiles,
sample diagnostics, exit, and save the log. This tool is read-only by default; the separate guarded P1 write requires an explicit backup download and user confirmation. If the handshake fails, the separate native mode-switch script
may be used solely to isolate WebHID access; it is not part of the desired
browser driver. Browser timing, HID permissions and descriptor visibility
are hardware-validation targets, not established support. If an exchange
times out, reopen the device or reconnect physically before retrying.

Browser validation on Linux Brave/Chromium 158 with receiver 1.04 passed gamepad discovery, one 16 ms exact-scaled dual-rumble handshake, PID 6007 selection, firmware query, receiver initialization, 111 configuration chunks (three 1652-byte reads), 89 live diagnostic samples and return to PID 3106. No native helper or Bridge was used for this session. Browser writes and wired browser operation remain to be tested. The browser test's P1 toggle uses the general writeProfileEdits API, requires a fresh session snapshot and explicit backup confirmation, and disables writes after an uncertain result. Verify persistence after physical reconnect and restore the original mapping.

## Local configuration panel

The development-only page at `tools/ultimate-bt-local.html` uses the same browser HID transport as the validator. Serve the repository root over localhost after building. Connect explicitly, use a previously granted configuration HID interface when available, or choose it after mode switching. The Gamepad API may require physical input before exposing the controller; this is explained only during an unsuccessful connection attempt. Edit existing enabled Windows-mode profiles, including ordinary mappings, motor intensity, stick and trigger ranges; unknown mappings and all other record fields are preserved. Apply requires a backup and confirmation and uses verified staging and committed readback. Non-P1 edits are experimental. Disconnect explicitly to restore normal controller mode; closing the tab cannot guarantee a device-side exit. This is a local development tool, not a proposed generic OpenMouse controller UI. The original validator remains available.

## Additional local experimental features

Receiver 1.04 browser testing subsequently confirmed persistence of P1 B/A/RT remaps, 3/5 motor intensity, stick range 10–128 and trigger range 20–230; restoration passed. Physical response curves and wired browser operation remain to be verified.

The local panel now exposes feature flags (including the firmware-confirmed 0x1000 deadzone reduction), UTF-8 profile names, ordinary setting copying between initialized slots, and four digital-only macro records per initialized profile. Macro layout follows independent research, with 18 steps per macro and raw timing indices; actual timing units, paddle trigger identity and activation semantics are not yet established. Unrecognized or analog macros are not editable. Unknown bytes and inactive step storage are preserved. Profile creation/deletion remains blocked pending evidence for slot flags and default initialization. Diagnostics show receiver byte 23 and wired byte 10 as provisional battery values; neither is calibrated against charging/discharge behavior. All writes still use the existing full baseline/staging/commit verification and require a backup. Test one feature at a time.

### Macro firmware follow-up

Controller 1.11 decompilation confirms standard record offsets (0x010204e0), and the trigger scan (0x01023738, 0x0102a3b8) processes only the first total_cnt records. Require a contiguous active prefix. Raw trigger bits are matched before ordinary mapping (0x010202dc, 0x01020694), so the editor distinguishes Nintendo physical face labels from Xbox mapping targets. The standard execution path (0x0102581c) converts stored duration through a timer tick divisor; millisecond interpretation remains to be measured. A separate extended macro section takes precedence when enabled (0x01023a84, 0x0101ec64); its format remains read-only. Receiver log confirmed two standard macro records persisted across reconnect and removal succeeded, but actual playback was not observed. Test slow directional/neutral steps with the active profile in normal gamepad mode before claiming support.

### Browser page lifecycle and recovery

The local panel retains a cancellable beforeunload warning. On confirmed pagehide it stops diagnostics, invalidates the transport, and immediately attempts the fixed exit report on the already-open HID device. This is best effort: the browser may terminate the document or cancel the pending USB operation. Do not inject an exit into an in-flight or uncertain persistent write. Ordinary tab switching does not exit configuration mode. A restored back/forward cached page reloads rather than retaining stale HID state. The explicit Recover gamepad mode button selects an exact PID 6007 configuration interface with reports 02/81 and sends the existing exit sequence without reading or writing profiles; it works even when no Gamepad API controller is visible and no previous WebHID permission exists. Normal disconnect/recovery observes returned XInput when exposed by the browser; failure to observe it is not proof of failure because of the gamepad privacy gate. If recovery cannot send the exit, physically reconnect the device.

### Transient vibration preview

The Windows receiver USB capture contains command 8 requests `81 11 04 08 00 e8 03 ff 00` and `81 11 04 08 00 e8 03 00 ff`, followed by explicit zero-motor requests and empty command-8 responses. Controller firmware 1.11 `config_transfer_dispatch` passes subcommand, low length byte and high length byte to `stock_rumble`; no configuration save occurs. The new session API uses the captured fixed duration, levels 0–5 scaled to 0–255, and an explicit stop after a short pulse. It is serialized and guarded by the same initialized mode/firmware requirements as writes. Actual per-level intensity and wired operation still need hardware testing.

### Deadzone reduction and turbo modifiers

Controller firmware 1.11 checks the active profile feature word via 0x0101e338. Bit 0x1000 selects a radial threshold of 48 instead of 128 in Windows mode (0x0102556c; internal full-scale constant 2047), and an axis scaling constant of 1.05 instead of 1.08 (0x01024ea8; binary constants at 0x01024f50 and 0x01024f58). The official Disable Deadzone toggle therefore reduces the built-in threshold; it does not set it to zero. This flag is independent of the four editable stick-range bytes. The editor modifies only that flag and uses the existing guarded full-record write path. Physical behavior still requires testing.

Turbo (0x00800000) and auto-turbo (0x01000000) are exact modifier assignments, not ordinary output bits or macro steps. Independent protocol documentation names these values, and firmware functions 0x0101e844, 0x0101e8c8, 0x01023c74 and 0x01027328 recognize them on the Star/P1/P2 mapping offsets and select modifier modes 1/2. Restrict explicit writes to these three physical buttons. Do not infer exact repeat cadence or activation behavior from the mapping value alone. Playback is experimental; ordinary button mappings and macro codes are unchanged. Calibration, factory reset, profile initialization/deletion and extended writes remain intentionally unavailable pending validated sequences.

### Reversible profile availability (experimental)

Firmware 1.11 functions 0x010238cc, 0x01023a3c and 0x0102a254 check the slot's first 32-bit flag independently of its section contents. The editor now permits an explicit availability-only change between 0x20200911 and 0x20190000 for inactive initialized slots, preserving all section and extension bytes. All six standard section flags must already be initialized; at least one slot must remain enabled. This is intentionally not destructive deletion or creation from an erased record, nor software activation. Active slot changes are blocked because firmware can change the active index at commit. Hardware verification is pending.

Calibration commands 00 36 and 00 38 are identified at 0x0102a890; 02 37 status and 02 39 acknowledgement originate at 0x01029f00. Center calibration (0x01024d60) writes flash immediately after 16 accepted samples; the dispatcher sets calibration state even on failure. The save response is unconditional, not proof of correct calibration. The existing Windows receiver capture contains neither command, so the exact wired calibration exchange and guided behavior need a targeted capture before enabling the UI operation.

### Standard macro button combinations and stick directions

Reopened the 1.11 Ghidra export. FUN_010204e0 copies each 16-bit button mask unchanged and each digitalJoy byte into runtime storage. FUN_0102581c reads the full mask and calls FUN_01020260 for stick replacement if any step has a nonzero digitalJoy byte. FUN_01020694 ORs mapped outputs for each set physical button bit. FUN_01020260 packs left X/Y and right X/Y as four bytes: neutral 0x7f, minimum 0, maximum 0xff. Left Y min/max bits are 1/2; left X 4/8; right Y 0x10/0x20; right X 0x40/0x80. XInput encoder FUN_010213f8 inverts Y relative to these bytes. Thus standard macros can contain multiple buttons and independent eight-way full-deflection stick directions; proportional magnitudes are not supported here. Reject opposing bits on a single stick axis rather than reproduce the firmware's arbitrary priority. One non-neutral stick step enables stick replacement throughout the macro, including centered steps. Ordinary live input may still override macro output later in the report pipeline. Raw timing units and playback remain unverified. Standard writes are rejected for a wired record with an active extended macro section, because FUN_0101ec64 gives that section precedence. Receiver records do not reveal the extension; this guard is wired-only. No extended writes or calibration commands added.

### Extended configuration audit (read-only)

Rechecked controller 1.11's Ghidra export and binary literal pool. Config base 0x216cc (literal at 0x0101f438), extended macro base 0x21d40 (0x0101e558) and motor range base 0x21e48 (0x010224f8 and 0x01023e28) confirm offsets 0x674 and 0x77c. The original wired 1940-byte snapshot has all 288 extension bytes erased (FF). The decoder now exposes only section flags, macro count and motor range bytes per slot, plus the 0x8000 suppression flag. Receiver snapshots cannot determine extension state.

FUN_0101ec64 selects the extended macro executor on the section flag alone, not count; even an initialized empty section can prevent the standard macro executor from running. Guard standard macro edits accordingly. Extended macro records point to separately stored 10-byte frames (duration, button mask, triggers and four stick bytes; FUN_01025920). The loader calls FUN_01025a60 to read flash pages. Commands 0x102/0x103/0x104 access that storage; 0x103 writes and 0x104 erases physical flash sectors, so do not enable these from the UI without verified allocation and backups. No flash-storage commands are sent.

FUN_01023dec selects the extended motor path when the profile and extension flags both match 0x20200911, bypassing ordinary level scaling. FUN_01022490 uses signed integer division (FUN_01018240 wraps unsigned division FUN_01018214) for input / 255 BEFORE multiplying by max-minus-min; the result is 0 for 0..254 and 1 for 255. This suggests effectively two nonzero intensity endpoints rather than smooth scaling, subject to the input threshold and motor floor of 40. Hardware effect is unverified. Suppression bit 0x8000 is only consulted on this extended path (FUN_0102ae18). Do not initialize the extension or expose misleading range sliders. Refuse edits to ordinary vibration if a known extended record overrides it. The current write codec remains limited to the standard 1652-byte record, so no extension writes are introduced.
