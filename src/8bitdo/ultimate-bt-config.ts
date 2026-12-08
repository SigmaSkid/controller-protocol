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

/** Ordinary Xbox-position output codes. Physical face buttons retain the
 * Nintendo labels used by ULTIMATE_BT_PHYSICAL_BUTTONS. Turbo, combined
 * outputs and macro triggers are deliberately not exposed by this editor. */
export const ULTIMATE_BT_BASIC_OUTPUT_CODES = {
  none: 0, plus: 1, L3: 2, R3: 4, minus: 8, X: 0x10, Y: 0x20,
  right: 0x40, left: 0x80, down: 0x100, up: 0x200,
  L: 0x400, R: 0x800, B: 0x1000, A: 0x2000, ZL: 0x4000, ZR: 0x8000,
  menu: 0x10000, home: 0x20000,
} as const;
export type UltimateBtBasicOutput = keyof typeof ULTIMATE_BT_BASIC_OUTPUT_CODES;

export interface UltimateBtRawRange { start: number; end: number }
export interface UltimateBtProfileEdit {
  /** Zero-based slot. Only enabled, initialized profiles may be edited. */
  profile: number;
  mappings?: Partial<Record<UltimateBtPhysicalButton, UltimateBtBasicOutput>>;
  /** Vendor UI intensity levels 0 through 5, represented as floats 0..1. */
  vibration?: Partial<Record<"left" | "right", number>>;
  /** Native firmware units (0..128), not percentages. */
  sticks?: Partial<Record<"left" | "right", UltimateBtRawRange>>;
  /** Native firmware units (0..255), not percentages. */
  triggers?: Partial<Record<"left" | "right", UltimateBtRawRange>>;
}
function assertKeys(value: object, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new RangeError("Unknown profile edit field");
}

/** Copy-on-write edits to documented fields only. Unknown bytes, disabled
 * sections, macros, profile flags, mode, checksum and extension are preserved.
 * Mapping writes are hardware-verified for P1 A/B; other field writes still
 * require hardware validation. No profile creation/deletion or mode switching. */
export function editUltimateBtProfiles(data: Uint8Array, edits: readonly UltimateBtProfileEdit[]): Uint8Array {
  const config = parseUltimateBtConfiguration(data), v = view(config.raw);
  if (config.gamepadMode !== 3) throw new RangeError("Only Windows-mode profiles are supported");
  for (const edit of edits) {
    assertKeys(edit, ["profile", "mappings", "vibration", "sticks", "triggers"]);
    const i = edit.profile;
    if (!Number.isInteger(i) || i < 0 || i > 2 || config.profiles[i].state !== "enabled") {
      throw new RangeError("Profile is not enabled");
    }
    const flags = config.profiles[i].sectionFlags;
    const requireSection = (section: "mapping" | "vibration" | "sticks" | "triggers") => {
      if (flags[section] !== ULTIMATE_BT_PROFILE_ENABLED) throw new RangeError("Profile section is not initialized");
    };
    if (edit.mappings !== undefined) {
      requireSection("mapping");
      assertKeys(edit.mappings, ULTIMATE_BT_PHYSICAL_BUTTONS);
      for (const [button, code] of Object.entries(edit.mappings)) {
        if (!Object.hasOwn(ULTIMATE_BT_BASIC_OUTPUT_CODES, code)) throw new RangeError("Unsupported mapping output");
        v.setUint32(228 + 84 * i + 4 * ULTIMATE_BT_PHYSICAL_BUTTONS.indexOf(button as UltimateBtPhysicalButton),
          ULTIMATE_BT_BASIC_OUTPUT_CODES[code], true);
      }
    }
    if (edit.vibration !== undefined) {
      requireSection("vibration");
      assertKeys(edit.vibration, ["left", "right"]);
      for (const side of ["left", "right"] as const) {
        const level = edit.vibration[side];
        if (level === undefined) continue;
        if (!Number.isInteger(level) || level < 0 || level > 5) throw new RangeError("Invalid vibration level");
        v.setFloat32(120 + 12 * i + (side === "right" ? 4 : 0), level / 5, true);
      }
    }
    for (const section of ["sticks", "triggers"] as const) {
      const ranges = edit[section];
      if (ranges === undefined) continue;
      requireSection(section);
      assertKeys(ranges, ["left", "right"]);
      const maximum = section === "sticks" ? 128 : 255;
      const base = (section === "sticks" ? 156 : 180) + 8 * i;
      for (const side of ["left", "right"] as const) {
        const range = ranges[side];
        if (range === undefined) continue;
        assertKeys(range, ["start", "end"]);
        if (!Number.isInteger(range.start) || !Number.isInteger(range.end) ||
            range.start < 0 || range.end > maximum || range.start >= range.end) {
          throw new RangeError("Invalid analog range");
        }
        const offset = base + (side === "right" ? 2 : 0);
        config.raw[offset] = range.start;
        config.raw[offset + 1] = range.end;
      }
    }
  }
  return config.raw;
}
