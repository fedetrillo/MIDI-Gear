// MIDI Gear: the page. It lists the MIDI devices LUNA sees, shows the selected unit's controls
// from its profile (profiles.js), sends what you change, follows what you change on the unit,
// and keeps each unit's settings in the session so they can be sent again when it opens.
import * as L from './logic.js';
import { PROFILES, GENERIC } from './profiles.js';
import { LIBRARY } from './lib-index.js';
import { I18N_MORE } from './i18n.js';

const VERSION = '0.9.1';
const CTX = 'com.fedetrillo.midigear';
const KEY = 'midigear.';
const $ = (id) => document.getElementById(id);

const I18N = {
  en: { _name: 'English', recall: 'Send to the units when the session opens', devices: 'Units', none: 'LUNA sees no MIDI unit with a MIDI out. Connect one, or turn it on, and it shows up here.', noOut: 'This device has no MIDI out, so it cannot be controlled.', program: 'Program', prev: 'Previous program', next: 'Next program', sendAll: 'Send all', sentAll: 'Sent {n} messages to {u}', channel: 'Channel', profile: 'Profile', generic: 'No profile yet: learn its controls', draft: 'draft', learn: 'Learn', learning: 'Move a knob on the unit…', learned: 'Learned: CC {cc}', learnedT: 'Learned', remove: 'Forget this control', rename: 'Rename', reset: 'Back to the saved value', sent: '{p} → {v}', got: 'On the unit: {p} → {v}', saved: 'Saved with the session', notSaved: 'Open a session to save these settings with it', recalled: 'Sent the session’s settings to {n} unit(s)', failed: 'Error: {e}', waiting: 'Waiting for LUNA…', report: 'Report copied', libraryNote: 'Library: {n} profiles. A unit without one works with MIDI learn.', noControls: 'No controls in this profile yet.', unknownVal: 'not read', brand: 'Brand', model: 'Model', noProfile: '— no profile —', addDevice: '+ Add your hardware', editDevice: 'Edit this hardware', copyDevice: 'Make my own copy', programs: 'Programs', search: 'Search…', renameProg: 'Name this program', presets: 'Presets', savePreset: '+ Save preset', presetName: 'Preset name', presetSaved: 'Preset “{n}” saved', presetLoaded: '“{n}” loaded', fav: 'Favourite', unfav: 'Not a favourite', del: 'Delete', allPresets: 'All presets ▾', noPresets: 'Save how the unit is set now as a preset, and load it again with one click, like a plugin preset.', edTitle: 'Your hardware', edHelp: 'Look for the MIDI implementation chart in the unit’s manual (or on the maker’s site) and copy its controls here, one per line.', edFind: 'Find its MIDI chart on the web', edMatch: 'MIDI port name contains', edCount: 'Programs', edFirst: 'Numbered from', edNames: 'Program names (one per line, optional)', edControls: 'Controls: Section; Name; CC number (or NRPN msb lsb); min; max', edSave: 'Save', edCancel: 'Cancel', edDelete: 'Delete this hardware', edCopyJson: 'Copy as text', edPasteJson: 'Paste a shared profile', edBad: 'Lines not understood: {l}', edSaved: '{n} saved in your library', copied: 'Copied', pasteHere: 'Paste the profile text here and press Save', readNames: 'Read names from the unit', edUser: 'yours', followProg: 'Program on the unit: {n}' },
  es: { _name: 'Español', recall: 'Enviar a los aparatos al abrir la sesión', devices: 'Aparatos', none: 'LUNA no ve ningún aparato MIDI con salida MIDI. Conéctalo o enciéndelo y aparecerá aquí.', noOut: 'Este dispositivo no tiene salida MIDI, así que no se puede controlar.', program: 'Programa', prev: 'Programa anterior', next: 'Programa siguiente', sendAll: 'Enviar todo', sentAll: 'Enviados {n} mensajes a {u}', channel: 'Canal', profile: 'Ficha', generic: 'Sin ficha todavía: aprende sus controles', draft: 'borrador', learn: 'Aprender', learning: 'Mueve un mando en el aparato…', learned: 'Aprendido: CC {cc}', learnedT: 'Aprendidos', remove: 'Olvidar este control', rename: 'Renombrar', reset: 'Volver al valor guardado', sent: '{p} → {v}', got: 'En el aparato: {p} → {v}', saved: 'Guardado con la sesión', notSaved: 'Abre una sesión para guardar estos ajustes con ella', recalled: 'Ajustes de la sesión enviados a {n} aparato(s)', failed: 'Error: {e}', waiting: 'Esperando a LUNA…', report: 'Informe copiado', libraryNote: 'Librería: {n} fichas. Un aparato sin ficha funciona con MIDI learn.', noControls: 'Esta ficha todavía no tiene controles.', unknownVal: 'sin leer', brand: 'Marca', model: 'Modelo', noProfile: '— sin ficha —', addDevice: '+ Añadir tu hardware', editDevice: 'Editar este hardware', copyDevice: 'Hacer mi propia copia', programs: 'Programas', search: 'Buscar…', renameProg: 'Poner nombre a este programa', presets: 'Presets', savePreset: '+ Guardar preset', presetName: 'Nombre del preset', presetSaved: 'Preset «{n}» guardado', presetLoaded: '«{n}» cargado', fav: 'Favorito', unfav: 'Quitar de favoritos', del: 'Borrar', allPresets: 'Todos los presets ▾', noPresets: 'Guarda cómo está ahora el aparato como preset y vuelve a cargarlo con un clic, como el preset de un plugin.', edTitle: 'Tu hardware', edHelp: 'Busca la tabla de implementación MIDI en el manual del aparato (o en la web del fabricante) y copia aquí sus controles, uno por línea.', edFind: 'Buscar su tabla MIDI en la web', edMatch: 'El nombre del puerto MIDI contiene', edCount: 'Programas', edFirst: 'Numerados desde', edNames: 'Nombres de los programas (uno por línea, opcional)', edControls: 'Controles: Sección; Nombre; número de CC (o NRPN msb lsb); mín; máx', edSave: 'Guardar', edCancel: 'Cancelar', edDelete: 'Borrar este hardware', edCopyJson: 'Copiar como texto', edPasteJson: 'Pegar una ficha compartida', edBad: 'Líneas que no entiendo: {l}', edSaved: '{n} guardado en tu librería', copied: 'Copiado', pasteHere: 'Pega aquí el texto de la ficha y pulsa Guardar', readNames: 'Leer los nombres del aparato', edUser: 'tuya', followProg: 'Programa en el aparato: {n}' },
};
const MORE = {
  en: { panic: 'Panic', panicT: 'Silence every unit and reconnect MIDI', panicked: 'Panic: all notes off sent to {n} unit(s), MIDI reconnected', hide: 'Hide', hidden: 'Hidden ({n})', hideOff: 'Hide them', show: 'Show', profileBtn: 'Profile ▾', info: 'About this unit', byCC: 'profile by CC', byPC: 'program change', bySx: 'profile by SysEx', port: 'Port', inNone: 'MIDI in: nothing received yet', inNo: 'This LUNA does not pass MIDI input to Add Ons: changes made on the units will not show here', inGot: 'From {u}: {m}', readNames: 'Read names from the unit', reading: 'Reading names… {i}/{n}', readDone: 'Read {n} names', readNone: 'The unit does not answer (check that it receives and sends SysEx)', stop: 'Stop', loaded: 'Loaded on the unit', presetsBtn: 'Presets ▾', noPresetsYet: 'No presets yet', parts: 'Part', effect: 'Loaded effect', on: 'On', off: 'Off', nameThis: '✎ Name this program', libLoading: 'Loading its controls…', fromGuide: 'MIDI Guide · not checked', searchModels: 'Search {n} models…', whichModel: 'Which one is loaded?', localHint: 'Only names the knobs: this unit does not take its amp or effect model over MIDI. Pick the one your rig uses.' },
  es: { panic: 'Pánico', panicT: 'Silencia todos los aparatos y reconecta el MIDI', panicked: 'Pánico: notas apagadas en {n} aparato(s) y MIDI reconectado', hide: 'Ocultar', hidden: 'Ocultos ({n})', hideOff: 'Ocultarlos', show: 'Mostrar', profileBtn: 'Ficha ▾', info: 'Sobre este aparato', byCC: 'ficha por CC', byPC: 'cambio de programa', bySx: 'ficha por SysEx', port: 'Puerto', inNone: 'Entrada MIDI: todavía no ha llegado nada', inNo: 'Este LUNA no pasa la entrada MIDI a los Add Ons: los cambios hechos en los aparatos no se verán aquí', inGot: 'De {u}: {m}', readNames: 'Leer los nombres del aparato', reading: 'Leyendo nombres… {i}/{n}', readDone: 'Leídos {n} nombres', readNone: 'El aparato no contesta (comprueba que recibe y envía SysEx)', stop: 'Parar', loaded: 'Cargado en el aparato', presetsBtn: 'Presets ▾', noPresetsYet: 'Todavía no hay presets', parts: 'Parte', effect: 'Efecto cargado', on: 'On', off: 'Off', nameThis: '✎ Poner nombre a este programa', libLoading: 'Cargando sus controles…', fromGuide: 'MIDI Guide · sin probar', searchModels: 'Buscar entre {n} modelos…', whichModel: '¿Cuál tiene cargado?', localHint: 'Solo pone nombre a los mandos: este aparato no deja cambiar el modelo de ampli o efecto por MIDI. Elige el que usa tu rig.' },
};
for (const c of Object.keys(MORE)) Object.assign(I18N[c], MORE[c]);
for (const c of Object.keys(I18N_MORE)) I18N[c] = { ...(I18N[c] ?? {}), ...I18N_MORE[c] };
let lang = (() => {
  try { const v = localStorage.getItem(`${KEY}lang`); if (v && I18N[v]) return v; } catch { /* not fatal */ }
  for (const l of navigator.languages ?? [navigator.language]) { const c = String(l || '').slice(0, 2).toLowerCase(); if (I18N[c]) return c; }
  return 'en';
})();
const t = (k, v = {}) => String(I18N[lang]?.[k] ?? I18N.en[k] ?? k).replace(/\{(\w+)\}/g, (_, x) => v[x] ?? '');
const errText = (e) => String(e?.message ?? e).slice(0, 240);
const log = [];
const note = (what, data = {}) => { log.push({ t: new Date().toISOString().slice(11, 23), what, ...data }); if (log.length > 300) log.shift(); };
let statusTimer = 0;
function say(text, kind = '', ms = 0) {
  const el = $('status'); el.textContent = text; el.className = kind;
  clearTimeout(statusTimer); if (ms) statusTimer = setTimeout(() => { el.textContent = ''; el.className = ''; }, ms);
}

let luna, midi, input, session = null, store = null;
let units = {};                 // port key → saved settings (L.blankUnit shape)
let selected = null;            // port key
let recallOn = false;
let learning = false;
const stops = new Map();        // port key → unsubscribe for its input
const pending14 = {};
let prefs = null, userProfiles = [], presets = {}, progNames = {};
let editing = null;             // the device form when open: { profile, key }
let hiddenPref = {};            // port key → true (hidden) / false (shown although it looks like a controller)
let showHidden = false;
let noteOpen = false;
const inStats = {};             // port key → { n, last }
let probe = null;               // whether this LUNA streams MIDI input (midi_events)
const nameWait = new Map();     // port key → resolver for a program name being read
let scan = null;                // { k, stop } while reading every program name
// The MIDI Guide library: an index here, each device's controls in library/<id>.js, loaded
// with a classic script tag (LUNA on Windows opens Add Ons from file://, where fetch fails).
const LIB_STUBS = LIBRARY.map((x) => ({ ...x, lib: true, status: 'draft', channel: 0, programs: { count: 128, first: 1 }, sections: [] }));
const libLoading = new Set();
function libProfile(stub) {
  const full = window.MG_LIB?.[stub.id];
  if (full) return full;
  if (!libLoading.has(stub.id)) {
    libLoading.add(stub.id);
    const sc = document.createElement('script');
    sc.src = `library/${stub.id}.js`;
    sc.onload = () => render();
    sc.onerror = () => { note('library load failed', { id: stub.id }); say(t('failed', { e: stub.id }), 'bad', 6000); };
    document.head.append(sc);
  }
  return { ...stub, note: t('libLoading') };
}
const allProfiles = () => [...PROFILES, ...userProfiles, ...LIB_STUBS];
async function loadPrefs() {
  try {
    prefs = luna.preferences.context(CTX);
    userProfiles = (await prefs.get('profiles')) ?? [];
    presets = (await prefs.get('presets')) ?? {};
    progNames = (await prefs.get('programNames')) ?? {};
    hiddenPref = (await prefs.get('hidden')) ?? {};
    if (progNames['roland-jdxi-drums'] && !(await prefs.get('fix-jdxi-drums'))) { delete progNames['roland-jdxi-drums']; putPref('programNames', progNames); putPref('fix-jdxi-drums', true); }
  } catch (e) { note('prefs load failed', { e: errText(e) }); }
}
function putPref(key, value) { if (prefs) prefs.set(key, JSON.parse(JSON.stringify(value))).catch((e) => note('prefs save failed', { key, e: errText(e) })); }
const programName = (pr, n) => progNames[pr.id]?.[n] ?? pr.programs?.names?.[n] ?? '';

const keyOf = (name) => String(name ?? '').replace(/[\/]/g, '_').slice(0, 80) || 'device';
const allDevices = () => (luna?.midiDevices.items ?? []).filter((d) => d.isPhysical && d.outputPort);
// Controllers, DAW surfaces and virtual ports are not hardware to edit: hidden until shown.
const LOOKS_LIKE_CONTROLLER = /softube|console ?1|maschine|launchpad|launchkey|\bpush\b|\bmcu\b|\bdaw\b|\biac\b|network|session|loopmidi|\bosd\b/i;
const isHidden = (d) => { const k = keyOf(d.name.value); return hiddenPref[k] ?? LOOKS_LIKE_CONTROLLER.test(d.name.value); };
const devices = () => allDevices().filter((d) => !isHidden(d));
const deviceByKey = (k) => allDevices().find((d) => keyOf(d.name.value) === k);
const profileOf = (unit) => { const p = unit && allProfiles().find((x) => x.id === unit.profile); return !p ? GENERIC : p.lib ? libProfile(p) : p; };
const paramsFor = (unit) => [...L.paramsOf(profileOf(unit)), ...(unit?.learned ?? []).map((p) => ({ ...p, section: t('learnedT') }))];

function unitFor(dev) {
  const k = keyOf(dev.name.value);
  if (!units[k]) units[k] = L.blankUnit(L.matchProfile(allProfiles(), dev.name.value) ?? GENERIC, dev.name.value);
  return units[k];
}

// --- sending ---------------------------------------------------------------------------------
async function send(dev, msgs) {
  for (const m of msgs) {
    if (m.kind === 'cc') await midi.sendControllerToOutput(dev, m.cc, m.value, m.channel);
    else if (m.kind === 'pc') await midi.sendProgramChangeToOutput(dev, m.program, undefined, undefined, m.channel);
    else if (m.kind === 'sysex') await midi.sendSysExToOutput(dev, m.bytes);
  }
}
const throttles = new Map();
function sendParam(dev, unit, p, raw) {
  // One message per parameter per frame at most: a fast drag must not flood the unit.
  const k = `${unit.port}|${p.id}`;
  const st = throttles.get(k) ?? { busy: false, next: null };
  throttles.set(k, st);
  st.next = raw;
  if (st.busy) return;
  st.busy = true;
  (async () => {
    while (st.next !== null) {
      const v = st.next; st.next = null;
      try { await send(dev, L.encode(p, v, unit.channel)); } catch (e) { note('send failed', { p: p.id, e: errText(e) }); say(t('failed', { e: errText(e) }), 'bad', 6000); }
      await new Promise((r) => requestAnimationFrame(r));
    }
    st.busy = false;
  })();
}

// --- saving with the session -------------------------------------------------------------------
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!store) { $('saved').textContent = t('notSaved'); return; }
    try {
      const snap = JSON.parse(JSON.stringify(units));
      if (store.value('gear', 'units').value === undefined) await store.add('gear', 'units', snap);
      else await store.set('gear', 'units', snap);
      $('saved').textContent = t('saved');
    } catch (e) { note('save failed', { e: errText(e) }); say(t('failed', { e: errText(e) }), 'bad', 6000); }
  }, 600);
}
async function loadSession() {
  session = luna.sessions.current?.() ?? null;
  store = null; units = {};
  if (session) {
    try {
      store = session.storage.context(CTX);
      await store.load();
      const saved = store.value('gear', 'units').value;
      if (saved && typeof saved === 'object') units = JSON.parse(JSON.stringify(saved));
      recallOn = store.value('gear', 'recall').value ?? recallOn;
    } catch (e) { note('session load failed', { e: errText(e) }); store = null; }
  }
  $('recall').checked = recallOn;
  $('saved').textContent = store ? '' : t('notSaved');
  if (recallOn) await recallAll();
}
async function recallAll() {
  let n = 0;
  for (const [k, u] of Object.entries(units)) {
    const dev = deviceByKey(k);
    if (!dev) continue;
    try { await send(dev, L.recallMessages(profileOf(u), u)); n += 1; } catch (e) { note('recall failed', { k, e: errText(e) }); }
  }
  if (n) say(t('recalled', { n }), 'ok', 5000);
  note('recall', { n });
}

// --- following the unit ---------------------------------------------------------------------
function rx(k, what) {
  const s = (inStats[k] ??= { n: 0, last: '' });
  s.n += 1; s.last = what; probe = true;
  const dot = document.querySelector(`.dev[data-k="${CSS.escape(k)}"] .dot`);
  if (dot) { dot.classList.remove('rx'); void dot.offsetWidth; dot.classList.add('rx'); }
  if (k === selected) paintConn();
}
function paintConn() {
  const c = $('conn'); if (!c) return;
  const s = inStats[selected];
  const u = units[selected], pr = profileOf(u);
  if (probe === false && !s) { c.className = 'warn'; c.textContent = t('inNo'); return; }
  c.className = s ? 'live' : '';
  c.textContent = s ? t('inGot', { u: pr === GENERIC ? u?.port : pr.model, m: s.last }) : t('inNone');
}
function listenTo(dev) {
  const k = keyOf(dev.name.value);
  if (!dev.inputPort) return;
  const had = stops.get(k);
  if (had?.dev === dev && had.port === dev.inputPort) return;
  if (had) { try { had.off(); } catch { /* gone */ } stops.delete(k); }
  try {
    const offCC = input.onControlChange(dev, (cc, value, m) => {
      const u = unitFor(dev);
      const offset = (((m?.channel ?? u.channel) - u.channel) + 16) % 16;
      rx(k, `CC ${cc} = ${value}${m ? ` (ch ${m.channel + 1})` : ''}`);
      if (learning && k === selected) {
        if (offset !== 0) return;
        if (!u.learned.some((p) => p.msg.cc === cc)) u.learned.push(L.learnedParam(cc));
        u.values[`cc${cc}`] = value; learning = false; save(); render(); say(t('learned', { cc }), 'ok', 4000); return;
      }
      const hit = L.decodeCC(paramsFor(u), cc, value, pending14, offset);
      if (hit) { u.values[hit.id] = hit.raw; save(); showValue(k, hit.id, true); }
    });
    const offSx = input.onSysEx(dev, (bytes) => {
      const u = unitFor(dev), pr = profileOf(u);
      rx(k, `SysEx ${bytes.length} bytes`);
      const name = L.parseName(pr, bytes);
      if (name !== null) { const w = nameWait.get(k); if (w) { nameWait.delete(k); w(name); } return; }
      const hit = L.decodeSysex(pr, bytes, u.channel);
      if (hit) { u.values[hit.id] = hit.raw; save(); showValue(k, hit.id, true); }
    });
    const offPc = input.listen(dev, (m) => {
      if (m.type !== 'programChange') return;
      rx(k, `Program ${m.data1 + 1} (ch ${m.channel + 1})`);
      const u = unitFor(dev);
      if (((m.channel - u.channel + 16) % 16) !== (profileOf(u).programs?.channelOffset ?? 0)) return;
      u.program = m.data1; save();
      const pr = profileOf(u);
      if (k === selected && !scan) { renderUnit(); say(t('followProg', { n: `${m.data1 + (pr.programs?.first ?? 1)} ${programName(pr, m.data1)}`.trim() }), '', 3000); }
      if (pr.programs?.nameRead && !scan) setTimeout(() => void readName(dev, u, pr, m.data1), 250);
    });
    stops.set(k, { dev, port: dev.inputPort, off: () => { offCC(); offSx(); offPc(); } });
  } catch (e) { note('listen failed', { k, e: errText(e) }); }
}
async function probeInput() {
  const d = devices().find((x) => x.inputPort) ?? allDevices().find((x) => x.inputPort);
  if (!d) return;
  try { const v = await luna.raw.get(`${d.inputPort.path}/midi_events`); if (v && typeof v === 'object' && 'seq' in v) probe = true; }
  catch (e) { if (probe !== true && /not.?found|no such|unknown/i.test(errText(e))) probe = false; note('midi_events probe', { e: errText(e) }); }
  note('midi input', { supported: probe }); paintConn();
}

// --- program names from the unit ---------------------------------------------------------------
function waitName(k, ms) {
  return new Promise((res) => { const tm = setTimeout(() => { nameWait.delete(k); res(null); }, ms); nameWait.set(k, (n) => { clearTimeout(tm); res(n); }); });
}
async function readName(dev, u, pr, n) {
  const k = keyOf(dev.name.value), req = L.nameRequest(pr, n);
  if (!req || !dev.inputPort) return null;
  const got = waitName(k, 700);
  try { await send(dev, [{ kind: 'sysex', bytes: req }]); } catch (e) { note('name request failed', { e: errText(e) }); return null; }
  const name = await got;
  if (name) {
    (progNames[pr.id] ??= {})[n] = name; putPref('programNames', progNames);
    if (k === selected && !scan) { renderUnit(); }
  }
  return name;
}
async function scanNames(dev, u, pr) {
  const k = keyOf(dev.name.value), count = pr.programs?.count ?? 0, back = u.program;
  scan = { k, stop: false };
  let misses = 0, got = 0;
  renderUnit();
  for (let n = 0; n < count && !scan.stop; n++) {
    say(t('reading', { i: n + 1, n: count }), '');
    if (L.nameNeedsLoad(pr)) { try { await send(dev, L.programChange(pr, n, u.channel)); } catch { break; } await new Promise((r) => setTimeout(r, 180)); }
    const name = await readName(dev, u, pr, n);
    if (name) { got += 1; misses = 0; paintProgs(); } else if (++misses >= 3 && !got) break;
  }
  if (L.nameNeedsLoad(pr) && Number.isFinite(back)) { try { await send(dev, L.programChange(pr, back, u.channel)); } catch { /* nothing */ } }
  scan = null;
  say(got ? t('readDone', { n: got }) : t('readNone'), got ? 'ok' : 'bad', 6000);
  renderUnit();
}

// --- panic ---------------------------------------------------------------------------------------
async function panic() {
  if (scan) scan.stop = true;
  learning = false; throttles.clear();
  let n = 0;
  for (const d of devices()) { try { await send(d, L.panicMessages()); n += 1; } catch (e) { note('panic send failed', { d: d.name.value, e: errText(e) }); } }
  for (const s2 of stops.values()) { try { s2.off(); } catch { /* gone */ } }
  stops.clear(); nameWait.clear();
  try { await luna.midiDevices.load?.(); } catch (e) { note('reload devices', { e: errText(e) }); }
  for (const d of allDevices()) listenTo(d);
  note('panic', { n });
  render(); say(t('panicked', { n }), 'ok', 5000);
}

// --- drawing ----------------------------------------------------------------------------------
const ARC = 94.2;
function knobSvg(color, x) {
  return `<svg width="50" height="50" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="20" fill="none" stroke="#2c313a" stroke-width="5" stroke-dasharray="${ARC} 200" stroke-linecap="round" transform="rotate(135 26 26)"/><circle class="arc" cx="26" cy="26" r="20" fill="none" stroke="${color}" stroke-width="5" stroke-dasharray="${(x * ARC).toFixed(1)} 200" stroke-linecap="round" transform="rotate(135 26 26)"/><circle cx="26" cy="26" r="13" fill="#262a31"/></svg>`;
}
function showValue(k, id, fromUnit = false) {
  if (k !== selected) return;
  const u = units[k]; if (!u) return;
  const p = paramsFor(u).find((q) => q.id === id); if (!p) return;
  const raw = u.values[id];
  if (fromUnit) say(t('got', { p: labelOf(u, p), v: L.display(p, raw) }), '', 3000);
  const el = document.querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (!el) return;
  if (p.variant || el.classList.contains('sw') || el.classList.contains('opt')) { renderUnit(); return; }
  el.querySelector('.arc').setAttribute('stroke-dasharray', `${(L.norm(p, raw) * ARC).toFixed(1)} 200`);
  el.querySelector('.v').textContent = raw === undefined ? '—' : L.display(p, raw);
  el.classList.toggle('unset', raw === undefined);
  el.setAttribute('aria-valuenow', String(raw ?? ''));
}

function labelOf(u, p) {
  const sec = profileOf(u).sections?.find((s2) => s2.title === p.section);
  return (sec && L.sectionLabels(sec, u.values)[p.id]) || p.label;
}
function devButton(d, hiddenRow) {
  const u = unitFor(d), pr = profileOf(u), k = keyOf(d.name.value);
  const b = el('div', `dev${k === selected ? ' on' : ''}${hiddenRow ? ' gone' : ''}`);
  b.dataset.k = k; b.tabIndex = 0; b.setAttribute('role', 'button');
  const top = el('div', 'dtop');
  top.append(el('span', 'dot'), el('b', '', pr === GENERIC ? d.name.value : pr.model.split(' · ')[0]));
  const x = el('button', 'dx', hiddenRow ? t('show') : '×');
  x.title = hiddenRow ? t('show') : t('hide'); x.setAttribute('aria-label', x.title);
  x.onclick = (ev) => { ev.stopPropagation(); hiddenPref[k] = !hiddenRow; putPref('hidden', hiddenPref); if (!hiddenRow && selected === k) selected = null; render(); };
  top.append(x);
  b.append(top, el('small', '', `${pr === GENERIC ? t('generic').split(':')[0] : d.name.value} · ${t('channel').toLowerCase()} ${u.channel + 1}`));
  const pick = () => { if (hiddenRow) return; selected = k; learning = false; editing = null; render(); };
  b.onclick = pick; b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
  return b;
}
function renderDevices() {
  const nav = $('devices');
  nav.replaceChildren(el('div', 'cap', t('devices')));
  const list = devices(), hid = allDevices().filter(isHidden);
  if (!list.length) nav.append(Object.assign(el('div', '', t('none')), { id: 'empty' }));
  for (const d of list) nav.append(devButton(d, false));
  const add = el('button', 'addbtn', t('addDevice'));
  add.onclick = () => { editing = { profile: null, key: selected }; renderUnit(); };
  nav.append(add, el('div', 'grow'));
  if (hid.length) {
    const tg = el('button', 'link hidlink', showHidden ? t('hideOff') : t('hidden', { n: hid.length }));
    tg.onclick = () => { showHidden = !showHidden; renderDevices(); };
    nav.append(tg);
    if (showHidden) for (const d of hid) nav.append(devButton(d, true));
  }
  nav.append(el('div', 'cap', t('libraryNote', { n: allProfiles().length })));
}

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }

// Parts of one instrument on one port (JD-Xi's four, Circuit's two) share a family.
const familyOf = (pr) => (pr === GENERIC ? null : allProfiles().filter((p) => p.manufacturer === pr.manufacturer && p.model.split(' · ')[0] === pr.model.split(' · ')[0]));
const kindOf = (pr) => (L.paramsOf(pr).some((p) => p.msg?.type === 'sysex') ? t('bySx') : L.paramsOf(pr).length ? t('byCC') : t('byPC'));

function settingsMenu(anchor, dev, u, pr) {
  const m = $('menu'); m.replaceChildren();
  const box = el('div', 'msettings');
  const groups = L.byBrand(allProfiles());
  const bSel = el('select'); bSel.setAttribute('aria-label', t('brand'));
  bSel.append(new Option(t('noProfile'), ''));
  for (const g of groups) bSel.append(new Option(g.brand, g.brand));
  bSel.value = pr === GENERIC ? '' : pr.manufacturer;
  const mSel = el('select'); mSel.setAttribute('aria-label', t('model'));
  const fill = () => { mSel.replaceChildren(); const g = groups.find((x) => x.brand === bSel.value); mSel.disabled = !g; for (const x of g?.models ?? []) mSel.append(new Option(`${x.model}${x.user ? ` (${t('edUser')})` : ''}`, x.id)); };
  fill(); if (pr !== GENERIC) mSel.value = pr.id;
  bSel.onchange = () => { fill(); u.profile = bSel.value ? mSel.value : GENERIC.id; save(); render(); settingsMenu(anchor, dev, u, profileOf(u)); };
  mSel.onchange = () => { u.profile = mSel.value; save(); render(); };
  const chSel = el('select'); chSel.setAttribute('aria-label', t('channel'));
  for (let i = 0; i < 16; i++) chSel.append(new Option(`${i + 1}`, String(i)));
  chSel.value = String(u.channel);
  chSel.onchange = () => { u.channel = Number(chSel.value); save(); render(); };
  const row = (label, input) => { const l = el('label', 'mfld'); l.append(el('span', '', label), input); return l; };
  const q = el('input', 'msearch'); q.placeholder = t('searchModels', { n: allProfiles().length });
  const hits = el('div', 'mhits');
  q.oninput = () => {
    hits.replaceChildren();
    const f = q.value.trim().toLowerCase(); if (f.length < 2) return;
    const words = f.split(/\s+/);
    const found = allProfiles().filter((x) => words.every((w) => `${x.manufacturer} ${x.model}`.toLowerCase().includes(w))).slice(0, 40);
    for (const x of found) {
      const b = el('button', '', ''); b.append(el('span', 'mb', x.manufacturer), document.createTextNode(` ${x.model}`));
      if (x.lib) b.append(el('span', 'mlib', 'MIDI Guide'));
      b.onclick = () => { u.profile = x.id; u.channel = x.channel ?? u.channel; save(); m.hidden = true; render(); };
      hits.append(b);
    }
  };
  box.append(q, hits, row(t('brand'), bSel), row(t('model'), mSel), row(t('channel'), chSel));
  requestAnimationFrame(() => q.focus());
  const edit = el('button', 'link', pr.user ? t('editDevice') : pr === GENERIC ? t('addDevice') : t('copyDevice'));
  edit.onclick = () => { m.hidden = true; editing = { profile: pr === GENERIC ? null : pr, key: selected, copy: !pr.user && pr !== GENERIC }; renderUnit(); };
  box.append(edit);
  m.append(box);
  openMenuAt(anchor);
}

function presetsMenu(anchor, dev, u, pr) {
  const list = (presets[pr.id] ??= []);
  const m = $('menu'); m.replaceChildren();
  if (!list.length) m.append(el('div', 'mhint', t('noPresets')));
  for (const x of list) {
    const r = el('div', 'mrow');
    const go = el('button', 'grow', `${x.fav ? '★ ' : ''}${x.name}`);
    go.onclick = () => { m.hidden = true; void loadPreset(dev, u, pr, x); };
    const star = el('button', 'icon', x.fav ? '★' : '☆'); star.setAttribute('aria-label', x.fav ? t('unfav') : t('fav'));
    star.onclick = () => { x.fav = !x.fav; putPref('presets', presets); presetsMenu(anchor, dev, u, pr); renderUnit(); };
    const del = el('button', 'icon', '✕'); del.setAttribute('aria-label', t('del'));
    del.onclick = () => { presets[pr.id] = list.filter((y) => y !== x); putPref('presets', presets); presetsMenu(anchor, dev, u, pr); renderUnit(); };
    r.append(go, star, del); m.append(r);
  }
  const add = el('button', 'mfoot', t('savePreset'));
  add.onclick = () => inlineName(add, t('presetName'), (name) => {
    const x = L.makePreset(u, name); list.unshift(x); putPref('presets', presets); m.hidden = true; say(t('presetSaved', { n: x.name }), 'ok', 3000); renderUnit();
  });
  m.append(add);
  openMenuAt(anchor);
}

// The program column: every program with its name, like the list in a plugin's browser.
const hasProgList = (pr) => pr !== GENERIC && (pr.programs?.count ?? 0) > 0 && (pr.programs?.count ?? 0) <= 256;
let progQuery = '';
function paintProgs() {
  const box = $('progs');
  const dev = deviceByKey(selected), u = dev ? unitFor(dev) : null, pr = profileOf(u);
  if (!dev || editing || !hasProgList(pr)) { box.hidden = true; return; }
  box.hidden = false;
  const first = pr.programs.first ?? 1, count = pr.programs.count;
  const keepScroll = box.querySelector('.plist')?.scrollTop;
  box.replaceChildren();
  const h = el('div', 'phead'); h.append(el('b', '', t('programs')));
  box.append(h);
  const q = el('input', 'msearch'); q.placeholder = t('search'); q.value = progQuery;
  q.oninput = () => { progQuery = q.value; draw(); };
  const list = el('div', 'plist');
  const draw = () => {
    list.replaceChildren();
    const f = progQuery.trim().toLowerCase();
    for (let i = 0; i < count; i++) {
      const name = programName(pr, i);
      if (f && !`${i + first} ${name}`.toLowerCase().includes(f)) continue;
      const b = el('button', i === u.program ? 'on' : '');
      b.append(el('span', 'pn', String(i + first)), el('span', 'pt', name || '—'));
      b.onclick = () => void setProgramFor(dev, u, pr, i);
      list.append(b);
    }
  };
  draw();
  box.append(q, list);
  const foot = el('div', 'pfoot');
  if (pr.programs.nameRead && dev.inputPort) {
    const rd = el('button', 'btn', scan?.k === selected ? t('stop') : t('readNames'));
    rd.onclick = () => { if (scan) scan.stop = true; else void scanNames(dev, u, pr); };
    foot.append(rd);
  }
  if (Number.isFinite(u.program)) {
    const ren = el('button', 'link', t('nameThis'));
    ren.onclick = () => inlineName(ren, t('renameProg'), (name) => { (progNames[pr.id] ??= {})[u.program] = name; putPref('programNames', progNames); renderUnit(); }, programName(pr, u.program));
    foot.append(ren);
  }
  if (foot.childNodes.length) box.append(foot);
  if (keepScroll !== undefined) list.scrollTop = keepScroll; else requestAnimationFrame(() => list.querySelector('button.on')?.scrollIntoView({ block: 'center' }));
}
async function setProgramFor(dev, u, pr, n) {
  const count = pr.programs?.count ?? 128, first = pr.programs?.first ?? 1;
  const p = Math.max(0, Math.min(count - 1, n));
  u.program = p; save(); renderUnit();
  try {
    await send(dev, L.programChange(pr, p, u.channel));
    say(t('sent', { p: t('program'), v: `${p + first} ${programName(pr, p)}`.trim() }), '', 3000);
    if (pr.programs?.nameRead && L.nameNeedsLoad(pr)) setTimeout(() => void readName(dev, u, pr, p), 250);
  } catch (e) { say(t('failed', { e: errText(e) }), 'bad', 6000); }
}

function renderUnit() {
  const box = $('unit');
  box.replaceChildren();
  paintConn();
  if (editing) { $('progs').hidden = true; renderEditor(box); return; }
  const dev = deviceByKey(selected);
  if (!dev) { $('progs').hidden = true; return; }
  const u = unitFor(dev), pr = profileOf(u);
  paintProgs();
  const head = el('div', 'uhead');
  const left = el('div', 'grow');
  left.append(el('div', 'maker', pr === GENERIC ? t('generic').split(':')[0] : pr.manufacturer), el('h2', '', pr === GENERIC ? dev.name.value : pr.model.split(' · ')[0]));
  const sub = el('div', 'sub');
  sub.append(el('span', '', `${t('port')} «${dev.name.value}» · ${t('channel').toLowerCase()} ${u.channel + 1}${pr === GENERIC ? '' : ` · ${kindOf(pr)}`}`));
  if (pr.status === 'draft') sub.append(el('span', 'draft', pr.lib ? t('fromGuide') : t('draft')));
  const set = el('button', 'pill', t('profileBtn'));
  set.onclick = (ev) => settingsMenu(ev.currentTarget, dev, u, pr);
  sub.append(set);
  if (pr.note) {
    const inf = el('button', `pill${noteOpen ? ' on' : ''}`, 'ⓘ'); inf.title = t('info'); inf.setAttribute('aria-label', t('info'));
    inf.onclick = () => { noteOpen = !noteOpen; renderUnit(); };
    sub.append(inf);
  }
  left.append(sub);
  head.append(left);

  const first = pr.programs?.first ?? 1, count = pr.programs?.count ?? 128;
  const prog = el('div', 'prog');
  const prev = el('button', '', '◀'); prev.setAttribute('aria-label', t('prev'));
  const next = el('button', '', '▶'); next.setAttribute('aria-label', t('next'));
  const mid = el('div', 'pmid');
  const num = el('input'); num.id = 'pnum'; num.inputMode = 'numeric'; num.setAttribute('aria-label', t('program'));
  num.value = Number.isFinite(u.program) ? String(u.program + first) : '';
  num.placeholder = '—';
  const nameBtn = el('button', 'pname', Number.isFinite(u.program) ? (programName(pr, u.program) || '—') : t('programs'));
  nameBtn.title = t('programs');
  mid.append(el('label', '', t('program')), num, nameBtn);
  prog.append(prev, mid, next);
  if (!count || hasProgList(pr)) prog.hidden = true;
  prev.onclick = () => void setProgramFor(dev, u, pr, (u.program ?? 0) - 1);
  next.onclick = () => void setProgramFor(dev, u, pr, (u.program ?? -1) + 1);
  num.onchange = () => { const n = parseInt(num.value, 10); if (Number.isFinite(n)) void setProgramFor(dev, u, pr, n - first); };
  nameBtn.onclick = (ev) => programList(ev.currentTarget, pr, u, (n) => setProgramFor(dev, u, pr, n));
  const acts = el('div', 'acts');
  const all = el('button', 'btn primary', t('sendAll'));
  all.onclick = async () => {
    const msgs = L.recallMessages(pr, u);
    try { await send(dev, msgs); say(t('sentAll', { n: msgs.length, u: pr === GENERIC ? dev.name.value : pr.model }), 'ok', 4000); } catch (e) { say(t('failed', { e: errText(e) }), 'bad', 6000); }
  };
  const row2 = el('div', 'arow');
  const lrn = el('button', `btn${learning ? ' learning' : ''}`, t('learn'));
  lrn.disabled = !dev.inputPort;
  lrn.onclick = () => { learning = !learning; lrn.classList.toggle('learning', learning); say(learning ? t('learning') : '', ''); };
  const pb = el('button', 'btn', t('presetsBtn'));
  pb.onclick = (ev) => presetsMenu(ev.currentTarget, dev, u, pr);
  row2.append(lrn, pb);
  acts.append(all, row2);
  head.append(prog, acts);
  box.append(head);

  // Favourite presets, one click away, only when there are some.
  const favs = (presets[pr.id] ?? []).filter((x) => x.fav);
  if (favs.length) { const fb = el('div', 'presets'); for (const x of favs) { const b = el('button', 'chip', `★ ${x.name}`); b.onclick = () => void loadPreset(dev, u, pr, x); fb.append(b); } box.append(fb); }
  if (noteOpen && pr.note) box.append(el('div', 'note', pr.note));

  // Parts of one instrument as tabs.
  const fam = familyOf(pr);
  if (fam && fam.length > 1) {
    const tabs = el('div', 'tabs'); tabs.setAttribute('role', 'tablist');
    for (const f of fam) {
      const tb = el('button', f.id === pr.id ? 'on' : '', f.model.split(' · ')[1] ?? f.model);
      tb.setAttribute('role', 'tab'); tb.setAttribute('aria-selected', String(f.id === pr.id));
      tb.onclick = () => { (u.progBy ??= {})[pr.id] = u.program; u.profile = f.id; u.program = u.progBy[f.id] ?? null; save(); render(); };
      tabs.append(tb);
    }
    box.append(tabs);
  }

  let sections = [...(pr.sections ?? [])];
  if (pr.pickSection && sections.length > 1) {
    const view = (u.view ??= {});
    const i = Math.min(view[pr.id] ?? 0, sections.length - 1);
    const pick = el('label', 'pickrow');
    const sel = el('select');
    sections.forEach((s2, j) => sel.append(new Option(s2.title, String(j))));
    sel.value = String(i);
    sel.onchange = () => { view[pr.id] = Number(sel.value); save(); renderUnit(); };
    pick.append(el('span', '', t('effect')), sel);
    box.append(pick);
    sections = [sections[i]];
  }
  const grid = el('div'); grid.id = 'sections';
  if (pr.pickSection) grid.className = 'wide';
  if (u.learned?.length) sections.push({ title: t('learnedT'), color: '#9aa1ab', params: u.learned, learned: true });
  if (!sections.length) box.append(el('div', 'note', pr === GENERIC ? t('generic') : t('noControls')));
  for (const s2 of sections) {
    const color = s2.color ?? '#4fb3ff';
    const sec = el('div', 'sec'); sec.style.setProperty('--c', color);
    const h3 = el('h3'); h3.append(el('span', 'grow', s2.title));
    const chooserP = s2.params.find((p) => p.variant);
    if (chooserP) h3.append(variantSelect(dev, u, chooserP));
    sec.append(h3);
    const names = L.sectionLabels(s2, u.values);
    const row = el('div', 'knobs');
    for (const p of s2.params) {
      if (p.variant) continue;
      if (names[p.id] === null) continue;
      const q = names[p.id] ? { ...p, label: names[p.id] } : p;
      row.append(knob(dev, u, q, color, !!s2.learned));
    }
    sec.append(row); grid.append(sec);
  }
  box.append(grid);
}
// The effect or model a section is set to: its knobs take their names from it.
function variantSelect(dev, u, p) {
  const sel = el('select', 'vsel'); sel.dataset.id = p.id; sel.setAttribute('aria-label', p.label);
  const local = p.msg?.type === 'local';
  if (u.values[p.id] === undefined) sel.append(new Option(local ? t('whichModel') : `${p.label}…`, ''));
  for (const o of p.options) sel.append(new Option(o.label, String(o.value)));
  const cur = u.values[p.id] !== undefined ? L.optionAt(p, u.values[p.id]) : null;
  sel.value = cur ? String(cur.value) : '';
  if (local) { sel.title = t('localHint'); sel.classList.add('local'); }
  sel.onchange = () => {
    const v = Number(sel.value); if (!Number.isFinite(v)) return;
    u.values[p.id] = v; save();
    if (p.msg?.type !== 'local') { sendParam(dev, u, p, v); say(t('sent', { p: p.label, v: L.display(p, v) }), '', 2500); }
    renderUnit();
  };
  return sel;
}

async function loadPreset(dev, u, pr, x) {
  u.program = x.program; u.values = { ...u.values, ...x.values }; save(); renderUnit();
  try { await send(dev, L.presetMessages(pr, u, x)); say(t('presetLoaded', { n: x.name }), 'ok', 3000); } catch (e) { say(t('failed', { e: errText(e) }), 'bad', 6000); }
}
function programList(anchor, pr, u, setProgram) {
  const first = pr.programs?.first ?? 1, count = pr.programs?.count ?? 128;
  const m = $('menu'); m.replaceChildren();
  const q = el('input', 'msearch'); q.placeholder = t('search');
  const list = el('div', 'mlist');
  const draw = () => {
    list.replaceChildren();
    const f = q.value.trim().toLowerCase();
    for (let i = 0; i < count; i++) {
      const name = programName(pr, i);
      if (f && !`${i + first} ${name}`.toLowerCase().includes(f)) continue;
      const b = el('button', i === u.program ? 'on' : '');
      b.append(el('span', 'pn', String(i + first)), document.createTextNode(name || '—'));
      b.onclick = () => { m.hidden = true; void setProgram(i); };
      list.append(b);
    }
  };
  q.oninput = draw; draw();
  m.append(q, list);
  requestAnimationFrame(() => list.querySelector('button.on')?.scrollIntoView({ block: 'center' }));
  if (Number.isFinite(u.program)) {
    const ren = el('button', 'mfoot', `✎ ${t('renameProg')}`);
    ren.onclick = () => inlineName(ren, t('renameProg'), (name) => { (progNames[pr.id] ??= {})[u.program] = name; putPref('programNames', progNames); m.hidden = true; renderUnit(); }, programName(pr, u.program));
    m.append(ren);
  }
  openMenuAt(anchor);
  q.focus();
}
function openMenuAt(anchor) {
  const m = $('menu'); m.hidden = false;
  const a = anchor.getBoundingClientRect(), r = m.getBoundingClientRect();
  m.style.left = `${Math.max(6, Math.min(a.left, innerWidth - r.width - 6))}px`;
  m.style.top = `${Math.min(a.bottom + 4, innerHeight - r.height - 6)}px`;
}
// A text field in place of a button (LUNA's web view has no prompt()).
function inlineName(btn, label, done, value = '') {
  const inp = el('input', 'inline'); inp.placeholder = label; inp.value = value; inp.setAttribute('aria-label', label);
  btn.replaceWith(inp); inp.focus(); inp.select();
  let over = false;
  const finish = (ok) => { if (over) return; over = true; const v = inp.value.trim(); if (ok && v) done(v); else renderUnit(); };
  inp.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
  inp.onblur = () => finish(true);
}

// --- the form for your own hardware -----------------------------------------------------------
function renderEditor(box) {
  const src = editing.profile;
  const f = el('form', 'editor');
  f.onsubmit = (e) => e.preventDefault();
  f.append(el('h2', '', t('edTitle')), el('p', 'hint', t('edHelp')));
  const field = (label, input) => { const l = el('label', 'fld'); l.append(el('span', '', label), input); return l; };
  const inp = (v, attrs = {}) => { const i = el('input'); i.value = v ?? ''; Object.assign(i, attrs); return i; };
  const brand = inp(src?.manufacturer), model = inp(src?.model);
  const match = inp(src?.user ? (src.match?.[0] ?? '').replace(/\\/g, '') : (deviceByKey(editing.key)?.name.value ?? ''));
  const ch = inp(String((src?.channel ?? 0) + 1), { type: 'number', min: 1, max: 16 });
  const count = inp(String(src?.programs?.count ?? 128), { type: 'number', min: 1, max: 128 });
  const firstSel = el('select'); firstSel.append(new Option('1', '1'), new Option('0', '0')); firstSel.value = String(src?.programs?.first ?? 1);
  const row1 = el('div', 'frow'); row1.append(field(t('brand'), brand), field(t('model'), model));
  const row2 = el('div', 'frow'); row2.append(field(t('edMatch'), match), field(t('channel'), ch), field(t('edCount'), count), field(t('edFirst'), firstSel));
  const find = el('button', 'link', `↗ ${t('edFind')}`);
  find.type = 'button';
  find.onclick = () => { const q = encodeURIComponent(`${brand.value} ${model.value} MIDI implementation chart`); luna.gui.openUrl(`https://www.google.com/search?q=${q}`).catch((e) => note('openUrl', { e: errText(e) })); };
  const controls = el('textarea'); controls.rows = 9; controls.value = src ? L.controlsText(src) : ''; controls.placeholder = 'Filter; Cutoff; 74\nFilter; Resonance; 71\nEnvelope; Attack; 73';
  const names = el('textarea'); names.rows = 5; names.value = (src?.programs?.names ?? []).join('\n');
  const msg = el('div', 'hint bad');
  const btns = el('div', 'frow');
  const saveB = el('button', 'btn primary', t('edSave')); saveB.type = 'button';
  const cancel = el('button', 'btn', t('edCancel')); cancel.type = 'button';
  const copyJ = el('button', 'btn', t('edCopyJson')); copyJ.type = 'button';
  const pasteJ = el('button', 'btn', t('edPasteJson')); pasteJ.type = 'button';
  let pasted = null;
  const build = () => {
    if (pasted) return { profile: pasted, errors: [] };
    return L.profileFromForm({ id: src?.user ? src.id : undefined, manufacturer: brand.value, model: model.value, match: match.value, channel: ch.value, count: count.value, first: firstSel.value, controls: controls.value, names: names.value });
  };
  saveB.onclick = () => {
    try {
      const { profile, errors } = build();
      if (errors.length) { msg.textContent = t('edBad', { l: errors.join(', ') }); return; }
      userProfiles = [...userProfiles.filter((p) => p.id !== profile.id), profile];
      putPref('profiles', userProfiles);
      const u = units[editing.key]; if (u) { u.profile = profile.id; u.channel = profile.channel; save(); }
      editing = null; say(t('edSaved', { n: `${profile.manufacturer} ${profile.model}` }), 'ok', 4000); render();
    } catch (e) { msg.textContent = errText(e); }
  };
  cancel.onclick = () => { editing = null; renderUnit(); };
  copyJ.onclick = async () => { try { const { profile } = build(); if (await window.AddOnCopy?.(JSON.stringify(profile, null, 1))) say(t('copied'), 'ok', 2500); } catch (e) { msg.textContent = errText(e); } };
  pasteJ.onclick = () => {
    controls.value = ''; controls.placeholder = t('pasteHere'); controls.focus();
    controls.oninput = () => { try { const p = JSON.parse(controls.value); if (p?.manufacturer && p?.model && Array.isArray(p.sections)) { pasted = { ...p, id: p.id?.startsWith('user-') ? p.id : `user-${p.id ?? Date.now()}`, user: true, status: 'user' }; msg.textContent = `${p.manufacturer} ${p.model}`; brand.value = p.manufacturer; model.value = p.model; } } catch { pasted = null; } };
  };
  btns.append(saveB, cancel, el('span', 'grow'), pasteJ, copyJ);
  if (src?.user) {
    const delB = el('button', 'btn danger', t('edDelete')); delB.type = 'button';
    delB.onclick = () => { userProfiles = userProfiles.filter((p) => p.id !== src.id); putPref('profiles', userProfiles); for (const u of Object.values(units)) if (u.profile === src.id) u.profile = GENERIC.id; save(); editing = null; render(); };
    btns.append(delB);
  }
  f.append(row1, row2, find, field(t('edControls'), controls), field(t('edNames'), names), msg, btns);
  box.append(f);
}

function knob(dev, u, p, color, learned) {
  if (p.trigger) return trigger(dev, u, p, color);
  if (p.options?.length === 2) return toggle(dev, u, p, color);
  if (p.options) return chooser(dev, u, p, color);
  return dial(dev, u, p, color, learned);
}
// A footswitch, tap or tuner: a button that sends once and is never recalled.
function trigger(dev, u, p, color) {
  const b = el('button', 'trig');
  b.style.setProperty('--c', color);
  b.textContent = p.label;
  b.title = p.msg?.type === 'cc' ? `CC ${p.msg.cc}` : '';
  b.onclick = async () => { try { await send(dev, L.encode(p, p.max ?? 127, u.channel)); say(t('sent', { p: p.label, v: '●' }), '', 2000); } catch (e) { say(t('failed', { e: errText(e) }), 'bad', 6000); } };
  return b;
}
// On/off: a switch, lit when on.
function toggle(dev, u, p, color) {
  const raw = u.values[p.id];
  const cur = raw === undefined ? null : L.optionAt(p, raw);
  const isOn = cur && cur === p.options[p.options.length - 1];
  const b = el('button', `sw${isOn ? ' on' : ''}${cur ? '' : ' unset'}`);
  b.dataset.id = p.id; b.style.setProperty('--c', color);
  b.setAttribute('aria-pressed', String(!!isOn));
  b.append(el('span', 'lamp'), el('span', 'l', p.label), el('span', 'v', cur ? cur.label : '—'));
  b.title = p.msg?.type === 'cc' ? `${p.label} · CC ${p.msg.cc}` : p.label;
  b.onclick = () => {
    const o = isOn ? p.options[0] : p.options[p.options.length - 1];
    u.values[p.id] = o.value; sendParam(dev, u, p, o.value); save();
    say(t('sent', { p: p.label, v: o.label }), '', 2500); renderUnit();
  };
  return b;
}
// Named values (a waveform, a mode): a list instead of a knob.
function chooser(dev, u, p, color) {
  const box = el('label', 'knob opt');
  box.dataset.id = p.id;
  const sel = el('select');
  sel.style.setProperty('--c', color);
  if (u.values[p.id] === undefined) sel.append(new Option('—', ''));
  for (const o of p.options) sel.append(new Option(o.label, String(o.value)));
  const cur = u.values[p.id] !== undefined ? L.optionAt(p, u.values[p.id]) : null;
  sel.value = cur ? String(cur.value) : '';
  sel.onchange = () => {
    const v = Number(sel.value); if (!Number.isFinite(v)) return;
    u.values[p.id] = v; sendParam(dev, u, p, v); save();
    say(t('sent', { p: p.label, v: L.display(p, v) }), '', 2500);
  };
  box.append(sel, el('div', 'l', p.label));
  box.title = p.msg?.type === 'cc' ? `${p.label} · CC ${p.msg.cc}` : p.label;
  return box;
}
function dial(dev, u, p, color, learned) {
  const el = document.createElement('div');
  const raw = u.values[p.id];
  el.className = `knob${raw === undefined ? ' unset' : ''}`;
  el.dataset.id = p.id;
  el.tabIndex = 0;
  el.setAttribute('role', 'slider');
  el.setAttribute('aria-label', p.label);
  const { min, max } = L.rangeOf(p);
  el.setAttribute('aria-valuemin', String(min)); el.setAttribute('aria-valuemax', String(max));
  el.innerHTML = `${knobSvg(color, L.norm(p, raw))}<div class="v"></div><div class="l"></div>`;
  el.querySelector('.v').textContent = raw === undefined ? '—' : L.display(p, raw);
  el.querySelector('.l').textContent = p.label;
  el.title = `${p.label}${p.msg?.type === 'cc' ? ` · CC ${p.msg.cc}` : ''}`;
  const set = (v) => {
    const nv = Math.max(min, Math.min(max, Math.round(v)));
    if (nv === u.values[p.id]) return;
    u.values[p.id] = nv; showValue(keyOf(dev.name.value), p.id); sendParam(dev, u, p, nv); save();
    say(t('sent', { p: p.label, v: L.display(p, nv) }), '', 2500);
  };
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    el.setPointerCapture?.(ev.pointerId);
    const y0 = ev.clientY, v0 = u.values[p.id] ?? Math.round((min + max) / 2);
    const span = Math.max(1, max - min);
    const move = (e) => set(v0 + ((y0 - e.clientY) / (e.shiftKey ? 600 : 160)) * span);
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  });
  el.addEventListener('wheel', (ev) => { ev.preventDefault(); set((u.values[p.id] ?? min) + (ev.deltaY < 0 ? 1 : -1) * (ev.shiftKey ? 1 : Math.max(1, Math.round((max - min) / 64)))); }, { passive: false });
  el.addEventListener('keydown', (ev) => {
    const step = ev.shiftKey ? Math.max(1, Math.round((max - min) / 16)) : 1;
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowRight') { ev.preventDefault(); set((u.values[p.id] ?? min) + step); }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft') { ev.preventDefault(); set((u.values[p.id] ?? min) - step); }
  });
  el.addEventListener('dblclick', () => { if (p.default !== undefined) set(p.default); });
  if (learned) el.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    menu(ev.clientX, ev.clientY, [
      [t('rename'), () => inlineName(el.querySelector('.l'), t('rename'), (n) => { p.label = n; save(); render(); }, p.label)],
      [t('remove'), () => { u.learned = u.learned.filter((q) => q.id !== p.id); delete u.values[p.id]; save(); render(); }],
    ]);
  });
  return el;
}

function menu(x, y, items) {
  const m = $('menu');
  m.replaceChildren(...items.map(([label, fn]) => { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { m.hidden = true; fn(); }; return b; }));
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(x, innerWidth - r.width - 6)}px`; m.style.top = `${Math.min(y, innerHeight - r.height - 6)}px`;
}
document.addEventListener('pointerdown', (e) => { if (!$('menu').contains(e.target)) $('menu').hidden = true; });

function render() {
  if (!selected || !devices().some((d) => keyOf(d.name.value) === selected)) selected = devices()[0] ? keyOf(devices()[0].name.value) : null;
  renderDevices(); renderUnit();
}

// --- start -----------------------------------------------------------------------------------
(async () => {
  $('ver').textContent = `v${VERSION}`;
  const sel = $('lang');
  for (const [c, v] of Object.entries(I18N)) sel.append(new Option(v._name, c));
  sel.value = I18N[lang] ? lang : 'en';
  sel.onchange = () => { lang = sel.value; try { localStorage.setItem(`${KEY}lang`, lang); } catch {} paintStatic(); render(); };
  const isWin = /win/i.test(navigator.platform || '') || /windows/i.test(navigator.userAgent);
  const paintStatic = () => {
    $('recallL').textContent = t('recall'); $('panic').textContent = t('panic'); $('panic').title = t('panicT');
    $('beta').textContent = t('beta'); $('ver').title = `${t('aboutT')}: ${t('about')}`;
    const q = el('b', '', '?'); $('help').replaceChildren(q, el('span', '', t('helpBtn'))); $('help').title = t('help');
    if ($('saved').textContent) $('saved').textContent = store ? t('saved') : t('notSaved');
    const wn = $('winnote'); wn.hidden = !isWin; wn.textContent = t('winNote');
    document.documentElement.lang = lang; sel.value = lang;
  };
  paintStatic();
  window.AddOnTour?.attach({
    button: $('help'), key: `${KEY}tourSeen`,
    labels: () => ({ next: t('tNext'), back: t('tBack'), skip: t('tSkip'), done: t('tDone') }),
    language: {
      sel: '#lang',
      list: () => Object.keys(I18N).map((c) => [c, I18N[c]._name]),
      current: () => lang,
      set: (c) => { lang = c; try { localStorage.setItem(`${KEY}lang`, lang); } catch { /* not fatal */ } paintStatic(); render(); },
      title: () => t('langT'), text: () => t('langX'),
    },
    steps: () => [
      { sel: '#devices', title: () => t('g1t'), text: () => t('g1') },
      { sel: () => (document.querySelector('#progs:not([hidden])') ? '#progs' : '.uhead .sub'), title: () => t('g2t'), text: () => t('g2') },
      { sel: () => (document.querySelector('#sections .sec') ? '#sections' : '#unit'), title: () => t('g3t'), text: () => t('g3') },
      { sel: () => (document.querySelector('.acts') ? '.acts' : 'header'), title: () => t('g4t'), text: () => t('g4') },
      { sel: '#help', title: () => t('zt'), text: () => t('z') },
      { sel: '#ver', title: () => t('aboutT'), text: () => t('about') },
    ],
  });
  $('ver').onclick = async (ev) => {
    if (!ev.altKey) return;
    const text = JSON.stringify({ version: VERSION, window: window.AddOnWinFit?.info?.(), ua: navigator.userAgent, midiIn: probe, devices: allDevices().map((d) => ({ name: d.name.value, in: !!d.inputPort, out: !!d.outputPort, hidden: isHidden(d), received: inStats[keyOf(d.name.value)] ?? null })), units, log }, null, 2);
    try { if (await window.AddOnCopy?.(text)) say(t('report'), 'ok', 4000); } catch { /* nothing */ }
  };
  for (;;) {
    try { luna = await Luna.connect(); break; } catch { say(t('waiting')); await new Promise((r) => setTimeout(r, 1500)); }
  }
  say('');
  Luna.bindShortcuts?.(luna, { onError: () => undefined });
  await loadPrefs();
  midi = new Luna.SendMidi(luna);
  input = new Luna.MidiInput(luna);
  await luna.midiDevices.watch().ready;
  const relist = () => { for (const d of allDevices()) listenTo(d); render(); };
  luna.midiDevices.onChange(relist);
  // A unit switched on later: follow LUNA's list, and look again every few seconds in case a push was missed.
  let seen = allDevices().map((d) => d.name.value).join('|');
  setInterval(async () => {
    if (document.hidden) return;
    try { await luna.midiDevices.load?.(); } catch { /* keep the last list */ }
    const now = allDevices().map((d) => d.name.value).join('|');
    if (now !== seen) { seen = now; note('devices changed', { now }); relist(); } else for (const d of allDevices()) listenTo(d);
  }, 4000);
  $('panic').onclick = () => void panic();
  $('recall').onchange = async () => {
    recallOn = $('recall').checked;
    if (store) { try { if (store.value('gear', 'recall').value === undefined) await store.add('gear', 'recall', recallOn); else await store.set('gear', 'recall', recallOn); } catch (e) { note('pref save failed', { e: errText(e) }); } }
  };
  try { await luna.sessions.ready(); luna.sessions.focused.onChange(async () => { await loadSession(); render(); }); } catch (e) { note('sessions', { e: errText(e) }); }
  await loadSession();
  relist();
  void probeInput();
})();
