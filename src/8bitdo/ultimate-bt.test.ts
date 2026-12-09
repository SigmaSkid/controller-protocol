import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildUltimateBtReadRequest, buildUltimateBtReportStateRequest, buildUltimateBtDiagnosticRequest,
  buildUltimateBtExitRequest, identifyUltimateBtDevice, parseUltimateBtResponse, parseUltimateBtDiagnostics,
  buildUltimateBtReceiverWindowsModeRequest, parseUltimateBtReceiverModeStatus,
  buildUltimateBtWriteRequest, buildUltimateBtCommitRequest, editUltimateBtProfiles,
  parseUltimateBtVersion, ultimateBtCrc16, parseUltimateBtConfiguration, editUltimateBtMapping,
  ULTIMATE_BT_CONFIG_SIZE, ULTIMATE_BT_PROFILE_ENABLED, ULTIMATE_BT_PROFILE_DISABLED, ULTIMATE_BT_FEATURE_BITS, isUltimateBtMappingOutputAllowed,
  ULTIMATE_BT_MACRO_DIRECTIONS, isUltimateBtMacroStepSupported,
  UltimateBtSession, type UltimateBtHidTransport,
} from "./index.js";
const hex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));
// Captured wired diagnostic report, controller firmware 1.11.
const idle = hex("0204040003000c001ba50c00000000000000000000207f80807f0000640000000000000000000000000000000000000000000000000000000000000000000000");
// Version prefix from a capture; unused bytes deliberately zeroed.
const version = new Uint8Array(64); version.set(hex("02226f00000022"));
function syntheticRecord() {
  const data = new Uint8Array(ULTIMATE_BT_CONFIG_SIZE), v = new DataView(data.buffer);
  for (let i = 0; i < 3; i++) {
    v.setUint32(i * 4, i === 0 ? ULTIMATE_BT_PROFILE_ENABLED : ULTIMATE_BT_PROFILE_DISABLED, true);
    v.setUint32(224 + 84 * i, ULTIMATE_BT_PROFILE_ENABLED, true);
  }
  v.setUint16(16, 3, true); v.setUint16(18, 6, true);
  v.setUint32(228 + 18 * 4, 0x1000, true); return data;
}
function reply(cmd: number, total: number, offset: number, data: Uint8Array) {
  const out = new Uint8Array(64), v = new DataView(out.buffer); out.set([2, 4, 4, 0]);
  v.setUint16(4, cmd, true); v.setUint16(6, data.length, true); v.setUint16(8, ultimateBtCrc16(data), true);
  v.setUint32(10, total, true); v.setUint32(14, offset, true); out.set(data, 18); return out;
}
test("classifies tested product strings and distinguishes receiver from controller", () => {
  assert.deepEqual(identifyUltimateBtDevice(0x2dc8, 0x3106, "8BitDo Ultimate Controller"), { transport: "wired", mode: "gamepad" });
  assert.deepEqual(identifyUltimateBtDevice(0x2dc8, 0x6007, "Ultimate Wireless Controller"), { transport: "receiver", mode: "config" });
  assert.deepEqual(identifyUltimateBtDevice(0x2dc8, 0x3109, "Ultimate Wireless Controller"), { transport: "receiver", mode: "idle" });
  assert.equal(identifyUltimateBtDevice(0x2dc8, 0x3106, "Ultimate 2 Controller"), undefined);
});
test("matches captured request prefixes and MODBUS CRC", () => {
  assert.equal(ultimateBtCrc16(new TextEncoder().encode("123456789")), 0x4b37);
  assert.deepEqual(buildUltimateBtReadRequest("wired", 1652, 0, 45).slice(0, 19), hex("813e04020000002d0030cf7406000000000000"));
  assert.deepEqual(buildUltimateBtReadRequest("receiver", 1652, 0, 45).slice(0, 19), hex("813e04020000002d005b4f7406000000000000"));
  assert.deepEqual(buildUltimateBtReportStateRequest(true).slice(0, 7), hex("81110407000100"));
  assert.deepEqual(buildUltimateBtDiagnosticRequest().slice(0, 7), hex("81110403001500"));
  assert.deepEqual(buildUltimateBtExitRequest().slice(0, 5), hex("8105005102"));
  assert.throws(() => buildUltimateBtReadRequest("wired", 1652, 1640, 45), RangeError);
  assert.throws(() => buildUltimateBtReadRequest("receiver", 1940, 0, 45), RangeError);
});
test("decodes captured live response and rejects corrupt/truncated reports", () => {
  assert.equal(parseUltimateBtVersion(version, "wired").firmware, 111);
  assert.equal(parseUltimateBtVersion(version, "receiver").target, "receiver");
  const d = parseUltimateBtDiagnostics(parseUltimateBtResponse(idle)!, "wired");
  assert.equal(d.buttonMask, 0); assert.deepEqual(d.leftStick, { x: 127, y: 128 });
  assert.equal(d.reportedBatteryPercent, 100);
  const corrupt = idle.slice(); corrupt[20] ^= 1;
  assert.throws(() => parseUltimateBtDiagnostics(parseUltimateBtResponse(corrupt)!, "wired"), RangeError);
  assert.equal(parseUltimateBtResponse(idle.slice(0, 63)), undefined);
  const wireless = reply(3, 24, 0, new Uint8Array(24)); wireless[28] = 100;
  assert.equal(parseUltimateBtDiagnostics(parseUltimateBtResponse(wireless)!, "receiver").reportedBatteryPercent, undefined);
});
test("rejects erased record and preserves all unrelated bytes on paddle edit", () => {
  assert.throws(() => parseUltimateBtConfiguration(new Uint8Array(1652).fill(255)), RangeError);
  const data = syntheticRecord(); assert.equal(parseUltimateBtConfiguration(data).activeProfile, null);
  assert.equal(parseUltimateBtConfiguration(data).profiles[0].mappings[18], 0x1000);
  const edit = editUltimateBtMapping(data, 0, "P1", 0x2000);
  assert.equal(parseUltimateBtConfiguration(edit).profiles[0].mappings[18], 0x2000);
  assert.equal(parseUltimateBtConfiguration(data).profiles[0].mappings[18], 0x1000);
  assert.deepEqual(editUltimateBtMapping(edit, 0, "P1", 0x1000), data);
  assert.throws(() => editUltimateBtMapping(data, 1, "P1", 0), RangeError);
  const extended = new Uint8Array(1940).fill(255); extended.set(data);
  assert.equal(parseUltimateBtConfiguration(extended).extended.length, 288);
  assert.deepEqual(editUltimateBtMapping(extended, 0, "P1", 0x2000).slice(1652), extended.slice(1652));
});
function fakeTransport(data: Uint8Array, receiver = false) {
  const commands: number[] = []; let exitSent = false;
  const io: UltimateBtHidTransport = {
    async exchange(request, accepts) {
      const v = new DataView(request.buffer, request.byteOffset, request.byteLength);
      const cmd = v.getUint16(3, true), length = v.getUint16(7, true), total = v.getUint32(11, true), offset = v.getUint32(15, true);
      commands.push(cmd);
      const r = reply(cmd, total, offset, cmd === 2 ? data.slice(offset, offset + length) : new Uint8Array());
      if (receiver && cmd === 2) r[8] ^= 255;
      assert.equal(accepts(r), true); return r;
    },
    async send(request) { assert.deepEqual(request, buildUltimateBtExitRequest()); exitSent = true; },
  };
  return { io, commands, exited: () => exitSent };
}
test("wired session assembles 37 chunks and exits without writes", async () => {
  const data = syntheticRecord(), mock = fakeTransport(data), session = new UltimateBtSession(mock.io, "wired");
  assert.deepEqual((await session.readConfiguration()).raw, data);
  await session.exit(); assert.equal(mock.commands.filter(c => c === 2).length, 37);
  assert.ok(mock.commands.every(c => c === 2 || c === 7)); assert.equal(mock.exited(), true);
  await assert.rejects(session.readConfiguration());
});
test("receiver requires two full matching initialized snapshots despite bad response CRC", async () => {
  const data = syntheticRecord(), mock = fakeTransport(data, true);
  assert.deepEqual((await new UltimateBtSession(mock.io, "receiver").readConfiguration()).raw, data);
  assert.equal(mock.commands.filter(c => c === 2).length, 75);
});
test("wired session rejects mismatched offsets and CRCs from the transport", async () => {
  for (const corruption of [8, 14]) {
    const io: UltimateBtHidTransport = {
      async exchange(request) {
        const v = new DataView(request.buffer, request.byteOffset, request.byteLength), cmd = v.getUint16(3, true);
        const r = reply(cmd, v.getUint32(11, true), v.getUint32(15, true), new Uint8Array(v.getUint16(7, true)));
        if (cmd === 2) r[corruption] ^= 1; return r;
      }, async send() {},
    };
    await assert.rejects(new UltimateBtSession(io, "wired").readConfiguration(), /Unexpected/);
  }
});
test("mapping edits never mutate a Node Buffer input", () => {
  const data = Buffer.from(syntheticRecord()), original = Buffer.from(data);
  const edited = editUltimateBtMapping(data, 0, "P1", 0x2000);
  assert.deepEqual(data, original);
  assert.equal(parseUltimateBtConfiguration(edited).profiles[0].mappings[18], 0x2000);
});

test("receiver mode selection reproduces the captured request and accepts only matching status frames", () => {
  const req = new Uint8Array(64); req.set(hex("811104140003000000ffff"));
  assert.deepEqual(buildUltimateBtReceiverWindowsModeRequest(), req);
  const status = new Uint8Array(64); status.set(hex("020405001400"));
  assert.equal(parseUltimateBtReceiverModeStatus(status), 5);
  status[2] = 4;
  assert.equal(parseUltimateBtReceiverModeStatus(status), 4);
  status[4] = 7;
  assert.equal(parseUltimateBtReceiverModeStatus(status), undefined);
});
test("experimental receiver initialization selects Windows mode only after an erased full read", async () => {
  const data = syntheticRecord();
  const erased = new Uint8Array(1652).fill(255);
  let selected = false, chunksBefore = 0, chunksAfter = 0;
  const io: UltimateBtHidTransport = {
    async exchange(request, accepts) {
      const v = new DataView(request.buffer, request.byteOffset, request.byteLength);
      const cmd = v.getUint16(3, true), total = v.getUint32(11, true);
      const offset = v.getUint32(15, true), length = v.getUint16(7, true);
      let r: Uint8Array;
      if (cmd === 0x14) {
        assert.equal(chunksBefore, 37);
        assert.deepEqual(request, buildUltimateBtReceiverWindowsModeRequest());
        selected = true; r = new Uint8Array(64); r.set(hex("020405001400"));
      } else {
        assert.ok(cmd === 2 || cmd === 7);
        if (cmd === 2) { if (selected) chunksAfter++; else chunksBefore++; }
        r = reply(cmd, total, offset, cmd === 2 ?
          (selected ? data : erased).slice(offset, offset + length) : new Uint8Array());
      }
      assert.equal(accepts(r), true); return r;
    },
    async send() {},
  };
  const result = await new UltimateBtSession(io, "receiver").readConfiguration({ receiverWindowsInit: true });
  assert.equal(selected, true); assert.equal(chunksAfter, 74);
  assert.deepEqual(result.raw, data);
});
test("experimental receiver initialization does not select mode for an initialized record", async () => {
  const data = syntheticRecord(), mock = fakeTransport(data, true);
  assert.deepEqual((await new UltimateBtSession(mock.io, "receiver").readConfiguration({ receiverWindowsInit: true })).raw, data);
  assert.ok(mock.commands.every(c => c === 2 || c === 7));
});

test("write framing matches captured standard transfer and commit", () => {
  const request = buildUltimateBtWriteRequest(1620, new Uint8Array(32));
  assert.deepEqual(request.slice(0, 19), hex("81310401000000200001947406000054060000"));
  assert.deepEqual(buildUltimateBtCommitRequest().slice(0, 19), hex("81110406001500000000000000000000000000"));
  assert.throws(() => buildUltimateBtWriteRequest(1651, new Uint8Array(2)), RangeError);
});
function writableMock(corruptStage = false, receiver = false) {
  const original = new Uint8Array(receiver ? 1652 : 1940).fill(255); original.set(syntheticRecord());
  const firmware = version.slice(); if (receiver) firmware[2] = 104;
  const working = original.slice(), commands: number[] = [];
  let committed = false;
  const io: UltimateBtHidTransport = {
    async exchange(request, accepts) {
      if (request[2] === 0) { assert.equal(accepts(firmware), true); return firmware; }
      const v = new DataView(request.buffer, request.byteOffset, request.byteLength);
      const cmd = v.getUint16(3, true), total = v.getUint32(11, true);
      const offset = v.getUint32(15, true), length = v.getUint16(7, true);
      commands.push(cmd);
      let payload = new Uint8Array(length);
      if (cmd === 1) {
        assert.equal(v.getUint16(9, true), ultimateBtCrc16(request.subarray(19, 19 + length)));
        working.set(request.subarray(19, 19 + length), offset);
        if (corruptStage) working[300] ^= 1;
      } else if (cmd === 2) {
        payload = working.slice(offset, offset + length);
      } else if (cmd === 6) { committed = true; }
      const r = reply(cmd, total, offset, payload);
      if (receiver && (cmd === 1 || cmd === 2)) r[8] ^= 0xff;
      assert.equal(accepts(r), true); return r;
    },
    async send() {},
  };
  return { original, commands, io, committed: () => committed };
}
test("wired experimental write verifies full RAM before commit and preserves extension", async () => {
  const mock = writableMock();
  const next = await new UltimateBtSession(mock.io, "wired").experimentalWriteWiredP1(mock.original, 0x2000);
  assert.deepEqual(next.raw, editUltimateBtMapping(mock.original, 0, "P1", 0x2000));
  assert.equal(mock.commands.filter(c => c === 1).length, 37);
  assert.equal(mock.commands.filter(c => c === 6).length, 1);
  assert.equal(mock.committed(), true);
});
test("staged readback mismatch cannot trigger a commit", async () => {
  const mock = writableMock(true);
  await assert.rejects(new UltimateBtSession(mock.io, "wired").experimentalWriteWiredP1(mock.original, 0x2000), /commit NOT sent/);
  assert.equal(mock.committed(), false);
});
test("receiver writes are rejected without sending any commands", async () => {
  const mock = writableMock();
  await assert.rejects(new UltimateBtSession(mock.io, "receiver").experimentalWriteWiredP1(mock.original, 0x2000), /Unsupported/);
  assert.equal(mock.commands.length, 0);
});

test("receiver experiment checks wired reference and twice verifies each write stage", async () => {
  const mock = writableMock(false, true);
  const reference = new Uint8Array(1940).fill(255); reference.set(mock.original);
  const result = await new UltimateBtSession(mock.io, "receiver").experimentalWriteReceiverP1(mock.original, reference, 0x2000);
  assert.deepEqual(result.raw, editUltimateBtMapping(mock.original, 0, "P1", 0x2000));
  assert.equal(mock.commands.filter(c => c === 2).length, 37 * 6);
  assert.equal(mock.commands.filter(c => c === 1).length, 37);
  assert.equal(mock.commands.filter(c => c === 6).length, 1);
});
test("receiver reference mismatch is rejected before any command", async () => {
  const mock = writableMock(false, true);
  const reference = new Uint8Array(1940).fill(255); reference.set(mock.original); reference[300] ^= 1;
  await assert.rejects(new UltimateBtSession(mock.io, "receiver").experimentalWriteReceiverP1(mock.original, reference, 0x2000), /differs from wired reference/);
  assert.equal(mock.commands.length, 0);
});
test("receiver staging mismatch does not commit", async () => {
  const mock = writableMock(true, true);
  const reference = new Uint8Array(1940).fill(255); reference.set(mock.original);
  await assert.rejects(new UltimateBtSession(mock.io, "receiver").experimentalWriteReceiverP1(mock.original, reference, 0x2000), /commit NOT sent/);
  assert.equal(mock.committed(), false);
});
test("exit still sends mode restoration when report-state acknowledgement is lost", async () => {
  let sent = false;
  const io: UltimateBtHidTransport = {
    async exchange() { throw new Error("ACK timeout"); },
    async send(request) { assert.deepEqual(request, buildUltimateBtExitRequest()); sent = true; },
  };
  const session = new UltimateBtSession(io, "wired");
  await assert.rejects(session.exit(), /ACK timeout/);
  assert.equal(sent, true);
  await session.exit();
});

function initializedProfileRecord() {
  const original = new Uint8Array(1940).fill(255);
  original.set(syntheticRecord());
  const v = new DataView(original.buffer);
  for (const off of [116, 152, 176]) v.setUint32(off, ULTIMATE_BT_PROFILE_ENABLED, true);
  return original;
}
test("profile edits preserve unknown bytes, header, macros and extension", () => {
  const original = initializedProfileRecord(), before = original.slice();
  const updated = editUltimateBtProfiles(original, [{ profile: 0,
    mappings: { P1: "A", P2: "L3" }, vibration: { right: 3 },
    sticks: { left: { start: 5, end: 100 } }, triggers: { right: { start: 20, end: 220 } },
  }]);
  assert.deepEqual(original, before);
  const p = parseUltimateBtConfiguration(updated).profiles[0];
  assert.equal(p.mappings[18], 0x2000); assert.equal(p.mappings[19], 2);
  assert.ok(Math.abs(p.vibration.right - 0.6) < 1e-6);
  assert.deepEqual(p.sticks.left, { start: 5, end: 100 });
  assert.deepEqual(p.triggers.right, { start: 20, end: 220 });
  const allowed = new Set([124,125,126,127,156,157,182,183,300,301,302,303,304,305,306,307]);
  assert.ok(updated.every((byte, i) => byte === before[i] || allowed.has(i)));
});
test("profile editor rejects unsupported values and uninitialized sections", () => {
  const original = initializedProfileRecord();
  assert.throws(() => editUltimateBtProfiles(original, [{ profile: 1, mappings: { P1: "A" } }]), RangeError);
  assert.throws(() => editUltimateBtProfiles(original, [{ profile: 0, vibration: { left: 6 } }]), RangeError);
  assert.throws(() => editUltimateBtProfiles(original, [{ profile: 0, sticks: { left: { start: 70, end: 60 } } }]), RangeError);
  assert.throws(() => editUltimateBtProfiles(syntheticRecord(), [{ profile: 0, vibration: { left: 1 } }]), RangeError);
});
test("general profile writes require the session's own fresh snapshot", async () => {
  const mock = writableMock(), session = new UltimateBtSession(mock.io, "wired");
  await assert.rejects(session.writeProfileEdits(mock.original, [{ profile: 0, mappings: { P1: "A" } }]), /fresh configuration/);
  assert.equal(mock.commands.length, 0);
  const original = await session.readConfiguration({ extended: true });
  const updated = await session.writeProfileEdits(original.raw, [{ profile: 0, mappings: { P1: "A" } }]);
  assert.equal(updated.profiles[0].mappings[18], 0x2000);
  await assert.rejects(session.writeProfileEdits(original.raw, [{ profile: 0, mappings: { P1: "B" } }]), /fresh configuration/);
});
test("general receiver writes use stable session snapshot without an external wired reference", async () => {
  const mock = writableMock(false, true), session = new UltimateBtSession(mock.io, "receiver");
  const original = await session.readConfiguration({ receiverWindowsInit: true });
  const updated = await session.writeProfileEdits(original.raw, [{ profile: 0, mappings: { P1: "A" } }]);
  assert.equal(updated.profiles[0].mappings[18], 0x2000);
  assert.equal(mock.committed(), true);
});
test("a failed staging operation prevents further writes in the same session", async () => {
  const mock = writableMock(true), session = new UltimateBtSession(mock.io, "wired");
  const original = await session.readConfiguration({ extended: true });
  const edits = [{ profile: 0, mappings: { P1: "A" as const } }];
  await assert.rejects(session.writeProfileEdits(original.raw, edits), /commit NOT sent/);
  const count = mock.commands.length;
  await assert.rejects(session.writeProfileEdits(original.raw, edits), /state uncertain/);
  assert.equal(mock.commands.length, count);
});


test("experimental name and features change only documented fields", () => {
  const data = syntheticRecord(), v = new DataView(data.buffer);
  v.setUint32(200, ULTIMATE_BT_PROFILE_ENABLED, true);
  v.setUint32(204, 0x80001000, true);
  const updated = editUltimateBtProfiles(data, [{ profile: 0, name: "Test", features: { invertLeftX: true, swapTriggers: true } }]);
  const parsed = parseUltimateBtConfiguration(updated);
  assert.equal(parsed.profiles[0].name, "Test");
  assert.equal(parsed.profiles[0].featureBits, 0x80001081);
  for (let i=0;i<data.length;i++) if (!(i>=20&&i<52)&&!(i>=204&&i<208)) assert.equal(updated[i],data[i]);
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,name:"é".repeat(16)}]),RangeError);
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,features:{unknown:true} as never}]),RangeError);
  assert.equal(ULTIMATE_BT_FEATURE_BITS.fourWayDpad,0x2000);
});
test("experimental digital macro encoding preserves inactive steps and padding",()=>{
  const data=syntheticRecord(),v=new DataView(data.buffer);
  v.setUint32(476,ULTIMATE_BT_PROFILE_ENABLED,true);data[579]=0xa5;
  const updated=editUltimateBtProfiles(data,[{profile:0,macros:{0:{trigger:0x2000,steps:[{timingIndex:50,keyMask:0x1000,digitalJoy:0},{timingIndex:70,keyMask:0,digitalJoy:0}]}}}]);
  const p=parseUltimateBtConfiguration(updated).profiles[0];
  assert.equal(p.macroCount,1);assert.deepEqual(p.macros[0],{trigger:0x2000,stepCount:2,valid:true,steps:[{timingIndex:50,keyMask:0x1000,digitalJoy:0},{timingIndex:70,keyMask:0,digitalJoy:0}]});
  assert.equal(updated[579],0xa5);
  const removed=editUltimateBtProfiles(updated,[{profile:0,macros:{0:null}}]);
  assert.equal(parseUltimateBtConfiguration(removed).profiles[0].macroCount,0);
  assert.equal(new DataView(removed.buffer).getUint16(488,true),50);
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,macros:{0:{trigger:1,steps:[{timingIndex:50,keyMask:0x1000,digitalJoy:3}]}}}]),RangeError);
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,macros:{0:{trigger:1,steps:[]}}}]),RangeError);
});
test("copy initialized profile ordinary sections only",()=>{
  const data=syntheticRecord(),v=new DataView(data.buffer);
  v.setUint32(4,ULTIMATE_BT_PROFILE_ENABLED,true);
  for(const offset of [116,128,152,160,176,184])v.setUint32(offset,ULTIMATE_BT_PROFILE_ENABLED,true);
  v.setFloat32(132,0.6,true);data[164]=5;data[165]=128;data[188]=20;data[189]=230;
  v.setUint32(312+72,0x8000,true); // source mapping bytes, not a profile flag
  const updated=editUltimateBtProfiles(data,[{profile:0,copyFrom:1}]);
  assert.deepEqual(updated.slice(120,128),data.slice(132,140));
  assert.deepEqual(updated.slice(156,160),data.slice(164,168));
  assert.deepEqual(updated.slice(180,184),data.slice(188,192));
  assert.deepEqual(updated.slice(228,308),data.slice(312,392));
  assert.deepEqual(updated.slice(476),data.slice(476));
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,copyFrom:2}]),RangeError);
});
test("receiver battery candidate is separate from verified telemetry",()=>{
  const bytes=new Uint8Array(24);bytes[23]=65;
  const r=parseUltimateBtDiagnostics(parseUltimateBtResponse(reply(3,24,0,bytes))!,"receiver");
  assert.equal(r.receiverBatteryCandidatePercent,65);assert.equal(r.reportedBatteryPercent,undefined);
  bytes[23]=255;
  assert.equal(parseUltimateBtDiagnostics(parseUltimateBtResponse(reply(3,24,0,bytes))!,"receiver").receiverBatteryCandidatePercent,undefined);
});

 test("macro firmware scans a dense active prefix, reject sparse slot edits",()=>{
  const data=syntheticRecord(),v=new DataView(data.buffer);
  v.setUint32(476,ULTIMATE_BT_PROFILE_ENABLED,true);
  const macro={trigger:0x2000,steps:[{timingIndex:500,keyMask:0x200,digitalJoy:0}]};
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,macros:{1:macro}}]),/contiguous/);
  const dense=editUltimateBtProfiles(data,[{profile:0,macros:{0:macro,1:{...macro,trigger:0x1000}}}]);
  assert.throws(()=>editUltimateBtProfiles(dense,[{profile:0,macros:{0:null}}]),/contiguous/);
  assert.equal(parseUltimateBtConfiguration(editUltimateBtProfiles(dense,[{profile:0,macros:{1:null}}])).profiles[0].macroCount,1);
});

test("disable deadzone changes only its own flag and preserves analog endpoints and extension", () => {
  for (const length of [1652,1940]) {
    const data=new Uint8Array(length);data.set(syntheticRecord());
    data.fill(0xff,1652);
    const v=new DataView(data.buffer);
    v.setUint32(4,ULTIMATE_BT_PROFILE_ENABLED,true);
    v.setUint32(208,ULTIMATE_BT_PROFILE_ENABLED,true);
    v.setUint32(212,0x80002080,true);
    data.set([5,116,7,128],164);
    const updated=editUltimateBtProfiles(data,[{profile:1,features:{disableDeadzone:true}}]);
    assert.equal(parseUltimateBtConfiguration(updated).profiles[1].featureBits,0x80003080);
    for(let i=0;i<length;i++) assert.equal(updated[i],data[i]^(i===213?0x10:0));
    assert.deepEqual(editUltimateBtProfiles(updated,[{profile:1,features:{disableDeadzone:false}}]),data);
    assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,features:{disableDeadzone:true}}]),/not initialized/);
  }
});
test("turbo modifiers are restricted to Star and the two rear paddles",()=>{
  const data=syntheticRecord();
  const updated=editUltimateBtProfiles(data,[{profile:0,mappings:{star:"turbo",P1:"autoTurbo",P2:"turbo"}}]);
  const p=parseUltimateBtConfiguration(updated).profiles[0];
  assert.equal(p.mappings[12],0x00800000);
  assert.equal(p.mappings[18],0x01000000);
  assert.equal(p.mappings[19],0x00800000);
  for(let i=0;i<data.length;i++) if(![12,18,19].some(n=>i>=228+n*4&&i<232+n*4))assert.equal(updated[i],data[i]);
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,mappings:{A:"turbo"}}]),/Unsupported mapping/);
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,mappings:{L3:"autoTurbo"}}]),/Unsupported mapping/);
  assert.equal(isUltimateBtMappingOutputAllowed("star","turbo"),true);
  assert.equal(isUltimateBtMappingOutputAllowed("P2","autoTurbo"),true);
  assert.equal(isUltimateBtMappingOutputAllowed("B","autoTurbo"),false);
  assert.equal(isUltimateBtMappingOutputAllowed("B","A"),true);
});

test("inactive initialized profile availability is reversible and preserves all other bytes",()=>{
  for(const length of [1652,1940]){
    const data=new Uint8Array(length);data.set(syntheticRecord());data.fill(255,1652);
    const v=new DataView(data.buffer);
    v.setUint32(4,ULTIMATE_BT_PROFILE_ENABLED,true);v.setUint16(18,0,true);
    for(const o of [128,160,184,208,308,868])v.setUint32(o,ULTIMATE_BT_PROFILE_ENABLED,true);
    const disabled=editUltimateBtProfiles(data,[{profile:1,enabled:false}]);
    assert.equal(parseUltimateBtConfiguration(disabled).profiles[1].state,"disabled");
    for(let i=0;i<length;i++)if(i<4||i>=8)assert.equal(disabled[i],data[i]);
    assert.deepEqual(editUltimateBtProfiles(disabled,[{profile:1,enabled:true}]),data);
    assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,enabled:false}]),/active profile/);
    assert.throws(()=>editUltimateBtProfiles(data,[{profile:1,enabled:false,name:"x"}]),/separately/);
    assert.throws(()=>editUltimateBtProfiles(data,[{profile:2,enabled:true}]),/not initialized/);
    v.setUint32(8,0xffffffff,true);
    assert.throws(()=>editUltimateBtProfiles(data,[{profile:2,enabled:true}]),/Uninitialized/);
  }
});
test("availability changes cannot disable every slot",()=>{
  const data=syntheticRecord(),v=new DataView(data.buffer);
  for(const o of [116,152,176,200,476])v.setUint32(o,ULTIMATE_BT_PROFILE_ENABLED,true);
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,enabled:false}]),/at least one/);
});

test("standard macros encode simultaneous buttons and independent stick directions",()=>{
  const data=syntheticRecord(),v=new DataView(data.buffer);
  v.setUint32(476,ULTIMATE_BT_PROFILE_ENABLED,true);
  const steps=[
    {timingIndex:500,keyMask:0x2000|0x1000|0x400,digitalJoy:ULTIMATE_BT_MACRO_DIRECTIONS.upRight|(ULTIMATE_BT_MACRO_DIRECTIONS.downLeft<<4)},
    {timingIndex:100,keyMask:0,digitalJoy:0},
  ];
  const updated=editUltimateBtProfiles(data,[{profile:0,macros:{0:{trigger:0x02000000,steps}}}]);
  assert.deepEqual(parseUltimateBtConfiguration(updated).profiles[0].macros[0].steps,steps);
  assert.equal(new DataView(updated.buffer).getUint16(524,true),0x3400);
  assert.equal(updated[560],0x69);
  const changed=editUltimateBtProfiles(updated,[{profile:0,macros:{0:{trigger:0x02000000,steps:[{...steps[0],digitalJoy:0x18}]}}}]);
  assert.equal(parseUltimateBtConfiguration(changed).profiles[0].macros[0].steps[0].digitalJoy,0x18);
  for(const left of Object.values(ULTIMATE_BT_MACRO_DIRECTIONS))for(const right of Object.values(ULTIMATE_BT_MACRO_DIRECTIONS))
    assert.ok(isUltimateBtMacroStepSupported({timingIndex:1,keyMask:0xffff,digitalJoy:left|(right<<4)}));
  for(const bad of [3,12,48,192,-1,256,1.5])
    assert.equal(isUltimateBtMacroStepSupported({timingIndex:1,keyMask:0,digitalJoy:bad}),false);
  assert.equal(isUltimateBtMacroStepSupported({timingIndex:1,keyMask:0x10000,digitalJoy:0}),false);
});
test("wired standard macro writes refuse an active extended macro section",()=>{
  const data=new Uint8Array(1940);data.set(syntheticRecord());
  const v=new DataView(data.buffer);v.setUint32(476,ULTIMATE_BT_PROFILE_ENABLED,true);
  v.setUint32(1652,ULTIMATE_BT_PROFILE_ENABLED,true);data[1656]=1;
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,macros:{0:{trigger:1,steps:[{timingIndex:50,keyMask:0,digitalJoy:0}]}}}]),/Extended macro/);
});

test("wired extension decoder distinguishes erased, initialized, and absent metadata",()=>{
  const base=syntheticRecord();
  assert.equal(parseUltimateBtConfiguration(base).profiles[0].extension,undefined);
  const data=new Uint8Array(1940);data.set(base);data.fill(255,1652);
  const v=new DataView(data.buffer);
  const erased=parseUltimateBtConfiguration(data).profiles[0].extension!;
  assert.equal(erased.macros.initialized,false);
  assert.equal(erased.macros.rawCount,255);
  assert.equal(erased.vibration.initialized,false);
  v.setUint32(1652+88,ULTIMATE_BT_PROFILE_ENABLED,true);data[1652+88+4]=0;
  v.setUint32(1916+8,ULTIMATE_BT_PROFILE_ENABLED,true);data.set([5,80,10,90],1916+8+4);
  v.setUint32(212,0x8000,true);
  const p=parseUltimateBtConfiguration(data).profiles[1].extension!;
  assert.equal(p.macros.overridesStandard,true);
  assert.equal(p.macros.rawCount,0);
  assert.deepEqual(p.vibration.left,{start:5,end:80});
  assert.deepEqual(p.vibration.right,{start:10,end:90});
  assert.equal(p.vibration.suppressed,true);
  assert.equal(parseUltimateBtConfiguration(data).profiles[0].extension!.vibration.initialized,false);
});
test("initialized empty extended macro section also blocks standard writes",()=>{
  const data=new Uint8Array(1940);data.set(syntheticRecord());
  const v=new DataView(data.buffer);
  v.setUint32(476,ULTIMATE_BT_PROFILE_ENABLED,true);
  v.setUint32(1652,ULTIMATE_BT_PROFILE_ENABLED,true);
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,macros:{0:{trigger:1,steps:[{timingIndex:50,keyMask:0,digitalJoy:0}]}}}]),/Extended macro/);
});
test("extended vibration overrides standard levels; unrelated edits preserve extension",()=>{
  const data=new Uint8Array(1940);data.set(syntheticRecord());data.fill(255,1652);
  const v=new DataView(data.buffer);
  v.setUint32(116,ULTIMATE_BT_PROFILE_ENABLED,true);
  v.setUint32(1916,ULTIMATE_BT_PROFILE_ENABLED,true);
  data.set([5,80,10,90],1920);
  assert.throws(()=>editUltimateBtProfiles(data,[{profile:0,vibration:{left:3}}]),/Extended vibration/);
  const next=editUltimateBtProfiles(data,[{profile:0,mappings:{P1:"A"}}]);
  assert.deepEqual(next.slice(1652),data.slice(1652));
});
