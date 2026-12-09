import {
  identifyUltimateBtDevice, ULTIMATE_BT_VENDOR_ID, ULTIMATE_BT_CONFIG_PID,
  ULTIMATE_BT_RUMBLE_KNOCK, ULTIMATE_BT_PROFILE_ENABLED,
  ULTIMATE_BT_PHYSICAL_BUTTONS, ULTIMATE_BT_BASIC_OUTPUT_CODES, ULTIMATE_BT_FEATURE_BITS,
  ULTIMATE_BT_MAPPING_OUTPUT_CODES, isUltimateBtMappingOutputAllowed,
  editUltimateBtProfiles, UltimateBtSession, buildUltimateBtExitRequest,
} from '../dist/8bitdo/index.js';
import { makeTransport, requestPageExit } from './ultimate-bt-browser-transport.mjs';

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const eq = (a,b) => a.length === b.length && a.every((v,i)=>v===b[i]);
const records = [];
let busy = false, device, session, io, snapshot, version, selected = 0;
let drafts = new Map(), uncertain = false, testing = false, testTask;
let discovery = false, awaitingHid = false, wantedKind, lastInventory = '';
let backupSaved = false, writeInFlight = false, leaving = false;
function record(event, details = {}) {
  const entry = { t: Math.round(performance.now()*1000)/1000, event, ...details };
  records.push(entry);
  if (records.length > 20000) records.shift();
  const line = JSON.stringify(entry);
  const el = $('log');
  el.textContent = (el.textContent + line + '\n').slice(-40000);
  el.scrollTop = el.scrollHeight;
}
function status(text, type = '') { $('status').textContent = text; $('status').className = type; }
function download(data, name, mime) {
  const url = URL.createObjectURL(new Blob([data], {type:mime}));
  const a = document.createElement('a'); a.href=url; a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function padKind(p) {
  const m = /^(.*?)\s*\((?:STANDARD GAMEPAD\s+)?Vendor:\s*2dc8\s+Product:\s*3106\)$/i.exec(p.id);
  if (!m) return undefined;
  return identifyUltimateBtDevice(0x2dc8,0x3106,m[1])?.transport;
}
function supportedPads() {
  return Array.from(navigator.getGamepads?.() ?? []).filter(p=>p?.connected && padKind(p) && p.vibrationActuator?.playEffect);
}
function selectedPad() { return supportedPads().find(p=>String(p.index)===$('pad').value); }
function refreshInventory() {
  const pads=supportedPads(), sig=JSON.stringify(pads.map(p=>[p.index,p.id]));
  if(sig===lastInventory)return;
  lastInventory=sig;
  const previous=$('pad').value;
  $('pad').replaceChildren(...pads.map(p=>new Option(p.id,String(p.index))));
  if(pads.some(p=>String(p.index)===previous))$('pad').value=previous;
  $('pad').hidden=!discovery || pads.length<2;
  if(discovery && !busy && !awaitingHid && !session) {
    status(pads.length ? 'Controller detected. Select Connect controller.' : 'No supported controller exposed to this page yet. Move a stick or press a button, then connect.');
  }
}
function poll(){try{refreshInventory();}catch(e){if(discovery)status(String(e),'error');}requestAnimationFrame(poll);}
function hasReport(cs,key,id){return cs.some(c=>c[key]?.some(r=>r.reportId===id)||hasReport(c.children??[],key,id));}
function configIdentity(d){
  const i=identifyUltimateBtDevice(d.vendorId,d.productId,d.productName);
  return i?.mode==='config' && hasReport(d.collections,'inputReports',2) && hasReport(d.collections,'outputReports',129) ? i : undefined;
}
function eligibleHid(d){const i=configIdentity(d);return i && (!wantedKind || i.transport===wantedKind);}
async function granted(){return (await navigator.hid.getDevices()).filter(eligibleHid);}
function setBusyControls(){
  $('connect').disabled=busy||!!session||awaitingHid;
  $('authorize').hidden=!awaitingHid;
  $('authorize').disabled=busy;
  $('modeWarning').hidden=!(session||awaitingHid||(busy&&wantedKind));
  $('recover').disabled=busy||!!session||!navigator.hid;
  $('disconnect').disabled=busy||(!session&&!awaitingHid&&!discovery);
  $('pad').disabled=busy;
  $('badge').textContent=busy?'Working…':session?'Configuration mode':awaitingHid?'Awaiting permission':'Disconnected';
  $('workspace').hidden=!snapshot;
  $('editor').inert=busy||testing||uncertain||!writable();
  for(const id of ['reload','discard','backup','apply'])$(id).disabled=busy||testing||!snapshot;
  $('diagnostics').disabled=busy||!session||uncertain;
  $('diagnostics').textContent=testing?'Stop live test':'Start live test';
  $('reload').disabled ||= uncertain;
  $('discard').disabled ||= !drafts.size;
  $('apply').disabled ||= !writable()||!drafts.size||uncertain;
  $('backup').disabled ||= !snapshot;
  $('changes').textContent=drafts.size?drafts.size+' pending change'+(drafts.size===1?'':'s'):'No pending changes';
  $('saveInfo').textContent=uncertain?'Write state uncertain. Disconnect, reconnect, inspect the backup before any further writes.':
    !writable()?'Read-only: firmware or gamepad mode is not validated for writes.':
    backupSaved?'Backup downloaded; confirm it was saved before applying.':'Edits are staged locally. Download a backup before applying.';
}
async function run(action){
  if(busy||leaving)return;
  busy=true;setBusyControls();
  try{await action();}
  catch(e){record('error',{message:String(e)});status(String(e),'error');}
  finally{busy=false;setBusyControls();}
}
async function knock(p){
  const actuator=p.vibrationActuator, effects=[];
  let stopped=false;
  const present=()=>supportedPads().some(x=>x.index===p.index&&x.id===p.id);
  const observe=(promise,step)=>effects.push(Promise.resolve(promise).then(
    result=>{record('effect_result',{step,result});return result;},
    e=>{record('effect_error',{step,error:String(e)});return 'error';}));
  if(!document.hasFocus()||document.hidden)throw Error('Keep this tab focused during mode switching.');
  record('knock_start',{id:p.id,kind:padKind(p)});
  try{
    for(let i=0;i<4;i++){
      if(leaving||!present()||!document.hasFocus()||document.hidden)throw Error('Controller disconnected or tab lost focus.');
      const [strong,weak]=ULTIMATE_BT_RUMBLE_KNOCK[i];
      observe(actuator.playEffect('dual-rumble',{duration:1000,startDelay:0,strongMagnitude:strong*256/65535,weakMagnitude:weak*256/65535}),i+1);
      await sleep(16);
    }
    observe(actuator.reset(),5);stopped=true;
  }finally{if(!stopped){try{await Promise.race([actuator.reset(),sleep(1000)]);}catch{}}}
  const results=await Promise.race([Promise.all(effects),sleep(1500).then(()=>null)]);
  record('knock_effects',{results});
  // A disappearing XInput device is not sufficient proof; wait for either the
  // granted configuration HID interface or the exact config-mode gamepad ID.
  const deadline=performance.now()+6500;
  while(performance.now()<deadline){
    if(leaving)throw Error('Page is closing.');
    const devices=await granted();
    const configPad=Array.from(navigator.getGamepads()??[]).some(x=>x?.connected &&
      /Vendor:\s*2dc8\s+Product:\s*6007\)/i.test(x.id) &&
      (wantedKind==='receiver'?/Ultimate Wireless Controller/i:/Ultimate Controller/i).test(x.id));
    if(devices.length||configPad)return;
    await sleep(100);
  }
  if(present())throw Error('Mode switch did not complete. Try Connect again (wired may need another attempt).');
  // The gamepad API may conceal the new device; let the chooser verify it.
}
async function beginConnect(){
  if(!navigator.hid||!navigator.getGamepads)throw Error('Use a Chromium browser with WebHID on localhost or HTTPS.');
  discovery=true;lastInventory='';refreshInventory();
  const candidates=supportedPads(), existing=await granted();
  if(existing.length===1 && !candidates.length){await openConfig(existing[0]);return;}
  if(existing.length>0){
    // Avoid selecting an already-configured device when another gamepad exists.
    awaitingHid=true;status('Choose the controller configuration interface.');return;
  }
  if(!candidates.length){
    status('No supported controller detected yet. Move a stick or press a button, then select Connect controller.');return;
  }
  if(candidates.length>1&&$('pad').hidden){$('pad').hidden=false;status('Choose the controller, then select Connect controller.');return;}
  const pad=selectedPad()??(candidates.length===1?candidates[0]:undefined);
  if(!pad)throw Error('Choose a supported controller.');
  // The configuration HID picker cannot reliably correlate two same-model pads.
  if(candidates.length>1)throw Error('For this local test, disconnect other supported Ultimate Bluetooth controllers first.');
  // Ask before the first rumble command, not after re-enumeration.
  if(!confirm('Enter configuration mode?\n\nYour controller will be unavailable for normal gamepad use until you exit configuration mode.\n\nUse “Disconnect & return to gamepad” before closing or reloading this page. Leaving without disconnecting may leave your controller stuck in configuration mode. If recovery fails, power-cycle or unplug and reconnect the controller or receiver.')) {
    status('Connection cancelled. Controller remains in normal gamepad mode.');
    return;
  }
  wantedKind=padKind(pad);
  status('Switching to configuration mode…');
  await knock(pad);
  const found=await granted();
  if(found.length===1){await openConfig(found[0]);return;}
  awaitingHid=true;status('Select Choose configuration device to grant WebHID access.');
}
async function authorize(){
  const chosen=await navigator.hid.requestDevice({filters:[{vendorId:ULTIMATE_BT_VENDOR_ID,productId:ULTIMATE_BT_CONFIG_PID}]});
  const matches=chosen.filter(eligibleHid);
  if(matches.length!==1){status('No matching configuration device selected. Retry or reconnect physically.');return;}
  await openConfig(matches[0]);
}
async function openConfig(d){
  const identity=configIdentity(d);
  if(!identity||!eligibleHid(d))throw Error('Unexpected configuration device.');
  if(leaving)throw Error('Page is closing.');
  await d.open();
  if(leaving){
    requestPageExit(d,undefined,buildUltimateBtExitRequest(),false);
    throw Error('Page is closing.');
  }
  device=d;io=makeTransport(d,record);session=new UltimateBtSession(io,identity.transport);
  awaitingHid=false;discovery=false;uncertain=false;wantedKind=identity.transport;
  const current=session;
  status('Reading firmware and profiles…');
  version=await current.identify();
  if(session!==current)throw Error('Device disconnected.');
  $('deviceInfo').textContent=d.productName+' · '+identity.transport+' · '+version.target+' firmware '+(version.firmware/100).toFixed(2);
  record('firmware',version);
  await readProfiles();
}
function writable(){return !!session&&!!snapshot&&!uncertain&&snapshot.gamepadMode===3&&version?.firmware===(session.kind==='wired'?111:104);}
async function readProfiles(){
  const current=session;
  if(!current)throw Error('No session.');
  const config=await current.readConfiguration({extended:current.kind==='wired',receiverWindowsInit:current.kind==='receiver'});
  if(session!==current)throw Error('Device disconnected.');
  snapshot=config;drafts.clear();backupSaved=false;
  if(config.activeProfile!==null)selected=config.activeProfile;
  record('configuration',{size:config.raw.length,mode:config.gamepadMode,active:config.activeProfile,profiles:config.profiles.map(p=>({state:p.state,mappings:p.mappings,vibration:p.vibration,sticks:p.sticks,triggers:p.triggers,macroCount:p.macroCount,macros:p.macros,featureBits:p.featureBits}))});
  render();status('Connected. Configuration read successfully.','ok');
}
const outputNames={none:'Disabled',plus:'Start',minus:'Back',L:'LB',R:'RB',ZL:'LT',ZR:'RT',L3:'LS click',R3:'RS click',menu:'Menu',home:'Home'};
const outputs=Object.entries(ULTIMATE_BT_BASIC_OUTPUT_CODES);
const mappingOutputs=button=>Object.entries(ULTIMATE_BT_MAPPING_OUTPUT_CODES).filter(([name])=>isUltimateBtMappingOutputAllowed(button,name));
const mappingName=name=>name==="turbo"?"Turbo modifier":name==="autoTurbo"?"Auto-turbo modifier":outputNames[name]??name;
const hex=n=>'0x'+n.toString(16).padStart(8,'0');
function draftKey(section,field){return selected+':'+section+':'+field;}
function stage(section,field,value,original){
  const key=draftKey(section,field);
  if(JSON.stringify(value)===JSON.stringify(original))drafts.delete(key);
  else drafts.set(key,{profile:selected,section,field,value});
  setBusyControls();
}
function valueOf(section,field,original){return drafts.get(draftKey(section,field))?.value??original;}
function label(text,child){const el=document.createElement('label');el.append(text,child);return el;}
function tile(){const e=document.createElement('div');e.className='tile';return e;}
function render(){
  if(!snapshot)return;
  $('profiles').replaceChildren(...snapshot.profiles.map((p,i)=>{
    const b=document.createElement('button');b.textContent='Profile '+(i+1)+(snapshot.activeProfile===i?' •':'')+(p.state!=='enabled'?' ('+p.state+')':'');
    b.setAttribute('aria-pressed',String(i===selected));b.onclick=()=>{if(!busy){selected=i;render();}};return b;
  }));
  const p=snapshot.profiles[selected];
  $('profileInfo').textContent=p.state==='enabled'?'Editing stored slot '+(selected+1)+(snapshot.activeProfile===selected?' · active on device':' · not currently active'):'This slot is '+p.state+' and cannot be edited.';
  const available=section=>writable()&&p.state==='enabled'&&p.sectionFlags[section]===ULTIMATE_BT_PROFILE_ENABLED;
  $('mappings').replaceChildren(...ULTIMATE_BT_PHYSICAL_BUTTONS.map((button,i)=>{
    const original=p.mappings[i], choices=mappingOutputs(button), known=choices.find(([,code])=>code===original)?.[0];
    const s=document.createElement('select');
    if(!known)s.add(new Option('Preserve '+hex(original),'',true,true));
    for(const [name] of choices)s.add(new Option(mappingName(name),name));
    s.value=valueOf('mappings',button,known??'');
    s.disabled=!available('mapping');
    s.onchange=()=>stage('mappings',button,s.value,known??'');
    return label(button,s);
  }));
  $('vibration').replaceChildren(...['left','right'].map(side=>{
    const t=tile(),s=document.createElement('select'),raw=p.vibration[side];
    const n=Math.round(raw*5),known=Number.isFinite(raw)&&n>=0&&n<=5&&Math.abs(raw-n/5)<1e-5;
    if(!known)s.add(new Option('Preserve raw value',''));
    for(let i=0;i<=5;i++)s.add(new Option(i+' / 5 ('+(i*20)+'%)',String(i)));
    s.value=String(valueOf('vibration',side,known?n:''));s.disabled=!available('vibration');
    s.onchange=()=>stage('vibration',side,s.value===''?'':Number(s.value),known?n:'');
    t.append(label(side+' motor',s));return t;
  }));
  for(const [section,max] of [['sticks',128],['triggers',255]]){
    $(section).replaceChildren(...['left','right'].map(side=>{
      const t=tile(),r=document.createElement('div');r.className='range';
      const original=p[section][side],v=valueOf(section,side,original);
      const inputs=['start','end'].map(k=>{const i=document.createElement('input');i.type='number';i.min='0';i.max=String(max);i.step='1';i.value=String(v[k]);i.disabled=!available(section);return i;});
      for(const i of inputs)i.onchange=()=>{
        const range={start:inputs[0].valueAsNumber,end:inputs[1].valueAsNumber};
        if(!Number.isInteger(range.start)||!Number.isInteger(range.end)||range.start<0||range.end>max||range.start>=range.end){
          status('Invalid '+section+' range: start must be lower than end, within 0–'+max+'.','error');render();return;
        }
        stage(section,side,range,original);
      };
      r.append(label('Start',inputs[0]),label('End',inputs[1]));const h=document.createElement('h3');h.textContent=side+' '+(section==='sticks'?'stick':'trigger');t.append(h,r);return t;
    }));
  }
  const features = {invertLeftX:'Invert left stick X',invertLeftY:'Invert left stick Y',invertRightX:'Invert right stick X',invertRightY:'Invert right stick Y',swapSticks:'Swap sticks',swapTriggers:'Swap triggers',swapLeftStickDpad:'Swap left stick / D-pad',disableDeadzone:'Disable deadzone',fourWayDpad:'Four-way D-pad'};
  $('features').replaceChildren(...Object.entries(ULTIMATE_BT_FEATURE_BITS).map(([key,bit])=>{
    const t=tile(),i=document.createElement('input');i.type='checkbox';
    const original=!!(p.featureBits&bit);i.checked=valueOf('features',key,original);i.disabled=!available('features');
    i.onchange=()=>stage('features',key,i.checked,original);t.append(label(features[key],i));return t;
  }));
  const name=$('profileName'),originalName=p.name??'';
  name.value=valueOf('name','value',originalName);name.disabled=!writable()||p.state!=='enabled';
  name.onchange=()=>{
    if(new TextEncoder().encode(name.value).length>31){status('Name exceeds 31 UTF-8 bytes.','error');render();return;}
    stage('name','value',name.value,originalName);
  };
  const src=$('copySource');
  src.replaceChildren(...snapshot.profiles.flatMap((s,i)=>i!==selected&&s.state==='enabled'?[new Option('Profile '+(i+1),String(i))]:[]));
  const canCopy=writable()&&p.state==='enabled'&&src.options.length>0;
  src.disabled=$('copyProfile').disabled=!canCopy;
  $('copyProfile').onclick=()=>{
    if(!canCopy)return;
    const source=snapshot.profiles[Number(src.value)];
    // Stage individual fields so the UI accurately previews the copy. Skip
    // unrecognized mapping outputs and noncanonical intensity values.
    for(const [i,button] of ULTIMATE_BT_PHYSICAL_BUTTONS.entries()){
      const old=outputs.find(([,n])=>n===p.mappings[i])?.[0]??'';
      const next=outputs.find(([,n])=>n===source.mappings[i])?.[0];
      if(next!==undefined&&available('mapping')&&source.sectionFlags.mapping===ULTIMATE_BT_PROFILE_ENABLED)stage('mappings',button,next,old);
    }
    for(const side of ['left','right']){
      const n=Math.round(source.vibration[side]*5),old=Math.round(p.vibration[side]*5);
      if(available('vibration')&&source.sectionFlags.vibration===ULTIMATE_BT_PROFILE_ENABLED&&n>=0&&n<=5&&Math.abs(source.vibration[side]-n/5)<1e-5)
        stage('vibration',side,n,Math.abs(p.vibration[side]-old/5)<1e-5?old:'');
      for(const [section,max] of [['sticks',128],['triggers',255]]){
        const range=source[section][side];
        if(available(section)&&source.sectionFlags[section]===ULTIMATE_BT_PROFILE_ENABLED&&range.start<range.end&&range.end<=max)
          stage(section,side,range,p[section][side]);
      }
    }
    render();status('Ordinary supported settings staged from selected profile. Names, macros and feature flags unchanged.');
  };
  renderMacros(p,available('macros'));
  $('advanced').textContent='Unknown feature bits, unsupported macro fields, section flags and extended configuration bytes are preserved.';
  setBusyControls();
}
const digitalOutputs=outputs.filter(([,n])=>n<=0xffff);
// The standard firmware compares raw physical buttons before applying the
// profile's output mapping. Do not use the Xbox output labels for triggers.
const physicalMacroNames={A:'Physical A (right)',B:'Physical B (bottom)',X:'Physical X (top)',Y:'Physical Y (left)',L:'Physical L',R:'Physical R',ZL:'Physical ZL',ZR:'Physical ZR'};
const macroTriggers=[...digitalOutputs.filter(([,n])=>n!==0).map(([name,n])=>[physicalMacroNames[name]??name,n]),['Paddle raw 0x02000000',0x02000000],['Paddle raw 0x04000000',0x04000000]];
const macroStepOptions=digitalOutputs.map(([name,n])=>[name==='none'?'Neutral / release':physicalMacroNames[name]??name,n]);
const namedOutput=name=>outputNames[name]??name;
function macroSelect(values,value){
  const s=document.createElement('select');
  for(const [name,n] of values)s.add(new Option(namedOutput(name),String(n)));
  s.value=String(value);return s;
}
function renderMacros(p,enabled){
  const layoutOK=p.macroCount===p.macros.filter(m=>m.trigger!==0).length&&p.macros.every((m,n)=>m.valid&&(m.trigger!==0||m.stepCount===0)&&((m.trigger!==0)===(n<p.macroCount)));
  const effective=p.macros.map((m,i)=>{
    const key=draftKey('macros',String(i));
    return drafts.has(key)?drafts.get(key).value:m.trigger?{trigger:m.trigger,steps:m.steps}:null;
  });
  const firstEmpty=effective.findIndex(m=>!m),lastActive=effective.findLastIndex(m=>!!m);
  $('macros').replaceChildren(...p.macros.map((m,index)=>{
    const t=tile();t.classList.add('stack');
    const title=document.createElement('h3');title.textContent='Macro '+(index+1);t.append(title);
    const original=m.trigger?{trigger:m.trigger,steps:m.steps}:null;
    const key=draftKey('macros',String(index));
    const current=drafts.has(key)?drafts.get(key).value:original;
    const safe=enabled&&layoutOK&&(!original||macroTriggers.some(([,n])=>n===m.trigger)&&m.steps.every(s=>s.digitalJoy===0&&digitalOutputs.some(([,n])=>n===s.keyMask)));
    if(!safe){const desc=document.createElement('p');desc.textContent='Read-only · trigger '+hex(m.trigger)+' · '+m.stepCount+' steps';t.append(desc);return t;}
    const change=value=>{stage('macros',String(index),value,original);render();};
    if(!current){
      const b=document.createElement('button');b.textContent='Add digital macro';b.disabled=index!==firstEmpty;
      // A deliberately slow, observable first test, with neutral intervals.
      b.onclick=()=>change({trigger:0x2000,steps:[{timingIndex:500,keyMask:0x200,digitalJoy:0},{timingIndex:500,keyMask:0,digitalJoy:0},{timingIndex:500,keyMask:0x100,digitalJoy:0},{timingIndex:500,keyMask:0,digitalJoy:0}]});t.append(b);return t;
    }
    const clone=()=>({trigger:current.trigger,steps:current.steps.map(s=>({...s}))});
    const trig=macroSelect(macroTriggers,current.trigger);
    trig.onchange=()=>{const v=clone();v.trigger=Number(trig.value);change(v);};
    t.append(label('Physical trigger (before remapping)',trig));
    current.steps.forEach((step,i)=>{
      const row=document.createElement('div');row.className='range';
      const s=macroSelect(macroStepOptions,step.keyMask);
      s.onchange=()=>{const v=clone();v.steps[i].keyMask=Number(s.value);change(v);};
      const n=document.createElement('input');n.type='number';n.min='0';n.max='65535';n.step='1';n.value=String(step.timingIndex);
      n.onchange=()=>{if(!Number.isInteger(n.valueAsNumber)||n.valueAsNumber<0||n.valueAsNumber>65535){status('Invalid timing index.','error');render();return;}const v=clone();v.steps[i].timingIndex=n.valueAsNumber;change(v);};
      const del=document.createElement('button');del.textContent='Remove';del.disabled=current.steps.length===1;
      del.onclick=()=>{const v=clone();v.steps.splice(i,1);change(v);};
      row.append(label('Step '+(i+1),s),label('Duration (raw value)',n),del);t.append(row);
    });
    const row=document.createElement('div');row.className='actions';
    const add=document.createElement('button');add.textContent='Add step';add.disabled=current.steps.length>=18;
    add.onclick=()=>{const v=clone();v.steps.push({timingIndex:500,keyMask:0,digitalJoy:0});change(v);};
    const del=document.createElement('button');del.textContent='Remove macro';del.disabled=index!==lastActive;del.onclick=()=>change(null);
    row.append(add,del);t.append(row);return t;
  }));
}
function edits(){
  const byProfile=new Map();
  for(const d of drafts.values()){
    const e=byProfile.get(d.profile)??{profile:d.profile};
    if(d.section==='name')e.name=d.value;else (e[d.section]??={})[d.field]=d.value;byProfile.set(d.profile,e);
  }
  return [...byProfile.values()];
}
function backup(){
  if(!snapshot)return;
  const name='ultimate-bt-'+session.kind+'-backup-'+Date.now()+'.bin';
  download(snapshot.raw,name,'application/octet-stream');backupSaved=true;
  record('backup_requested',{name,size:snapshot.raw.length});setBusyControls();
}
async function apply(){
  if(!writable()||!drafts.size)throw Error('No writable pending changes.');
  if(!backupSaved){backup();status('Backup download requested. Verify it was saved, then click Apply again.');return;}
  const original=snapshot,current=session,changes=edits();
  const expected=editUltimateBtProfiles(original.raw,changes);
  if(eq(original.raw,expected)){drafts.clear();render();return;}
  if(changes.some(e=>e.macros||e.features||e.name!==undefined)&&!confirm('Experimental fields are included. Their stored representation is based on independent protocol research, not hardware validation. Continue?'))return;
  if(!confirm('Confirm that the original backup was saved. Commit '+drafts.size+' change(s) to the controller? Keep this tab open and the controller connected.'))return;
  status('Writing and verifying configuration…');record('write_start',{changes});
  writeInFlight=true;
  try{
    const updated=await current.writeProfileEdits(original.raw,changes);
    if(session!==current||!eq(expected,updated.raw))throw Error('Unexpected committed record.');
    snapshot=updated;drafts.clear();backupSaved=false;record('write_verified',{size:updated.raw.length});
    render();status('Saved to controller and verified by readback.','ok');
  }catch(e){uncertain=true;record('write_uncertain',{error:String(e)});throw e;}
  finally{writeInFlight=false;}
}
function drawSample(d){
  for(const [side,stick] of [['left',d.leftStick],['right',d.rightStick]]){
    $(side+'Dot').style.left=(5+90*stick.x/255)+'%';
    $(side+'Dot').style.top=(5+90*stick.y/255)+'%';
    $(side+'Axes').textContent='X '+stick.x+' · Y '+stick.y;
  }
  for(const [id,value] of [['lt',d.leftTrigger],['rt',d.rightTrigger]]){$(id).value=value;$(id+'Val').textContent=value;}
  $('buttons').textContent='Buttons: '+hex(d.buttonMask)+' · P1 '+(d.p1?'on':'off')+' · P2 '+(d.p2?'on':'off');
  $('battery').textContent=d.reportedBatteryPercent!==undefined?'Reported battery: '+d.reportedBatteryPercent+'% (unverified)':
    d.receiverBatteryCandidatePercent!==undefined?'Receiver battery candidate: '+d.receiverBatteryCandidatePercent+'% (unverified)':'Battery: unavailable';
}
async function stopTest(){testing=false;await testTask;}
function toggleTest(){
  if(testing){testing=false;setBusyControls();return;}
  if(busy||!session||testTask)return;
  testing=true;setBusyControls();
  const current=session;
  testTask=(async()=>{
    let n=0,started=performance.now();
    try{
      while(testing&&session===current&&!document.hidden){
        const d=await current.readDiagnostics();
        if(!testing||session!==current)break;
        drawSample(d);n++;$('rate').textContent=(n*1000/Math.max(1,performance.now()-started)).toFixed(1)+' samples/s';
        await sleep(35);
      }
    }catch(e){status(String(e),'error');record('diagnostic_error',{error:String(e)});}
    finally{testing=false;testTask=undefined;setBusyControls();}
  })();
}
function clearSession(){
  io?.close('Session closed');device=session=io=snapshot=version=undefined;
  drafts.clear();backupSaved=false;uncertain=false;testing=false;awaitingHid=false;discovery=false;wantedKind=undefined;
  $('deviceInfo').textContent='';$('pad').hidden=true;
}
async function returnToGamepad(d,s,t){
  let sent=false;
  try{await s.exit();sent=true;record('exit_sent');}
  catch(e){
    record('exit_warning',{error:String(e)});
    // Recovery may bypass a dead exchange transport, but never send a
    // configuration write or commit.
    if(d.opened&&!leaving){
      try{const r=buildUltimateBtExitRequest();await d.sendReport(r[0],r.slice(1));sent=true;record('exit_recovery_sent');}
      catch(error){record('exit_recovery_error',{error:String(error)});}
    }
  }finally{
    t?.close('Session closed');
    if(d.opened&&!leaving)try{await d.close();}catch{}
    if(device===d)clearSession();
  }
  return sent;
}
async function confirmGamepadReturn(kind,sent){
  if(leaving)return;
  // Gamepad privacy gating may hide the returned XInput interface, even
  // when the USB transition succeeded. Do not equate that with failure.
  const deadline=performance.now()+4000;
  while(sent&&!leaving&&performance.now()<deadline){
    if(supportedPads().some(p=>padKind(p)===kind)){
      record('gamepad_return_observed',{kind});
      status('Controller returned to normal gamepad mode.','ok');return;
    }
    await sleep(100);
  }
  if(leaving)return;
  status(sent?'Exit sent. Normal gamepad mode not yet observed; test the controller or use Recover gamepad mode.':
    'Exit could not be sent. Use Recover gamepad mode or reconnect physically.',sent?'':'error');
}
async function disconnect(){
  if(drafts.size&&!confirm('Discard unapplied changes and disconnect?'))return;
  await stopTest();
  const d=device,s=session,t=io;
  if(!s){
    if(awaitingHid)status('Configuration mode may still be active. Select Recover gamepad mode to restore normal operation.');
    else status('Disconnected.');
    clearSession();return;
  }
  await confirmGamepadReturn(s.kind,await returnToGamepad(d,s,t));
}
async function recover(){
  if(session)throw Error('Disconnect the current session first.');
  if(!navigator.hid)throw Error('WebHID unavailable.');
  // The explicit chooser also works when the origin has no prior grant.
  // Never send a rumble handshake or write configuration during recovery.
  const chosen=await navigator.hid.requestDevice({filters:[{vendorId:ULTIMATE_BT_VENDOR_ID,productId:ULTIMATE_BT_CONFIG_PID}]});
  const matches=chosen.filter(d=>configIdentity(d));
  if(matches.length!==1){status('Select exactly one Ultimate Bluetooth configuration device.');return;}
  if(leaving)return;
  const d=matches[0],identity=configIdentity(d);
  await d.open();
  if(leaving){requestPageExit(d,undefined,buildUltimateBtExitRequest(),false);return;}
  device=d;io=makeTransport(d,record);session=new UltimateBtSession(io,identity.transport);
  awaitingHid=false;discovery=false;wantedKind=identity.transport;
  record('recovery_start',{kind:identity.transport});
  status('Restoring normal gamepad mode…');
  await confirmGamepadReturn(identity.transport,await returnToGamepad(d,session,io));
}
navigator.hid?.addEventListener('disconnect',e=>{
  if(e.device!==device)return;
  record('device_disconnected');clearSession();status('Configuration device disconnected.','');setBusyControls();
});
$('connect').onclick=()=>run(beginConnect);
$('authorize').onclick=()=>run(authorize);
$('disconnect').onclick=()=>run(disconnect);
$('recover').onclick=()=>run(recover);
$('reload').onclick=()=>run(async()=>{if(drafts.size&&!confirm('Discard pending changes and reload?'))return;await readProfiles();});
$('discard').onclick=()=>{drafts.clear();render();};
$('backup').onclick=backup;
$('apply').onclick=()=>run(apply);
$('diagnostics').onclick=toggleTest;
$('saveLog').onclick=()=>download(JSON.stringify(records,null,2),'ultimate-bt-local-'+Date.now()+'.json','application/json');
window.addEventListener('beforeunload',event=>{
  if(!leaving&&(session||awaitingHid||busy)){event.preventDefault();event.returnValue='';}
});
window.addEventListener('pagehide',()=>{
  leaving=true;testing=false;
  // Only after navigation is confirmed. Never exit on ordinary tab switches,
  // and do not interleave an exit report with an in-flight persistent write.
  // Closing the transport blocks any queued follow-up protocol reports.
  requestPageExit(device,io,buildUltimateBtExitRequest(),writeInFlight||uncertain);
});
window.addEventListener('pageshow',event=>{
  // A bfcache restoration cannot reuse a possibly exited HID session.
  if(event.persisted&&leaving)location.reload();
});
async function noticeExistingConfig(){
  try{
    const found=await granted();
    if(found.length&&!busy&&!session&&!awaitingHid&&!leaving)
      status('A controller configuration interface is available. Connect to resume, or select Recover gamepad mode to exit.');
  }catch{/* Permission or API unavailable; explicit recovery remains available. */}
}
record('environment',{webhid:!!navigator.hid,gamepad:!!navigator.getGamepads,secure:isSecureContext});
setBusyControls();requestAnimationFrame(poll);
if(navigator.hid)void noticeExistingConfig();
