#!/usr/bin/env node
/** Linux-only validator. Read-only unless an explicit paddle-write test is requested. */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import {
  identifyUltimateBtDevice, UltimateBtSession, ULTIMATE_BT_PHYSICAL_BUTTONS,
} from '../dist/8bitdo/index.js';

const { values } = parseArgs({ options: {
  out: { type: 'string' }, seconds: { type: 'string', default: '0' },
  extended: { type: 'boolean' }, stay: { type: 'boolean' }, help: { type: 'boolean' },
  'receiver-windows-init': { type: 'boolean' },
  'expect-p1': { type: 'string' }, 'write-p1': { type: 'string' },
  'wired-reference': { type: 'string' },
} });
if (values.help) {
  console.log('Usage: node tools/validate-ultimate-bt.mjs --out DIR [--seconds 0..30] [--extended] [--stay] [--receiver-windows-init] [--expect-p1 0x1000|0x2000] [--write-p1 0x1000|0x2000] [--wired-reference FILE]');
  process.exit(0);
}
const seconds = Number(values.seconds);
if (!values.out || !Number.isInteger(seconds) || seconds < 0 || seconds > 30) throw new Error('Specify --out and seconds 0..30');
const read = p => fs.readFileSync(p, 'utf8').trim();
const exists = p => fs.existsSync(p);
function usbParent(p) {
  for (let d = fs.realpathSync(p); d !== '/'; d = path.dirname(d)) {
    if (exists(path.join(d, 'idVendor')) && exists(path.join(d, 'idProduct'))) return d;
  }
  return undefined;
}
function discover() {
  const found = [];
  for (const name of fs.readdirSync('/sys/class/hidraw')) {
    try {
      const hid = path.join('/sys/class/hidraw', name, 'device'), usb = usbParent(hid);
      if (!usb) continue;
      const product = read(path.join(usb, 'product'));
      const identity = identifyUltimateBtDevice(parseInt(read(path.join(usb, 'idVendor')), 16),
        parseInt(read(path.join(usb, 'idProduct')), 16), product);
      if (identity?.mode !== 'config') continue;
      const desc = fs.readFileSync(path.join(hid, 'report_descriptor'));
      if (!desc.includes(Buffer.from([0x85, 0x81])) || !desc.includes(Buffer.from([0x85, 0x02]))) continue;
      found.push({ usb, node: '/dev/' + name, product, kind: identity.transport });
    } catch (e) { if (!['ENOENT', 'ENODEV'].includes(e.code)) throw e; }
  }
  if (found.length !== 1) throw new Error(`Expected one supported config-mode HID device, found ${found.length}; run switch_ultimate.py first`);
  return found[0];
}
const parseCode = value => {
  if (value === undefined) return undefined;
  if (!['0x1000', '0x2000'].includes(value)) throw new Error('Only 0x1000 and 0x2000 supported in this experiment');
  return Number(value);
};
const expectedP1 = parseCode(values['expect-p1']), writeP1 = parseCode(values['write-p1']);
const device = discover();
if (writeP1 !== undefined && (expectedP1 === undefined ||
    writeP1 === expectedP1 || seconds !== 0 || values.stay ||
    (device.kind === 'wired' ? !values.extended : !values['receiver-windows-init'] || !values['wired-reference']))) {
  throw new Error('Write requires distinct expected/new codes, no diagnostics or --stay; wired --extended, or receiver --receiver-windows-init --wired-reference FILE');
}
if (values['wired-reference'] && device.kind !== 'receiver') throw new Error('Wired reference is for receiver validation');
const wiredReference = values['wired-reference'] ? fs.readFileSync(values['wired-reference']) : undefined;
if (wiredReference && wiredReference.length !== 1940) throw new Error('Wired reference must be the full 1940-byte configuration');
if (values.extended && device.kind !== 'wired') throw new Error('Extended reads are wired-only');
if (values['receiver-windows-init'] && device.kind !== 'receiver') throw new Error('Receiver initialization is receiver-only');
fs.mkdirSync(values.out, { mode: 0o700 }); // no overwriting previous captures
const log = fs.openSync(path.join(values.out, 'packets.jsonl'), 'wx', 0o600);
function event(kind, details = {}) { fs.writeSync(log, JSON.stringify({ t: performance.now(), event: kind, ...details }) + '\n'); }
let inputFd, hidFd, session, failed = false;
function openInput() {
  const names = fs.readdirSync('/sys/class/input').filter(x => /^(js|event)\d+$/.test(x))
    .sort((a, b) => Number(!a.startsWith('js')) - Number(!b.startsWith('js')) || a.localeCompare(b));
  for (const name of names) {
    try {
      if (usbParent(path.join('/sys/class/input', name, 'device')) !== device.usb) continue;
      inputFd = fs.openSync('/dev/input/' + name, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
      event('input_open', { node: name }); return;
    } catch (e) { event('input_error', { node: name, error: String(e) }); }
  }
  throw new Error('No accessible matching input node');
}
function readPacket() {
  const data = Buffer.alloc(256);
  try {
    const n = fs.readSync(hidFd, data, 0, data.length, null);
    if (n === 0) throw new Error('HID device disconnected');
    return data.subarray(0, n);
  } catch (e) { if (e.code === 'EAGAIN' || e.code === 'EWOULDBLOCK') return undefined; throw e; }
}
function send(report) {
  event('out', { hex: Buffer.from(report).toString('hex') });
  if (fs.writeSync(hidFd, report, 0, report.length, null) !== report.length) throw new Error('Short HID write');
}
const io = {
  async send(report) { send(report); },
  async exchange(report, accepts, timeoutMs) {
    const start = performance.now();
    // Do not drain indefinitely if ordinary input reports are arriving.
    for (let i = 0; i < 64 && performance.now() - start < 25; i++) {
      const raw = readPacket(); if (!raw) break;
      event('drain', { hex: raw.toString('hex') });
    }
    send(report);
    while (performance.now() - start < timeoutMs) {
      const raw = readPacket();
      if (!raw) { await sleep(2); continue; }
      event('in', { hex: raw.toString('hex') });
      if (accepts(raw)) return Uint8Array.from(raw);
    }
    event('timeout'); throw new Error('HID exchange timed out');
  },
};
try {
  event('device', { node: device.node, port: path.basename(device.usb), product: device.product, transport: device.kind });
  openInput(); hidFd = fs.openSync(device.node, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
  session = new UltimateBtSession(io, device.kind);
  console.log('Device:', device.product, device.kind, device.node);
  console.log('Firmware:', await session.identify());
  if (values['receiver-windows-init']) console.log('Experimental Windows-mode receiver recovery enabled; may reload working profile.');
  const config = await session.readConfiguration({ extended: values.extended, receiverWindowsInit: values['receiver-windows-init'] });
  fs.writeFileSync(path.join(values.out, 'configuration.bin'), config.raw, { mode: 0o600 });
  console.log('Read', config.raw.length, 'bytes; active profile:', config.activeProfile);
  for (const [i, p] of config.profiles.entries()) {
    const mappings = Object.fromEntries(ULTIMATE_BT_PHYSICAL_BUTTONS.map((b, j) => [b, '0x' + p.mappings[j].toString(16)]));
    console.log('Profile', i + 1, { state: p.state, vibration: p.vibration, sticks: p.sticks, triggers: p.triggers,
      featureBits: '0x' + p.featureBits.toString(16), mappings, macroCount: p.macroCount });
  }
  if (wiredReference) {
    const reference = Buffer.from(wiredReference.subarray(0, 1652));
    reference.set(config.raw.subarray(18, 20), 18); // active slot may legitimately change
    if (!reference.equals(Buffer.from(config.raw))) throw new Error('Receiver differs from saved wired configuration; no write sent');
    console.log('Receiver matches independent wired reference (except active slot).');
  }
  if (expectedP1 !== undefined) {
    if (config.profiles[0].mappings[18] !== expectedP1) throw new Error('Profile 1 P1 does not match expected value; no write sent');
    console.log('Profile 1 P1 verified:', '0x' + expectedP1.toString(16));
  }
  if (writeP1 !== undefined) {
    // configuration.bin is an exclusive, private copy of the full baseline;
    // sync it before allowing any mutation on the device.
    const backup = fs.openSync(path.join(values.out, 'configuration.bin'), 'r+');
    try { fs.fsyncSync(backup); } finally { fs.closeSync(backup); }
    console.log('EXPERIMENTAL PERSISTENT WRITE: profile 1 P1 only. Backup:', path.join(values.out, 'configuration.bin'));
    const updated = device.kind === 'wired'
      ? await session.experimentalWriteWiredP1(config.raw, writeP1)
      : await session.experimentalWriteReceiverP1(config.raw, wiredReference, writeP1);
    fs.writeFileSync(path.join(values.out, 'configuration-after.bin'), updated.raw, { mode: 0o600 });
    console.log('Commit and full readback verified. Reconnect to verify persistence.');
  }
  if (seconds) {
    console.log('GO: move sticks, triggers, press buttons and paddles.');
    const until = performance.now() + seconds * 1000;
    let n = 0;
    while (performance.now() < until) {
      const state = await session.readDiagnostics();
      if (n++ % 5 === 0) console.log(state);
      await sleep(50);
    }
    console.log('Diagnostic samples:', n);
  }
} catch (e) { failed = true; console.error(e); event('error', { error: String(e) }); }
finally {
  if (session && !values.stay) {
    // A report-state ACK may be lost even when the subsequent exit report
    // succeeds. Always verify the actual device state, including on errors.
    try { await session.exit(); }
    catch (e) { console.warn('Exit exchange warning:', e); event('exit_warning', { error: String(e) }); }
    try {
      const until = performance.now() + 6000;
      let restored = false;
      while (performance.now() < until) {
        try {
          const id = identifyUltimateBtDevice(parseInt(read(path.join(device.usb, 'idVendor')), 16),
            parseInt(read(path.join(device.usb, 'idProduct')), 16), read(path.join(device.usb, 'product')));
          if (id?.mode === 'gamepad' && id.transport === device.kind) { restored = true; break; }
        } catch (e) { if (!['ENOENT', 'ENODEV', 'EIO'].includes(e.code)) throw e; }
        await sleep(100);
      }
      event('exit_result', { restored, port: path.basename(device.usb) });
      if (restored) console.log('XInput restored (3106) on the same USB port.');
      else { failed = true; console.error('XInput not observed within 6 seconds; replug if needed.'); }
    }
    catch (e) { failed = true; console.error('Exit not confirmed; replug if needed:', e); event('exit_error', { error: String(e) }); }
  }
  if (hidFd !== undefined) fs.closeSync(hidFd);
  if (inputFd !== undefined) fs.closeSync(inputFd);
  fs.closeSync(log);
}
process.exitCode = failed ? 1 : 0;
