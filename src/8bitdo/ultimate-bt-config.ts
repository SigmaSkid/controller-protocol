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
/** Profile feature flags. 0x1000 is confirmed in controller 1.11's
 * axis scaling and radial processing routines; it reduces, not eliminates,
 * the built-in Windows-mode deadzone. Preserve all unrelated bits. */
export const ULTIMATE_BT_FEATURE_BITS = {
  invertLeftX: 1, invertLeftY: 2, invertRightX: 4, invertRightY: 8,
  swapSticks: 0x10, swapTriggers: 0x80, swapLeftStickDpad: 0x100, disableDeadzone: 0x1000, fourWayDpad: 0x2000,
} as const;
export type UltimateBtFeature = keyof typeof ULTIMATE_BT_FEATURE_BITS;
/** Standard macro step. keyMask is a 16-bit physical button combination
 * (before profile remapping). digitalJoy packs four ternary axes, not
 * proportional analog values: 1/2 = left Y min/max, 4/8 = left X
 * min/max, 0x10/0x20 = right Y min/max, 0x40/0x80 = right X min/max.
 * In firmware 1.11 any nonzero digitalJoy step enables axis replacement
 * throughout the macro, including neutral steps. */
export interface UltimateBtMacroStep { timingIndex: number; keyMask: number; digitalJoy: number }
export const ULTIMATE_BT_MACRO_DIRECTIONS = {
  neutral: 0, up: 1, down: 2, left: 4, right: 8,
  upLeft: 5, upRight: 9, downLeft: 6, downRight: 10,
} as const;
export type UltimateBtMacroDirection = keyof typeof ULTIMATE_BT_MACRO_DIRECTIONS;
export function isUltimateBtMacroStepSupported(step: UltimateBtMacroStep): boolean {
  const {timingIndex,keyMask,digitalJoy}=step;
  return Number.isInteger(timingIndex) && timingIndex >= 0 && timingIndex <= 0xffff &&
    Number.isInteger(keyMask) && keyMask >= 0 && keyMask <= 0xffff &&
    Number.isInteger(digitalJoy) && digitalJoy >= 0 && digitalJoy <= 0xff &&
    [0x03,0x0c,0x30,0xc0].every(pair => (digitalJoy & pair) !== pair);
}
export interface UltimateBtMacro { trigger: number; steps: UltimateBtMacroStep[] }
function decodeName(bytes: Uint8Array): string | null {
  if (bytes.every(b => b === 0xff)) return null;
  const end = bytes.indexOf(0);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end < 0 ? bytes.length : end)); }
  catch { return null; }
}
function decodeMacros(data: Uint8Array, offset: number) {
  const v = view(data);
  return Array.from({ length: 4 }, (_, i) => {
    const o = offset + 8 + 96 * i, count = data[o + 94];
    return { trigger: v.getUint32(o, true), stepCount: count, valid: count <= 18,
      steps: Array.from({ length: Math.min(count, 18) }, (_, n) => ({
        timingIndex: v.getUint16(o + 4 + 2 * n, true),
        keyMask: v.getUint16(o + 40 + 2 * n, true),
        digitalJoy: data[o + 76 + n],
      })) };
  });
}
/** Read-only metadata from the wired record extension. Unknown flags
 * remain raw numbers rather than being interpreted as initialized. The
 * extended macro payloads live in separate flash sectors, not here. */
function decodeExtendedProfile(data: Uint8Array, slot: number) {
  if (data.length !== ULTIMATE_BT_EXTENDED_SIZE) return undefined;
  const v = view(data);
  const macro = ULTIMATE_BT_CONFIG_SIZE + slot * 88;
  const motor = ULTIMATE_BT_CONFIG_SIZE + 264 + slot * 8;
  const macroFlag = v.getUint32(macro, true);
  const motorFlag = v.getUint32(motor, true);
  return {
    macros: {
      flag: macroFlag, initialized: macroFlag === ULTIMATE_BT_PROFILE_ENABLED,
      rawCount: data[macro + 4],
      // FUN_0101ec64 selects the extended executor on the flag alone,
      // including when the count is zero. Do not edit the standard table.
      overridesStandard: macroFlag === ULTIMATE_BT_PROFILE_ENABLED,
    },
    vibration: {
      flag: motorFlag, initialized: motorFlag === ULTIMATE_BT_PROFILE_ENABLED,
      overridesStandard: motorFlag === ULTIMATE_BT_PROFILE_ENABLED,
      left: { start: data[motor + 4], end: data[motor + 5] },
      right: { start: data[motor + 6], end: data[motor + 7] },
      suppressed: (v.getUint32(204 + slot * 8, true) & 0x8000) !== 0,
    },
  };
}

export function parseUltimateBtConfiguration(data: Uint8Array) {
  if (data.length !== ULTIMATE_BT_CONFIG_SIZE && data.length !== ULTIMATE_BT_EXTENDED_SIZE) throw new RangeError("Invalid configuration size");
  const header = parseUltimateBtConfigHeader(data), v = view(data);
  const range = (o: number) => ({ start: data[o], end: data[o + 1] });
  const profiles = header.profileStates.map((profileState, i) => {
    const r = 116 + 12 * i, s = 152 + 8 * i, t = 176 + 8 * i, f = 200 + 8 * i, m = 224 + 84 * i, a = 476 + 392 * i;
    return { state: profileState, featureBits: v.getUint32(f + 4, true),
      extension: decodeExtendedProfile(data, i),
      sectionFlags: { vibration: v.getUint32(r, true), sticks: v.getUint32(s, true), triggers: v.getUint32(t, true),
        features: v.getUint32(f, true), mapping: v.getUint32(m, true), macros: v.getUint32(a, true) },
      vibration: { left: v.getFloat32(r + 4, true), right: v.getFloat32(r + 8, true) },
      sticks: { left: range(s + 4), right: range(s + 6) },
      triggers: { left: range(t + 4), right: range(t + 6) },
      mappings: Array.from({ length: 20 }, (_, j) => v.getUint32(m + 4 + 4 * j, true)),
      macroCount: data[a + 4], name: decodeName(data.subarray(20 + 32 * i, 52 + 32 * i)),
      macros: decodeMacros(data, a), rawName: Uint8Array.from(data.subarray(20 + 32 * i, 52 + 32 * i)), rawMacros: Uint8Array.from(data.subarray(a, a + 392)) };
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
 * Nintendo labels used by ULTIMATE_BT_PHYSICAL_BUTTONS. Special modifiers
 * are separate from ordinary output codes and macro step codes. */
export const ULTIMATE_BT_BASIC_OUTPUT_CODES = {
  none: 0, plus: 1, L3: 2, R3: 4, minus: 8, X: 0x10, Y: 0x20,
  right: 0x40, left: 0x80, down: 0x100, up: 0x200,
  L: 0x400, R: 0x800, B: 0x1000, A: 0x2000, ZL: 0x4000, ZR: 0x8000,
  menu: 0x10000, home: 0x20000,
} as const;
export type UltimateBtBasicOutput = keyof typeof ULTIMATE_BT_BASIC_OUTPUT_CODES;

/** Firmware 1.11 checks these exact mapping values at Star/P1/P2 only
 * (0x0101e844, 0x0101e8c8, 0x01023c74, 0x01027328).
 * These are modifier commands, not repeated A/B/etc. output assignments.
 * Playback behavior remains experimental. */
export const ULTIMATE_BT_MODIFIER_OUTPUT_CODES = { turbo: 0x00800000, autoTurbo: 0x01000000 } as const;
export const ULTIMATE_BT_MAPPING_OUTPUT_CODES = { ...ULTIMATE_BT_BASIC_OUTPUT_CODES, ...ULTIMATE_BT_MODIFIER_OUTPUT_CODES } as const;
export type UltimateBtMappingOutput = keyof typeof ULTIMATE_BT_MAPPING_OUTPUT_CODES;
export function isUltimateBtMappingOutputAllowed(button: UltimateBtPhysicalButton, output: string): output is UltimateBtMappingOutput {
  return ULTIMATE_BT_PHYSICAL_BUTTONS.includes(button) &&
    (Object.hasOwn(ULTIMATE_BT_BASIC_OUTPUT_CODES, output) ||
      (Object.hasOwn(ULTIMATE_BT_MODIFIER_OUTPUT_CODES, output) && (button === "star" || button === "P1" || button === "P2")));
}

export interface UltimateBtRawRange { start: number; end: number }
export interface UltimateBtProfileEdit {
  /** Zero-based slot. Ordinary edits require enabled, initialized profiles. */
  profile: number;
  /** Reversible slot availability, not creation/deletion. Inactive slots
   * only; enabling requires all standard sections already initialized. */
  enabled?: boolean;
  mappings?: Partial<Record<UltimateBtPhysicalButton, UltimateBtMappingOutput>>;
  /** Vendor UI intensity levels 0 through 5, represented as floats 0..1. */
  vibration?: Partial<Record<"left" | "right", number>>;
  /** Native firmware units (0..128), not percentages. */
  sticks?: Partial<Record<"left" | "right", UltimateBtRawRange>>;
  /** Native firmware units (0..255), not percentages. */
  triggers?: Partial<Record<"left" | "right", UltimateBtRawRange>>;
  /** Experimental; unknown feature bits are retained. */
  features?: Partial<Record<UltimateBtFeature, boolean>>;
  /** Experimental UTF-8 name; at most 31 bytes, no embedded NUL. */
  name?: string;
  /** Copy known editable standard sections from another initialized slot.
   * Does not copy the slot flag, name, macro data, or opaque extension. */
  copyFrom?: number;
  /** Experimental standard macros: combined digital buttons and full-deflection stick directions. Raw timing indices. */
  macros?: Partial<Record<0 | 1 | 2 | 3, UltimateBtMacro | null>>;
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
  const availabilitySlots = new Set<number>();
  for (const edit of edits) {
    assertKeys(edit, ["profile", "enabled", "mappings", "vibration", "sticks", "triggers", "features", "name", "copyFrom", "macros"]);
    const i = edit.profile;
    if (!Number.isInteger(i) || i < 0 || i > 2) throw new RangeError("Invalid profile slot");
    const profile = config.profiles[i], flags = profile.sectionFlags;
    if (edit.enabled !== undefined) {
      if (typeof edit.enabled !== "boolean" || Object.keys(edit).some(k => k !== "profile" && k !== "enabled") ||
          edits.filter(candidate => candidate.profile === i).length !== 1)
        throw new RangeError("Change profile availability separately from other settings");
      if (config.activeProfile === i) throw new RangeError("Switch away from the active profile before changing availability");
      if (profile.state !== "enabled" && profile.state !== "disabled")
        throw new RangeError("Uninitialized profile cannot be enabled");
      if (Object.values(flags).some(flag => flag !== ULTIMATE_BT_PROFILE_ENABLED))
        throw new RangeError("Profile sections are not initialized");
      // Preserve every section and the opaque extension.
      v.setUint32(i * 4, edit.enabled ? ULTIMATE_BT_PROFILE_ENABLED : ULTIMATE_BT_PROFILE_DISABLED, true);
      availabilitySlots.add(i);
      continue;
    }
    if (profile.state !== "enabled") throw new RangeError("Profile is not enabled");
    const requireSection = (section: "mapping" | "vibration" | "sticks" | "triggers" | "features" | "macros") => {
      if (flags[section] !== ULTIMATE_BT_PROFILE_ENABLED) throw new RangeError("Profile section is not initialized");
    };
    if (edit.copyFrom !== undefined) {
      const source = edit.copyFrom;
      if (!Number.isInteger(source) || source < 0 || source > 2 || source === i ||
          config.profiles[source].state !== "enabled") throw new RangeError("Invalid source profile");
      if (profile.extension?.vibration.overridesStandard || config.profiles[source].extension?.vibration.overridesStandard)
        throw new RangeError("Cannot copy ordinary vibration settings when extended vibration takes precedence");
      // Copy only documented values, preserving the destination section flags.
      for (const [section, base, stride] of [
        ["vibration", 116, 12], ["sticks", 152, 8], ["triggers", 176, 8], ["mapping", 224, 84],
      ] as const) {
        requireSection(section);
        if (config.profiles[source].sectionFlags[section] !== ULTIMATE_BT_PROFILE_ENABLED)
          throw new RangeError("Source section is not initialized");
        config.raw.set(config.raw.slice(base + stride * source + 4, base + stride * (source + 1)), base + stride * i + 4);
      }
    }
    if (edit.name !== undefined) {
      if (typeof edit.name !== "string" || edit.name.includes("\0")) throw new RangeError("Invalid profile name");
      const bytes = new TextEncoder().encode(edit.name);
      if (bytes.length > 31) throw new RangeError("Profile name exceeds 31 UTF-8 bytes");
      const offset = 20 + 32 * i;
      config.raw.fill(0, offset, offset + 32); config.raw.set(bytes, offset);
    }
    if (edit.features !== undefined) {
      requireSection("features"); assertKeys(edit.features, Object.keys(ULTIMATE_BT_FEATURE_BITS));
      const offset = 204 + 8 * i;
      let bits = v.getUint32(offset, true);
      for (const [key, enabled] of Object.entries(edit.features)) {
        if (typeof enabled !== "boolean") throw new RangeError("Invalid feature value");
        const bit = ULTIMATE_BT_FEATURE_BITS[key as UltimateBtFeature];
        bits = enabled ? bits | bit : bits & ~bit;
      }
      v.setUint32(offset, bits >>> 0, true);
    }
    if (edit.macros !== undefined) {
      requireSection("macros"); assertKeys(edit.macros, ["0", "1", "2", "3"]);
      const a = 476 + 392 * i;
      const records = decodeMacros(config.raw, a);
      // Do not change unfamiliar layouts or active extended macros.
      // Extended records take precedence; only the wired record exposes them.
      if (profile.extension?.macros.overridesStandard)
        throw new RangeError("Extended macro section takes precedence; standard edits would be ignored");
      const count = records.filter(r => r.trigger !== 0).length;
      if (config.raw[a + 4] !== count || records.some((r, n) => !r.valid ||
          (r.trigger === 0 && r.stepCount !== 0) || ((r.trigger !== 0) !== (n < count))))
        throw new RangeError("Unrecognized macro layout");
      const digitalKeys = Object.values(ULTIMATE_BT_BASIC_OUTPUT_CODES).filter(n => n > 0 && n <= 0xffff);
      const triggers = [...digitalKeys, 0x02000000, 0x04000000];
      for (const [slot, macro] of Object.entries(edit.macros)) {
        const index = Number(slot), old = records[index], o = a + 8 + index * 96;
        if (old.steps.some(s => !isUltimateBtMacroStepSupported(s)) ||
            (old.trigger !== 0 && !triggers.includes(old.trigger))) throw new RangeError("Cannot replace unfamiliar macro");
        if (macro === null) {
          v.setUint32(o, 0, true); config.raw[o + 94] = 0;
          continue;
        }
        assertKeys(macro, ["trigger", "steps"]);
        if (!triggers.includes(macro.trigger) || !Array.isArray(macro.steps) || macro.steps.length < 1 || macro.steps.length > 18)
          throw new RangeError("Invalid standard macro");
        v.setUint32(o, macro.trigger, true);
        macro.steps.forEach((s, n) => {
          assertKeys(s, ["timingIndex", "keyMask", "digitalJoy"]);
          if (!isUltimateBtMacroStepSupported(s))
            throw new RangeError("Unsupported standard macro step");
          v.setUint16(o + 4 + 2 * n, s.timingIndex, true);
          v.setUint16(o + 40 + 2 * n, s.keyMask, true);
          config.raw[o + 76 + n] = s.digitalJoy;
        });
        config.raw[o + 94] = macro.steps.length;
        // Inactive step storage and padding are deliberately preserved.
      }
      const after = decodeMacros(config.raw, a);
      const active = after.filter(r => r.trigger !== 0);
      if (new Set(active.map(r => r.trigger)).size !== active.length) throw new RangeError("Duplicate macro triggers");
      // Firmware scans only [0,total_cnt), not all four records. Do not
      // write a sparse array or silently relocate unrecognized macro records.
      if (after.some((r, n) => (r.trigger !== 0) !== (n < active.length)))
        throw new RangeError("Macro slots must be contiguous: add from the first empty slot and remove from the last active slot");
      config.raw[a + 4] = active.length;
    }
    if (edit.mappings !== undefined) {
      requireSection("mapping");
      assertKeys(edit.mappings, ULTIMATE_BT_PHYSICAL_BUTTONS);
      for (const [button, code] of Object.entries(edit.mappings)) {
        const physical = button as UltimateBtPhysicalButton;
        if (!isUltimateBtMappingOutputAllowed(physical, code)) throw new RangeError("Unsupported mapping output for this button");
        v.setUint32(228 + 84 * i + 4 * ULTIMATE_BT_PHYSICAL_BUTTONS.indexOf(physical),
          ULTIMATE_BT_MAPPING_OUTPUT_CODES[code], true);
      }
    }
    if (edit.vibration !== undefined) {
      if (profile.extension?.vibration.overridesStandard)
        throw new RangeError("Extended vibration section takes precedence; standard edits would be ignored");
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
  if (availabilitySlots.size && ![0,4,8].some(offset => v.getUint32(offset,true) === ULTIMATE_BT_PROFILE_ENABLED))
    throw new RangeError("Keep at least one profile enabled");
  return config.raw;
}
