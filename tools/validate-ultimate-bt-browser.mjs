import {
  identifyUltimateBtDevice, ULTIMATE_BT_VENDOR_ID, ULTIMATE_BT_CONFIG_PID,
  ULTIMATE_BT_RUMBLE_KNOCK, UltimateBtSession, ULTIMATE_BT_PHYSICAL_BUTTONS,
} from '../dist/8bitdo/index.js';

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hex = data => Array.from(data, b => b.toString(16).padStart(2, '0')).join('');
const log = [];
function record(event, details = {}) {
  const entry = { t: Math.round(performance.now() * 1000) / 1000, event, ...details };
  log.push(entry);
  $('log').textContent += JSON.stringify(entry) + '\n';
  $('log').scrollTop = $('log').scrollHeight;
}
const errorText = error => String(error);
let busy = false, device, session, transport, snapshot, versionInfo;
let writeFailed = false, backupRequested = false;
function invalidateSnapshot() {
  snapshot = undefined; backupRequested = false;
  $('backupConfirmed').checked = false;
}
function writeEligible() {
  return !!session && !!snapshot && !writeFailed &&
    versionInfo?.firmware === (session.kind === 'wired' ? 111 : 104) &&
    snapshot.gamepadMode === 3 && snapshot.profiles[0].state === 'enabled' &&
    snapshot.profiles[0].sectionFlags.mapping === 0x20200911 &&
    [0x1000, 0x2000].includes(snapshot.profiles[0].mappings[18]);
}
function downloadBytes(data, filename, mime) {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const controls = ['scan', 'knock', 'choose', 'granted', 'read', 'diagnose', 'exit'];
function updateControls() {
  for (const id of controls) $(id).disabled = busy ||
    (['choose', 'granted'].includes(id) && (!navigator.hid || !!session)) ||
    (['read', 'diagnose', 'exit'].includes(id) && !session) ||
    (id === 'knock' && (!!session || !selectedPad()?.vibrationActuator));
  const eligible = writeEligible();
  $('backup').disabled = busy || !eligible;
  $('backupConfirmed').disabled = busy || !eligible || !backupRequested;
  $('write').disabled = busy || !eligible || !backupRequested || !$('backupConfirmed').checked;
  const code = snapshot?.profiles[0].mappings[18];
  $('writeStatus').textContent = writeFailed ? 'Write outcome uncertain. Exit/reconnect and inspect before attempting another write.' :
    snapshot ? 'Profile 1 P1: 0x' + code.toString(16) + (eligible ? ' (eligible for A/B toggle)' : ' (read-only)') :
      'Read profiles first.';
  $('write').textContent = eligible ? 'Change P1: ' + (code === 0x1000 ? 'B → A' : 'A → B') : 'Change P1 mapping';
}
async function run(action) {
  if (busy) return;
  busy = true;
  updateControls();
  try { await action(); } catch (error) { record('error', { error: errorText(error) }); }
  finally { busy = false; updateControls(); }
}
function padInfo(pad) {
  return { index: pad.index, id: pad.id, mapping: pad.mapping, connected: pad.connected,
    axes: pad.axes.length, buttons: pad.buttons.length, haptics: !!pad.vibrationActuator,
    effects: Array.from(pad.vibrationActuator?.effects ?? []) };
}
function pads() { return Array.from(navigator.getGamepads?.() ?? []).filter(Boolean); }
function selectedPad() { return pads().find(p => String(p.index) === $('pads').value); }
let lastPadSignature = "";
let lastActiveInput = "";
let lastFocusSignature = "";
function refreshPads() {
  const selected = $('pads').value, found = pads();
  $('pads').replaceChildren();
  for (const pad of found) {
    const option = document.createElement('option');
    option.value = String(pad.index); option.textContent = pad.id;
    $('pads').append(option);
  }
  if (found.some(p => String(p.index) === selected)) $('pads').value = selected;
  $('padStatus').textContent = found.length ? JSON.stringify(padInfo(selectedPad() ?? found[0])) :
    'No visible gamepad. Press a button with this tab focused, then refresh.';
  lastPadSignature = JSON.stringify(found.map(padInfo));
  record('gamepads', { devices: found.map(padInfo), focused: document.hasFocus(), visibility: document.visibilityState });
  updateControls();
}
window.addEventListener('gamepadconnected', e => { record('gamepad_connected', padInfo(e.gamepad)); refreshPads(); });
window.addEventListener('gamepaddisconnected', e => { record('gamepad_disconnected', padInfo(e.gamepad)); refreshPads(); });
$('scan').onclick = refreshPads;
$('pads').onchange = updateControls;

// Keep Gamepad API sampling active while waiting for the browser's
// gamepad-gesture privacy gate. Update the picker only when inventory changes.
function pollGamepads() {
  try {
    const focus = { focused: document.hasFocus(), visibility: document.visibilityState,
      userActivation: navigator.userActivation?.hasBeenActive,
      policyAllowsGamepad: (document.permissionsPolicy ?? document.featurePolicy)?.allowsFeature?.('gamepad') };
    const focusSignature = JSON.stringify(focus);
    if (focusSignature !== lastFocusSignature) {
      lastFocusSignature = focusSignature;
      record('page_state', focus);
    }
    const found = pads();
    const signature = JSON.stringify(found.map(padInfo));
    if (signature !== lastPadSignature) refreshPads();
    const active = found.map(p => ({ index: p.index,
      buttons: p.buttons.flatMap((b, i) => b.pressed ? [i] : []),
      moved: p.axes.some(a => Math.abs(a) > 0.25) }));
    const activeSignature = JSON.stringify(active);
    if (activeSignature !== lastActiveInput) {
      lastActiveInput = activeSignature;
      if (active.length) record('gamepad_activity', { devices: active });
    }
  } catch (error) {
    record('gamepad_poll_error', { error: errorText(error) });
    return; // Avoid an unbounded error log on a blocked API.
  }
  requestAnimationFrame(pollGamepads);
}
requestAnimationFrame(pollGamepads);

async function knock() {
  if (session) throw new Error('Close the configuration session first');
  const pad = selectedPad(), actuator = pad?.vibrationActuator;
  if (!pad || !actuator?.playEffect) throw new Error('No dual-rumble actuator; check browser and device permissions');
  if (pads().length !== 1) throw new Error('Disconnect other controllers to avoid targeting the wrong device');
  if (!/8bitdo|ultimate|2dc8.*3106/i.test(pad.id)) {
    if (!confirm('The browser exposes an ambiguous gamepad ID. Confirm this is the original 8BitDo Ultimate Bluetooth.')) return;
  }
  if (actuator.effects?.length && !actuator.effects.includes('dual-rumble')) throw new Error('Dual-rumble is not supported');
  if (!document.hasFocus() || document.hidden) throw new Error('Keep the tab focused');
  const interval = Number($('interval').value);
  if (!Number.isInteger(interval) || interval < 8 || interval > 40) throw new Error('Invalid interval');
  const scale = $('scale').value, stop = $('stop').value;
  const magnitude = n => scale === 'shift' ? n * 256 / 65535 : n / 255;
  const effects = [];
  let stopped = false;
  function observe(promise, step) {
    effects.push(Promise.resolve(promise).then(
      result => { record('effect_result', { step, result }); return result; },
      error => { record('effect_error', { step, error: errorText(error) }); return 'error'; }
    ));
  }
  record('knock_start', { pad: padInfo(pad), interval, scale, stop });
  try {
    for (let i = 0; i < ULTIMATE_BT_RUMBLE_KNOCK.length - 1; i++) {
      if (!document.hasFocus() || document.hidden || !pads().some(p => p.index === pad.index && p.id === pad.id)) {
        throw new Error('Gamepad disappeared or tab lost focus during handshake');
      }
      const [strong, weak] = ULTIMATE_BT_RUMBLE_KNOCK[i];
      const params = { startDelay: 0, duration: 1000,
        strongMagnitude: magnitude(strong), weakMagnitude: magnitude(weak) };
      record('effect_send', { step: i + 1, strong, weak, ...params });
      // Do not await each effect's completion: that would insert automatic
      // motor stops between the knock bytes. A new effect preempts the old.
      observe(actuator.playEffect('dual-rumble', params), i + 1);
      await sleep(interval);
    }
    record('effect_stop', { method: stop });
    observe(stop === 'reset' ? actuator.reset() : actuator.playEffect('dual-rumble', {
      startDelay: 0, duration: 16, strongMagnitude: 0, weakMagnitude: 0,
    }), 5);
    stopped = true;
  } finally {
    if (!stopped) {
      try { observe(actuator.reset(), 'cleanup'); } catch (error) { record('reset_error', { error: errorText(error) }); }
    }
  }
  // Promise completion may be delayed by USB re-enumeration; never wait forever.
  const results = await Promise.race([Promise.all(effects), sleep(1500).then(() => null)]);
  record('effects_finished', { results });
  const until = performance.now() + 6000;
  let disconnected = false;
  while (performance.now() < until) {
    if (!pads().some(p => p.index === pad.index && p.id === pad.id)) { disconnected = true; break; }
    await sleep(100);
  }
  record('knock_result', { disconnected, note: 'Confirm using WebHID picker or lsusb; disconnect alone is not proof' });
  refreshPads();
  await listGranted();
}

function hidInfo(d) {
  return { vendorId: d.vendorId, productId: d.productId, productName: d.productName,
    opened: d.opened, collections: d.collections };
}
function isConfig(d) {
  return identifyUltimateBtDevice(d.vendorId, d.productId, d.productName)?.mode === 'config';
}
function hasReports(collections, key, reportId) {
  return collections.some(c => c[key]?.some(r => r.reportId === reportId) ||
    hasReports(c.children ?? [], key, reportId));
}
async function listGranted() {
  if (!navigator.hid) { record('webhid_unavailable'); return; }
  const found = (await navigator.hid.getDevices()).filter(d => d.vendorId === ULTIMATE_BT_VENDOR_ID);
  record('granted_hid', { devices: found.map(hidInfo) });
}
function makeTransport(d) {
  let pending = null, dead = false;
  function close(reason) {
    dead = true;
    pending?.fail(new Error(reason));
    d.removeEventListener('inputreport', onReport);
  }
  function onReport(event) {
    if (event.reportId !== 2 || event.data.byteLength !== 63) return;
    const raw = new Uint8Array(64); raw[0] = event.reportId;
    raw.set(new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength), 1);
    // Only log replies to active exchanges; unsolicited reports can be frequent.
    if (!pending) return;
    record('hid_in', { hex: hex(raw) });
    try { if (pending.accepts(raw)) pending.done(raw); }
    catch (error) { pending?.fail(error); }
  }
  d.addEventListener('inputreport', onReport);
  function send(report) {
    if (dead || !d.opened) return Promise.reject(new Error('HID device closed'));
    if (report.length !== 64 || report[0] !== 0x81) return Promise.reject(new Error('Unexpected output report'));
    record('hid_out', { hex: hex(report) });
    return d.sendReport(report[0], report.slice(1));
  }
  function exchange(report, accepts, timeoutMs) {
    if (dead || pending) return Promise.reject(new Error('HID closed or busy'));
    return new Promise((resolve, reject) => {
      let timer;
      const finish = (fn, value) => {
        if (pending !== request) return;
        pending = null; clearTimeout(timer); fn(value);
      };
      const request = { accepts, done: value => finish(resolve, value), fail: error => finish(reject, error) };
      pending = request;
      timer = setTimeout(() => {
        record('hid_timeout', { timeoutMs });
        // Do not allow subsequent exchanges on a transport with a late reply.
        close('HID exchange timed out; reopen device');
      }, timeoutMs);
      // Install the listener before sending: the reply can precede sendReport resolution.
      Promise.resolve().then(() => send(report)).catch(error => request.fail(error));
    });
  }
  return { exchange, send, close };
}
async function choose() {
  if (session) throw new Error('Close current configuration session first');
  if (!navigator.hid) throw new Error('WebHID unavailable; use Chromium on localhost or HTTPS');
  const chosen = await navigator.hid.requestDevice({
    filters: [{ vendorId: ULTIMATE_BT_VENDOR_ID, productId: ULTIMATE_BT_CONFIG_PID }],
  });
  record('hid_picker', { devices: chosen.map(hidInfo) });
  const matches = chosen.filter(d => isConfig(d) &&
    hasReports(d.collections, 'inputReports', 2) && hasReports(d.collections, 'outputReports', 0x81));
  if (matches.length !== 1) throw new Error('Expected exactly one matching configuration interface exposing reports 02/81');
  const d = matches[0], identity = identifyUltimateBtDevice(d.vendorId, d.productId, d.productName);
  await d.open();
  device = d;
  transport = makeTransport(d);
  session = new UltimateBtSession(transport, identity.transport);
  $('hidStatus').textContent = 'Opened ' + d.productName + ' (' + identity.transport + ')';
  invalidateSnapshot(); writeFailed = false; versionInfo = undefined;
  const version = await session.identify();
  if (device !== d) throw new Error('Device disconnected during identification');
  versionInfo = version;
  record('firmware', version);
}
async function readProfiles() {
  invalidateSnapshot();
  const current = session;
  const config = await current.readConfiguration({
    extended: current.kind === 'wired', receiverWindowsInit: current.kind === 'receiver',
  });
  if (session !== current) throw new Error('Device disconnected during configuration read');
  snapshot = config;
  record('configuration', { size: config.raw.length, activeProfile: config.activeProfile, gamepadMode: config.gamepadMode,
    profiles: config.profiles.map(p => ({ state: p.state, vibration: p.vibration, sticks: p.sticks,
      triggers: p.triggers, featureBits: p.featureBits, macroCount: p.macroCount,
      mappings: Object.fromEntries(ULTIMATE_BT_PHYSICAL_BUTTONS.map((b, i) => [b, p.mappings[i]])) })) });
}
function backupConfiguration() {
  if (!writeEligible() || busy) return;
  const filename = 'ultimate-bt-' + session.kind + '-backup-' + Date.now() + '.bin';
  downloadBytes(snapshot.raw, filename, 'application/octet-stream');
  backupRequested = true;
  $('backupConfirmed').checked = false;
  record('backup_requested', { filename, size: snapshot.raw.length });
  updateControls();
}
async function writeP1() {
  if (!writeEligible() || !backupRequested || !$('backupConfirmed').checked) throw new Error('Read and save a configuration backup first');
  const current = session, original = snapshot;
  const before = original.profiles[0].mappings[18], after = before === 0x1000 ? 0x2000 : 0x1000;
  if (!confirm('Commit profile 1 P1 from ' + (before === 0x1000 ? 'Xbox B to A' : 'Xbox A to B') +
      '? Keep the controller connected and this tab open.')) return;
  // A fresh user-confirmed backup is required for every write.
  invalidateSnapshot();
  record('write_start', { profile: 1, button: 'P1', before, after, transport: current.kind });
  try {
    const updated = await current.writeProfileEdits(original.raw, [{ profile: 0,
      mappings: { P1: after === 0x2000 ? 'A' : 'B' } }]);
    if (session !== current) throw new Error('Device disconnected during write');
    if (updated.profiles[0].mappings[18] !== after) throw new Error('Unexpected mapping after commit');
    snapshot = updated;
    record('write_verified', { before, after, size: updated.raw.length,
      note: 'Staged and committed readback verified; reconnect to check persistence' });
  } catch (error) {
    writeFailed = true;
    record('write_uncertain', { error: errorText(error) });
    throw error;
  }
}
async function diagnostics() {
  const until = performance.now() + 3000;
  let count = 0;
  record('diagnostic_start');
  while (performance.now() < until) {
    record('diagnostic', await session.readDiagnostics()); count++; await sleep(50);
  }
  record('diagnostic_end', { count });
}
function disconnected(d) {
  if (d !== device) return;
  transport?.close('Device disconnected');
  session = device = transport = versionInfo = undefined;
  invalidateSnapshot(); writeFailed = false;
  $('hidStatus').textContent = 'Device disconnected.';
  updateControls();
}
async function exit() {
  const d = device, t = transport, s = session;
  try { await s.exit(); record('exit_sent'); }
  catch (error) { record('exit_warning', { error: errorText(error) }); }
  finally {
    t.close('Session closed');
    if (d.opened) { try { await d.close(); } catch (error) { record('close_warning', { error: errorText(error) }); } }
    disconnected(d);
  }
  await sleep(2000); refreshPads();
  record('exit_check', { note: 'Check lsusb or press a controller button and refresh gamepads' });
}
navigator.hid?.addEventListener('connect', e => {
  if (e.device.vendorId === ULTIMATE_BT_VENDOR_ID) record('hid_connected', hidInfo(e.device));
});
navigator.hid?.addEventListener('disconnect', e => {
  if (e.device.vendorId === ULTIMATE_BT_VENDOR_ID) record('hid_disconnected', hidInfo(e.device));
  disconnected(e.device);
});
$('knock').onclick = () => run(knock);
$('choose').onclick = () => run(choose);
$('granted').onclick = () => run(listGranted);
$('read').onclick = () => run(readProfiles);
$('backup').onclick = backupConfiguration;
$('backupConfirmed').onchange = updateControls;
$('write').onclick = () => run(writeP1);
$('diagnose').onclick = () => run(diagnostics);
$('exit').onclick = () => run(exit);
$('clear').onclick = () => { $('log').textContent = ''; };
$('save').onclick = () => {
  downloadBytes(JSON.stringify(log, null, 2), 'ultimate-bt-browser-' + Date.now() + '.json', 'application/json');
};
record('environment', { secureContext: isSecureContext, webhid: !!navigator.hid,
  gamepadApi: !!navigator.getGamepads, userAgent: navigator.userAgent });
refreshPads();
