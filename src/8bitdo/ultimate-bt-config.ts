import { ULTIMATE_BT_CONFIG_SIZE, ULTIMATE_BT_EXTENDED_SIZE } from "./ultimate-bt.js";
export const ULTIMATE_BT_PROFILE_ENABLED = 0x20200911;
export const ULTIMATE_BT_PROFILE_DISABLED = 0x20190000;
export const ULTIMATE_BT_PHYSICAL_BUTTONS = ["A", "B", "X", "Y", "L", "R", "ZL", "ZR", "L3", "R3",
  "minus", "plus", "star", "home", "up", "down", "left", "right", "P1", "P2"] as const;
export type UltimateBtPhysicalButton = typeof ULTIMATE_BT_PHYSICAL_BUTTONS[number];
export type UltimateBtProfileState = "enabled" | "disabled" | "erased" | "off";
function view(data: Uint8Array): DataView { return new DataView(data.buffer, data.byteOffset, data.byteLength); }
function state(flag: number): UltimateBtProfileState {
  switch (flag) {
    case ULTIMATE_BT_PROFILE_ENABLED: return "enabled";
    case ULTIMATE_BT_PROFILE_DISABLED: return "disabled";
    case 0xffffffff: return "erased";
    case 0: return "off";
    default: throw new RangeError("Unknown profile flag");
  }
}
export function parseUltimateBtConfigHeader(data: Uint8Array) {
  if (data.length < 20) throw new RangeError("Truncated configuration header");
  const v = view(data), profileStates = [0, 4, 8].map(o => state(v.getUint32(o, true)));
  if (!profileStates.some(s => s === "enabled" || s === "disabled")) throw new RangeError("Uninitialized configuration");
  const gamepadMode = v.getUint16(16, true), rawSlot = v.getUint16(18, true);
  if (gamepadMode > 5 || rawSlot > 6) throw new RangeError("Invalid configuration header");
  return { profileStates, storedChecksum: v.getUint32(12, true), gamepadMode, rawSlot,
    activeProfile: rawSlot < 3 ? rawSlot : null };
}
export function parseUltimateBtConfiguration(data: Uint8Array) {
  if (data.length !== ULTIMATE_BT_CONFIG_SIZE && data.length !== ULTIMATE_BT_EXTENDED_SIZE) throw new RangeError("Invalid configuration size");
  const header = parseUltimateBtConfigHeader(data), v = view(data);
  const range = (o: number) => ({ start: data[o], end: data[o + 1] });
  const profiles = header.profileStates.map((profileState, i) => {
    const r = 116 + 12 * i, s = 152 + 8 * i, t = 176 + 8 * i, f = 200 + 8 * i, m = 224 + 84 * i, a = 476 + 392 * i;
    return { state: profileState, featureBits: v.getUint32(f + 4, true),
      sectionFlags: { vibration: v.getUint32(r, true), sticks: v.getUint32(s, true), triggers: v.getUint32(t, true),
        features: v.getUint32(f, true), mapping: v.getUint32(m, true), macros: v.getUint32(a, true) },
      vibration: { left: v.getFloat32(r + 4, true), right: v.getFloat32(r + 8, true) },
      sticks: { left: range(s + 4), right: range(s + 6) },
      triggers: { left: range(t + 4), right: range(t + 6) },
      mappings: Array.from({ length: 20 }, (_, j) => v.getUint32(m + 4 + 4 * j, true)),
      macroCount: data[a + 4], rawName: Uint8Array.from(data.subarray(20 + 32 * i, 52 + 32 * i)), rawMacros: Uint8Array.from(data.subarray(a, a + 392)) };
  });
  return { ...header, profiles, raw: Uint8Array.from(data), extended: Uint8Array.from(data.subarray(ULTIMATE_BT_CONFIG_SIZE)) };
}
/** Local edit only: preserve the opaque record checksum and all unrelated bytes.
 * The experimental wired write path separately verifies staged and committed readback. */
export function editUltimateBtMapping(data: Uint8Array, profile: number, button: UltimateBtPhysicalButton, outputCode: number): Uint8Array {
  const config = parseUltimateBtConfiguration(data), index = ULTIMATE_BT_PHYSICAL_BUTTONS.indexOf(button);
  if (!Number.isInteger(profile) || profile < 0 || profile > 2 || index < 0 ||
      !Number.isInteger(outputCode) || outputCode < 0 || outputCode > 0xffffffff ||
      config.profiles[profile].state !== "enabled" || config.profiles[profile].sectionFlags.mapping !== ULTIMATE_BT_PROFILE_ENABLED) {
    throw new RangeError("Invalid mapping edit");
  }
  view(config.raw).setUint32(228 + 84 * profile + 4 * index, outputCode, true);
  return config.raw;
}
