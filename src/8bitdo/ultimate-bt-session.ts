import { buildUltimateBtDiagnosticRequest, buildUltimateBtExitRequest, buildUltimateBtReadRequest,
  buildUltimateBtReportStateRequest, buildUltimateBtVersionRequest, parseUltimateBtDiagnostics,
  buildUltimateBtReceiverWindowsModeRequest, parseUltimateBtReceiverModeStatus,
  buildUltimateBtWriteRequest, buildUltimateBtCommitRequest, buildUltimateBtVibrationPreviewRequest,
  parseUltimateBtResponse, parseUltimateBtVersion, ULTIMATE_BT_CONFIG_SIZE, ULTIMATE_BT_EXTENDED_SIZE,
  ULTIMATE_BT_CHUNK_SIZE, type UltimateBtResponse, type UltimateBtTransportKind } from "./ultimate-bt.js";
import { parseUltimateBtConfigHeader, parseUltimateBtConfiguration, editUltimateBtMapping,
  editUltimateBtProfiles, type UltimateBtProfileEdit } from "./ultimate-bt-config.js";

/** Exclusive open PID 6007 HID interface; full reports include IDs. Exchange must
 * ignore unmatched reports, enforce its timeout and reject on disconnect.
 * Host owns device lifetime, mode switching, and keeping a matching input node open. */
export interface UltimateBtHidTransport {
  exchange(report: Uint8Array, accepts: (report: Uint8Array) => boolean, timeoutMs: number): Promise<Uint8Array>;
  send(report: Uint8Array): Promise<void>;
}
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
function equal(a: Uint8Array, b: Uint8Array): boolean { return a.length === b.length && a.every((byte, i) => byte === b[i]); }

/** Serialized configuration session. Do not share the HID handle. */
export class UltimateBtSession {
  private queue: Promise<void> = Promise.resolve();
  private opened = false;
  private reportsEnabled: boolean | undefined;
  private exited = false;
  private writeUncertain = false;
  private lastRead: Uint8Array | undefined;
  constructor(private readonly io: UltimateBtHidTransport, readonly kind: UltimateBtTransportKind) {}
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
  private assertConnected(): void { if (this.exited) throw new Error("Session has exited"); }
  private async response(request: Uint8Array, command: number, accepts: (r: UltimateBtResponse) => boolean): Promise<UltimateBtResponse> {
    this.assertConnected();
    const matches = (raw: Uint8Array) => { const r = parseUltimateBtResponse(raw); return r !== undefined && r.command === command && accepts(r); };
    const raw = await this.io.exchange(request, matches, 700);
    if (!matches(raw)) throw new Error("Unexpected configuration response");
    return parseUltimateBtResponse(raw)!;
  }
  private async state(enabled: boolean): Promise<void> {
    this.reportsEnabled = undefined;
    await this.response(buildUltimateBtReportStateRequest(enabled), 7, r => r.data.length === 0);
    this.reportsEnabled = enabled;
  }
  private async ensureOpen(): Promise<void> {
    this.assertConnected();
    if (this.opened) return;
    await this.state(false);
    if (this.kind === "receiver") { await pause(120); await this.state(true); }
    this.opened = true;
  }
  identify() {
    return this.serial(async () => {
      this.assertConnected();
      const raw = await this.io.exchange(buildUltimateBtVersionRequest(), r => r.length === 64 && r[0] === 2 && r[1] === 0x22, 700);
      return parseUltimateBtVersion(raw, this.kind);
    });
  }
  private async readBytes(total: number, deadline = Infinity): Promise<Uint8Array> {
    const data = new Uint8Array(total);
    for (let offset = 0; offset < total;) {
      if (performance.now() >= deadline) throw new Error("Configuration read deadline expired");
      const length = Math.min(ULTIMATE_BT_CHUNK_SIZE, total - offset);
      const r = await this.response(buildUltimateBtReadRequest(this.kind, total, offset, length), 2,
        r => r.offset === offset && r.total === total && r.data.length === length && (this.kind === "receiver" || r.crcValid));
      data.set(r.data, offset); offset += length;
    }
    return data;
  }
  /** Opt-in mode selection reproduces the Windows capture when the receiver
   * initially supplies an erased record. Does not send write or commit commands. */
  readConfiguration(options: { extended?: boolean; receiverWindowsInit?: boolean } = {}) {
    return this.serial(async () => {
      if (options.extended && this.kind !== "wired") throw new Error("Extended receiver reads unsupported");
      if (options.receiverWindowsInit && this.kind !== "receiver") throw new Error("Receiver initialization is receiver-only");
      await this.ensureOpen();
      const size = options.extended ? ULTIMATE_BT_EXTENDED_SIZE : ULTIMATE_BT_CONFIG_SIZE;
      if (this.kind === "wired") {
        if (this.reportsEnabled !== false) await this.state(false);
        const config = parseUltimateBtConfiguration(await this.readBytes(size));
        this.lastRead = config.raw.slice();
        return config;
      }
      if (this.reportsEnabled !== true) await this.state(true);
      // Receiver CRC is unreliable. Require initialized header and two matching snapshots.
      if (options.receiverWindowsInit) {
        // Match the official software: read a full record first, then select
        // Windows mode only if the initial header is not initialized.
        await pause(40);
        let first = await this.readBytes(size, performance.now() + 10000);
        let modeSelected = false;
        try {
          parseUltimateBtConfigHeader(first);
        } catch (error) {
          // Limit the experimental command to the specific erased header
          // seen on receiver 1.04, rather than other malformed responses.
          if (!first.subarray(0, 12).every(byte => byte === 0xff)) throw error;
          await pause(5300);
          const request = buildUltimateBtReceiverWindowsModeRequest();
          const accepts = (raw: Uint8Array) => parseUltimateBtReceiverModeStatus(raw) !== undefined;
          const status = await this.io.exchange(request, accepts, 1500);
          if (!accepts(status)) throw new Error("Unexpected receiver mode selection response");
          // Capture: status 05, then report-state 1 after ~189 ms.
          await pause(190);
          await this.state(true);
          await pause(35);
          first = await this.readBytes(size, performance.now() + 10000);
          modeSelected = true;
        }
        const config = parseUltimateBtConfiguration(first);
        if (modeSelected && config.gamepadMode !== 3) throw new Error("Receiver returned a non-Windows configuration");
        const second = await this.readBytes(size, performance.now() + 10000);
        if (!equal(first, second)) throw new Error("Receiver snapshots disagree after initialization");
        this.lastRead = config.raw.slice();
        return config;
      }
      // Delay-only fallback is not sufficient on the tested receiver 1.04.
      const deadline = performance.now() + 20000; let lastError: unknown;
      do {
        try {
          parseUltimateBtConfigHeader(await this.readBytes(20, deadline));
          const first = await this.readBytes(size, deadline), second = await this.readBytes(size, deadline);
          const config = parseUltimateBtConfiguration(first);
          if (!equal(first, second)) throw new Error("Receiver snapshots disagree");
          this.lastRead = config.raw.slice();
          return config;
        } catch (error) { lastError = error; }
        if (performance.now() >= deadline) break;
        await pause(Math.min(800, Math.max(0, deadline - performance.now())));
        if (performance.now() < deadline) await this.state(true);
      } while (performance.now() < deadline);
      throw new Error("Receiver did not provide a stable initialized configuration", { cause: lastError });
    });
  }
  /**
   * Hardware-validation API, not a general configuration writer.
   * Wired firmware 1.11, Windows mode, enabled profile 1, P1 only,
   * Xbox A/B output codes only. Caller must durably save the original
   * full extended snapshot before invoking. Do not retry on failure:
   * partial staging or an uncertain commit may have changed device state.
   */
  experimentalWriteWiredP1(original: Uint8Array, outputCode: number) {
    if (this.kind !== "wired") return Promise.reject(new Error("Unsupported experimental write"));
    return this.experimentalWriteP1(original, outputCode);
  }

  /**
   * Receiver 1.04 experiment. The reference must come from an independently
   * verified wired snapshot of this controller. Do not retry failed writes.
   */
  experimentalWriteReceiverP1(original: Uint8Array, wiredReference: Uint8Array, outputCode: number) {
    if (this.kind !== "receiver" || wiredReference.length !== ULTIMATE_BT_EXTENDED_SIZE ||
        original.length !== ULTIMATE_BT_CONFIG_SIZE) {
      return Promise.reject(new Error("Unsupported experimental receiver write"));
    }
    const reference = Uint8Array.from(wiredReference.subarray(0, ULTIMATE_BT_CONFIG_SIZE));
    const baseline = Uint8Array.from(original);
    // The active slot is a volatile device state; every other byte must agree.
    reference.set(baseline.subarray(18, 20), 18);
    if (!equal(reference, baseline)) return Promise.reject(new Error("Receiver snapshot differs from wired reference; no write sent"));
    return this.experimentalWriteP1(baseline, outputCode);
  }

  private async experimentalWriteP1(original: Uint8Array, outputCode: number) {
    const baseline = Uint8Array.from(original);
    if (![0x1000, 0x2000].includes(outputCode)) throw new Error("Unsupported experimental write");
    const originalConfig = parseUltimateBtConfiguration(baseline);
    const oldCode = originalConfig.profiles[0].mappings[18];
    if (originalConfig.gamepadMode !== 3 || ![0x1000, 0x2000].includes(oldCode) ||
        oldCode === outputCode) throw new Error("Expected an A/B mapping change in Windows mode");
    const next = editUltimateBtMapping(baseline, 0, "P1", outputCode);
    return this.writeVerified(baseline, next, false);
  }

  /** Commit edits against a fresh snapshot read by this session. Caller saves
   * the original snapshot before invoking. Only the supported firmware
   * versions and initialized Windows-mode profiles are writable. No raw
   * arbitrary-record write API is exposed. Non-paddle fields still need
   * hardware validation. */
  async writeProfileEdits(original: Uint8Array, edits: readonly UltimateBtProfileEdit[]) {
    const baseline = Uint8Array.from(original);
    const next = editUltimateBtProfiles(baseline, edits);
    return this.writeVerified(baseline, next, true);
  }

  private writeVerified(baseline: Uint8Array, next: Uint8Array, requireSessionRead: boolean) {
    return this.serial(async () => {
      const size = this.kind === "wired" ? ULTIMATE_BT_EXTENDED_SIZE : ULTIMATE_BT_CONFIG_SIZE;
      if (baseline.length !== size || next.length !== size) throw new Error("Unsupported experimental write: snapshot size");
      this.assertConnected();
      if (this.writeUncertain) throw new Error("Previous write state uncertain; reconnect and inspect before writing");
      if (requireSessionRead && (!this.lastRead || !equal(this.lastRead, baseline))) {
        throw new Error("A fresh configuration snapshot from this session is required");
      }
      if (equal(baseline, next)) return parseUltimateBtConfiguration(baseline);
      const versionRaw = await this.io.exchange(buildUltimateBtVersionRequest(),
        r => r.length === 64 && r[0] === 2 && r[1] === 0x22, 700);
      const expectedFirmware = this.kind === "wired" ? 111 : 104;
      if (parseUltimateBtVersion(versionRaw, this.kind).firmware !== expectedFirmware) {
        throw new Error("Unexpected firmware for experimental write");
      }
      await this.ensureOpen();
      // The Windows receiver trace uses report-state 1 for writes and reads.
      const reports = this.kind === "receiver";
      if (this.reportsEnabled !== reports) await this.state(reports);
      const verify = async (expected: Uint8Array) => {
        const count = this.kind === "receiver" ? 2 : 1;
        for (let i = 0; i < count; i++) {
          if (!equal(await this.readBytes(size, performance.now() + 10000), expected)) return false;
        }
        return true;
      };
      if (!await verify(baseline)) throw new Error("Configuration changed since backup; refusing to write");
      // Any failure after staging begins invalidates this session for further writes.
      this.writeUncertain = true;
      // Captured standard transfer: cmd 1, 37 chunks, then cmd 6/sub 0x15.
      // Write acknowledgements carry length/offset/total but no payload CRC
      // that can be trusted as proof of the staged data.
      for (let offset = 0; offset < ULTIMATE_BT_CONFIG_SIZE;) {
        const length = Math.min(ULTIMATE_BT_CHUNK_SIZE, ULTIMATE_BT_CONFIG_SIZE - offset);
        await this.response(buildUltimateBtWriteRequest(offset, next.subarray(offset, offset + length)), 1,
          r => r.total === ULTIMATE_BT_CONFIG_SIZE && r.offset === offset && r.data.length === length);
        offset += length;
      }
      // Never commit without verifying the complete accessible staged record.
      // Both transports passed staging, commit and independent persistence tests.
      if (!await verify(next)) {
        throw new Error("Staged configuration differs; commit NOT sent. Reconnect and inspect before retrying.");
      }
      await this.response(buildUltimateBtCommitRequest(), 6, r => r.data.length === 0);
      if (!await verify(next)) throw new Error("Commit sent but readback differs; inspect backup and reconnect, do not retry blindly");
      this.lastRead = next.slice();
      this.writeUncertain = false;
      return parseUltimateBtConfiguration(next);
    });
  }
  /** Transient pulse, no configuration staging or commit. Duration is
   * bounded by firmware even if the host disappears. Caller must have read
   * an initialized Windows-mode record and identified supported firmware.
   * Serialize the pulse and explicit stop with all other commands. */
  previewVibration(leftLevel: number, rightLevel: number) {
    return this.serial(async () => {
      this.assertConnected();
      if (this.writeUncertain || !this.lastRead ||
          parseUltimateBtConfigHeader(this.lastRead).gamepadMode !== 3)
        throw new Error("A stable Windows configuration session is required");
      if (![leftLevel,rightLevel].every(n => Number.isInteger(n) && n >= 0 && n <= 5))
        throw new RangeError("Invalid vibration preview level");
      const versionRaw = await this.io.exchange(buildUltimateBtVersionRequest(),
        r => r.length === 64 && r[0] === 2 && r[1] === 0x22, 700);
      if (parseUltimateBtVersion(versionRaw, this.kind).firmware !== (this.kind === "wired" ? 111 : 104))
        throw new Error("Unsupported vibration preview firmware");
      const send = (left: number, right: number) => this.response(
        buildUltimateBtVibrationPreviewRequest(left, right), 8, r => r.data.length === 0);
      // Attempt explicit stop even when the start acknowledgement is lost.
      // Firmware duration remains bounded if the transport is already dead.
      try {
        await send(leftLevel * 51, rightLevel * 51);
        if (leftLevel || rightLevel) await pause(450);
      } finally {
        if (leftLevel || rightLevel) await send(0, 0);
      }
    });
  }
  readDiagnostics() {
    return this.serial(async () => {
      await this.ensureOpen();
      if (this.reportsEnabled !== false) await this.state(false);
      return parseUltimateBtDiagnostics(await this.response(buildUltimateBtDiagnosticRequest(), 3,
        r => r.data.length === (this.kind === "wired" ? 12 : 24) && (this.kind === "receiver" || r.crcValid)), this.kind);
    });
  }
  /** Captured exit; host verifies re-enumeration and releases the handle. */
  exit(): Promise<void> {
    return this.serial(async () => {
      if (this.exited) return;
      try { await this.state(true); }
      finally { await pause(10); await this.io.send(buildUltimateBtExitRequest()); this.exited = true; this.opened = false; }
    });
  }
}
