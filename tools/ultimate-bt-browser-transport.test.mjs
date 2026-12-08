import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestPageExit } from './ultimate-bt-browser-transport.mjs';

const exit = new Uint8Array(64); exit.set([0x81,5,0,0x51,2]);
test('confirmed page exit invalidates transport and immediately sends exact exit payload',()=>{
  const calls=[];
  const device={opened:true,sendReport(id,data){calls.push(['send',id,data]);return Promise.resolve();}};
  const transport={close(reason){calls.push(['close',reason]);}};
  assert.equal(requestPageExit(device,transport,exit,false),true);
  assert.deepEqual(calls,[['close','Page is leaving'],['send',0x81,exit.slice(1)]]);
});
test('page exit does not send an exit during a persistent write',()=>{
  let closed=false;
  const transport={close(){closed=true;}};
  const device={opened:true,sendReport(){assert.fail('must not send');}};
  assert.equal(requestPageExit(device,transport,exit,true),false);
  assert.equal(closed,true);
});
test('page exit tolerates missing or closed HID and failed sends',async()=>{
  assert.equal(requestPageExit(undefined,undefined,exit,false),false);
  assert.equal(requestPageExit({opened:false},undefined,exit,false),false);
  assert.equal(requestPageExit({opened:true,sendReport(){throw Error('gone');}},undefined,exit,false),false);
  assert.equal(requestPageExit({opened:true,sendReport(){return Promise.reject(Error('gone'));}},undefined,exit,false),true);
  await new Promise(resolve=>setTimeout(resolve,0));
});
