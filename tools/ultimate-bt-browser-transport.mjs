// Shared browser transport for the local validator and configuration panel.
// Full protocol reports include their report ID; WebHID buffers do not.
const hex = data => Array.from(data, b => b.toString(16).padStart(2, '0')).join('');
export function makeTransport(d, record = () => {}) {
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

/** Last-chance cleanup on confirmed page navigation. Do not await or close
 * the HID handle immediately: either can prevent the exit from reaching USB
 * before the browser destroys the document. No delivery guarantee exists.
 * In-flight/uncertain persistent writes are never interrupted by an exit
 * command; close the exchange transport to prevent further protocol writes.
 */
export function requestPageExit(device, transport, report, writeInFlight) {
  transport?.close('Page is leaving');
  if (writeInFlight || !device?.opened) return false;
  try {
    // Invoke sendReport synchronously, rather than scheduling a Promise chain.
    // The rejection handler is best effort; the page may already be gone.
    Promise.resolve(device.sendReport(report[0], report.slice(1))).catch(() => {});
    return true;
  } catch {
    return false;
  }
}
