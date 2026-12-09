/** First-generation Ultimate Bluetooth, wired and dedicated receiver.
 * Report arrays include the report ID. Persistent writes are experimental.
 */
export const ULTIMATE_BT_VENDOR_ID = 0x2dc8;
export const ULTIMATE_BT_XINPUT_PID = 0x3106;
export const ULTIMATE_BT_CONFIG_PID = 0x6007;
export const ULTIMATE_BT_IDLE_PID = 0x3109;
export const ULTIMATE_BT_CONFIG_SIZE = 1652;
export const ULTIMATE_BT_EXTENDED_SIZE = 1940;
export const ULTIMATE_BT_CHUNK_SIZE = 45;
export type UltimateBtTransportKind = "wired" | "receiver";
export type UltimateBtDeviceMode = "gamepad" | "config" | "idle";

/** Product strings distinguish the tested transports; shared IDs alone are insufficient. */
export function identifyUltimateBtDevice(vendorId: number, productId: number, productName: string):
  { transport: UltimateBtTransportKind; mode: UltimateBtDeviceMode } | undefined {
  if (vendorId !== ULTIMATE_BT_VENDOR_ID) return undefined;
  const name = productName.trim().replace(/^8BitDo\s+/i, "").toLowerCase();
  const transport = name === "ultimate controller" ? "wired" :
    name === "ultimate wireless controller" ? "receiver" : undefined;
  if (!transport) return undefined;
  if (productId === ULTIMATE_BT_XINPUT_PID) return { transport, mode: "gamepad" };
  if (productId === ULTIMATE_BT_CONFIG_PID) return { transport, mode: "config" };
  if (productId === ULTIMATE_BT_IDLE_PID && transport === "receiver") return { transport, mode: "idle" };
  return undefined;
}

/** Motor bytes, not evdev magnitudes. Native host sends at ~16 ms intervals. */
export const ULTIMATE_BT_RUMBLE_KNOCK = [[1, 0], [0, 1], [1, 1], [5, 1], [0, 0]] as const;

export function ultimateBtCrc16(data: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xa001 : 0);
  }
  return crc;
}

function view(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}
function fixed(prefix: readonly number[]): Uint8Array {
  const report = new Uint8Array(64); report.set(prefix); return report;
}
export function buildUltimateBtVersionRequest(): Uint8Array { return fixed([0x81, 5, 0, 0x21, 1]); }
export function buildUltimateBtExitRequest(): Uint8Array { return fixed([0x81, 5, 0, 0x51, 2]); }

/** Captured Windows configuration-mode selection (0x14, sub 3).
 * Experimental on the receiver; this may reload the working profile state.
 * CRC field is FFFF for the empty payload, exactly as observed. */
export function buildUltimateBtReceiverWindowsModeRequest(): Uint8Array {
  return build(0x14, 3, new Uint8Array(), 0, 0, true);
}

/** Both status types are possible; 0x05 is not proof of success. */
export function parseUltimateBtReceiverModeStatus(report: Uint8Array): 4 | 5 | undefined {
  if (report.length !== 64 || report[0] !== 2 || report[1] !== 4 ||
      (report[2] !== 4 && report[2] !== 5) || report[3] !== 0 ||
      view(report).getUint16(4, true) !== 0x14 || view(report).getUint16(6, true) !== 0) return undefined;
  return report[2];
}

function build(command: number, sub: number, data: Uint8Array, total: number, offset: number, crc: boolean): Uint8Array {
  const out = fixed([0x81, 17 + data.length, 4]), v = view(out);
  v.setUint16(3, command, true); v.setUint16(5, sub, true);
  v.setUint16(7, data.length, true); v.setUint16(9, crc ? ultimateBtCrc16(data) : 0, true);
  v.setUint32(11, total, true); v.setUint32(15, offset, true); out.set(data, 19);
  return out;
}
export function buildUltimateBtReportStateRequest(enabled: boolean): Uint8Array {
  return build(7, enabled ? 1 : 0, new Uint8Array(), 0, 0, false);
}
/** Transient configuration-mode motor test. Command 8 overloads the two
 * length bytes as motor magnitudes and subcommand as a duration. The
 * Windows capture uses 1000 and sends a zero-motor report to stop.
 * Restrict to the observed duration and bounded 8-bit motor values. */
export function buildUltimateBtVibrationPreviewRequest(left: number, right: number): Uint8Array {
  if (![left, right].every(n => Number.isInteger(n) && n >= 0 && n <= 255))
    throw new RangeError("Invalid vibration preview magnitude");
  return fixed([0x81, 0x11, 0x04, 0x08, 0x00, 0xe8, 0x03, left, right]);
}
export function buildUltimateBtDiagnosticRequest(): Uint8Array {
  return build(3, 0x15, new Uint8Array(), 0, 0, false);
}
export function buildUltimateBtReadRequest(kind: UltimateBtTransportKind, total: number, offset: number, length: number): Uint8Array {
  if (![20, 1652, 1940].includes(total) || !Number.isInteger(offset) || !Number.isInteger(length) ||
      offset < 0 || length < 1 || length > 45 || offset + length > total ||
      (kind === "receiver" && total === 1940)) throw new RangeError("Invalid Ultimate Bluetooth read range");
  const data = new Uint8Array(length);
  // Windows receiver capture uses CC padding; wired capture uses zero.
  if (kind === "receiver") data.fill(0xcc);
  return build(2, 0, data, total, offset, true);
}
/** Transfer only the standard record, never the extended region. */
export function buildUltimateBtWriteRequest(offset: number, data: Uint8Array): Uint8Array {
  if (!Number.isInteger(offset) || offset < 0 || data.length < 1 ||
      data.length > ULTIMATE_BT_CHUNK_SIZE || offset + data.length > ULTIMATE_BT_CONFIG_SIZE) {
    throw new RangeError("Invalid Ultimate Bluetooth write range");
  }
  return build(1, 0, data, ULTIMATE_BT_CONFIG_SIZE, offset, true);
}

export function buildUltimateBtCommitRequest(): Uint8Array {
  return build(6, 0x15, new Uint8Array(), 0, 0, false);
}

export function parseUltimateBtVersion(report: Uint8Array, kind: UltimateBtTransportKind) {
  if (report.length !== 64 || report[0] !== 2 || report[1] !== 0x22) throw new RangeError("Invalid version response");
  return { firmware: view(report).getUint16(2, true), beta: report[4],
    target: kind === "wired" ? "controller" as const : "receiver" as const,
    ...(kind === "wired" ? { colorway: report[6] } : {}) };
}
export interface UltimateBtResponse {
  command: number; total: number; offset: number; crc: number; crcValid: boolean; data: Uint8Array;
}
export function parseUltimateBtResponse(report: Uint8Array): UltimateBtResponse | undefined {
  if (report.length !== 64 || report[0] !== 2 || report[1] !== 4 || report[2] !== 4 || report[3] !== 0) return undefined;
  const v = view(report), length = v.getUint16(6, true);
  if (length > 45) return undefined;
  const crc = v.getUint16(8, true), data = Uint8Array.from(report.subarray(18, 18 + length));
  return { command: v.getUint16(4, true), total: v.getUint32(10, true), offset: v.getUint32(14, true),
    crc, crcValid: crc === ultimateBtCrc16(data), data };
}
export function parseUltimateBtDiagnostics(response: UltimateBtResponse, kind: UltimateBtTransportKind) {
  const d = response.data;
  if (response.command !== 3 || d.length !== (kind === "wired" ? 12 : 24) ||
      (kind === "wired" && !response.crcValid)) throw new RangeError("Invalid diagnostic response");
  const rawButtonMask = view(d).getUint32(0, true);
  return { rawButtonMask, buttonMask: (rawButtonMask & ~0x20000000) >>> 0,
    // These physical paddle codes are documented independently; not individually labelled in our capture.
    p1: (rawButtonMask & 0x04000000) !== 0, p2: (rawButtonMask & 0x02000000) !== 0,
    leftStick: { x: d[4], y: d[5] }, rightStick: { x: d[6], y: d[7] },
    rightTrigger: d[8], leftTrigger: d[9],
    ...(kind === "wired" && d[10] <= 100 ? { reportedBatteryPercent: d[10] } : {}),
    // Byte 23 was 100 in receiver captures. Its semantics have not been
    // established across charge levels; never report it as verified battery.
    ...(kind === "receiver" && d[23] <= 100 ? { receiverBatteryCandidatePercent: d[23] } : {}),
    extra: d.slice(10), crcValid: response.crcValid };
}
