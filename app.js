// Built by tools/bundle.mjs from logic.js, profiles-data.js, profiles.js and main.js: edit those.
(() => {
const L = (() => {
// MIDI Gear: the part that knows nothing about LUNA or the page.
//
// A device is described by a PROFILE (profiles.js): its sections and parameters, and for each
// parameter the MIDI message that sets it. This file turns a parameter and a value into bytes,
// turns bytes coming back from the unit into a parameter and a value, and keeps the settings
// that are saved with the session.
//
// A parameter's message is one of:
//   { type: 'cc', cc }                         7-bit Control Change
//   { type: 'cc14', msb, lsb }                 14-bit CC pair (msb then lsb)
//   { type: 'nrpn', msb, lsb, hiRes }          NRPN (CC 99/98, data on 6 and, when hiRes, 38)
//   { type: 'sysex', set: [...], req?: [...] } SysEx built from a template
// SysEx templates are byte arrays whose items may be tokens:
//   'n'  the device number / channel (0-15) on its own    'n+0x10' etc. '<base>+n' adds it
//   'v'  the value, 7 bits      'vH' 'vL'  the value split in two 7-bit bytes (high first)
//   'v4H' 'v4L'  the value as two 4-bit nibbles   'v28'  four 7-bit bytes (28 bits, high first)
// The same template, read backwards, decodes what the unit sends.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** The range a parameter's raw value lives in. */
function rangeOf(param) {
  if (Array.isArray(param.values)) return { min: 0, max: param.values.length - 1 };
  const m = param.msg ?? {};
  const bits = m.type === 'cc14' || (m.type === 'nrpn' && m.hiRes) ? 16383 : 127;
  return { min: param.min ?? 0, max: param.max ?? bits };
}

/** A raw value as the unit shows it: its value name, or its number with the profile's format. */
function display(param, raw) {
  if (!isNum(raw)) return '—';
  if (Array.isArray(param.options)) return optionAt(param, raw)?.label ?? String(raw);
  if (Array.isArray(param.values)) return String(param.values[clamp(Math.round(raw), 0, param.values.length - 1)] ?? raw);
  const f = param.format;
  if (!f) return String(Math.round(raw));
  const { min, max } = rangeOf(param);
  const x = f.from !== undefined ? f.from + ((raw - min) / Math.max(1, max - min)) * (f.to - f.from) : raw + (f.offset ?? 0);
  const n = f.decimals !== undefined ? x.toFixed(f.decimals) : String(Math.round(x));
  return `${f.signed && x > 0 ? '+' : ''}${n}${f.unit ? ` ${f.unit}` : ''}`;
}

/** The named value a raw value falls in (options may cover a range: { label, value, max }). */
function optionAt(param, raw) {
  const o = param.options ?? [];
  return o.find((x) => raw >= x.value && raw <= (x.max ?? x.value)) ?? o.filter((x) => x.value <= raw).pop() ?? null;
}

/** 0..1 position of a raw value, for knobs and sliders. */
function norm(param, raw) {
  const { min, max } = rangeOf(param);
  return isNum(raw) ? clamp((raw - min) / Math.max(1, max - min), 0, 1) : 0;
}
function fromNorm(param, x) {
  const { min, max } = rangeOf(param);
  return Math.round(min + clamp(x, 0, 1) * (max - min));
}

function token(t, n, v) {
  if (typeof t === 'number') return [t & 0xff];
  const plus = /^(0x[0-9a-f]+|\d+)\+n$/i.exec(t);
  if (plus) return [(Number(plus[1]) + n) & 0x7f];
  switch (t) {
    case 'n': return [n & 0x0f];
    case 'v': return [v & 0x7f];
    case 'vH': return [(v >> 7) & 0x7f];
    case 'vL': return [v & 0x7f];
    case 'v4H': return [(v >> 4) & 0x0f];
    case 'v4L': return [v & 0x0f];
    case 'v28': return [(v >> 21) & 0x7f, (v >> 14) & 0x7f, (v >> 7) & 0x7f, v & 0x7f];
    default: throw new Error(`unknown SysEx token "${t}"`);
  }
}
/** Fill a SysEx template. */
function fillSysex(tpl, channel, value = 0) {
  const out = tpl.flatMap((t) => token(t, channel, value));
  if (out[0] !== 0xf0 || out[out.length - 1] !== 0xf7) throw new Error('a SysEx template must start with 0xF0 and end with 0xF7');
  return out;
}

/**
 * The messages that set `param` to `raw` on `channel` (0-15), each as
 * { kind: 'cc', cc, value, channel } or { kind: 'sysex', bytes }.
 */
function encode(param, raw, channel = 0) {
  const { min, max } = rangeOf(param);
  const v = clamp(Math.round(raw), min, max);
  const m = param.msg ?? {};
  const ch = param.channel ?? ((channel + (param.channelOffset ?? 0)) & 0x0f);
  const cc = (n, value) => ({ kind: 'cc', cc: n, value: value & 0x7f, channel: ch });
  switch (m.type) {
    case 'local': return [];
    case 'cc': return [cc(m.cc, v)];
    case 'cc14': return [cc(m.msb, v >> 7), cc(m.lsb, v)];
    case 'nrpn': return [cc(99, m.msb), cc(98, m.lsb), cc(6, m.hiRes ? v >> 7 : v), ...(m.hiRes ? [cc(38, v)] : [])];
    case 'sysex': return [{ kind: 'sysex', bytes: fillSysex(m.set, ch, v) }];
    default: throw new Error(`parameter ${param.id} has no message`);
  }
}

/** The SysEx that asks the unit for `param`'s value, or null when it cannot be asked. */
function request(param, channel = 0) {
  const m = param.msg ?? {};
  return m.type === 'sysex' && m.req ? fillSysex(m.req, param.channel ?? channel, 0) : null;
}

/** Messages that select `program` (0-based) and, when given, its bank. */
function programChange(profile, program, channel = 0, bank) {
  const p = profile.programs ?? {};
  channel = (channel + (p.channelOffset ?? 0)) & 0x0f;
  const out = [];
  if (bank !== undefined && p.bank) {
    if (p.bank.msb !== undefined) out.push({ kind: 'cc', cc: 0, value: p.bank.msb === 'bank' ? bank : p.bank.msb, channel });
    if (p.bank.lsb !== undefined) out.push({ kind: 'cc', cc: 32, value: p.bank.lsb === 'bank' ? bank : p.bank.lsb, channel });
  }
  if (bank === undefined && p.bank) {
    if (p.bank.msb !== undefined && p.bank.msb !== 'bank') out.push({ kind: 'cc', cc: 0, value: p.bank.msb, channel });
    if (p.bank.lsb !== undefined && p.bank.lsb !== 'bank') out.push({ kind: 'cc', cc: 32, value: p.bank.lsb, channel });
  }
  out.push({ kind: 'pc', program: clamp(program, 0, 127), channel });
  return out;
}

/** Every parameter of a profile, flat, with its section. */
function paramsOf(profile) {
  return (profile.sections ?? []).flatMap((s) => (s.params ?? []).map((p) => ({ ...p, section: s.title })));
}

/**
 * Which parameter an incoming CC sets, with its raw value. The caller keeps only messages on the
 * unit's channel; `pending` holds the first half of a 14-bit pair until the second arrives.
 */
function decodeCC(params, cc, value, pending = {}, offset = 0) {
  for (const p of params) {
    const m = p.msg ?? {};
    if ((p.channelOffset ?? 0) !== offset || p.trigger) continue;
    if (m.type === 'cc' && m.cc === cc) return { id: p.id, raw: value };
    if (m.type === 'cc14' && m.msb === cc) { pending[p.id] = value; return null; }
    if (m.type === 'cc14' && m.lsb === cc) return { id: p.id, raw: ((pending[p.id] ?? 0) << 7) | value };
  }
  return null;
}

/** Which parameter an incoming SysEx sets, reading the `set` template backwards. */
function decodeSysex(profile, bytes, channel = 0) {
  for (const p of paramsOf(profile)) {
    const m = p.msg ?? {};
    if (m.type !== 'sysex') continue;
    const tpl = m.reply ?? m.set;
    let i = 0, v = 0, ok = true;
    for (const t of tpl) {
      if (typeof t === 'number') { if (bytes[i++] !== t) { ok = false; break; } continue; }
      if (t === 'n' || /\+n$/i.test(t)) { const base = t === 'n' ? 0 : Number(t.split('+')[0]); if (((bytes[i++] ?? -1) - base) !== (p.channel ?? channel)) { ok = false; break; } continue; }
      if (t === 'v' || t === 'vL') { v = (t === 'vL' ? v : 0) | (bytes[i++] & 0x7f); continue; }
      if (t === 'vH') { v = (bytes[i++] & 0x7f) << 7; continue; }
      if (t === 'v4H') { v = (bytes[i++] & 0x0f) << 4; continue; }
      if (t === 'v4L') { v |= bytes[i++] & 0x0f; continue; }
      if (t === 'v28') { v = ((bytes[i] << 21) | (bytes[i + 1] << 14) | (bytes[i + 2] << 7) | bytes[i + 3]) >>> 0; i += 4; continue; }
      ok = false; break;
    }
    if (ok && i === bytes.length) return { id: p.id, raw: v };
  }
  return null;
}

/**
 * A section's labels for the value its chooser is set to. A section may hold one parameter with
 * `variant: true` (an effect or amp type, sent to the unit or `local`, kept only here) whose
 * options carry `labels: { paramId: 'Name' }`. Parameters marked `vary` take that name, or are
 * hidden (null) when the chosen option does not name them. Without a choice nothing changes.
 */
function sectionLabels(section, values = {}) {
  const chooser = (section.params ?? []).find((p) => p.variant);
  const out = {};
  if (!chooser) return out;
  const opt = isNum(values[chooser.id]) ? optionAt(chooser, values[chooser.id]) : null;
  if (!opt?.labels) return out;
  for (const p of section.params) if (p.vary) out[p.id] = opt.labels[p.id] ?? null;
  return out;
}

/** Messages that silence every channel of a unit: All Sound Off and All Notes Off. */
function panicMessages() {
  const out = [];
  for (let ch = 0; ch < 16; ch++) out.push({ kind: 'cc', cc: 120, value: 0, channel: ch }, { kind: 'cc', cc: 123, value: 0, channel: ch });
  return out;
}

const rolandSum = (bytes) => (128 - (bytes.reduce((a, b) => a + b, 0) % 128)) % 128;

/**
 * The SysEx that asks a unit for a program's name, or null when its profile cannot. Two kinds:
 *  - `roland`: RQ1 for the name of the sound loaded now (`addr`, `len`), so select it first;
 *  - `microfreak`: Arturia's preset name request, for any stored preset without loading it.
 */
function nameRequest(profile, program = 0) {
  const r = profile.programs?.nameRead;
  if (!r) return null;
  if (r.kind === 'roland') {
    const body = [...r.addr, 0, 0, 0, r.len];
    return [0xf0, 0x41, r.device ?? 0x10, ...r.model, 0x11, ...body, rolandSum(body), 0xf7];
  }
  if (r.kind === 'microfreak') return [0xf0, 0x00, 0x20, 0x6b, 0x07, 0x01, 0x00, 0x01, 0x19, program > 127 ? 1 : 0, program % 128, 0x00, 0xf7];
  return null;
}
/** Whether a name request asks for the loaded sound (so the program must be selected first). */
const nameNeedsLoad = (profile) => profile.programs?.nameRead?.kind === 'roland';

/** The program name in a unit's answer to `nameRequest`, or null when the bytes are not one. */
function parseName(profile, bytes) {
  const r = profile.programs?.nameRead;
  if (!r || !bytes?.length) return null;
  const text = (arr) => String.fromCharCode(...arr.filter((b) => b >= 0x20 && b < 0x7f)).trim();
  if (r.kind === 'roland') {
    const head = [0xf0, 0x41, r.device ?? 0x10, ...r.model, 0x12, ...r.addr];
    if (bytes.length < head.length + 2 || head.some((b, i) => bytes[i] !== b)) return null;
    return text(bytes.slice(head.length, head.length + r.len));
  }
  if (r.kind === 'microfreak') {
    if (bytes[1] !== 0x00 || bytes[2] !== 0x20 || bytes[3] !== 0x6b || bytes[8] !== 0x52) return null;
    const d = bytes.slice(9, -1);
    const end = d.indexOf(0, 12);
    return text(d.slice(12, end < 0 ? undefined : end));
  }
  return null;
}

/** The profile for a MIDI port name: the first whose `match` fits, else null. */
function matchProfile(profiles, portName) {
  const name = String(portName ?? '');
  return profiles.find((p) => (p.match ?? []).some((m) => new RegExp(m, 'i').test(name))) ?? null;
}

/** A unit's settings as saved with the session. */
function blankUnit(profile, portName) {
  const values = {};
  for (const p of paramsOf(profile)) if (p.default !== undefined) values[p.id] = p.default;
  return { port: portName, profile: profile.id, channel: profile.channel ?? 0, program: null, values, learned: [] };
}

/** The messages that bring a unit back to its saved settings: program first, then every value. */
function recallMessages(profile, unit) {
  const out = [];
  if (isNum(unit.program)) out.push(...programChange(profile, unit.program, unit.channel));
  const all = [...paramsOf(profile), ...(unit.learned ?? [])];
  for (const p of all) if (isNum(unit.values?.[p.id]) && !p.noRecall && !p.trigger) out.push(...encode(p, unit.values[p.id], unit.channel));
  return out;
}

/** A parameter made by MIDI learn: a plain CC on the unit's channel. */
function learnedParam(cc, label) {
  return { id: `cc${cc}`, label: label || `CC ${cc}`, msg: { type: 'cc', cc } };
}

// --- profiles made by the user ----------------------------------------------------------------

const slug = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Controls typed one per line, as people copy them from a MIDI chart:
 *   Section; Name; 74            a CC
 *   Section; Name; CC 74; 0; 127 a CC with its range
 *   Section; Name; NRPN 1 20     an NRPN (7-bit)    NRPN14 1 20  (14-bit)
 * Separators: ; or tab or |. Lines that cannot be read come back in `errors` with their number.
 */
function parseControls(text) {
  const params = [], errors = [];
  const seen = new Set();
  String(text ?? '').split(/\r?\n/).forEach((line, i) => {
    const raw = line.trim();
    if (!raw || raw.startsWith('#')) return;
    const f = raw.split(/\s*[;|\t]\s*/);
    if (f.length < 3) { errors.push(i + 1); return; }
    const [section, label, how, lo, hi] = f;
    let msg = null;
    const m = /^(?:cc\s*)?(\d{1,3})$/i.exec(how) ;
    const n = /^nrpn(14)?\s+(\d{1,3})\s+(\d{1,3})$/i.exec(how);
    if (m && Number(m[1]) <= 127) msg = { type: 'cc', cc: Number(m[1]) };
    else if (n && Number(n[2]) <= 127 && Number(n[3]) <= 127) msg = { type: 'nrpn', msb: Number(n[2]), lsb: Number(n[3]), hiRes: !!n[1] };
    if (!msg || !label) { errors.push(i + 1); return; }
    let id = slug(`${section}-${label}`) || `p${i}`;
    while (seen.has(id)) id += '-2';
    seen.add(id);
    const p = { id, label, section: section || 'Controls', msg };
    if (lo !== undefined && lo !== '' && Number.isFinite(Number(lo))) p.min = Number(lo);
    if (hi !== undefined && hi !== '' && Number.isFinite(Number(hi))) p.max = Number(hi);
    params.push(p);
  });
  return { params, errors };
}

/** The lines parseControls reads, for a profile's controls (round trip for editing). */
function controlsText(profile) {
  return paramsOf(profile).map((p) => {
    const m = p.msg ?? {};
    const how = m.type === 'cc' ? String(m.cc) : m.type === 'nrpn' ? `NRPN${m.hiRes ? '14' : ''} ${m.msb} ${m.lsb}` : null;
    if (!how) return null;
    const range = p.min !== undefined || p.max !== undefined ? `; ${p.min ?? ''}; ${p.max ?? ''}` : '';
    return `${p.section}; ${p.label}; ${how}${range}`;
  }).filter(Boolean).join('\n');
}

const PALETTE = ['#f2a33a', '#5fd38d', '#4fb3ff', '#b98cff', '#ef6f6c', '#e7c84a', '#4fd1c5', '#f582ae'];

/** A profile from the device form. */
function profileFromForm(f) {
  const manufacturer = String(f.manufacturer ?? '').trim(), model = String(f.model ?? '').trim();
  if (!manufacturer || !model) throw new Error('brand and model are needed');
  const { params, errors } = parseControls(f.controls);
  const sections = [];
  for (const p of params) {
    let s = sections.find((x) => x.title === p.section);
    if (!s) { s = { title: p.section, color: PALETTE[sections.length % PALETTE.length], params: [] }; sections.push(s); }
    const { section, ...rest } = p;
    s.params.push(rest);
  }
  const names = String(f.names ?? '').split(/\r?\n/).map((s) => s.trim());
  while (names.length && !names[names.length - 1]) names.pop();
  const count = Math.max(1, Math.min(128, Number(f.count) || Math.max(128, names.length)));
  return {
    profile: {
      id: f.id || `user-${slug(manufacturer)}-${slug(model)}`,
      manufacturer, model,
      match: String(f.match ?? '').trim() ? [String(f.match).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')] : [slug(model).replace(/-/g, '.?')],
      channel: Math.max(0, Math.min(15, (Number(f.channel) || 1) - 1)),
      status: 'user',
      user: true,
      programs: { count, first: Number(f.first) === 0 ? 0 : 1, ...(names.some(Boolean) ? { names } : {}) },
      sections,
    },
    errors,
  };
}

/** Profiles grouped by brand, brands and models in alphabetical order. */
function byBrand(profiles) {
  const map = new Map();
  for (const p of profiles) { const b = p.manufacturer || '—'; if (!map.has(b)) map.set(b, []); map.get(b).push(p); }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([brand, list]) => ({ brand, models: list.sort((a, b) => a.model.localeCompare(b.model)) }));
}

/** A preset: what a unit is set to, under a name. */
function makePreset(unit, name) {
  return { name: String(name ?? '').trim() || 'Preset', program: unit.program ?? null, values: { ...(unit.values ?? {}) }, fav: false, at: Date.now() };
}
/** The messages that load a preset into a unit (program first, then the values it holds). */
function presetMessages(profile, unit, preset) {
  return recallMessages(profile, { ...unit, program: preset.program, values: preset.values });
}

return { rangeOf, display, optionAt, norm, fromNorm, fillSysex, encode, request, programChange, paramsOf, decodeCC, decodeSysex, sectionLabels, panicMessages, nameRequest, nameNeedsLoad, parseName, matchProfile, blankUnit, recallMessages, learnedParam, parseControls, controlsText, profileFromForm, byBrand, makePreset, presetMessages };
})();
// Generated by tools/from-midiguide.py from the MIDI Guide dataset by Pencil Research
// (https://github.com/pencilresearch/midi), licensed CC BY-SA 4.0. This file is CC BY-SA 4.0 too.
const DATA_PROFILES = [
 {
  "id": "arturia-microfreak",
  "manufacturer": "Arturia",
  "model": "MicroFreak",
  "match": [
   "microfreak"
  ],
  "channel": 0,
  "status": "draft",
  "source": "MIDI Guide dataset, Arturia/MicroFreak.csv (pencilresearch/midi, CC BY-SA 4.0)",
  "programs": {
   "count": 128,
   "first": 1
  },
  "sections": [
   {
    "title": "General",
    "color": "#f2a33a",
    "params": [
     {
      "id": "general-glide",
      "label": "Glide",
      "msg": {
       "type": "cc",
       "cc": 5
      }
     }
    ]
   },
   {
    "title": "Oscillator",
    "color": "#5fd38d",
    "params": [
     {
      "id": "oscillator-type",
      "label": "Type",
      "msg": {
       "type": "cc",
       "cc": 9
      },
      "options": [
       {
        "label": "Basic Waves",
        "value": 0,
        "max": 11
       },
       {
        "label": "SuperWave",
        "value": 12,
        "max": 16
       },
       {
        "label": "Wavetable",
        "value": 17,
        "max": 22
       },
       {
        "label": "Harmo",
        "value": 23,
        "max": 27
       },
       {
        "label": "Karplus St",
        "value": 28,
        "max": 33
       },
       {
        "label": "V. Analog",
        "value": 34,
        "max": 38
       },
       {
        "label": "Waveshaper",
        "value": 39,
        "max": 44
       },
       {
        "label": "Two Op FM",
        "value": 45,
        "max": 49
       },
       {
        "label": "Formant",
        "value": 50,
        "max": 55
       },
       {
        "label": "Chords",
        "value": 56,
        "max": 60
       },
       {
        "label": "Speech",
        "value": 61,
        "max": 66
       },
       {
        "label": "Modal",
        "value": 67,
        "max": 71
       },
       {
        "label": "Noise",
        "value": 72,
        "max": 77
       },
       {
        "label": "Bass",
        "value": 78,
        "max": 82
       },
       {
        "label": "SawX",
        "value": 83,
        "max": 88
       },
       {
        "label": "Harm",
        "value": 89,
        "max": 93
       },
       {
        "label": "WaveUser",
        "value": 94,
        "max": 99
       },
       {
        "label": "Sample",
        "value": 100,
        "max": 104
       },
       {
        "label": "ScanGrains",
        "value": 105,
        "max": 110
       },
       {
        "label": "CloudGrains",
        "value": 111,
        "max": 115
       },
       {
        "label": "HitGrains",
        "value": 116,
        "max": 121
       },
       {
        "label": "Vocoder",
        "value": 122,
        "max": 127
       }
      ]
     },
     {
      "id": "oscillator-wave",
      "label": "Wave",
      "msg": {
       "type": "cc",
       "cc": 10
      }
     },
     {
      "id": "oscillator-timbre",
      "label": "Timbre",
      "msg": {
       "type": "cc",
       "cc": 12
      }
     },
     {
      "id": "oscillator-shape",
      "label": "Shape",
      "msg": {
       "type": "cc",
       "cc": 13
      }
     }
    ]
   },
   {
    "title": "Filter",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 23
      }
     },
     {
      "id": "filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 83
      }
     }
    ]
   },
   {
    "title": "Cycling envelope",
    "color": "#b98cff",
    "params": [
     {
      "id": "cycling-envelope-cycling-env-rise",
      "label": "Cycling env rise",
      "msg": {
       "type": "cc",
       "cc": 102
      }
     },
     {
      "id": "cycling-envelope-cycling-env-fall",
      "label": "Cycling env fall",
      "msg": {
       "type": "cc",
       "cc": 103
      }
     },
     {
      "id": "cycling-envelope-cycling-env-hold",
      "label": "Cycling env hold",
      "msg": {
       "type": "cc",
       "cc": 28
      }
     },
     {
      "id": "cycling-envelope-cycling-env-amount",
      "label": "Cycling env amount",
      "msg": {
       "type": "cc",
       "cc": 24
      }
     }
    ]
   },
   {
    "title": "Arpeggiator/sequencer",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "arpeggiator-sequencer-arp-seq-rate-free",
      "label": "ARP/SEQ rate (free)",
      "msg": {
       "type": "cc",
       "cc": 91
      }
     },
     {
      "id": "arpeggiator-sequencer-arp-seq-rate-sync",
      "label": "ARP/SEQ rate (sync)",
      "msg": {
       "type": "cc",
       "cc": 92
      }
     }
    ]
   },
   {
    "title": "LFO",
    "color": "#e7c84a",
    "params": [
     {
      "id": "lfo-lfo-rate-free",
      "label": "LFO rate (free)",
      "msg": {
       "type": "cc",
       "cc": 93
      }
     },
     {
      "id": "lfo-lfo-rate-sync",
      "label": "LFO rate (sync)",
      "msg": {
       "type": "cc",
       "cc": 94
      }
     }
    ]
   },
   {
    "title": "Envelope",
    "color": "#4fd1c5",
    "params": [
     {
      "id": "envelope-envelope-attack",
      "label": "Envelope attack",
      "msg": {
       "type": "cc",
       "cc": 105
      }
     },
     {
      "id": "envelope-envelope-decay",
      "label": "Envelope decay",
      "msg": {
       "type": "cc",
       "cc": 106
      }
     },
     {
      "id": "envelope-envelope-sustain",
      "label": "Envelope sustain",
      "msg": {
       "type": "cc",
       "cc": 29
      }
     },
     {
      "id": "envelope-filter-amount",
      "label": "Filter amount",
      "msg": {
       "type": "cc",
       "cc": 26
      }
     }
    ]
   },
   {
    "title": "Keyboard",
    "color": "#f582ae",
    "params": [
     {
      "id": "keyboard-keyboard-spice",
      "label": "Keyboard spice",
      "msg": {
       "type": "cc",
       "cc": 2
      }
     }
    ]
   }
  ],
  "note": "Programs 1-128 by program change. Arturia keeps preset names and dumps in its own MIDI Control Center, so names are not read: name them here."
 },
 {
  "id": "roland-jdxi-digital-1",
  "manufacturer": "Roland",
  "model": "JD-Xi · Digital 1",
  "match": [
   "jd-?xi"
  ],
  "channel": 0,
  "status": "draft",
  "source": "MIDI Guide dataset, Roland/JD-Xi.csv (pencilresearch/midi, CC BY-SA 4.0)",
  "programs": {
   "count": 128,
   "first": 1,
   "bank": {
    "msb": 95,
    "lsb": 64
   }
  },
  "sections": [
   {
    "title": "General",
    "color": "#f2a33a",
    "params": [
     {
      "id": "digital-1-general-modulation",
      "label": "Modulation",
      "msg": {
       "type": "cc",
       "cc": 1
      }
     },
     {
      "id": "digital-1-general-portamento-time",
      "label": "Portamento time",
      "msg": {
       "type": "cc",
       "cc": 5
      }
     },
     {
      "id": "digital-1-general-volume",
      "label": "Volume",
      "msg": {
       "type": "cc",
       "cc": 7
      }
     },
     {
      "id": "digital-1-general-pan",
      "label": "Pan",
      "msg": {
       "type": "cc",
       "cc": 10
      }
     },
     {
      "id": "digital-1-general-expression",
      "label": "Expression",
      "msg": {
       "type": "cc",
       "cc": 11
      }
     },
     {
      "id": "digital-1-general-hold",
      "label": "Hold",
      "msg": {
       "type": "cc",
       "cc": 64
      },
      "options": [
       {
        "label": "Off",
        "value": 0,
        "max": 63
       },
       {
        "label": "On",
        "value": 64,
        "max": 127
       }
      ]
     },
     {
      "id": "digital-1-general-portamento-switch",
      "label": "Portamento switch",
      "msg": {
       "type": "cc",
       "cc": 65
      },
      "options": [
       {
        "label": "Off",
        "value": 0,
        "max": 63
       },
       {
        "label": "On",
        "value": 64,
        "max": 127
       }
      ]
     }
    ]
   },
   {
    "title": "Tone",
    "color": "#5fd38d",
    "params": [
     {
      "id": "digital-1-tone-unison",
      "label": "Unison",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 2,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ]
     },
     {
      "id": "digital-1-tone-wave-shape",
      "label": "Wave shape",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 33,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-tone-ring-modulation",
      "label": "Ring modulation",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 34,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ]
     }
    ]
   },
   {
    "title": "Vibrato",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "digital-1-vibrato-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 76
      }
     },
     {
      "id": "digital-1-vibrato-depth",
      "label": "Depth",
      "msg": {
       "type": "cc",
       "cc": 77
      }
     },
     {
      "id": "digital-1-vibrato-delay",
      "label": "Delay",
      "msg": {
       "type": "cc",
       "cc": 78
      }
     }
    ]
   },
   {
    "title": "Filter",
    "color": "#b98cff",
    "params": [
     {
      "id": "digital-1-filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 74
      }
     },
     {
      "id": "digital-1-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 71
      }
     }
    ]
   },
   {
    "title": "Envelope",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "digital-1-envelope-attack-time",
      "label": "Attack time",
      "msg": {
       "type": "cc",
       "cc": 73
      }
     },
     {
      "id": "digital-1-envelope-decay-time",
      "label": "Decay time",
      "msg": {
       "type": "cc",
       "cc": 75
      }
     },
     {
      "id": "digital-1-envelope-release-time",
      "label": "Release time",
      "msg": {
       "type": "cc",
       "cc": 72
      }
     }
    ]
   },
   {
    "title": "Effects",
    "color": "#e7c84a",
    "params": [
     {
      "id": "digital-1-effects-reverb-level",
      "label": "Reverb level",
      "msg": {
       "type": "cc",
       "cc": 12
      }
     },
     {
      "id": "digital-1-effects-delay-level",
      "label": "Delay level",
      "msg": {
       "type": "cc",
       "cc": 13
      }
     },
     {
      "id": "digital-1-effects-effect-1-level",
      "label": "Effect 1 level",
      "msg": {
       "type": "cc",
       "cc": 14
      }
     },
     {
      "id": "digital-1-effects-effect-2-level",
      "label": "Effect 2 level",
      "msg": {
       "type": "cc",
       "cc": 15
      }
     },
     {
      "id": "digital-1-effects-vocoder-level",
      "label": "Vocoder level",
      "msg": {
       "type": "cc",
       "cc": 83
      }
     },
     {
      "id": "digital-1-effects-reverb-send-level",
      "label": "Reverb send level",
      "msg": {
       "type": "cc",
       "cc": 91
      }
     },
     {
      "id": "digital-1-effects-delay-send-level",
      "label": "Delay send level",
      "msg": {
       "type": "cc",
       "cc": 94
      }
     }
    ]
   },
   {
    "title": "Partial 1: LFO",
    "color": "#4fd1c5",
    "params": [
     {
      "id": "digital-1-partial-1-lfo-shape",
      "label": "Shape",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 3,
       "hiRes": false
      },
      "max": 5,
      "options": [
       {
        "label": "Triangle",
        "value": 0
       },
       {
        "label": "Sine",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Sample and hold",
        "value": 4
       },
       {
        "label": "Random",
        "value": 5
       }
      ]
     },
     {
      "id": "digital-1-partial-1-lfo-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 16
      }
     },
     {
      "id": "digital-1-partial-1-lfo-tempo-sync",
      "label": "Tempo sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 9,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ]
     },
     {
      "id": "digital-1-partial-1-lfo-fade-time",
      "label": "Fade time",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 12,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-lfo-pitch-depth",
      "label": "Pitch depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 15,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-lfo-filter-depth",
      "label": "Filter depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 18,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-lfo-amplifier-depth",
      "label": "Amplifier depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 21,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 1: Oscillator",
    "color": "#f582ae",
    "params": [
     {
      "id": "digital-1-partial-1-oscillator-waveform",
      "label": "Waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 24,
       "hiRes": false
      },
      "max": 7,
      "options": [
       {
        "label": "Sawtooth",
        "value": 0
       },
       {
        "label": "Square",
        "value": 1
       },
       {
        "label": "Pulse width square",
        "value": 2
       },
       {
        "label": "Triangle",
        "value": 3
       },
       {
        "label": "Sine",
        "value": 4
       },
       {
        "label": "Noise",
        "value": 5
       },
       {
        "label": "Super saw",
        "value": 6
       },
       {
        "label": "PCM",
        "value": 7
       }
      ]
     },
     {
      "id": "digital-1-partial-1-oscillator-pitch",
      "label": "Pitch",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 27,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-oscillator-detune",
      "label": "Detune",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 30,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-oscillator-pulse-width",
      "label": "Pulse width",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 37,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-oscillator-pulse-width-modulation-depth",
      "label": "Pulse width modulation depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 40,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-oscillator-pitch-envelope-depth",
      "label": "Pitch envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 43,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-oscillator-pitch-envelope-attack",
      "label": "Pitch envelope attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 46,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-oscillator-pitch-envelope-decay",
      "label": "Pitch envelope decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 49,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 1: Filter",
    "color": "#f2a33a",
    "params": [
     {
      "id": "digital-1-partial-1-filter-type",
      "label": "Type",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 56,
       "hiRes": false
      },
      "max": 7
     },
     {
      "id": "digital-1-partial-1-filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 102
      }
     },
     {
      "id": "digital-1-partial-1-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 105
      }
     },
     {
      "id": "digital-1-partial-1-filter-envelope-depth",
      "label": "Envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 65,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-filter-cutoff-key-follow",
      "label": "Cutoff key follow",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 68,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-filter-high-pass-filter-cutoff",
      "label": "High-pass filter cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 71,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 1: Filter envelope",
    "color": "#5fd38d",
    "params": [
     {
      "id": "digital-1-partial-1-filter-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 74,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-filter-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 77,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-filter-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 80,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-filter-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 83,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 1: Amplifier",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "digital-1-partial-1-amplifier-level",
      "label": "Level",
      "msg": {
       "type": "cc",
       "cc": 117
      }
     }
    ]
   },
   {
    "title": "Partial 1: Amplifier envelope",
    "color": "#b98cff",
    "params": [
     {
      "id": "digital-1-partial-1-amplifier-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 89,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-amplifier-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 92,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-amplifier-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 95,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-amplifier-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 98,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-1-amplifier-envelope-envelope",
      "label": "Envelope",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 124,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 2: LFO",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "digital-1-partial-2-lfo-shape",
      "label": "Shape",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 4,
       "hiRes": false
      },
      "max": 5,
      "options": [
       {
        "label": "Triangle",
        "value": 0
       },
       {
        "label": "Sine",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Sample and hold",
        "value": 4
       },
       {
        "label": "Random",
        "value": 5
       }
      ]
     },
     {
      "id": "digital-1-partial-2-lfo-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 17
      }
     },
     {
      "id": "digital-1-partial-2-lfo-tempo-sync",
      "label": "Tempo sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 10,
       "hiRes": false
      },
      "max": 1
     },
     {
      "id": "digital-1-partial-2-lfo-fade-time",
      "label": "Fade time",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 13,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-lfo-pitch-depth",
      "label": "Pitch depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 16,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-lfo-filter-depth",
      "label": "Filter depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 19,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-lfo-amplifier-depth",
      "label": "Amplifier depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 22,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 2: Oscillator",
    "color": "#e7c84a",
    "params": [
     {
      "id": "digital-1-partial-2-oscillator-waveform",
      "label": "Waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 25,
       "hiRes": false
      },
      "max": 7,
      "options": [
       {
        "label": "Sawtooth",
        "value": 0
       },
       {
        "label": "Square",
        "value": 1
       },
       {
        "label": "Pulse width square",
        "value": 2
       },
       {
        "label": "Triangle",
        "value": 3
       },
       {
        "label": "Sine",
        "value": 4
       },
       {
        "label": "Noise",
        "value": 5
       },
       {
        "label": "Super saw",
        "value": 6
       },
       {
        "label": "PCM",
        "value": 7
       }
      ]
     },
     {
      "id": "digital-1-partial-2-oscillator-pitch",
      "label": "Pitch",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 28,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-oscillator-detune",
      "label": "Detune",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 31,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-oscillator-pulse-width",
      "label": "Pulse width",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 38,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-oscillator-pulse-width-modulation-depth",
      "label": "Pulse width modulation depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 41,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-oscillator-pitch-envelope-depth",
      "label": "Pitch envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 44,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-oscillator-pitch-envelope-attack",
      "label": "Pitch envelope attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 47,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-oscillator-pitch-envelope-decay",
      "label": "Pitch envelope decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 50,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 2: Filter",
    "color": "#4fd1c5",
    "params": [
     {
      "id": "digital-1-partial-2-filter-type",
      "label": "Type",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 57,
       "hiRes": false
      },
      "max": 7
     },
     {
      "id": "digital-1-partial-2-filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 103
      }
     },
     {
      "id": "digital-1-partial-2-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 106
      }
     },
     {
      "id": "digital-1-partial-2-filter-envelope-depth",
      "label": "Envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 66,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-filter-cutoff-key-follow",
      "label": "Cutoff key follow",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 69,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-filter-high-pass-filter-cutoff",
      "label": "High-pass filter cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 72,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 2: Filter envelope",
    "color": "#f582ae",
    "params": [
     {
      "id": "digital-1-partial-2-filter-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 75,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-filter-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 78,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-filter-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 81,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-filter-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 84,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 2: Amplifier",
    "color": "#f2a33a",
    "params": [
     {
      "id": "digital-1-partial-2-amplifier-level",
      "label": "Level",
      "msg": {
       "type": "cc",
       "cc": 118
      }
     }
    ]
   },
   {
    "title": "Partial 2: Amplifier envelope",
    "color": "#5fd38d",
    "params": [
     {
      "id": "digital-1-partial-2-amplifier-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 90,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-amplifier-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 93,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-amplifier-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 96,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-amplifier-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 99,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-2-amplifier-envelope-envelope",
      "label": "Envelope",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 125,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 3: LFO",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "digital-1-partial-3-lfo-shape",
      "label": "Shape",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 5,
       "hiRes": false
      },
      "max": 5,
      "options": [
       {
        "label": "Triangle",
        "value": 0
       },
       {
        "label": "Sine",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Sample and hold",
        "value": 4
       },
       {
        "label": "Random",
        "value": 5
       }
      ]
     },
     {
      "id": "digital-1-partial-3-lfo-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 18
      }
     },
     {
      "id": "digital-1-partial-3-lfo-tempo-sync",
      "label": "Tempo sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 11,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ]
     },
     {
      "id": "digital-1-partial-3-lfo-fade-time",
      "label": "Fade time",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 14,
       "hiRes": false
      },
      "trigger": true
     },
     {
      "id": "digital-1-partial-3-lfo-pitch-depth",
      "label": "Pitch depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 17,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-lfo-filter-depth",
      "label": "Filter depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 20,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-lfo-amplifier-depth",
      "label": "Amplifier depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 23,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 3: Oscillator",
    "color": "#b98cff",
    "params": [
     {
      "id": "digital-1-partial-3-oscillator-waveform",
      "label": "Waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 26,
       "hiRes": false
      },
      "max": 7,
      "options": [
       {
        "label": "Sawtooth",
        "value": 0
       },
       {
        "label": "Square",
        "value": 1
       },
       {
        "label": "Pulse width square",
        "value": 2
       },
       {
        "label": "Triangle",
        "value": 3
       },
       {
        "label": "Sine",
        "value": 4
       },
       {
        "label": "Noise",
        "value": 5
       },
       {
        "label": "Super saw",
        "value": 6
       },
       {
        "label": "PCM",
        "value": 7
       }
      ]
     },
     {
      "id": "digital-1-partial-3-oscillator-pitch",
      "label": "Pitch",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 29,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-oscillator-detune",
      "label": "Detune",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 32,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-oscillator-pulse-width",
      "label": "Pulse width",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 39,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-oscillator-pulse-width-modulation-depth",
      "label": "Pulse width modulation depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 42,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-oscillator-pitch-envelope-depth",
      "label": "Pitch envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 45,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-oscillator-pitch-envelope-attack",
      "label": "Pitch envelope attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 48,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-oscillator-pitch-envelope-decay",
      "label": "Pitch envelope decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 51,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 3: Filter",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "digital-1-partial-3-filter-type",
      "label": "Type",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 58,
       "hiRes": false
      },
      "max": 7
     },
     {
      "id": "digital-1-partial-3-filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 104
      }
     },
     {
      "id": "digital-1-partial-3-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 107
      }
     },
     {
      "id": "digital-1-partial-3-filter-envelope-depth",
      "label": "Envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 67,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-filter-cutoff-key-follow",
      "label": "Cutoff key follow",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 70,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-filter-high-pass-filter-cutoff",
      "label": "High-pass filter cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 73,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 3: Filter envelope",
    "color": "#e7c84a",
    "params": [
     {
      "id": "digital-1-partial-3-filter-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 76,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-filter-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 79,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-filter-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 82,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-filter-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 85,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Partial 3: Amplifier",
    "color": "#4fd1c5",
    "params": [
     {
      "id": "digital-1-partial-3-amplifier-level",
      "label": "Level",
      "msg": {
       "type": "cc",
       "cc": 119
      }
     }
    ]
   },
   {
    "title": "Partial 3: Amplifier envelope",
    "color": "#f582ae",
    "params": [
     {
      "id": "digital-1-partial-3-amplifier-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 91,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-amplifier-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 94,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-amplifier-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 97,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-amplifier-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 100,
       "hiRes": false
      }
     },
     {
      "id": "digital-1-partial-3-amplifier-envelope-envelope",
      "label": "Envelope",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 126,
       "hiRes": false
      }
     }
    ]
   }
  ],
  "note": "The Digital 1 part listens on its own MIDI channel: the unit channel + 0 (JD-Xi defaults: Digital 1 = 1, Digital 2 = 2, Analog = 3, Drums = 10). Choose another part in Model."
 },
 {
  "id": "roland-jdxi-digital-2",
  "manufacturer": "Roland",
  "model": "JD-Xi · Digital 2",
  "match": [
   "jd-?xi"
  ],
  "channel": 0,
  "status": "draft",
  "source": "MIDI Guide dataset, Roland/JD-Xi.csv (pencilresearch/midi, CC BY-SA 4.0)",
  "programs": {
   "count": 128,
   "first": 1,
   "bank": {
    "msb": 95,
    "lsb": 64
   },
   "channelOffset": 1
  },
  "sections": [
   {
    "title": "General",
    "color": "#f2a33a",
    "params": [
     {
      "id": "digital-2-general-modulation",
      "label": "Modulation",
      "msg": {
       "type": "cc",
       "cc": 1
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-general-portamento-time",
      "label": "Portamento time",
      "msg": {
       "type": "cc",
       "cc": 5
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-general-volume",
      "label": "Volume",
      "msg": {
       "type": "cc",
       "cc": 7
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-general-pan",
      "label": "Pan",
      "msg": {
       "type": "cc",
       "cc": 10
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-general-expression",
      "label": "Expression",
      "msg": {
       "type": "cc",
       "cc": 11
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-general-hold",
      "label": "Hold",
      "msg": {
       "type": "cc",
       "cc": 64
      },
      "options": [
       {
        "label": "Off",
        "value": 0,
        "max": 63
       },
       {
        "label": "On",
        "value": 64,
        "max": 127
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "digital-2-general-portamento-switch",
      "label": "Portamento switch",
      "msg": {
       "type": "cc",
       "cc": 65
      },
      "options": [
       {
        "label": "Off",
        "value": 0,
        "max": 63
       },
       {
        "label": "On",
        "value": 64,
        "max": 127
       }
      ],
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Tone",
    "color": "#5fd38d",
    "params": [
     {
      "id": "digital-2-tone-unison",
      "label": "Unison",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 2,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "digital-2-tone-wave-shape",
      "label": "Wave shape",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 33,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-tone-ring-modulation",
      "label": "Ring modulation",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 34,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ],
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Vibrato",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "digital-2-vibrato-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 76
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-vibrato-depth",
      "label": "Depth",
      "msg": {
       "type": "cc",
       "cc": 77
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-vibrato-delay",
      "label": "Delay",
      "msg": {
       "type": "cc",
       "cc": 78
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Filter",
    "color": "#b98cff",
    "params": [
     {
      "id": "digital-2-filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 74
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 71
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Envelope",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "digital-2-envelope-attack-time",
      "label": "Attack time",
      "msg": {
       "type": "cc",
       "cc": 73
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-envelope-decay-time",
      "label": "Decay time",
      "msg": {
       "type": "cc",
       "cc": 75
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-envelope-release-time",
      "label": "Release time",
      "msg": {
       "type": "cc",
       "cc": 72
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Effects",
    "color": "#e7c84a",
    "params": [
     {
      "id": "digital-2-effects-reverb-level",
      "label": "Reverb level",
      "msg": {
       "type": "cc",
       "cc": 12
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-effects-delay-level",
      "label": "Delay level",
      "msg": {
       "type": "cc",
       "cc": 13
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-effects-effect-1-level",
      "label": "Effect 1 level",
      "msg": {
       "type": "cc",
       "cc": 14
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-effects-effect-2-level",
      "label": "Effect 2 level",
      "msg": {
       "type": "cc",
       "cc": 15
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-effects-vocoder-level",
      "label": "Vocoder level",
      "msg": {
       "type": "cc",
       "cc": 83
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-effects-reverb-send-level",
      "label": "Reverb send level",
      "msg": {
       "type": "cc",
       "cc": 91
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-effects-delay-send-level",
      "label": "Delay send level",
      "msg": {
       "type": "cc",
       "cc": 94
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 1: LFO",
    "color": "#4fd1c5",
    "params": [
     {
      "id": "digital-2-partial-1-lfo-shape",
      "label": "Shape",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 3,
       "hiRes": false
      },
      "max": 5,
      "options": [
       {
        "label": "Triangle",
        "value": 0
       },
       {
        "label": "Sine",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Sample and hold",
        "value": 4
       },
       {
        "label": "Random",
        "value": 5
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-lfo-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 16
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-lfo-tempo-sync",
      "label": "Tempo sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 9,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-lfo-fade-time",
      "label": "Fade time",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 12,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-lfo-pitch-depth",
      "label": "Pitch depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 15,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-lfo-filter-depth",
      "label": "Filter depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 18,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-lfo-amplifier-depth",
      "label": "Amplifier depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 21,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 1: Oscillator",
    "color": "#f582ae",
    "params": [
     {
      "id": "digital-2-partial-1-oscillator-waveform",
      "label": "Waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 24,
       "hiRes": false
      },
      "max": 7,
      "options": [
       {
        "label": "Sawtooth",
        "value": 0
       },
       {
        "label": "Square",
        "value": 1
       },
       {
        "label": "Pulse width square",
        "value": 2
       },
       {
        "label": "Triangle",
        "value": 3
       },
       {
        "label": "Sine",
        "value": 4
       },
       {
        "label": "Noise",
        "value": 5
       },
       {
        "label": "Super saw",
        "value": 6
       },
       {
        "label": "PCM",
        "value": 7
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-oscillator-pitch",
      "label": "Pitch",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 27,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-oscillator-detune",
      "label": "Detune",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 30,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-oscillator-pulse-width",
      "label": "Pulse width",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 37,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-oscillator-pulse-width-modulation-depth",
      "label": "Pulse width modulation depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 40,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-oscillator-pitch-envelope-depth",
      "label": "Pitch envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 43,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-oscillator-pitch-envelope-attack",
      "label": "Pitch envelope attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 46,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-oscillator-pitch-envelope-decay",
      "label": "Pitch envelope decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 49,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 1: Filter",
    "color": "#f2a33a",
    "params": [
     {
      "id": "digital-2-partial-1-filter-type",
      "label": "Type",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 56,
       "hiRes": false
      },
      "max": 7,
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 102
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 105
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-filter-envelope-depth",
      "label": "Envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 65,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-filter-cutoff-key-follow",
      "label": "Cutoff key follow",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 68,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-filter-high-pass-filter-cutoff",
      "label": "High-pass filter cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 71,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 1: Filter envelope",
    "color": "#5fd38d",
    "params": [
     {
      "id": "digital-2-partial-1-filter-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 74,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-filter-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 77,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-filter-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 80,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-filter-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 83,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 1: Amplifier",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "digital-2-partial-1-amplifier-level",
      "label": "Level",
      "msg": {
       "type": "cc",
       "cc": 117
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 1: Amplifier envelope",
    "color": "#b98cff",
    "params": [
     {
      "id": "digital-2-partial-1-amplifier-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 89,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-amplifier-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 92,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-amplifier-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 95,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-amplifier-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 98,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-1-amplifier-envelope-envelope",
      "label": "Envelope",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 124,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 2: LFO",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "digital-2-partial-2-lfo-shape",
      "label": "Shape",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 4,
       "hiRes": false
      },
      "max": 5,
      "options": [
       {
        "label": "Triangle",
        "value": 0
       },
       {
        "label": "Sine",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Sample and hold",
        "value": 4
       },
       {
        "label": "Random",
        "value": 5
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-lfo-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 17
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-lfo-tempo-sync",
      "label": "Tempo sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 10,
       "hiRes": false
      },
      "max": 1,
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-lfo-fade-time",
      "label": "Fade time",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 13,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-lfo-pitch-depth",
      "label": "Pitch depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 16,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-lfo-filter-depth",
      "label": "Filter depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 19,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-lfo-amplifier-depth",
      "label": "Amplifier depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 22,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 2: Oscillator",
    "color": "#e7c84a",
    "params": [
     {
      "id": "digital-2-partial-2-oscillator-waveform",
      "label": "Waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 25,
       "hiRes": false
      },
      "max": 7,
      "options": [
       {
        "label": "Sawtooth",
        "value": 0
       },
       {
        "label": "Square",
        "value": 1
       },
       {
        "label": "Pulse width square",
        "value": 2
       },
       {
        "label": "Triangle",
        "value": 3
       },
       {
        "label": "Sine",
        "value": 4
       },
       {
        "label": "Noise",
        "value": 5
       },
       {
        "label": "Super saw",
        "value": 6
       },
       {
        "label": "PCM",
        "value": 7
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-oscillator-pitch",
      "label": "Pitch",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 28,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-oscillator-detune",
      "label": "Detune",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 31,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-oscillator-pulse-width",
      "label": "Pulse width",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 38,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-oscillator-pulse-width-modulation-depth",
      "label": "Pulse width modulation depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 41,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-oscillator-pitch-envelope-depth",
      "label": "Pitch envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 44,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-oscillator-pitch-envelope-attack",
      "label": "Pitch envelope attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 47,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-oscillator-pitch-envelope-decay",
      "label": "Pitch envelope decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 50,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 2: Filter",
    "color": "#4fd1c5",
    "params": [
     {
      "id": "digital-2-partial-2-filter-type",
      "label": "Type",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 57,
       "hiRes": false
      },
      "max": 7,
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 103
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 106
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-filter-envelope-depth",
      "label": "Envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 66,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-filter-cutoff-key-follow",
      "label": "Cutoff key follow",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 69,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-filter-high-pass-filter-cutoff",
      "label": "High-pass filter cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 72,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 2: Filter envelope",
    "color": "#f582ae",
    "params": [
     {
      "id": "digital-2-partial-2-filter-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 75,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-filter-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 78,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-filter-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 81,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-filter-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 84,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 2: Amplifier",
    "color": "#f2a33a",
    "params": [
     {
      "id": "digital-2-partial-2-amplifier-level",
      "label": "Level",
      "msg": {
       "type": "cc",
       "cc": 118
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 2: Amplifier envelope",
    "color": "#5fd38d",
    "params": [
     {
      "id": "digital-2-partial-2-amplifier-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 90,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-amplifier-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 93,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-amplifier-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 96,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-amplifier-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 99,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-2-amplifier-envelope-envelope",
      "label": "Envelope",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 125,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 3: LFO",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "digital-2-partial-3-lfo-shape",
      "label": "Shape",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 5,
       "hiRes": false
      },
      "max": 5,
      "options": [
       {
        "label": "Triangle",
        "value": 0
       },
       {
        "label": "Sine",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Sample and hold",
        "value": 4
       },
       {
        "label": "Random",
        "value": 5
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-lfo-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 18
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-lfo-tempo-sync",
      "label": "Tempo sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 11,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-lfo-fade-time",
      "label": "Fade time",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 14,
       "hiRes": false
      },
      "trigger": true,
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-lfo-pitch-depth",
      "label": "Pitch depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 17,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-lfo-filter-depth",
      "label": "Filter depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 20,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-lfo-amplifier-depth",
      "label": "Amplifier depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 23,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 3: Oscillator",
    "color": "#b98cff",
    "params": [
     {
      "id": "digital-2-partial-3-oscillator-waveform",
      "label": "Waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 26,
       "hiRes": false
      },
      "max": 7,
      "options": [
       {
        "label": "Sawtooth",
        "value": 0
       },
       {
        "label": "Square",
        "value": 1
       },
       {
        "label": "Pulse width square",
        "value": 2
       },
       {
        "label": "Triangle",
        "value": 3
       },
       {
        "label": "Sine",
        "value": 4
       },
       {
        "label": "Noise",
        "value": 5
       },
       {
        "label": "Super saw",
        "value": 6
       },
       {
        "label": "PCM",
        "value": 7
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-oscillator-pitch",
      "label": "Pitch",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 29,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-oscillator-detune",
      "label": "Detune",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 32,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-oscillator-pulse-width",
      "label": "Pulse width",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 39,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-oscillator-pulse-width-modulation-depth",
      "label": "Pulse width modulation depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 42,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-oscillator-pitch-envelope-depth",
      "label": "Pitch envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 45,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-oscillator-pitch-envelope-attack",
      "label": "Pitch envelope attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 48,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-oscillator-pitch-envelope-decay",
      "label": "Pitch envelope decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 51,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 3: Filter",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "digital-2-partial-3-filter-type",
      "label": "Type",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 58,
       "hiRes": false
      },
      "max": 7,
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 104
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 107
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-filter-envelope-depth",
      "label": "Envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 67,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-filter-cutoff-key-follow",
      "label": "Cutoff key follow",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 70,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-filter-high-pass-filter-cutoff",
      "label": "High-pass filter cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 73,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 3: Filter envelope",
    "color": "#e7c84a",
    "params": [
     {
      "id": "digital-2-partial-3-filter-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 76,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-filter-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 79,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-filter-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 82,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-filter-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 85,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 3: Amplifier",
    "color": "#4fd1c5",
    "params": [
     {
      "id": "digital-2-partial-3-amplifier-level",
      "label": "Level",
      "msg": {
       "type": "cc",
       "cc": 119
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Partial 3: Amplifier envelope",
    "color": "#f582ae",
    "params": [
     {
      "id": "digital-2-partial-3-amplifier-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 91,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-amplifier-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 94,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-amplifier-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 97,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-amplifier-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 100,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "digital-2-partial-3-amplifier-envelope-envelope",
      "label": "Envelope",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 126,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   }
  ],
  "note": "The Digital 2 part listens on its own MIDI channel: the unit channel + 1 (JD-Xi defaults: Digital 1 = 1, Digital 2 = 2, Analog = 3, Drums = 10). Choose another part in Model."
 },
 {
  "id": "roland-jdxi-analog",
  "manufacturer": "Roland",
  "model": "JD-Xi · Analog",
  "match": [
   "jd-?xi"
  ],
  "channel": 0,
  "status": "draft",
  "source": "MIDI Guide dataset, Roland/JD-Xi.csv (pencilresearch/midi, CC BY-SA 4.0)",
  "programs": {
   "count": 128,
   "first": 1,
   "bank": {
    "msb": 94,
    "lsb": 64
   },
   "channelOffset": 2
  },
  "sections": [
   {
    "title": "General",
    "color": "#f2a33a",
    "params": [
     {
      "id": "analog-general-modulation",
      "label": "Modulation",
      "msg": {
       "type": "cc",
       "cc": 1
      },
      "channelOffset": 2
     },
     {
      "id": "analog-general-portamento-time",
      "label": "Portamento time",
      "msg": {
       "type": "cc",
       "cc": 5
      },
      "channelOffset": 2
     },
     {
      "id": "analog-general-volume",
      "label": "Volume",
      "msg": {
       "type": "cc",
       "cc": 7
      },
      "channelOffset": 2
     },
     {
      "id": "analog-general-pan",
      "label": "Pan",
      "msg": {
       "type": "cc",
       "cc": 10
      },
      "channelOffset": 2
     },
     {
      "id": "analog-general-expression",
      "label": "Expression",
      "msg": {
       "type": "cc",
       "cc": 11
      },
      "channelOffset": 2
     },
     {
      "id": "analog-general-hold",
      "label": "Hold",
      "msg": {
       "type": "cc",
       "cc": 64
      },
      "options": [
       {
        "label": "Off",
        "value": 0,
        "max": 63
       },
       {
        "label": "On",
        "value": 64,
        "max": 127
       }
      ],
      "channelOffset": 2
     },
     {
      "id": "analog-general-portamento-switch",
      "label": "Portamento switch",
      "msg": {
       "type": "cc",
       "cc": 65
      },
      "options": [
       {
        "label": "Off",
        "value": 0,
        "max": 63
       },
       {
        "label": "On",
        "value": 64,
        "max": 127
       }
      ],
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Tone",
    "color": "#5fd38d",
    "params": [
     {
      "id": "analog-tone-unison",
      "label": "Unison",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 2,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ],
      "channelOffset": 2
     },
     {
      "id": "analog-tone-wave-shape",
      "label": "Wave shape",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 33,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-tone-ring-modulation",
      "label": "Ring modulation",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 34,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ],
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Vibrato",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "analog-vibrato-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 76
      },
      "channelOffset": 2
     },
     {
      "id": "analog-vibrato-depth",
      "label": "Depth",
      "msg": {
       "type": "cc",
       "cc": 77
      },
      "channelOffset": 2
     },
     {
      "id": "analog-vibrato-delay",
      "label": "Delay",
      "msg": {
       "type": "cc",
       "cc": 78
      },
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Filter",
    "color": "#b98cff",
    "params": [
     {
      "id": "analog-filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 74
      },
      "channelOffset": 2
     },
     {
      "id": "analog-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 71
      },
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Envelope",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "analog-envelope-attack-time",
      "label": "Attack time",
      "msg": {
       "type": "cc",
       "cc": 73
      },
      "channelOffset": 2
     },
     {
      "id": "analog-envelope-decay-time",
      "label": "Decay time",
      "msg": {
       "type": "cc",
       "cc": 75
      },
      "channelOffset": 2
     },
     {
      "id": "analog-envelope-release-time",
      "label": "Release time",
      "msg": {
       "type": "cc",
       "cc": 72
      },
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Effects",
    "color": "#e7c84a",
    "params": [
     {
      "id": "analog-effects-reverb-level",
      "label": "Reverb level",
      "msg": {
       "type": "cc",
       "cc": 12
      },
      "channelOffset": 2
     },
     {
      "id": "analog-effects-delay-level",
      "label": "Delay level",
      "msg": {
       "type": "cc",
       "cc": 13
      },
      "channelOffset": 2
     },
     {
      "id": "analog-effects-effect-1-level",
      "label": "Effect 1 level",
      "msg": {
       "type": "cc",
       "cc": 14
      },
      "channelOffset": 2
     },
     {
      "id": "analog-effects-effect-2-level",
      "label": "Effect 2 level",
      "msg": {
       "type": "cc",
       "cc": 15
      },
      "channelOffset": 2
     },
     {
      "id": "analog-effects-vocoder-level",
      "label": "Vocoder level",
      "msg": {
       "type": "cc",
       "cc": 83
      },
      "channelOffset": 2
     },
     {
      "id": "analog-effects-reverb-send-level",
      "label": "Reverb send level",
      "msg": {
       "type": "cc",
       "cc": 91
      },
      "channelOffset": 2
     },
     {
      "id": "analog-effects-delay-send-level",
      "label": "Delay send level",
      "msg": {
       "type": "cc",
       "cc": 94
      },
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Partial 1: LFO",
    "color": "#4fd1c5",
    "params": [
     {
      "id": "analog-partial-1-lfo-shape",
      "label": "Shape",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 3,
       "hiRes": false
      },
      "max": 5,
      "options": [
       {
        "label": "Triangle",
        "value": 0
       },
       {
        "label": "Sine",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Sample and hold",
        "value": 4
       },
       {
        "label": "Random",
        "value": 5
       }
      ],
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-lfo-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 16
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-lfo-tempo-sync",
      "label": "Tempo sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 9,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Off",
        "value": 0
       },
       {
        "label": "On",
        "value": 1
       }
      ],
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-lfo-fade-time",
      "label": "Fade time",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 12,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-lfo-pitch-depth",
      "label": "Pitch depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 15,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-lfo-filter-depth",
      "label": "Filter depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 18,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-lfo-amplifier-depth",
      "label": "Amplifier depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 21,
       "hiRes": false
      },
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Partial 1: Oscillator",
    "color": "#f582ae",
    "params": [
     {
      "id": "analog-partial-1-oscillator-waveform",
      "label": "Waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 24,
       "hiRes": false
      },
      "max": 7,
      "options": [
       {
        "label": "Sawtooth",
        "value": 0
       },
       {
        "label": "Square",
        "value": 1
       },
       {
        "label": "Pulse width square",
        "value": 2
       },
       {
        "label": "Triangle",
        "value": 3
       },
       {
        "label": "Sine",
        "value": 4
       },
       {
        "label": "Noise",
        "value": 5
       },
       {
        "label": "Super saw",
        "value": 6
       },
       {
        "label": "PCM",
        "value": 7
       }
      ],
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-oscillator-pitch",
      "label": "Pitch",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 27,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-oscillator-detune",
      "label": "Detune",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 30,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-oscillator-pulse-width",
      "label": "Pulse width",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 37,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-oscillator-pulse-width-modulation-depth",
      "label": "Pulse width modulation depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 40,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-oscillator-pitch-envelope-depth",
      "label": "Pitch envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 43,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-oscillator-pitch-envelope-attack",
      "label": "Pitch envelope attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 46,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-oscillator-pitch-envelope-decay",
      "label": "Pitch envelope decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 49,
       "hiRes": false
      },
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Partial 1: Filter",
    "color": "#f2a33a",
    "params": [
     {
      "id": "analog-partial-1-filter-type",
      "label": "Type",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 56,
       "hiRes": false
      },
      "max": 7,
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-filter-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 102
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 105
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-filter-envelope-depth",
      "label": "Envelope depth",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 65,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-filter-cutoff-key-follow",
      "label": "Cutoff key follow",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 68,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-filter-high-pass-filter-cutoff",
      "label": "High-pass filter cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 71,
       "hiRes": false
      },
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Partial 1: Filter envelope",
    "color": "#5fd38d",
    "params": [
     {
      "id": "analog-partial-1-filter-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 74,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-filter-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 77,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-filter-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 80,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-filter-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 83,
       "hiRes": false
      },
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Partial 1: Amplifier",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "analog-partial-1-amplifier-level",
      "label": "Level",
      "msg": {
       "type": "cc",
       "cc": 117
      },
      "channelOffset": 2
     }
    ]
   },
   {
    "title": "Partial 1: Amplifier envelope",
    "color": "#b98cff",
    "params": [
     {
      "id": "analog-partial-1-amplifier-envelope-attack",
      "label": "Attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 89,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-amplifier-envelope-decay",
      "label": "Decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 92,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-amplifier-envelope-sustain",
      "label": "Sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 95,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-amplifier-envelope-release",
      "label": "Release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 98,
       "hiRes": false
      },
      "channelOffset": 2
     },
     {
      "id": "analog-partial-1-amplifier-envelope-envelope",
      "label": "Envelope",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 124,
       "hiRes": false
      },
      "channelOffset": 2
     }
    ]
   }
  ],
  "note": "The Analog part listens on its own MIDI channel: the unit channel + 2 (JD-Xi defaults: Digital 1 = 1, Digital 2 = 2, Analog = 3, Drums = 10). Choose another part in Model."
 },
 {
  "id": "roland-jdxi-drums",
  "manufacturer": "Roland",
  "model": "JD-Xi · Drums",
  "match": [
   "jd-?xi"
  ],
  "channel": 0,
  "status": "draft",
  "source": "MIDI Guide dataset, Roland/JD-Xi.csv (pencilresearch/midi, CC BY-SA 4.0)",
  "programs": {
   "count": 128,
   "first": 1,
   "channelOffset": 9
  },
  "sections": [
   {
    "title": "General",
    "color": "#f2a33a",
    "params": [
     {
      "id": "drums-general-modulation",
      "label": "Modulation",
      "msg": {
       "type": "cc",
       "cc": 1
      },
      "channelOffset": 9
     },
     {
      "id": "drums-general-portamento-time",
      "label": "Portamento time",
      "msg": {
       "type": "cc",
       "cc": 5
      },
      "channelOffset": 9
     },
     {
      "id": "drums-general-volume",
      "label": "Volume",
      "msg": {
       "type": "cc",
       "cc": 7
      },
      "channelOffset": 9
     },
     {
      "id": "drums-general-pan",
      "label": "Pan",
      "msg": {
       "type": "cc",
       "cc": 10
      },
      "channelOffset": 9
     },
     {
      "id": "drums-general-expression",
      "label": "Expression",
      "msg": {
       "type": "cc",
       "cc": 11
      },
      "channelOffset": 9
     },
     {
      "id": "drums-general-hold",
      "label": "Hold",
      "msg": {
       "type": "cc",
       "cc": 64
      },
      "options": [
       {
        "label": "Off",
        "value": 0,
        "max": 63
       },
       {
        "label": "On",
        "value": 64,
        "max": 127
       }
      ],
      "channelOffset": 9
     },
     {
      "id": "drums-general-portamento-switch",
      "label": "Portamento switch",
      "msg": {
       "type": "cc",
       "cc": 65
      },
      "options": [
       {
        "label": "Off",
        "value": 0,
        "max": 63
       },
       {
        "label": "On",
        "value": 64,
        "max": 127
       }
      ],
      "channelOffset": 9
     }
    ]
   },
   {
    "title": "Effects",
    "color": "#5fd38d",
    "params": [
     {
      "id": "drums-effects-reverb-level",
      "label": "Reverb level",
      "msg": {
       "type": "cc",
       "cc": 12
      },
      "channelOffset": 9
     },
     {
      "id": "drums-effects-delay-level",
      "label": "Delay level",
      "msg": {
       "type": "cc",
       "cc": 13
      },
      "channelOffset": 9
     },
     {
      "id": "drums-effects-effect-1-level",
      "label": "Effect 1 level",
      "msg": {
       "type": "cc",
       "cc": 14
      },
      "channelOffset": 9
     },
     {
      "id": "drums-effects-effect-2-level",
      "label": "Effect 2 level",
      "msg": {
       "type": "cc",
       "cc": 15
      },
      "channelOffset": 9
     },
     {
      "id": "drums-effects-vocoder-level",
      "label": "Vocoder level",
      "msg": {
       "type": "cc",
       "cc": 83
      },
      "channelOffset": 9
     },
     {
      "id": "drums-effects-reverb-send-level",
      "label": "Reverb send level",
      "msg": {
       "type": "cc",
       "cc": 91
      },
      "channelOffset": 9
     },
     {
      "id": "drums-effects-delay-send-level",
      "label": "Delay send level",
      "msg": {
       "type": "cc",
       "cc": 94
      },
      "channelOffset": 9
     }
    ]
   },
   {
    "title": "Drums",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "drums-drums-note-36-level",
      "label": "Note 36 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 36,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-36-cutoff",
      "label": "Note 36 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 36,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-36-resonance",
      "label": "Note 36 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 36,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-36-envelope",
      "label": "Note 36 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 36,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-37-level",
      "label": "Note 37 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 37,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-37-cutoff",
      "label": "Note 37 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 37,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-37-resonance",
      "label": "Note 37 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 37,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-37-envelope",
      "label": "Note 37 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 37,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-38-level",
      "label": "Note 38 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 38,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-38-cutoff",
      "label": "Note 38 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 38,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-38-resonance",
      "label": "Note 38 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 38,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-38-envelope",
      "label": "Note 38 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 38,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-39-level",
      "label": "Note 39 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 39,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-39-cutoff",
      "label": "Note 39 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 39,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-39-resonance",
      "label": "Note 39 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 39,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-39-envelope",
      "label": "Note 39 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 39,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-40-level",
      "label": "Note 40 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 40,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-40-cutoff",
      "label": "Note 40 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 40,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-40-resonance",
      "label": "Note 40 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 40,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-40-envelope",
      "label": "Note 40 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 40,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-41-level",
      "label": "Note 41 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 41,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-41-cutoff",
      "label": "Note 41 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 41,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-41-resonance",
      "label": "Note 41 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 41,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-41-envelope",
      "label": "Note 41 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 41,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-42-level",
      "label": "Note 42 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 42,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-42-cutoff",
      "label": "Note 42 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 42,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-42-resonance",
      "label": "Note 42 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 42,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-42-envelope",
      "label": "Note 42 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 42,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-43-level",
      "label": "Note 43 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 43,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-43-cutoff",
      "label": "Note 43 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 43,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-43-resonance",
      "label": "Note 43 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 43,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-43-envelope",
      "label": "Note 43 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 43,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-44-level",
      "label": "Note 44 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 44,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-44-cutoff",
      "label": "Note 44 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 44,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-44-resonance",
      "label": "Note 44 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 44,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-44-envelope",
      "label": "Note 44 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 44,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-45-level",
      "label": "Note 45 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 45,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-45-cutoff",
      "label": "Note 45 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 45,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-45-resonance",
      "label": "Note 45 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 45,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-45-envelope",
      "label": "Note 45 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 45,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-46-level",
      "label": "Note 46 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 46,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-46-cutoff",
      "label": "Note 46 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 46,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-46-resonance",
      "label": "Note 46 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 46,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-46-envelope",
      "label": "Note 46 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 46,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-47-level",
      "label": "Note 47 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 47,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-47-cutoff",
      "label": "Note 47 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 47,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-47-resonance",
      "label": "Note 47 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 47,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-47-envelope",
      "label": "Note 47 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 47,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-48-level",
      "label": "Note 48 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 48,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-48-cutoff",
      "label": "Note 48 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 48,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-48-resonance",
      "label": "Note 48 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 48,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-48-envelope",
      "label": "Note 48 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 48,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-49-level",
      "label": "Note 49 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 49,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-49-cutoff",
      "label": "Note 49 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 49,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-49-resonance",
      "label": "Note 49 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 49,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-49-envelope",
      "label": "Note 49 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 49,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-50-level",
      "label": "Note 50 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 50,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-50-cutoff",
      "label": "Note 50 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 50,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-50-resonance",
      "label": "Note 50 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 50,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-50-envelope",
      "label": "Note 50 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 50,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-51-level",
      "label": "Note 51 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 51,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-51-cutoff",
      "label": "Note 51 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 51,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-51-resonance",
      "label": "Note 51 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 51,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-51-envelope",
      "label": "Note 51 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 51,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-52-level",
      "label": "Note 52 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 52,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-52-cutoff",
      "label": "Note 52 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 52,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-52-resonance",
      "label": "Note 52 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 52,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-52-envelope",
      "label": "Note 52 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 52,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-53-level",
      "label": "Note 53 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 53,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-53-cutoff",
      "label": "Note 53 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 53,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-53-resonance",
      "label": "Note 53 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 53,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-53-envelope",
      "label": "Note 53 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 53,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-54-level",
      "label": "Note 54 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 54,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-54-cutoff",
      "label": "Note 54 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 54,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-54-resonance",
      "label": "Note 54 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 54,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-54-envelope",
      "label": "Note 54 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 54,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-55-level",
      "label": "Note 55 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 55,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-55-cutoff",
      "label": "Note 55 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 55,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-55-resonance",
      "label": "Note 55 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 55,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-55-envelope",
      "label": "Note 55 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 55,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-56-level",
      "label": "Note 56 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 56,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-56-cutoff",
      "label": "Note 56 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 56,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-56-resonance",
      "label": "Note 56 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 56,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-56-envelope",
      "label": "Note 56 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 56,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-57-level",
      "label": "Note 57 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 57,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-57-cutoff",
      "label": "Note 57 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 57,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-57-resonance",
      "label": "Note 57 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 57,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-57-envelope",
      "label": "Note 57 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 57,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-58-level",
      "label": "Note 58 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 58,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-58-cutoff",
      "label": "Note 58 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 58,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-58-resonance",
      "label": "Note 58 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 58,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-58-envelope",
      "label": "Note 58 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 58,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-59-level",
      "label": "Note 59 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 59,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-59-cutoff",
      "label": "Note 59 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 59,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-59-resonance",
      "label": "Note 59 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 59,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-59-envelope",
      "label": "Note 59 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 59,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-60-level",
      "label": "Note 60 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 60,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-60-cutoff",
      "label": "Note 60 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 60,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-60-resonance",
      "label": "Note 60 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 60,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-60-envelope",
      "label": "Note 60 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 60,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-61-level",
      "label": "Note 61 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 61,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-61-cutoff",
      "label": "Note 61 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 61,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-61-resonance",
      "label": "Note 61 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 61,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-61-envelope",
      "label": "Note 61 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 61,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-62-level",
      "label": "Note 62 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 62,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-62-cutoff",
      "label": "Note 62 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 62,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-62-resonance",
      "label": "Note 62 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 62,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-62-envelope",
      "label": "Note 62 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 62,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-63-level",
      "label": "Note 63 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 63,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-63-cutoff",
      "label": "Note 63 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 63,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-63-resonance",
      "label": "Note 63 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 63,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-63-envelope",
      "label": "Note 63 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 63,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-64-level",
      "label": "Note 64 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 64,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-64-cutoff",
      "label": "Note 64 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 64,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-64-resonance",
      "label": "Note 64 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 64,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-64-envelope",
      "label": "Note 64 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 64,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-65-level",
      "label": "Note 65 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 65,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-65-cutoff",
      "label": "Note 65 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 65,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-65-resonance",
      "label": "Note 65 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 65,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-65-envelope",
      "label": "Note 65 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 65,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-66-level",
      "label": "Note 66 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 66,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-66-cutoff",
      "label": "Note 66 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 66,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-66-resonance",
      "label": "Note 66 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 66,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-66-envelope",
      "label": "Note 66 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 66,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-67-level",
      "label": "Note 67 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 67,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-67-cutoff",
      "label": "Note 67 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 67,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-67-resonance",
      "label": "Note 67 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 67,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-67-envelope",
      "label": "Note 67 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 67,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-68-level",
      "label": "Note 68 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 68,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-68-cutoff",
      "label": "Note 68 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 68,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-68-resonance",
      "label": "Note 68 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 68,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-68-envelope",
      "label": "Note 68 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 68,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-69-level",
      "label": "Note 69 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 69,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-69-cutoff",
      "label": "Note 69 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 69,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-69-resonance",
      "label": "Note 69 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 69,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-69-envelope",
      "label": "Note 69 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 69,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-70-level",
      "label": "Note 70 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 70,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-70-cutoff",
      "label": "Note 70 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 70,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-70-resonance",
      "label": "Note 70 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 70,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-70-envelope",
      "label": "Note 70 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 70,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-71-level",
      "label": "Note 71 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 71,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-71-cutoff",
      "label": "Note 71 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 71,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-71-resonance",
      "label": "Note 71 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 71,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-71-envelope",
      "label": "Note 71 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 71,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-72-level",
      "label": "Note 72 level",
      "msg": {
       "type": "nrpn",
       "msb": 64,
       "lsb": 72,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-72-cutoff",
      "label": "Note 72 cutoff",
      "msg": {
       "type": "nrpn",
       "msb": 89,
       "lsb": 72,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-72-resonance",
      "label": "Note 72 resonance",
      "msg": {
       "type": "nrpn",
       "msb": 92,
       "lsb": 72,
       "hiRes": false
      },
      "channelOffset": 9
     },
     {
      "id": "drums-drums-note-72-envelope",
      "label": "Note 72 envelope",
      "msg": {
       "type": "nrpn",
       "msb": 119,
       "lsb": 72,
       "hiRes": false
      },
      "channelOffset": 9
     }
    ]
   }
  ],
  "note": "The Drums part listens on its own MIDI channel: the unit channel + 9 (JD-Xi defaults: Digital 1 = 1, Digital 2 = 2, Analog = 3, Drums = 10). Choose another part in Model."
 },
 {
  "id": "novation-circuit-synth-1",
  "manufacturer": "Novation",
  "model": "Circuit · Synth 1",
  "match": [
   "circuit"
  ],
  "channel": 0,
  "status": "draft",
  "source": "MIDI Guide dataset, Novation/Circuit.csv (pencilresearch/midi, CC BY-SA 4.0)",
  "programs": {
   "count": 64,
   "first": 1
  },
  "sections": [
   {
    "title": "Voice",
    "color": "#f2a33a",
    "params": [
     {
      "id": "s1-voice-polyphony-mode",
      "label": "Polyphony Mode",
      "msg": {
       "type": "cc",
       "cc": 3
      },
      "max": 2,
      "options": [
       {
        "label": "Mono",
        "value": 0
       },
       {
        "label": "Mono AG",
        "value": 1
       },
       {
        "label": "Poly",
        "value": 2
       }
      ]
     },
     {
      "id": "s1-voice-portamento-rate",
      "label": "Portamento Rate",
      "msg": {
       "type": "cc",
       "cc": 5
      }
     },
     {
      "id": "s1-voice-pre-glide",
      "label": "Pre-Glide",
      "msg": {
       "type": "cc",
       "cc": 9
      },
      "min": 52,
      "max": 76
     },
     {
      "id": "s1-voice-keyboard-octave",
      "label": "Keyboard Octave",
      "msg": {
       "type": "cc",
       "cc": 13
      },
      "min": 58,
      "max": 69,
      "options": [
       {
        "label": "-4 Octaves",
        "value": 60
       },
       {
        "label": "0 Octaves",
        "value": 64
       },
       {
        "label": "+4 Octaves",
        "value": 68
       }
      ]
     }
    ]
   },
   {
    "title": "Oscillator",
    "color": "#5fd38d",
    "params": [
     {
      "id": "s1-oscillator-osc-1-wave",
      "label": "Osc 1 wave",
      "msg": {
       "type": "cc",
       "cc": 19
      },
      "max": 29,
      "options": [
       {
        "label": "Sine",
        "value": 0
       },
       {
        "label": "Triangle",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Saw 9-1 PW",
        "value": 3
       },
       {
        "label": "Saw 8-2 PW",
        "value": 4
       },
       {
        "label": "Saw 7-3 PW",
        "value": 5
       },
       {
        "label": "Saw 6-4 PW",
        "value": 6
       },
       {
        "label": "Saw 5-5 PW",
        "value": 7
       },
       {
        "label": "Saw 4-6 PW",
        "value": 8
       },
       {
        "label": "Saw 3-7 PW",
        "value": 9
       },
       {
        "label": "Saw 2-8 PW",
        "value": 10
       },
       {
        "label": "Saw 1-9 PW",
        "value": 11
       },
       {
        "label": "Pulse width",
        "value": 12
       },
       {
        "label": "Square",
        "value": 13
       },
       {
        "label": "Sine table",
        "value": 14
       },
       {
        "label": "Analogue pulse",
        "value": 15
       },
       {
        "label": "Analogue sync",
        "value": 16
       },
       {
        "label": "Triangle-saw blend",
        "value": 17
       },
       {
        "label": "Digital nasty 1",
        "value": 18
       },
       {
        "label": "Digital nasty 2",
        "value": 19
       },
       {
        "label": "Digital saw-square",
        "value": 20
       },
       {
        "label": "Digital vocal 1",
        "value": 21
       },
       {
        "label": "Digital vocal 2",
        "value": 22
       },
       {
        "label": "Digital vocal 3",
        "value": 23
       },
       {
        "label": "Digital vocal 4",
        "value": 24
       },
       {
        "label": "Digital vocal 5",
        "value": 25
       },
       {
        "label": "Digital vocal 6",
        "value": 26
       },
       {
        "label": "Random collection 1",
        "value": 27
       },
       {
        "label": "Random collection 2",
        "value": 28
       },
       {
        "label": "Random collection 3",
        "value": 29
       }
      ]
     },
     {
      "id": "s1-oscillator-osc-1-wave-interpolate",
      "label": "Osc 1 wave interpolate",
      "msg": {
       "type": "cc",
       "cc": 20
      }
     },
     {
      "id": "s1-oscillator-osc-1-pulse-width-index",
      "label": "Osc 1 pulse width index",
      "msg": {
       "type": "cc",
       "cc": 21
      }
     },
     {
      "id": "s1-oscillator-osc-1-virtual-sync-depth",
      "label": "Osc 1 virtual sync depth",
      "msg": {
       "type": "cc",
       "cc": 22
      }
     },
     {
      "id": "s1-oscillator-osc-1-density",
      "label": "Osc 1 density",
      "msg": {
       "type": "cc",
       "cc": 24
      }
     },
     {
      "id": "s1-oscillator-osc-1-density-detune",
      "label": "Osc 1 density detune",
      "msg": {
       "type": "cc",
       "cc": 25
      }
     },
     {
      "id": "s1-oscillator-osc-1-semitones",
      "label": "Osc 1 semitones",
      "msg": {
       "type": "cc",
       "cc": 26
      }
     },
     {
      "id": "s1-oscillator-osc-1-cents",
      "label": "Osc 1 cents",
      "msg": {
       "type": "cc",
       "cc": 27
      }
     },
     {
      "id": "s1-oscillator-osc-1-pitchbend",
      "label": "Osc 1 pitchbend",
      "msg": {
       "type": "cc",
       "cc": 28
      },
      "min": 52,
      "max": 76
     },
     {
      "id": "s1-oscillator-osc-2-wave",
      "label": "Osc 2 wave",
      "msg": {
       "type": "cc",
       "cc": 29
      },
      "max": 29,
      "options": [
       {
        "label": "Sine",
        "value": 0
       },
       {
        "label": "Triangle",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Saw 9-1 PW",
        "value": 3
       },
       {
        "label": "Saw 8-2 PW",
        "value": 4
       },
       {
        "label": "Saw 7-3 PW",
        "value": 5
       },
       {
        "label": "Saw 6-4 PW",
        "value": 6
       },
       {
        "label": "Saw 5-5 PW",
        "value": 7
       },
       {
        "label": "Saw 4-6 PW",
        "value": 8
       },
       {
        "label": "Saw 3-7 PW",
        "value": 9
       },
       {
        "label": "Saw 2-8 PW",
        "value": 10
       },
       {
        "label": "Saw 1-9 PW",
        "value": 11
       },
       {
        "label": "Pulse width",
        "value": 12
       },
       {
        "label": "Square",
        "value": 13
       },
       {
        "label": "Sine table",
        "value": 14
       },
       {
        "label": "Analogue pulse",
        "value": 15
       },
       {
        "label": "Analogue sync",
        "value": 16
       },
       {
        "label": "Triangle-saw blend",
        "value": 17
       },
       {
        "label": "Digital nasty 1",
        "value": 18
       },
       {
        "label": "Digital nasty 2",
        "value": 19
       },
       {
        "label": "Digital saw-square",
        "value": 20
       },
       {
        "label": "Digital vocal 1",
        "value": 21
       },
       {
        "label": "Digital vocal 2",
        "value": 22
       },
       {
        "label": "Digital vocal 3",
        "value": 23
       },
       {
        "label": "Digital vocal 4",
        "value": 24
       },
       {
        "label": "Digital vocal 5",
        "value": 25
       },
       {
        "label": "Digital vocal 6",
        "value": 26
       },
       {
        "label": "Random collection 1",
        "value": 27
       },
       {
        "label": "Random collection 2",
        "value": 28
       },
       {
        "label": "Random collection 3",
        "value": 29
       }
      ]
     },
     {
      "id": "s1-oscillator-osc-2-wave-interpolate",
      "label": "Osc 2 wave interpolate",
      "msg": {
       "type": "cc",
       "cc": 30
      }
     },
     {
      "id": "s1-oscillator-osc-2-pulse-width-index",
      "label": "Osc 2 pulse width index",
      "msg": {
       "type": "cc",
       "cc": 31
      }
     },
     {
      "id": "s1-oscillator-osc-2-virtual-sync-depth",
      "label": "Osc 2 virtual sync depth",
      "msg": {
       "type": "cc",
       "cc": 33
      }
     },
     {
      "id": "s1-oscillator-osc-2-density",
      "label": "Osc 2 density",
      "msg": {
       "type": "cc",
       "cc": 35
      }
     },
     {
      "id": "s1-oscillator-osc-2-density-detune",
      "label": "Osc 2 density detune",
      "msg": {
       "type": "cc",
       "cc": 36
      }
     },
     {
      "id": "s1-oscillator-osc-2-semitones",
      "label": "Osc 2 semitones",
      "msg": {
       "type": "cc",
       "cc": 37
      }
     },
     {
      "id": "s1-oscillator-osc-2-cents",
      "label": "Osc 2 cents",
      "msg": {
       "type": "cc",
       "cc": 39
      }
     },
     {
      "id": "s1-oscillator-osc-2-pitchbend",
      "label": "Osc 2 pitchbend",
      "msg": {
       "type": "cc",
       "cc": 40
      },
      "min": 52,
      "max": 76
     }
    ]
   },
   {
    "title": "Mixer",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "s1-mixer-osc-1-level",
      "label": "Osc 1 level",
      "msg": {
       "type": "cc",
       "cc": 51
      }
     },
     {
      "id": "s1-mixer-osc-2-level",
      "label": "Osc 2 level",
      "msg": {
       "type": "cc",
       "cc": 52
      }
     },
     {
      "id": "s1-mixer-ring-mod-level",
      "label": "Ring mod level",
      "msg": {
       "type": "cc",
       "cc": 54
      }
     },
     {
      "id": "s1-mixer-noise-level",
      "label": "Noise level",
      "msg": {
       "type": "cc",
       "cc": 56
      }
     },
     {
      "id": "s1-mixer-pre-fx-level",
      "label": "Pre FX level",
      "msg": {
       "type": "cc",
       "cc": 58
      },
      "min": 52,
      "max": 82
     },
     {
      "id": "s1-mixer-post-fx-level",
      "label": "Post FX level",
      "msg": {
       "type": "cc",
       "cc": 59
      },
      "min": 52,
      "max": 82
     }
    ]
   },
   {
    "title": "Filter",
    "color": "#b98cff",
    "params": [
     {
      "id": "s1-filter-routing",
      "label": "Routing",
      "msg": {
       "type": "cc",
       "cc": 60
      },
      "max": 2,
      "options": [
       {
        "label": "Normal",
        "value": 0
       },
       {
        "label": "Osc 1 bypasses the filter",
        "value": 1
       },
       {
        "label": "Osc 1 + Osc 2 bypass the filter",
        "value": 2
       }
      ]
     },
     {
      "id": "s1-filter-drive",
      "label": "Drive",
      "msg": {
       "type": "cc",
       "cc": 63
      }
     },
     {
      "id": "s1-filter-drive-type",
      "label": "Drive type",
      "msg": {
       "type": "cc",
       "cc": 65
      },
      "max": 6,
      "options": [
       {
        "label": "Diode",
        "value": 0
       },
       {
        "label": "Valve",
        "value": 1
       },
       {
        "label": "Clipper",
        "value": 2
       },
       {
        "label": "Cross-over",
        "value": 3
       },
       {
        "label": "Rectifier",
        "value": 4
       },
       {
        "label": "Bit reducer",
        "value": 5
       },
       {
        "label": "Rate reducer",
        "value": 6
       }
      ]
     },
     {
      "id": "s1-filter-type",
      "label": "Type",
      "msg": {
       "type": "cc",
       "cc": 68
      },
      "max": 5,
      "options": [
       {
        "label": "Low pass 12dB",
        "value": 0
       },
       {
        "label": "Low pass 24dB",
        "value": 1
       },
       {
        "label": "Band pass 6db-6dB",
        "value": 2
       },
       {
        "label": "Band pass 12db-12 dB",
        "value": 3
       },
       {
        "label": "High pass 12dB",
        "value": 4
       },
       {
        "label": "High pass 24dB",
        "value": 5
       }
      ]
     },
     {
      "id": "s1-filter-frequency",
      "label": "Frequency",
      "msg": {
       "type": "cc",
       "cc": 74
      }
     },
     {
      "id": "s1-filter-tracking",
      "label": "Tracking",
      "msg": {
       "type": "cc",
       "cc": 69
      }
     },
     {
      "id": "s1-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 71
      }
     },
     {
      "id": "s1-filter-q-normalise",
      "label": "Q normalise",
      "msg": {
       "type": "cc",
       "cc": 78
      }
     },
     {
      "id": "s1-filter-env-2-to-frequency",
      "label": "Env 2 to frequency",
      "msg": {
       "type": "cc",
       "cc": 79
      }
     }
    ]
   },
   {
    "title": "Envelope",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "s1-envelope-env-1-velocity",
      "label": "Env 1 velocity",
      "msg": {
       "type": "cc",
       "cc": 108
      }
     },
     {
      "id": "s1-envelope-env-1-attack",
      "label": "Env 1 attack",
      "msg": {
       "type": "cc",
       "cc": 73
      }
     },
     {
      "id": "s1-envelope-env-1-decay",
      "label": "Env 1 decay",
      "msg": {
       "type": "cc",
       "cc": 75
      }
     },
     {
      "id": "s1-envelope-env-1-sustain",
      "label": "Env 1 sustain",
      "msg": {
       "type": "cc",
       "cc": 70
      }
     },
     {
      "id": "s1-envelope-env-1-release",
      "label": "Env 1 release",
      "msg": {
       "type": "cc",
       "cc": 72
      }
     },
     {
      "id": "s1-envelope-env-2-velocity",
      "label": "Env 2 velocity",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 0,
       "hiRes": false
      }
     },
     {
      "id": "s1-envelope-env-2-attack",
      "label": "Env 2 attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 1,
       "hiRes": false
      }
     },
     {
      "id": "s1-envelope-env-2-decay",
      "label": "Env 2 decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 2,
       "hiRes": false
      }
     },
     {
      "id": "s1-envelope-env-2-sustain",
      "label": "Env 2 sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 3,
       "hiRes": false
      }
     },
     {
      "id": "s1-envelope-env-2-release",
      "label": "Env 2 release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 4,
       "hiRes": false
      }
     },
     {
      "id": "s1-envelope-env-3-delay",
      "label": "Env 3 delay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 14,
       "hiRes": false
      }
     },
     {
      "id": "s1-envelope-env-3-attack",
      "label": "Env 3 attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 15,
       "hiRes": false
      }
     },
     {
      "id": "s1-envelope-env-3-decay",
      "label": "Env 3 decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 16,
       "hiRes": false
      }
     },
     {
      "id": "s1-envelope-env-3-sustain",
      "label": "Env 3 sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 17,
       "hiRes": false
      }
     },
     {
      "id": "s1-envelope-env-3-release",
      "label": "Env 3 release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 18,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "LFO",
    "color": "#e7c84a",
    "params": [
     {
      "id": "s1-lfo-lfo-1-waveform",
      "label": "Lfo 1 waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 70,
       "hiRes": false
      },
      "max": 37,
      "options": [
       {
        "label": "Sine",
        "value": 0
       },
       {
        "label": "Triangle",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Random S/H",
        "value": 4
       },
       {
        "label": "Time S/H",
        "value": 5
       },
       {
        "label": "Piano envelope",
        "value": 6
       },
       {
        "label": "Sequence 1",
        "value": 7
       },
       {
        "label": "Sequence 2",
        "value": 8
       },
       {
        "label": "Sequence 3",
        "value": 9
       },
       {
        "label": "Sequence 4",
        "value": 10
       },
       {
        "label": "Sequence 5",
        "value": 11
       },
       {
        "label": "Sequence 6",
        "value": 12
       },
       {
        "label": "Sequence 7",
        "value": 13
       },
       {
        "label": "Alternative 1",
        "value": 14
       },
       {
        "label": "Alternative 2",
        "value": 15
       },
       {
        "label": "Alternative 3",
        "value": 16
       },
       {
        "label": "Alternative 4",
        "value": 17
       },
       {
        "label": "Alternative 5",
        "value": 18
       },
       {
        "label": "Alternative 6",
        "value": 19
       },
       {
        "label": "Alternative 7",
        "value": 20
       },
       {
        "label": "Alternative 8",
        "value": 21
       },
       {
        "label": "Chromatic",
        "value": 22
       },
       {
        "label": "Chromatic 16",
        "value": 23
       },
       {
        "label": "Major",
        "value": 24
       },
       {
        "label": "Major 7",
        "value": 25
       },
       {
        "label": "Minor 7",
        "value": 26
       },
       {
        "label": "Min arp 1",
        "value": 27
       },
       {
        "label": "Min arp 2",
        "value": 28
       },
       {
        "label": "Diminished",
        "value": 29
       },
       {
        "label": "Dec minor",
        "value": 30
       },
       {
        "label": "Minor 3rd",
        "value": 31
       },
       {
        "label": "Pedal",
        "value": 32
       },
       {
        "label": "4ths",
        "value": 33
       },
       {
        "label": "4ths x12",
        "value": 34
       },
       {
        "label": "1625 maj",
        "value": 35
       },
       {
        "label": "1625 min",
        "value": 36
       },
       {
        "label": "2511",
        "value": 37
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-1-phase-offset",
      "label": "Lfo 1 phase offset",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 71,
       "hiRes": false
      },
      "max": 119
     },
     {
      "id": "s1-lfo-lfo-1-slew-rate",
      "label": "Lfo 1 slew rate",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 72,
       "hiRes": false
      }
     },
     {
      "id": "s1-lfo-lfo-1-delay",
      "label": "Lfo 1 delay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 74,
       "hiRes": false
      }
     },
     {
      "id": "s1-lfo-lfo-1-delay-sync",
      "label": "Lfo 1 delay sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 75,
       "hiRes": false
      },
      "max": 35
     },
     {
      "id": "s1-lfo-lfo-1-rate",
      "label": "Lfo 1 rate",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 76,
       "hiRes": false
      }
     },
     {
      "id": "s1-lfo-lfo-1-rate-sync",
      "label": "Lfo 1 rate sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 77,
       "hiRes": false
      },
      "max": 35
     },
     {
      "id": "s1-lfo-lfo-1-one-shot",
      "label": "Lfo 1 one shot",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 12,
      "max": 13,
      "options": [
       {
        "label": "Off",
        "value": 12
       },
       {
        "label": "On",
        "value": 13
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-1-key-sync",
      "label": "Lfo 1 key sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 14,
      "max": 15,
      "options": [
       {
        "label": "Off",
        "value": 14
       },
       {
        "label": "On",
        "value": 15
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-1-common-sync",
      "label": "Lfo 1 common sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 16,
      "max": 17,
      "options": [
       {
        "label": "Off",
        "value": 16
       },
       {
        "label": "On",
        "value": 17
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-1-delay-trigger",
      "label": "Lfo 1 delay trigger",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 18,
      "max": 19,
      "options": [
       {
        "label": "Off",
        "value": 18
       },
       {
        "label": "On",
        "value": 19
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-1-fade-mode",
      "label": "Lfo 1 fade mode",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 123,
       "hiRes": false
      },
      "max": 3,
      "options": [
       {
        "label": "Fade in",
        "value": 0
       },
       {
        "label": "Fade out",
        "value": 1
       },
       {
        "label": "Gate in",
        "value": 2
       },
       {
        "label": "Gate out",
        "value": 3
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-2-waveform",
      "label": "Lfo 2 waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 79,
       "hiRes": false
      },
      "max": 37,
      "options": [
       {
        "label": "Sine",
        "value": 0
       },
       {
        "label": "Triangle",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Random S/H",
        "value": 4
       },
       {
        "label": "Time S/H",
        "value": 5
       },
       {
        "label": "Piano envelope",
        "value": 6
       },
       {
        "label": "Sequence 1",
        "value": 7
       },
       {
        "label": "Sequence 2",
        "value": 8
       },
       {
        "label": "Sequence 3",
        "value": 9
       },
       {
        "label": "Sequence 4",
        "value": 10
       },
       {
        "label": "Sequence 5",
        "value": 11
       },
       {
        "label": "Sequence 6",
        "value": 12
       },
       {
        "label": "Sequence 7",
        "value": 13
       },
       {
        "label": "Alternative 1",
        "value": 14
       },
       {
        "label": "Alternative 2",
        "value": 15
       },
       {
        "label": "Alternative 3",
        "value": 16
       },
       {
        "label": "Alternative 4",
        "value": 17
       },
       {
        "label": "Alternative 5",
        "value": 18
       },
       {
        "label": "Alternative 6",
        "value": 19
       },
       {
        "label": "Alternative 7",
        "value": 20
       },
       {
        "label": "Alternative 8",
        "value": 21
       },
       {
        "label": "Chromatic",
        "value": 22
       },
       {
        "label": "Chromatic 16",
        "value": 23
       },
       {
        "label": "Major",
        "value": 24
       },
       {
        "label": "Major 7",
        "value": 25
       },
       {
        "label": "Minor 7",
        "value": 26
       },
       {
        "label": "Min arp 1",
        "value": 27
       },
       {
        "label": "Min arp 2",
        "value": 28
       },
       {
        "label": "Diminished",
        "value": 29
       },
       {
        "label": "Dec minor",
        "value": 30
       },
       {
        "label": "Minor 3rd",
        "value": 31
       },
       {
        "label": "Pedal",
        "value": 32
       },
       {
        "label": "4ths",
        "value": 33
       },
       {
        "label": "4ths x12",
        "value": 34
       },
       {
        "label": "1625 maj",
        "value": 35
       },
       {
        "label": "1625 min",
        "value": 36
       },
       {
        "label": "2511",
        "value": 37
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-2-phase-offset",
      "label": "Lfo 2 phase offset",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 80,
       "hiRes": false
      },
      "max": 119
     },
     {
      "id": "s1-lfo-lfo-2-slew-rate",
      "label": "Lfo 2 slew rate",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 81,
       "hiRes": false
      }
     },
     {
      "id": "s1-lfo-lfo-2-delay",
      "label": "Lfo 2 delay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 83,
       "hiRes": false
      }
     },
     {
      "id": "s1-lfo-lfo-2-delay-sync",
      "label": "Lfo 2 delay sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 84,
       "hiRes": false
      },
      "max": 35
     },
     {
      "id": "s1-lfo-lfo-2-rate",
      "label": "Lfo 2 rate",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 85,
       "hiRes": false
      }
     },
     {
      "id": "s1-lfo-lfo-2-rate-sync",
      "label": "Lfo 2 rate sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 86,
       "hiRes": false
      },
      "max": 35
     },
     {
      "id": "s1-lfo-lfo-2-one-shot",
      "label": "Lfo 2 one shot",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 22,
      "max": 23,
      "options": [
       {
        "label": "Off",
        "value": 22
       },
       {
        "label": "On",
        "value": 23
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-2-key-sync",
      "label": "Lfo 2 key sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 24,
      "max": 25,
      "options": [
       {
        "label": "Off",
        "value": 24
       },
       {
        "label": "On",
        "value": 25
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-2-common-sync",
      "label": "Lfo 2 common sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 26,
      "max": 27,
      "options": [
       {
        "label": "Off",
        "value": 26
       },
       {
        "label": "On",
        "value": 27
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-2-delay-trigger",
      "label": "Lfo 2 delay trigger",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 28,
      "max": 29,
      "options": [
       {
        "label": "Off",
        "value": 28
       },
       {
        "label": "On",
        "value": 29
       }
      ]
     },
     {
      "id": "s1-lfo-lfo-2-fade-mode",
      "label": "Lfo 2 fade mode",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 123,
       "hiRes": false
      },
      "min": 4,
      "max": 7,
      "options": [
       {
        "label": "Fade in",
        "value": 4
       },
       {
        "label": "Fade out",
        "value": 5
       },
       {
        "label": "Gate in",
        "value": 6
       },
       {
        "label": "Gate out",
        "value": 7
       }
      ]
     }
    ]
   },
   {
    "title": "Effects and EQ",
    "color": "#4fd1c5",
    "params": [
     {
      "id": "s1-effects-and-eq-distortion-level",
      "label": "Distortion level",
      "msg": {
       "type": "cc",
       "cc": 91
      }
     },
     {
      "id": "s1-effects-and-eq-chorus-level",
      "label": "Chorus level",
      "msg": {
       "type": "cc",
       "cc": 93
      }
     },
     {
      "id": "s1-effects-and-eq-eq-bass-frequency",
      "label": "EQ bass frequency",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 104,
       "hiRes": false
      }
     },
     {
      "id": "s1-effects-and-eq-eq-bass-level",
      "label": "EQ bass level",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 105,
       "hiRes": false
      }
     },
     {
      "id": "s1-effects-and-eq-eq-mid-frequency",
      "label": "EQ mid frequency",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 106,
       "hiRes": false
      }
     },
     {
      "id": "s1-effects-and-eq-eq-mid-level",
      "label": "EQ mid level",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 107,
       "hiRes": false
      }
     },
     {
      "id": "s1-effects-and-eq-eq-treble-frequency",
      "label": "EQ treble frequency",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 108,
       "hiRes": false
      }
     },
     {
      "id": "s1-effects-and-eq-eq-treble-level",
      "label": "EQ treble level",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 109,
       "hiRes": false
      }
     },
     {
      "id": "s1-effects-and-eq-distortion-type",
      "label": "Distortion type",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 0,
       "hiRes": false
      },
      "max": 6,
      "options": [
       {
        "label": "Diode",
        "value": 0
       },
       {
        "label": "Valve",
        "value": 1
       },
       {
        "label": "Clipper",
        "value": 2
       },
       {
        "label": "Cross-over",
        "value": 3
       },
       {
        "label": "Rectifier",
        "value": 4
       },
       {
        "label": "Bit reducer",
        "value": 5
       },
       {
        "label": "Rate reducer",
        "value": 6
       }
      ]
     },
     {
      "id": "s1-effects-and-eq-distortion-compensation",
      "label": "Distortion compensation",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 1,
       "hiRes": false
      }
     },
     {
      "id": "s1-effects-and-eq-chorus-type",
      "label": "Chorus type",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 24,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Phaser",
        "value": 0
       },
       {
        "label": "Chorus",
        "value": 1
       }
      ]
     },
     {
      "id": "s1-effects-and-eq-chorus-rate",
      "label": "Chorus rate",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 25,
       "hiRes": false
      }
     },
     {
      "id": "s1-effects-and-eq-chorus-rate-sync",
      "label": "Chorus rate sync",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 26,
       "hiRes": false
      },
      "max": 35
     },
     {
      "id": "s1-effects-and-eq-chorus-feedback",
      "label": "Chorus feedback",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 27,
       "hiRes": false
      }
     },
     {
      "id": "s1-effects-and-eq-chorus-mod-depth",
      "label": "Chorus mod depth",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 28,
       "hiRes": false
      }
     },
     {
      "id": "s1-effects-and-eq-chorus-delay",
      "label": "Chorus delay",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 29,
       "hiRes": false
      }
     }
    ]
   },
   {
    "title": "Macro Knob",
    "color": "#f582ae",
    "params": [
     {
      "id": "s1-macro-knob-macro-knob-1-position",
      "label": "Macro knob 1 position",
      "msg": {
       "type": "cc",
       "cc": 80
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-1-start-position-a",
      "label": "Macro knob 1 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 1,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-1-end-position-a",
      "label": "Macro knob 1 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 2,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-1-start-position-b",
      "label": "Macro knob 1 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 5,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-1-end-position-b",
      "label": "Macro knob 1 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 6,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-1-start-position-c",
      "label": "Macro knob 1 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 9,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-1-end-position-c",
      "label": "Macro knob 1 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 10,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-1-start-position-d",
      "label": "Macro knob 1 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 13,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-1-end-position-d",
      "label": "Macro knob 1 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 14,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-2-position",
      "label": "Macro knob 2 position",
      "msg": {
       "type": "cc",
       "cc": 81
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-2-start-position-a",
      "label": "Macro knob 2 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 17,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-2-end-position-a",
      "label": "Macro knob 2 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 18,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-2-start-position-b",
      "label": "Macro knob 2 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 21,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-2-end-position-b",
      "label": "Macro knob 2 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 22,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-2-start-position-c",
      "label": "Macro knob 2 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 25,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-2-end-position-c",
      "label": "Macro knob 2 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 26,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-2-start-position-d",
      "label": "Macro knob 2 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 29,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-2-end-position-d",
      "label": "Macro knob 2 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 30,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-3-position",
      "label": "Macro knob 3 position",
      "msg": {
       "type": "cc",
       "cc": 82
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-3-start-position-a",
      "label": "Macro knob 3 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 33,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-3-end-position-a",
      "label": "Macro knob 3 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 34,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-3-start-position-b",
      "label": "Macro knob 3 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 37,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-3-end-position-b",
      "label": "Macro knob 3 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 38,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-3-start-position-c",
      "label": "Macro knob 3 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 41,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-3-end-position-c",
      "label": "Macro knob 3 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 42,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-3-start-position-d",
      "label": "Macro knob 3 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 45,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-3-end-position-d",
      "label": "Macro knob 3 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 46,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-4-position",
      "label": "Macro knob 4 position",
      "msg": {
       "type": "cc",
       "cc": 83
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-4-start-position-a",
      "label": "Macro knob 4 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 49,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-4-end-position-a",
      "label": "Macro knob 4 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 50,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-4-start-position-b",
      "label": "Macro knob 4 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 53,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-4-end-position-b",
      "label": "Macro knob 4 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 54,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-4-start-position-c",
      "label": "Macro knob 4 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 57,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-4-end-position-c",
      "label": "Macro knob 4 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 58,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-4-start-position-d",
      "label": "Macro knob 4 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 61,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-4-end-position-d",
      "label": "Macro knob 4 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 62,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-5-position",
      "label": "Macro knob 5 position",
      "msg": {
       "type": "cc",
       "cc": 84
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-5-start-position-a",
      "label": "Macro knob 5 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 65,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-5-end-position-a",
      "label": "Macro knob 5 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 66,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-5-start-position-b",
      "label": "Macro knob 5 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 69,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-5-end-position-b",
      "label": "Macro knob 5 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 70,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-5-start-position-c",
      "label": "Macro knob 5 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 73,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-5-end-position-c",
      "label": "Macro knob 5 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 74,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-5-start-position-d",
      "label": "Macro knob 5 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 77,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-5-end-position-d",
      "label": "Macro knob 5 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 78,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-6-position",
      "label": "Macro knob 6 position",
      "msg": {
       "type": "cc",
       "cc": 85
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-6-start-position-a",
      "label": "Macro knob 6 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 81,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-6-end-position-a",
      "label": "Macro knob 6 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 82,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-6-start-position-b",
      "label": "Macro knob 6 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 85,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-6-end-position-b",
      "label": "Macro knob 6 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 86,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-6-start-position-c",
      "label": "Macro knob 6 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 89,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-6-end-position-c",
      "label": "Macro knob 6 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 90,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-6-start-position-d",
      "label": "Macro knob 6 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 93,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-6-end-position-d",
      "label": "Macro knob 6 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 94,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-7-position",
      "label": "Macro knob 7 position",
      "msg": {
       "type": "cc",
       "cc": 86
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-7-start-position-a",
      "label": "Macro knob 7 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 97,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-7-end-position-a",
      "label": "Macro knob 7 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 98,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-7-start-position-b",
      "label": "Macro knob 7 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 101,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-7-end-position-b",
      "label": "Macro knob 7 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 102,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-7-start-position-c",
      "label": "Macro knob 7 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 105,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-7-end-position-c",
      "label": "Macro knob 7 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 106,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-7-start-position-d",
      "label": "Macro knob 7 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 109,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-7-end-position-d",
      "label": "Macro knob 7 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 110,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-8-position",
      "label": "Macro knob 8 position",
      "msg": {
       "type": "cc",
       "cc": 87
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-8-start-position-a",
      "label": "Macro knob 8 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 113,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-8-end-position-a",
      "label": "Macro knob 8 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 114,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-8-start-position-b",
      "label": "Macro knob 8 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 117,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-8-end-position-b",
      "label": "Macro knob 8 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 118,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-8-start-position-c",
      "label": "Macro knob 8 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 121,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-8-end-position-c",
      "label": "Macro knob 8 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 122,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-8-start-position-d",
      "label": "Macro knob 8 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 125,
       "hiRes": false
      }
     },
     {
      "id": "s1-macro-knob-macro-knob-8-end-position-d",
      "label": "Macro knob 8 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 126,
       "hiRes": false
      }
     }
    ]
   }
  ],
  "note": "Synth 1 listens on MIDI channel 1 (the unit channel + 0). Patches 1-64 by program change on that channel."
 },
 {
  "id": "novation-circuit-synth-2",
  "manufacturer": "Novation",
  "model": "Circuit · Synth 2",
  "match": [
   "circuit"
  ],
  "channel": 0,
  "status": "draft",
  "source": "MIDI Guide dataset, Novation/Circuit.csv (pencilresearch/midi, CC BY-SA 4.0)",
  "programs": {
   "count": 64,
   "first": 1,
   "channelOffset": 1
  },
  "sections": [
   {
    "title": "Voice",
    "color": "#f2a33a",
    "params": [
     {
      "id": "s2-voice-polyphony-mode",
      "label": "Polyphony Mode",
      "msg": {
       "type": "cc",
       "cc": 3
      },
      "max": 2,
      "options": [
       {
        "label": "Mono",
        "value": 0
       },
       {
        "label": "Mono AG",
        "value": 1
       },
       {
        "label": "Poly",
        "value": 2
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-voice-portamento-rate",
      "label": "Portamento Rate",
      "msg": {
       "type": "cc",
       "cc": 5
      },
      "channelOffset": 1
     },
     {
      "id": "s2-voice-pre-glide",
      "label": "Pre-Glide",
      "msg": {
       "type": "cc",
       "cc": 9
      },
      "min": 52,
      "max": 76,
      "channelOffset": 1
     },
     {
      "id": "s2-voice-keyboard-octave",
      "label": "Keyboard Octave",
      "msg": {
       "type": "cc",
       "cc": 13
      },
      "min": 58,
      "max": 69,
      "options": [
       {
        "label": "-4 Octaves",
        "value": 60
       },
       {
        "label": "0 Octaves",
        "value": 64
       },
       {
        "label": "+4 Octaves",
        "value": 68
       }
      ],
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Oscillator",
    "color": "#5fd38d",
    "params": [
     {
      "id": "s2-oscillator-osc-1-wave",
      "label": "Osc 1 wave",
      "msg": {
       "type": "cc",
       "cc": 19
      },
      "max": 29,
      "options": [
       {
        "label": "Sine",
        "value": 0
       },
       {
        "label": "Triangle",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Saw 9-1 PW",
        "value": 3
       },
       {
        "label": "Saw 8-2 PW",
        "value": 4
       },
       {
        "label": "Saw 7-3 PW",
        "value": 5
       },
       {
        "label": "Saw 6-4 PW",
        "value": 6
       },
       {
        "label": "Saw 5-5 PW",
        "value": 7
       },
       {
        "label": "Saw 4-6 PW",
        "value": 8
       },
       {
        "label": "Saw 3-7 PW",
        "value": 9
       },
       {
        "label": "Saw 2-8 PW",
        "value": 10
       },
       {
        "label": "Saw 1-9 PW",
        "value": 11
       },
       {
        "label": "Pulse width",
        "value": 12
       },
       {
        "label": "Square",
        "value": 13
       },
       {
        "label": "Sine table",
        "value": 14
       },
       {
        "label": "Analogue pulse",
        "value": 15
       },
       {
        "label": "Analogue sync",
        "value": 16
       },
       {
        "label": "Triangle-saw blend",
        "value": 17
       },
       {
        "label": "Digital nasty 1",
        "value": 18
       },
       {
        "label": "Digital nasty 2",
        "value": 19
       },
       {
        "label": "Digital saw-square",
        "value": 20
       },
       {
        "label": "Digital vocal 1",
        "value": 21
       },
       {
        "label": "Digital vocal 2",
        "value": 22
       },
       {
        "label": "Digital vocal 3",
        "value": 23
       },
       {
        "label": "Digital vocal 4",
        "value": 24
       },
       {
        "label": "Digital vocal 5",
        "value": 25
       },
       {
        "label": "Digital vocal 6",
        "value": 26
       },
       {
        "label": "Random collection 1",
        "value": 27
       },
       {
        "label": "Random collection 2",
        "value": 28
       },
       {
        "label": "Random collection 3",
        "value": 29
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-1-wave-interpolate",
      "label": "Osc 1 wave interpolate",
      "msg": {
       "type": "cc",
       "cc": 20
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-1-pulse-width-index",
      "label": "Osc 1 pulse width index",
      "msg": {
       "type": "cc",
       "cc": 21
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-1-virtual-sync-depth",
      "label": "Osc 1 virtual sync depth",
      "msg": {
       "type": "cc",
       "cc": 22
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-1-density",
      "label": "Osc 1 density",
      "msg": {
       "type": "cc",
       "cc": 24
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-1-density-detune",
      "label": "Osc 1 density detune",
      "msg": {
       "type": "cc",
       "cc": 25
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-1-semitones",
      "label": "Osc 1 semitones",
      "msg": {
       "type": "cc",
       "cc": 26
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-1-cents",
      "label": "Osc 1 cents",
      "msg": {
       "type": "cc",
       "cc": 27
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-1-pitchbend",
      "label": "Osc 1 pitchbend",
      "msg": {
       "type": "cc",
       "cc": 28
      },
      "min": 52,
      "max": 76,
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-2-wave",
      "label": "Osc 2 wave",
      "msg": {
       "type": "cc",
       "cc": 29
      },
      "max": 29,
      "options": [
       {
        "label": "Sine",
        "value": 0
       },
       {
        "label": "Triangle",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Saw 9-1 PW",
        "value": 3
       },
       {
        "label": "Saw 8-2 PW",
        "value": 4
       },
       {
        "label": "Saw 7-3 PW",
        "value": 5
       },
       {
        "label": "Saw 6-4 PW",
        "value": 6
       },
       {
        "label": "Saw 5-5 PW",
        "value": 7
       },
       {
        "label": "Saw 4-6 PW",
        "value": 8
       },
       {
        "label": "Saw 3-7 PW",
        "value": 9
       },
       {
        "label": "Saw 2-8 PW",
        "value": 10
       },
       {
        "label": "Saw 1-9 PW",
        "value": 11
       },
       {
        "label": "Pulse width",
        "value": 12
       },
       {
        "label": "Square",
        "value": 13
       },
       {
        "label": "Sine table",
        "value": 14
       },
       {
        "label": "Analogue pulse",
        "value": 15
       },
       {
        "label": "Analogue sync",
        "value": 16
       },
       {
        "label": "Triangle-saw blend",
        "value": 17
       },
       {
        "label": "Digital nasty 1",
        "value": 18
       },
       {
        "label": "Digital nasty 2",
        "value": 19
       },
       {
        "label": "Digital saw-square",
        "value": 20
       },
       {
        "label": "Digital vocal 1",
        "value": 21
       },
       {
        "label": "Digital vocal 2",
        "value": 22
       },
       {
        "label": "Digital vocal 3",
        "value": 23
       },
       {
        "label": "Digital vocal 4",
        "value": 24
       },
       {
        "label": "Digital vocal 5",
        "value": 25
       },
       {
        "label": "Digital vocal 6",
        "value": 26
       },
       {
        "label": "Random collection 1",
        "value": 27
       },
       {
        "label": "Random collection 2",
        "value": 28
       },
       {
        "label": "Random collection 3",
        "value": 29
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-2-wave-interpolate",
      "label": "Osc 2 wave interpolate",
      "msg": {
       "type": "cc",
       "cc": 30
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-2-pulse-width-index",
      "label": "Osc 2 pulse width index",
      "msg": {
       "type": "cc",
       "cc": 31
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-2-virtual-sync-depth",
      "label": "Osc 2 virtual sync depth",
      "msg": {
       "type": "cc",
       "cc": 33
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-2-density",
      "label": "Osc 2 density",
      "msg": {
       "type": "cc",
       "cc": 35
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-2-density-detune",
      "label": "Osc 2 density detune",
      "msg": {
       "type": "cc",
       "cc": 36
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-2-semitones",
      "label": "Osc 2 semitones",
      "msg": {
       "type": "cc",
       "cc": 37
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-2-cents",
      "label": "Osc 2 cents",
      "msg": {
       "type": "cc",
       "cc": 39
      },
      "channelOffset": 1
     },
     {
      "id": "s2-oscillator-osc-2-pitchbend",
      "label": "Osc 2 pitchbend",
      "msg": {
       "type": "cc",
       "cc": 40
      },
      "min": 52,
      "max": 76,
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Mixer",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "s2-mixer-osc-1-level",
      "label": "Osc 1 level",
      "msg": {
       "type": "cc",
       "cc": 51
      },
      "channelOffset": 1
     },
     {
      "id": "s2-mixer-osc-2-level",
      "label": "Osc 2 level",
      "msg": {
       "type": "cc",
       "cc": 52
      },
      "channelOffset": 1
     },
     {
      "id": "s2-mixer-ring-mod-level",
      "label": "Ring mod level",
      "msg": {
       "type": "cc",
       "cc": 54
      },
      "channelOffset": 1
     },
     {
      "id": "s2-mixer-noise-level",
      "label": "Noise level",
      "msg": {
       "type": "cc",
       "cc": 56
      },
      "channelOffset": 1
     },
     {
      "id": "s2-mixer-pre-fx-level",
      "label": "Pre FX level",
      "msg": {
       "type": "cc",
       "cc": 58
      },
      "min": 52,
      "max": 82,
      "channelOffset": 1
     },
     {
      "id": "s2-mixer-post-fx-level",
      "label": "Post FX level",
      "msg": {
       "type": "cc",
       "cc": 59
      },
      "min": 52,
      "max": 82,
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Filter",
    "color": "#b98cff",
    "params": [
     {
      "id": "s2-filter-routing",
      "label": "Routing",
      "msg": {
       "type": "cc",
       "cc": 60
      },
      "max": 2,
      "options": [
       {
        "label": "Normal",
        "value": 0
       },
       {
        "label": "Osc 1 bypasses the filter",
        "value": 1
       },
       {
        "label": "Osc 1 + Osc 2 bypass the filter",
        "value": 2
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-filter-drive",
      "label": "Drive",
      "msg": {
       "type": "cc",
       "cc": 63
      },
      "channelOffset": 1
     },
     {
      "id": "s2-filter-drive-type",
      "label": "Drive type",
      "msg": {
       "type": "cc",
       "cc": 65
      },
      "max": 6,
      "options": [
       {
        "label": "Diode",
        "value": 0
       },
       {
        "label": "Valve",
        "value": 1
       },
       {
        "label": "Clipper",
        "value": 2
       },
       {
        "label": "Cross-over",
        "value": 3
       },
       {
        "label": "Rectifier",
        "value": 4
       },
       {
        "label": "Bit reducer",
        "value": 5
       },
       {
        "label": "Rate reducer",
        "value": 6
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-filter-type",
      "label": "Type",
      "msg": {
       "type": "cc",
       "cc": 68
      },
      "max": 5,
      "options": [
       {
        "label": "Low pass 12dB",
        "value": 0
       },
       {
        "label": "Low pass 24dB",
        "value": 1
       },
       {
        "label": "Band pass 6db-6dB",
        "value": 2
       },
       {
        "label": "Band pass 12db-12 dB",
        "value": 3
       },
       {
        "label": "High pass 12dB",
        "value": 4
       },
       {
        "label": "High pass 24dB",
        "value": 5
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-filter-frequency",
      "label": "Frequency",
      "msg": {
       "type": "cc",
       "cc": 74
      },
      "channelOffset": 1
     },
     {
      "id": "s2-filter-tracking",
      "label": "Tracking",
      "msg": {
       "type": "cc",
       "cc": 69
      },
      "channelOffset": 1
     },
     {
      "id": "s2-filter-resonance",
      "label": "Resonance",
      "msg": {
       "type": "cc",
       "cc": 71
      },
      "channelOffset": 1
     },
     {
      "id": "s2-filter-q-normalise",
      "label": "Q normalise",
      "msg": {
       "type": "cc",
       "cc": 78
      },
      "channelOffset": 1
     },
     {
      "id": "s2-filter-env-2-to-frequency",
      "label": "Env 2 to frequency",
      "msg": {
       "type": "cc",
       "cc": 79
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Envelope",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "s2-envelope-env-1-velocity",
      "label": "Env 1 velocity",
      "msg": {
       "type": "cc",
       "cc": 108
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-1-attack",
      "label": "Env 1 attack",
      "msg": {
       "type": "cc",
       "cc": 73
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-1-decay",
      "label": "Env 1 decay",
      "msg": {
       "type": "cc",
       "cc": 75
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-1-sustain",
      "label": "Env 1 sustain",
      "msg": {
       "type": "cc",
       "cc": 70
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-1-release",
      "label": "Env 1 release",
      "msg": {
       "type": "cc",
       "cc": 72
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-2-velocity",
      "label": "Env 2 velocity",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 0,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-2-attack",
      "label": "Env 2 attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 1,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-2-decay",
      "label": "Env 2 decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 2,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-2-sustain",
      "label": "Env 2 sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 3,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-2-release",
      "label": "Env 2 release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 4,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-3-delay",
      "label": "Env 3 delay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 14,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-3-attack",
      "label": "Env 3 attack",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 15,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-3-decay",
      "label": "Env 3 decay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 16,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-3-sustain",
      "label": "Env 3 sustain",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 17,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-envelope-env-3-release",
      "label": "Env 3 release",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 18,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "LFO",
    "color": "#e7c84a",
    "params": [
     {
      "id": "s2-lfo-lfo-1-waveform",
      "label": "Lfo 1 waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 70,
       "hiRes": false
      },
      "max": 37,
      "options": [
       {
        "label": "Sine",
        "value": 0
       },
       {
        "label": "Triangle",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Random S/H",
        "value": 4
       },
       {
        "label": "Time S/H",
        "value": 5
       },
       {
        "label": "Piano envelope",
        "value": 6
       },
       {
        "label": "Sequence 1",
        "value": 7
       },
       {
        "label": "Sequence 2",
        "value": 8
       },
       {
        "label": "Sequence 3",
        "value": 9
       },
       {
        "label": "Sequence 4",
        "value": 10
       },
       {
        "label": "Sequence 5",
        "value": 11
       },
       {
        "label": "Sequence 6",
        "value": 12
       },
       {
        "label": "Sequence 7",
        "value": 13
       },
       {
        "label": "Alternative 1",
        "value": 14
       },
       {
        "label": "Alternative 2",
        "value": 15
       },
       {
        "label": "Alternative 3",
        "value": 16
       },
       {
        "label": "Alternative 4",
        "value": 17
       },
       {
        "label": "Alternative 5",
        "value": 18
       },
       {
        "label": "Alternative 6",
        "value": 19
       },
       {
        "label": "Alternative 7",
        "value": 20
       },
       {
        "label": "Alternative 8",
        "value": 21
       },
       {
        "label": "Chromatic",
        "value": 22
       },
       {
        "label": "Chromatic 16",
        "value": 23
       },
       {
        "label": "Major",
        "value": 24
       },
       {
        "label": "Major 7",
        "value": 25
       },
       {
        "label": "Minor 7",
        "value": 26
       },
       {
        "label": "Min arp 1",
        "value": 27
       },
       {
        "label": "Min arp 2",
        "value": 28
       },
       {
        "label": "Diminished",
        "value": 29
       },
       {
        "label": "Dec minor",
        "value": 30
       },
       {
        "label": "Minor 3rd",
        "value": 31
       },
       {
        "label": "Pedal",
        "value": 32
       },
       {
        "label": "4ths",
        "value": 33
       },
       {
        "label": "4ths x12",
        "value": 34
       },
       {
        "label": "1625 maj",
        "value": 35
       },
       {
        "label": "1625 min",
        "value": 36
       },
       {
        "label": "2511",
        "value": 37
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-phase-offset",
      "label": "Lfo 1 phase offset",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 71,
       "hiRes": false
      },
      "max": 119,
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-slew-rate",
      "label": "Lfo 1 slew rate",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 72,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-delay",
      "label": "Lfo 1 delay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 74,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-delay-sync",
      "label": "Lfo 1 delay sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 75,
       "hiRes": false
      },
      "max": 35,
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-rate",
      "label": "Lfo 1 rate",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 76,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-rate-sync",
      "label": "Lfo 1 rate sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 77,
       "hiRes": false
      },
      "max": 35,
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-one-shot",
      "label": "Lfo 1 one shot",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 12,
      "max": 13,
      "options": [
       {
        "label": "Off",
        "value": 12
       },
       {
        "label": "On",
        "value": 13
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-key-sync",
      "label": "Lfo 1 key sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 14,
      "max": 15,
      "options": [
       {
        "label": "Off",
        "value": 14
       },
       {
        "label": "On",
        "value": 15
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-common-sync",
      "label": "Lfo 1 common sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 16,
      "max": 17,
      "options": [
       {
        "label": "Off",
        "value": 16
       },
       {
        "label": "On",
        "value": 17
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-delay-trigger",
      "label": "Lfo 1 delay trigger",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 18,
      "max": 19,
      "options": [
       {
        "label": "Off",
        "value": 18
       },
       {
        "label": "On",
        "value": 19
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-1-fade-mode",
      "label": "Lfo 1 fade mode",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 123,
       "hiRes": false
      },
      "max": 3,
      "options": [
       {
        "label": "Fade in",
        "value": 0
       },
       {
        "label": "Fade out",
        "value": 1
       },
       {
        "label": "Gate in",
        "value": 2
       },
       {
        "label": "Gate out",
        "value": 3
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-waveform",
      "label": "Lfo 2 waveform",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 79,
       "hiRes": false
      },
      "max": 37,
      "options": [
       {
        "label": "Sine",
        "value": 0
       },
       {
        "label": "Triangle",
        "value": 1
       },
       {
        "label": "Sawtooth",
        "value": 2
       },
       {
        "label": "Square",
        "value": 3
       },
       {
        "label": "Random S/H",
        "value": 4
       },
       {
        "label": "Time S/H",
        "value": 5
       },
       {
        "label": "Piano envelope",
        "value": 6
       },
       {
        "label": "Sequence 1",
        "value": 7
       },
       {
        "label": "Sequence 2",
        "value": 8
       },
       {
        "label": "Sequence 3",
        "value": 9
       },
       {
        "label": "Sequence 4",
        "value": 10
       },
       {
        "label": "Sequence 5",
        "value": 11
       },
       {
        "label": "Sequence 6",
        "value": 12
       },
       {
        "label": "Sequence 7",
        "value": 13
       },
       {
        "label": "Alternative 1",
        "value": 14
       },
       {
        "label": "Alternative 2",
        "value": 15
       },
       {
        "label": "Alternative 3",
        "value": 16
       },
       {
        "label": "Alternative 4",
        "value": 17
       },
       {
        "label": "Alternative 5",
        "value": 18
       },
       {
        "label": "Alternative 6",
        "value": 19
       },
       {
        "label": "Alternative 7",
        "value": 20
       },
       {
        "label": "Alternative 8",
        "value": 21
       },
       {
        "label": "Chromatic",
        "value": 22
       },
       {
        "label": "Chromatic 16",
        "value": 23
       },
       {
        "label": "Major",
        "value": 24
       },
       {
        "label": "Major 7",
        "value": 25
       },
       {
        "label": "Minor 7",
        "value": 26
       },
       {
        "label": "Min arp 1",
        "value": 27
       },
       {
        "label": "Min arp 2",
        "value": 28
       },
       {
        "label": "Diminished",
        "value": 29
       },
       {
        "label": "Dec minor",
        "value": 30
       },
       {
        "label": "Minor 3rd",
        "value": 31
       },
       {
        "label": "Pedal",
        "value": 32
       },
       {
        "label": "4ths",
        "value": 33
       },
       {
        "label": "4ths x12",
        "value": 34
       },
       {
        "label": "1625 maj",
        "value": 35
       },
       {
        "label": "1625 min",
        "value": 36
       },
       {
        "label": "2511",
        "value": 37
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-phase-offset",
      "label": "Lfo 2 phase offset",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 80,
       "hiRes": false
      },
      "max": 119,
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-slew-rate",
      "label": "Lfo 2 slew rate",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 81,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-delay",
      "label": "Lfo 2 delay",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 83,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-delay-sync",
      "label": "Lfo 2 delay sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 84,
       "hiRes": false
      },
      "max": 35,
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-rate",
      "label": "Lfo 2 rate",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 85,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-rate-sync",
      "label": "Lfo 2 rate sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 86,
       "hiRes": false
      },
      "max": 35,
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-one-shot",
      "label": "Lfo 2 one shot",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 22,
      "max": 23,
      "options": [
       {
        "label": "Off",
        "value": 22
       },
       {
        "label": "On",
        "value": 23
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-key-sync",
      "label": "Lfo 2 key sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 24,
      "max": 25,
      "options": [
       {
        "label": "Off",
        "value": 24
       },
       {
        "label": "On",
        "value": 25
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-common-sync",
      "label": "Lfo 2 common sync",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 26,
      "max": 27,
      "options": [
       {
        "label": "Off",
        "value": 26
       },
       {
        "label": "On",
        "value": 27
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-delay-trigger",
      "label": "Lfo 2 delay trigger",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 122,
       "hiRes": false
      },
      "min": 28,
      "max": 29,
      "options": [
       {
        "label": "Off",
        "value": 28
       },
       {
        "label": "On",
        "value": 29
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-lfo-lfo-2-fade-mode",
      "label": "Lfo 2 fade mode",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 123,
       "hiRes": false
      },
      "min": 4,
      "max": 7,
      "options": [
       {
        "label": "Fade in",
        "value": 4
       },
       {
        "label": "Fade out",
        "value": 5
       },
       {
        "label": "Gate in",
        "value": 6
       },
       {
        "label": "Gate out",
        "value": 7
       }
      ],
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Effects and EQ",
    "color": "#4fd1c5",
    "params": [
     {
      "id": "s2-effects-and-eq-distortion-level",
      "label": "Distortion level",
      "msg": {
       "type": "cc",
       "cc": 91
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-chorus-level",
      "label": "Chorus level",
      "msg": {
       "type": "cc",
       "cc": 93
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-eq-bass-frequency",
      "label": "EQ bass frequency",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 104,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-eq-bass-level",
      "label": "EQ bass level",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 105,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-eq-mid-frequency",
      "label": "EQ mid frequency",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 106,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-eq-mid-level",
      "label": "EQ mid level",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 107,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-eq-treble-frequency",
      "label": "EQ treble frequency",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 108,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-eq-treble-level",
      "label": "EQ treble level",
      "msg": {
       "type": "nrpn",
       "msb": 0,
       "lsb": 109,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-distortion-type",
      "label": "Distortion type",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 0,
       "hiRes": false
      },
      "max": 6,
      "options": [
       {
        "label": "Diode",
        "value": 0
       },
       {
        "label": "Valve",
        "value": 1
       },
       {
        "label": "Clipper",
        "value": 2
       },
       {
        "label": "Cross-over",
        "value": 3
       },
       {
        "label": "Rectifier",
        "value": 4
       },
       {
        "label": "Bit reducer",
        "value": 5
       },
       {
        "label": "Rate reducer",
        "value": 6
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-distortion-compensation",
      "label": "Distortion compensation",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 1,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-chorus-type",
      "label": "Chorus type",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 24,
       "hiRes": false
      },
      "max": 1,
      "options": [
       {
        "label": "Phaser",
        "value": 0
       },
       {
        "label": "Chorus",
        "value": 1
       }
      ],
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-chorus-rate",
      "label": "Chorus rate",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 25,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-chorus-rate-sync",
      "label": "Chorus rate sync",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 26,
       "hiRes": false
      },
      "max": 35,
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-chorus-feedback",
      "label": "Chorus feedback",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 27,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-chorus-mod-depth",
      "label": "Chorus mod depth",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 28,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-effects-and-eq-chorus-delay",
      "label": "Chorus delay",
      "msg": {
       "type": "nrpn",
       "msb": 1,
       "lsb": 29,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   },
   {
    "title": "Macro Knob",
    "color": "#f582ae",
    "params": [
     {
      "id": "s2-macro-knob-macro-knob-1-position",
      "label": "Macro knob 1 position",
      "msg": {
       "type": "cc",
       "cc": 80
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-1-start-position-a",
      "label": "Macro knob 1 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 1,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-1-end-position-a",
      "label": "Macro knob 1 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 2,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-1-start-position-b",
      "label": "Macro knob 1 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 5,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-1-end-position-b",
      "label": "Macro knob 1 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 6,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-1-start-position-c",
      "label": "Macro knob 1 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 9,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-1-end-position-c",
      "label": "Macro knob 1 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 10,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-1-start-position-d",
      "label": "Macro knob 1 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 13,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-1-end-position-d",
      "label": "Macro knob 1 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 14,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-2-position",
      "label": "Macro knob 2 position",
      "msg": {
       "type": "cc",
       "cc": 81
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-2-start-position-a",
      "label": "Macro knob 2 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 17,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-2-end-position-a",
      "label": "Macro knob 2 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 18,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-2-start-position-b",
      "label": "Macro knob 2 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 21,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-2-end-position-b",
      "label": "Macro knob 2 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 22,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-2-start-position-c",
      "label": "Macro knob 2 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 25,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-2-end-position-c",
      "label": "Macro knob 2 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 26,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-2-start-position-d",
      "label": "Macro knob 2 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 29,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-2-end-position-d",
      "label": "Macro knob 2 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 30,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-3-position",
      "label": "Macro knob 3 position",
      "msg": {
       "type": "cc",
       "cc": 82
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-3-start-position-a",
      "label": "Macro knob 3 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 33,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-3-end-position-a",
      "label": "Macro knob 3 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 34,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-3-start-position-b",
      "label": "Macro knob 3 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 37,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-3-end-position-b",
      "label": "Macro knob 3 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 38,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-3-start-position-c",
      "label": "Macro knob 3 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 41,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-3-end-position-c",
      "label": "Macro knob 3 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 42,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-3-start-position-d",
      "label": "Macro knob 3 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 45,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-3-end-position-d",
      "label": "Macro knob 3 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 46,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-4-position",
      "label": "Macro knob 4 position",
      "msg": {
       "type": "cc",
       "cc": 83
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-4-start-position-a",
      "label": "Macro knob 4 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 49,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-4-end-position-a",
      "label": "Macro knob 4 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 50,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-4-start-position-b",
      "label": "Macro knob 4 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 53,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-4-end-position-b",
      "label": "Macro knob 4 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 54,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-4-start-position-c",
      "label": "Macro knob 4 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 57,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-4-end-position-c",
      "label": "Macro knob 4 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 58,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-4-start-position-d",
      "label": "Macro knob 4 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 61,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-4-end-position-d",
      "label": "Macro knob 4 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 62,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-5-position",
      "label": "Macro knob 5 position",
      "msg": {
       "type": "cc",
       "cc": 84
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-5-start-position-a",
      "label": "Macro knob 5 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 65,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-5-end-position-a",
      "label": "Macro knob 5 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 66,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-5-start-position-b",
      "label": "Macro knob 5 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 69,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-5-end-position-b",
      "label": "Macro knob 5 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 70,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-5-start-position-c",
      "label": "Macro knob 5 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 73,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-5-end-position-c",
      "label": "Macro knob 5 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 74,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-5-start-position-d",
      "label": "Macro knob 5 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 77,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-5-end-position-d",
      "label": "Macro knob 5 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 78,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-6-position",
      "label": "Macro knob 6 position",
      "msg": {
       "type": "cc",
       "cc": 85
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-6-start-position-a",
      "label": "Macro knob 6 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 81,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-6-end-position-a",
      "label": "Macro knob 6 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 82,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-6-start-position-b",
      "label": "Macro knob 6 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 85,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-6-end-position-b",
      "label": "Macro knob 6 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 86,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-6-start-position-c",
      "label": "Macro knob 6 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 89,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-6-end-position-c",
      "label": "Macro knob 6 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 90,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-6-start-position-d",
      "label": "Macro knob 6 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 93,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-6-end-position-d",
      "label": "Macro knob 6 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 94,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-7-position",
      "label": "Macro knob 7 position",
      "msg": {
       "type": "cc",
       "cc": 86
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-7-start-position-a",
      "label": "Macro knob 7 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 97,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-7-end-position-a",
      "label": "Macro knob 7 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 98,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-7-start-position-b",
      "label": "Macro knob 7 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 101,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-7-end-position-b",
      "label": "Macro knob 7 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 102,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-7-start-position-c",
      "label": "Macro knob 7 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 105,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-7-end-position-c",
      "label": "Macro knob 7 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 106,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-7-start-position-d",
      "label": "Macro knob 7 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 109,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-7-end-position-d",
      "label": "Macro knob 7 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 110,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-8-position",
      "label": "Macro knob 8 position",
      "msg": {
       "type": "cc",
       "cc": 87
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-8-start-position-a",
      "label": "Macro knob 8 start position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 113,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-8-end-position-a",
      "label": "Macro knob 8 end position A",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 114,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-8-start-position-b",
      "label": "Macro knob 8 start position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 117,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-8-end-position-b",
      "label": "Macro knob 8 end position B",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 118,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-8-start-position-c",
      "label": "Macro knob 8 start position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 121,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-8-end-position-c",
      "label": "Macro knob 8 end position C",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 122,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-8-start-position-d",
      "label": "Macro knob 8 start position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 125,
       "hiRes": false
      },
      "channelOffset": 1
     },
     {
      "id": "s2-macro-knob-macro-knob-8-end-position-d",
      "label": "Macro knob 8 end position D",
      "msg": {
       "type": "nrpn",
       "msb": 3,
       "lsb": 126,
       "hiRes": false
      },
      "channelOffset": 1
     }
    ]
   }
  ],
  "note": "Synth 2 listens on MIDI channel 2 (the unit channel + 1). Patches 1-64 by program change on that channel."
 },
 {
  "id": "korg-volca-keys",
  "manufacturer": "KORG",
  "model": "volca keys",
  "match": [
   "volca ?keys"
  ],
  "channel": 0,
  "status": "draft",
  "source": "MIDI Guide dataset, KORG/volca keys.csv (pencilresearch/midi, CC BY-SA 4.0)",
  "programs": {
   "count": 0,
   "first": 1
  },
  "sections": [
   {
    "title": "VCO",
    "color": "#f2a33a",
    "params": [
     {
      "id": "vco-portamento",
      "label": "Portamento",
      "msg": {
       "type": "cc",
       "cc": 5
      }
     },
     {
      "id": "vco-detune",
      "label": "Detune",
      "msg": {
       "type": "cc",
       "cc": 42
      }
     },
     {
      "id": "vco-vco-eg-depth",
      "label": "VCO EG depth",
      "msg": {
       "type": "cc",
       "cc": 43
      }
     }
    ]
   },
   {
    "title": "General",
    "color": "#5fd38d",
    "params": [
     {
      "id": "general-expression",
      "label": "Expression",
      "msg": {
       "type": "cc",
       "cc": 11
      }
     },
     {
      "id": "general-voice",
      "label": "Voice",
      "msg": {
       "type": "cc",
       "cc": 40
      },
      "options": [
       {
        "label": "Poly",
        "value": 0,
        "max": 12
       },
       {
        "label": "Unison",
        "value": 13,
        "max": 37
       },
       {
        "label": "Octave",
        "value": 38,
        "max": 62
       },
       {
        "label": "Fifth",
        "value": 63,
        "max": 87
       },
       {
        "label": "Unison ring",
        "value": 88,
        "max": 112
       },
       {
        "label": "Poly ring",
        "value": 113,
        "max": 127
       }
      ]
     },
     {
      "id": "general-octave",
      "label": "Octave",
      "msg": {
       "type": "cc",
       "cc": 41
      },
      "options": [
       {
        "label": "32'",
        "value": 0,
        "max": 21
       },
       {
        "label": "16'",
        "value": 22,
        "max": 43
       },
       {
        "label": "8'",
        "value": 44,
        "max": 65
       },
       {
        "label": "4'",
        "value": 66,
        "max": 87
       },
       {
        "label": "2'",
        "value": 88,
        "max": 109
       },
       {
        "label": "1'",
        "value": 110,
        "max": 127
       }
      ]
     }
    ]
   },
   {
    "title": "EG",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "eg-attack",
      "label": "Attack",
      "msg": {
       "type": "cc",
       "cc": 49
      }
     },
     {
      "id": "eg-decay-release",
      "label": "Decay/release",
      "msg": {
       "type": "cc",
       "cc": 50
      }
     },
     {
      "id": "eg-sustain",
      "label": "Sustain",
      "msg": {
       "type": "cc",
       "cc": 51
      }
     }
    ]
   },
   {
    "title": "VCF",
    "color": "#b98cff",
    "params": [
     {
      "id": "vcf-cutoff",
      "label": "Cutoff",
      "msg": {
       "type": "cc",
       "cc": 44
      }
     },
     {
      "id": "vcf-vcf-eg-intensity",
      "label": "VCF EG intensity",
      "msg": {
       "type": "cc",
       "cc": 45
      }
     }
    ]
   },
   {
    "title": "LFO",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "lfo-rate",
      "label": "Rate",
      "msg": {
       "type": "cc",
       "cc": 46
      }
     },
     {
      "id": "lfo-pitch-intensity",
      "label": "Pitch intensity",
      "msg": {
       "type": "cc",
       "cc": 47
      }
     },
     {
      "id": "lfo-cutoff-intensity",
      "label": "Cutoff intensity",
      "msg": {
       "type": "cc",
       "cc": 48
      }
     }
    ]
   },
   {
    "title": "Delay",
    "color": "#e7c84a",
    "params": [
     {
      "id": "delay-delay-time",
      "label": "Delay time",
      "msg": {
       "type": "cc",
       "cc": 52
      }
     },
     {
      "id": "delay-delay-feedback",
      "label": "Delay feedback",
      "msg": {
       "type": "cc",
       "cc": 53
      }
     }
    ]
   }
  ],
  "note": "No program change: the volca keys keeps no presets over MIDI. Save your sounds here as presets."
 },
 {
  "id": "korg-volca-fm",
  "manufacturer": "KORG",
  "model": "volca fm",
  "match": [
   "volca ?fm"
  ],
  "channel": 0,
  "status": "draft",
  "source": "MIDI Guide dataset, KORG/volca fm.csv (pencilresearch/midi, CC BY-SA 4.0)",
  "programs": {
   "count": 32,
   "first": 1
  },
  "sections": [
   {
    "title": "General",
    "color": "#f2a33a",
    "params": [
     {
      "id": "general-transpose",
      "label": "Transpose",
      "msg": {
       "type": "cc",
       "cc": 40
      }
     },
     {
      "id": "general-velocity",
      "label": "Velocity",
      "msg": {
       "type": "cc",
       "cc": 41
      }
     },
     {
      "id": "general-modulator-attack",
      "label": "Modulator attack",
      "msg": {
       "type": "cc",
       "cc": 42
      }
     },
     {
      "id": "general-modulator-decay",
      "label": "Modulator decay",
      "msg": {
       "type": "cc",
       "cc": 43
      }
     },
     {
      "id": "general-carrier-attack",
      "label": "Carrier attack",
      "msg": {
       "type": "cc",
       "cc": 44
      }
     },
     {
      "id": "general-carrier-decay",
      "label": "Carrier decay",
      "msg": {
       "type": "cc",
       "cc": 45
      }
     },
     {
      "id": "general-lfo-rate",
      "label": "LFO rate",
      "msg": {
       "type": "cc",
       "cc": 46
      }
     },
     {
      "id": "general-lfo-pitch-depth",
      "label": "LFO pitch depth",
      "msg": {
       "type": "cc",
       "cc": 47
      }
     },
     {
      "id": "general-algorithm",
      "label": "Algorithm",
      "msg": {
       "type": "cc",
       "cc": 48
      }
     },
     {
      "id": "general-arpeggiator-type",
      "label": "Arpeggiator type",
      "msg": {
       "type": "cc",
       "cc": 49
      }
     },
     {
      "id": "general-arpeggiator-div",
      "label": "Arpeggiator div",
      "msg": {
       "type": "cc",
       "cc": 50
      }
     }
    ]
   }
  ],
  "note": "Programs 1-32 by program change. Turn on MIDI RX ShortMessage in the global settings, or the CCs are ignored."
 },
 {
  "id": "line6-hx-stomp",
  "manufacturer": "Line 6",
  "model": "HX Stomp",
  "match": [
   "hx ?stomp"
  ],
  "channel": 0,
  "status": "draft",
  "source": "MIDI Guide dataset, Line 6/HX Stomp.csv (pencilresearch/midi, CC BY-SA 4.0)",
  "programs": {
   "count": 126,
   "first": 0
  },
  "sections": [
   {
    "title": "Banks and presets",
    "color": "#f2a33a",
    "params": [
     {
      "id": "banks-and-presets-snapshot-select",
      "label": "Snapshot Select",
      "msg": {
       "type": "cc",
       "cc": 69
      },
      "options": [
       {
        "label": "Snapshot 1",
        "value": 0
       },
       {
        "label": "Snapshot 2",
        "value": 1
       },
       {
        "label": "Snapshot 3",
        "value": 2
       },
       {
        "label": "Snapshot 4",
        "value": 3
       },
       {
        "label": "Next Snapshot",
        "value": 8
       },
       {
        "label": "Previous Snapshot",
        "value": 9
       }
      ]
     },
     {
      "id": "banks-and-presets-preset-previous-next",
      "label": "Preset Previous/Next",
      "msg": {
       "type": "cc",
       "cc": 72
      },
      "options": [
       {
        "label": "Previous",
        "value": 0,
        "max": 63
       },
       {
        "label": "Next",
        "value": 64,
        "max": 127
       }
      ]
     }
    ]
   },
   {
    "title": "Global controls",
    "color": "#5fd38d",
    "params": [
     {
      "id": "global-controls-mode-switch",
      "label": "Mode Switch",
      "msg": {
       "type": "cc",
       "cc": 71
      },
      "trigger": true
     },
     {
      "id": "global-controls-play-edit-view-toggle",
      "label": "Play/Edit View Toggle",
      "msg": {
       "type": "cc",
       "cc": 73
      },
      "trigger": true
     },
     {
      "id": "global-controls-page-left-right",
      "label": "Page Left/Right",
      "msg": {
       "type": "cc",
       "cc": 81
      },
      "options": [
       {
        "label": "Page Left",
        "value": 0,
        "max": 63
       },
       {
        "label": "Page Right",
        "value": 64,
        "max": 127
       }
      ]
     },
     {
      "id": "global-controls-all-bypass",
      "label": "All Bypass",
      "msg": {
       "type": "cc",
       "cc": 70
      },
      "options": [
       {
        "label": "Bypass",
        "value": 0,
        "max": 63
       },
       {
        "label": "On",
        "value": 64,
        "max": 127
       }
      ]
     },
     {
      "id": "global-controls-tap-tempo",
      "label": "Tap Tempo",
      "msg": {
       "type": "cc",
       "cc": 64
      },
      "trigger": true
     },
     {
      "id": "global-controls-tuner",
      "label": "Tuner",
      "msg": {
       "type": "cc",
       "cc": 68
      },
      "trigger": true
     }
    ]
   },
   {
    "title": "Expression pedal",
    "color": "#4fb3ff",
    "params": [
     {
      "id": "expression-pedal-expression-pedal-1",
      "label": "Expression Pedal 1",
      "msg": {
       "type": "cc",
       "cc": 1
      }
     },
     {
      "id": "expression-pedal-expression-pedal-2",
      "label": "Expression Pedal 2",
      "msg": {
       "type": "cc",
       "cc": 2
      }
     }
    ]
   },
   {
    "title": "Footswitch control",
    "color": "#b98cff",
    "params": [
     {
      "id": "footswitch-control-footswitch-1",
      "label": "Footswitch 1",
      "msg": {
       "type": "cc",
       "cc": 49
      },
      "trigger": true
     },
     {
      "id": "footswitch-control-footswitch-2",
      "label": "Footswitch 2",
      "msg": {
       "type": "cc",
       "cc": 50
      },
      "trigger": true
     },
     {
      "id": "footswitch-control-footswitch-3",
      "label": "Footswitch 3",
      "msg": {
       "type": "cc",
       "cc": 51
      },
      "trigger": true
     },
     {
      "id": "footswitch-control-footswitch-4",
      "label": "Footswitch 4",
      "msg": {
       "type": "cc",
       "cc": 52
      },
      "trigger": true
     },
     {
      "id": "footswitch-control-footswitch-5",
      "label": "Footswitch 5",
      "msg": {
       "type": "cc",
       "cc": 53
      },
      "trigger": true
     }
    ]
   },
   {
    "title": "Looper",
    "color": "#ef6f6c",
    "params": [
     {
      "id": "looper-record-overdub",
      "label": "Record/Overdub",
      "msg": {
       "type": "cc",
       "cc": 60
      },
      "options": [
       {
        "label": "Overdub",
        "value": 0,
        "max": 63
       },
       {
        "label": "Record",
        "value": 64,
        "max": 127
       }
      ]
     },
     {
      "id": "looper-play-stop",
      "label": "Play/Stop",
      "msg": {
       "type": "cc",
       "cc": 61
      },
      "options": [
       {
        "label": "Stop",
        "value": 0,
        "max": 63
       },
       {
        "label": "Play",
        "value": 64,
        "max": 127
       }
      ]
     },
     {
      "id": "looper-play-once",
      "label": "Play Once",
      "msg": {
       "type": "cc",
       "cc": 62
      },
      "trigger": true
     },
     {
      "id": "looper-undo-redo",
      "label": "Undo/Redo",
      "msg": {
       "type": "cc",
       "cc": 63
      },
      "trigger": true
     },
     {
      "id": "looper-forward-reverse",
      "label": "Forward/Reverse",
      "msg": {
       "type": "cc",
       "cc": 65
      },
      "options": [
       {
        "label": "Forward",
        "value": 0,
        "max": 63
       },
       {
        "label": "Reverse",
        "value": 64,
        "max": 127
       }
      ]
     },
     {
      "id": "looper-full-half-speed",
      "label": "Full/Half Speed",
      "msg": {
       "type": "cc",
       "cc": 66
      },
      "options": [
       {
        "label": "Full Speed",
        "value": 0,
        "max": 63
       },
       {
        "label": "Half Speed",
        "value": 64,
        "max": 127
       }
      ]
     }
    ]
   },
   {
    "title": "Parameter control",
    "color": "#e7c84a",
    "params": [
     {
      "id": "parameter-control-parameter-knob-1",
      "label": "Parameter Knob 1",
      "msg": {
       "type": "cc",
       "cc": 75
      }
     },
     {
      "id": "parameter-control-parameter-knob-2",
      "label": "Parameter Knob 2",
      "msg": {
       "type": "cc",
       "cc": 76
      }
     },
     {
      "id": "parameter-control-parameter-knob-3",
      "label": "Parameter Knob 3",
      "msg": {
       "type": "cc",
       "cc": 77
      }
     }
    ]
   }
  ],
  "note": "Presets 0-125 by program change. Snapshots with Snapshot Select; footswitches, tap and tuner are buttons."
 }
];

// Generated by tools/midiguide-library.py from the MIDI Guide dataset by Pencil Research
// (https://github.com/pencilresearch/midi), CC BY-SA 4.0. One entry per device in library/.
const LIBRARY = [{"id":"mg-roland-jupiter-6-tauntek-upgrade","manufacturer":"Roland","model":"Jupiter-6 Tauntek Upgrade","match":["(^|[^a-z0-9])jupiter\\-6[ _-]?tauntek[ _-]?upgrade($|[^a-z0-9])"],"n":63},{"id":"mg-boss-katana-artist-mkii-head","manufacturer":"BOSS","model":"KATANA-Artist MkII Head","match":["(^|[^a-z0-9])katana\\-artist[ _-]?mkii[ _-]?head($|[^a-z0-9])"],"n":11},{"id":"mg-dreadbox-murmux-v3-adept-edition","manufacturer":"Dreadbox","model":"Murmux V3 Adept Edition","match":["(^|[^a-z0-9])murmux[ _-]?v3[ _-]?adept[ _-]?edition($|[^a-z0-9])"],"n":52},{"id":"mg-chase-bliss-billy-strings-wombtone","manufacturer":"Chase Bliss","model":"Billy Strings Wombtone","match":["(^|[^a-z0-9])billy[ _-]?strings[ _-]?wombtone($|[^a-z0-9])"],"n":12},{"id":"mg-dave-smith-instruments-prophet-x-prophet-xl","manufacturer":"Dave Smith Instruments","model":"Prophet X (Prophet XL)","match":["(^|[^a-z0-9])prophet[ _-]?x[ _-]?\\(prophet[ _-]?xl\\)($|[^a-z0-9])"],"n":86},{"id":"mg-line-6-dl4-mkii-delay-modeler","manufacturer":"Line 6","model":"DL4 MkII Delay Modeler","match":["(^|[^a-z0-9])dl4[ _-]?mkii[ _-]?delay[ _-]?modeler($|[^a-z0-9])"],"n":22},{"id":"mg-roland-jupiter-x-jupiter-xm","manufacturer":"Roland","model":"Jupiter-X (Jupiter-Xm)","match":["(^|[^a-z0-9])jupiter\\-x[ _-]?\\(jupiter\\-xm\\)($|[^a-z0-9])"],"n":21},{"id":"mg-udo-audio-super-gemini-super-8","manufacturer":"UDO Audio","model":"Super Gemini (Super 8)","match":["(^|[^a-z0-9])super[ _-]?gemini[ _-]?\\(super[ _-]?8\\)($|[^a-z0-9])"],"n":95},{"id":"mg-chase-bliss-generation-loss-mkii","manufacturer":"Chase Bliss","model":"Generation Loss MKII","match":["(^|[^a-z0-9])generation[ _-]?loss[ _-]?mkii($|[^a-z0-9])"],"n":41},{"id":"mg-e-mu-mp-7-command-station","manufacturer":"E-MU","model":"MP-7 Command Station","match":["(^|[^a-z0-9])mp\\-7[ _-]?command[ _-]?station($|[^a-z0-9])"],"n":22},{"id":"mg-novation-circuit-mono-station","manufacturer":"Novation","model":"Circuit Mono Station","match":["(^|[^a-z0-9])circuit[ _-]?mono[ _-]?station($|[^a-z0-9])"],"n":75},{"id":"mg-roland-system-1-system-1m","manufacturer":"Roland","model":"System-1 (System-1M)","match":["(^|[^a-z0-9])system\\-1[ _-]?\\(system\\-1m\\)($|[^a-z0-9])"],"n":56},{"id":"mg-sonicware-liven-mega-synthesis","manufacturer":"Sonicware","model":"LIVEN MEGA SYNTHESIS","match":["(^|[^a-z0-9])liven[ _-]?mega[ _-]?synthesis($|[^a-z0-9])"],"n":26},{"id":"mg-zoom-multistomp-midistomp","manufacturer":"Zoom","model":"MultiStomp MIDISTOMP","match":["(^|[^a-z0-9])multistomp[ _-]?midistomp($|[^a-z0-9])"],"n":63},{"id":"mg-black-corporation-deckard-s-dream-mk2","manufacturer":"Black Corporation","model":"Deckard's Dream MK2","match":["(^|[^a-z0-9])deckard's[ _-]?dream[ _-]?mk2($|[^a-z0-9])"],"n":78},{"id":"mg-korg-electribe-2-emx-2","manufacturer":"KORG","model":"electribe 2 (EMX 2)","match":["(^|[^a-z0-9])electribe[ _-]?2[ _-]?\\(emx[ _-]?2\\)($|[^a-z0-9])"],"n":19},{"id":"mg-line-6-m5-stompbox-modeler","manufacturer":"Line 6","model":"M5 Stompbox Modeler","match":["(^|[^a-z0-9])m5[ _-]?stompbox[ _-]?modeler($|[^a-z0-9])"],"n":4},{"id":"mg-preenfm-preenfm2-preenfm3","manufacturer":"PreenFM","model":"PreenFM2 (PreenFM3)","match":["(^|[^a-z0-9])preenfm2[ _-]?\\(preenfm3\\)($|[^a-z0-9])"],"n":217},{"id":"mg-sonicware-deconstruct-minimal","manufacturer":"Sonicware","model":"deconstruct MINIMAL","match":["(^|[^a-z0-9])deconstruct[ _-]?minimal($|[^a-z0-9])"],"n":49},{"id":"mg-1010music-nanobox-razzmatazz","manufacturer":"1010music","model":"nanobox razzmatazz","match":["(^|[^a-z0-9])nanobox[ _-]?razzmatazz($|[^a-z0-9])"],"n":128},{"id":"mg-antonus-2600-original-size","manufacturer":"Antonus","model":"2600 Original Size","match":["(^|[^a-z0-9])2600[ _-]?original[ _-]?size($|[^a-z0-9])"],"n":17},{"id":"mg-boss-katana-artist-mkii","manufacturer":"BOSS","model":"KATANA-Artist MkII","match":["(^|[^a-z0-9])katana\\-artist[ _-]?mkii($|[^a-z0-9])"],"n":11},{"id":"mg-bastl-instruments-kastle-2-alchemist","manufacturer":"Bastl Instruments","model":"Kastle 2 Alchemist","match":["(^|[^a-z0-9])kastle[ _-]?2[ _-]?alchemist($|[^a-z0-9])"],"n":20},{"id":"mg-bastl-instruments-kastle-2-fx-wizard","manufacturer":"Bastl Instruments","model":"Kastle 2 FX Wizard","match":["(^|[^a-z0-9])kastle[ _-]?2[ _-]?fx[ _-]?wizard($|[^a-z0-9])"],"n":16},{"id":"mg-bastl-instruments-kastle-2-wave-bard","manufacturer":"Bastl Instruments","model":"Kastle 2 Wave Bard","match":["(^|[^a-z0-9])kastle[ _-]?2[ _-]?wave[ _-]?bard($|[^a-z0-9])"],"n":19},{"id":"mg-kemper-profiler-powerhead","manufacturer":"Kemper","model":"PROFILER PowerHead","match":["(^|[^a-z0-9])profiler[ _-]?powerhead($|[^a-z0-9])"],"n":91},{"id":"mg-kemper-profiler-powerrack","manufacturer":"Kemper","model":"PROFILER PowerRack","match":["(^|[^a-z0-9])profiler[ _-]?powerrack($|[^a-z0-9])"],"n":91},{"id":"mg-roland-sound-canvas-sd-50","manufacturer":"Roland","model":"Sound Canvas SD-50","match":["(^|[^a-z0-9])sound[ _-]?canvas[ _-]?sd\\-50($|[^a-z0-9])"],"n":28},{"id":"mg-1010music-nanobox-tangerine","manufacturer":"1010music","model":"nanobox tangerine","match":["(^|[^a-z0-9])nanobox[ _-]?tangerine($|[^a-z0-9])"],"n":72},{"id":"mg-novation-bass-station-rack","manufacturer":"Novation","model":"Bass Station Rack","match":["(^|[^a-z0-9])bass[ _-]?station[ _-]?rack($|[^a-z0-9])"],"n":16},{"id":"mg-tc-helicon-voicelive-touch-2","manufacturer":"TC Helicon","model":"VoiceLive Touch 2","match":["(^|[^a-z0-9])voicelive[ _-]?touch[ _-]?2($|[^a-z0-9])"],"n":71},{"id":"mg-boss-katana-head-mkii","manufacturer":"BOSS","model":"KATANA-Head MkII","match":["(^|[^a-z0-9])katana\\-head[ _-]?mkii($|[^a-z0-9])"],"n":11},{"id":"mg-elektron-analog-four-mkii","manufacturer":"Elektron","model":"Analog Four MKII","match":["(^|[^a-z0-9])analog[ _-]?four[ _-]?mkii($|[^a-z0-9])"],"n":230},{"id":"mg-elektron-analog-rytm-mkii","manufacturer":"Elektron","model":"Analog Rytm MKII","match":["(^|[^a-z0-9])analog[ _-]?rytm[ _-]?mkii($|[^a-z0-9])"],"n":327},{"id":"mg-eowave-quadrantid-swarm","manufacturer":"Eowave","model":"Quadrantid Swarm","match":["(^|[^a-z0-9])quadrantid[ _-]?swarm($|[^a-z0-9])"],"n":7},{"id":"mg-midi-association-generic-midi-1-0","manufacturer":"MIDI Association","model":"Generic MIDI 1.0","match":["(^|[^a-z0-9])generic[ _-]?midi[ _-]?1\\.0($|[^a-z0-9])"],"n":46},{"id":"mg-nord-lead-4-lead-4r","manufacturer":"Nord","model":"Lead 4 (Lead 4R)","match":["(^|[^a-z0-9])lead[ _-]?4[ _-]?\\(lead[ _-]?4r\\)($|[^a-z0-9])"],"n":90},{"id":"mg-roland-mc-707-groovebox","manufacturer":"Roland","model":"MC-707 GROOVEBOX","match":["(^|[^a-z0-9])mc\\-707[ _-]?groovebox($|[^a-z0-9])"],"n":25},{"id":"mg-sonicware-liven-8bit-warps","manufacturer":"Sonicware","model":"LIVEN 8bit warps","match":["(^|[^a-z0-9])liven[ _-]?8bit[ _-]?warps($|[^a-z0-9])"],"n":37},{"id":"mg-ucapps-de-midibox-sid-v2-0","manufacturer":"uCApps.de","model":"MIDIbox SID v2.0","match":["(^|[^a-z0-9])midibox[ _-]?sid[ _-]?v2\\.0($|[^a-z0-9])"],"n":210},{"id":"mg-black-corporation-deckard-s-dream","manufacturer":"Black Corporation","model":"Deckard's Dream","match":["(^|[^a-z0-9])deckard's[ _-]?dream($|[^a-z0-9])"],"n":78},{"id":"mg-chase-bliss-generation-loss","manufacturer":"Chase Bliss","model":"Generation Loss","match":["(^|[^a-z0-9])generation[ _-]?loss($|[^a-z0-9])"],"n":13},{"id":"mg-elektron-analog-heat-fx","manufacturer":"Elektron","model":"Analog Heat +FX","match":["(^|[^a-z0-9])analog[ _-]?heat[ _-]?\\+fx($|[^a-z0-9])"],"n":109},{"id":"mg-gotharman-spazedrum-black","manufacturer":"Gotharman","model":"Spazedrum Black","match":["(^|[^a-z0-9])spazedrum[ _-]?black($|[^a-z0-9])"],"n":67},{"id":"mg-ik-multimedia-uno-synth-pro-x","manufacturer":"IK Multimedia","model":"UNO Synth PRO X","match":["(^|[^a-z0-9])uno[ _-]?synth[ _-]?pro[ _-]?x($|[^a-z0-9])"],"n":104},{"id":"mg-korg-nts-3-kaoss-pad","manufacturer":"KORG","model":"NTS-3 kaoss pad","match":["(^|[^a-z0-9])nts\\-3[ _-]?kaoss[ _-]?pad($|[^a-z0-9])"],"n":35},{"id":"mg-kawai-k5000s-k5000r","manufacturer":"Kawai","model":"K5000S & K5000R","match":["(^|[^a-z0-9])k5000s[ _-]?\\&[ _-]?k5000r($|[^a-z0-9])"],"n":33},{"id":"mg-kemper-profiler-player","manufacturer":"Kemper","model":"PROFILER Player","match":["(^|[^a-z0-9])profiler[ _-]?player($|[^a-z0-9])"],"n":91},{"id":"mg-nux-tape-echo-ndd-7","manufacturer":"NUX","model":"Tape Echo NDD-7","match":["(^|[^a-z0-9])tape[ _-]?echo[ _-]?ndd\\-7($|[^a-z0-9])"],"n":16},{"id":"mg-novation-bass-station-ii","manufacturer":"Novation","model":"Bass Station II","match":["(^|[^a-z0-9])bass[ _-]?station[ _-]?ii($|[^a-z0-9])"],"n":91},{"id":"mg-novation-summit-and-peak","manufacturer":"Novation","model":"Summit and Peak","match":["(^|[^a-z0-9])summit[ _-]?and[ _-]?peak($|[^a-z0-9])"],"n":219},{"id":"mg-sonicware-liven-ambient","manufacturer":"Sonicware","model":"LIVEN Ambient Ø","match":["(^|[^a-z0-9])liven[ _-]?ambient[ _-]?ø($|[^a-z0-9])"],"n":45},{"id":"mg-sonicware-liven-bass-beat","manufacturer":"Sonicware","model":"LIVEN BASS&BEAT","match":["(^|[^a-z0-9])liven[ _-]?bass\\&beat($|[^a-z0-9])"],"n":47},{"id":"mg-behringer-jt-4000m-micro","manufacturer":"Behringer","model":"JT-4000M MICRO","match":["(^|[^a-z0-9])jt\\-4000m[ _-]?micro($|[^a-z0-9])"],"n":31},{"id":"mg-chase-bliss-lost-and-found","manufacturer":"Chase Bliss","model":"Lost and Found","match":["(^|[^a-z0-9])lost[ _-]?and[ _-]?found($|[^a-z0-9])"],"n":51},{"id":"mg-chase-bliss-reverse-mode-c","manufacturer":"Chase Bliss","model":"Reverse Mode C","match":["(^|[^a-z0-9])reverse[ _-]?mode[ _-]?c($|[^a-z0-9])"],"n":44},{"id":"mg-grp-synthesizer-vintage-genesi","manufacturer":"Grp Synthesizer","model":"Vintage Genesi","match":["(^|[^a-z0-9])vintage[ _-]?genesi($|[^a-z0-9])"],"n":7},{"id":"mg-haken-audio-slim-continuum","manufacturer":"Haken Audio","model":"Slim Continuum","match":["(^|[^a-z0-9])slim[ _-]?continuum($|[^a-z0-9])"],"n":30},{"id":"mg-hologram-chroma-console","manufacturer":"Hologram","model":"Chroma Console","match":["(^|[^a-z0-9])chroma[ _-]?console($|[^a-z0-9])"],"n":34},{"id":"mg-korg-electribe-er-1","manufacturer":"KORG","model":"Electribe ER-1","match":["(^|[^a-z0-9])electribe[ _-]?er\\-1($|[^a-z0-9])"],"n":17},{"id":"mg-korg-electribe-es-1","manufacturer":"KORG","model":"Electribe ES-1","match":["(^|[^a-z0-9])electribe[ _-]?es\\-1($|[^a-z0-9])"],"n":99},{"id":"mg-kemper-profiler-stage","manufacturer":"Kemper","model":"PROFILER Stage","match":["(^|[^a-z0-9])profiler[ _-]?stage($|[^a-z0-9])"],"n":91},{"id":"mg-l-l-electronics-rozzbox-one-v2","manufacturer":"L.L. Electronics","model":"RozzBox One V2","match":["(^|[^a-z0-9])rozzbox[ _-]?one[ _-]?v2($|[^a-z0-9])"],"n":79},{"id":"mg-modal-electronics-craftsynth-2-0","manufacturer":"Modal Electronics","model":"CRAFTsynth 2.0","match":["(^|[^a-z0-9])craftsynth[ _-]?2\\.0($|[^a-z0-9])"],"n":69},{"id":"mg-nord-lead-rack-2x","manufacturer":"Nord","model":"Lead (Rack) 2X","match":["(^|[^a-z0-9])lead[ _-]?\\(rack\\)[ _-]?2x($|[^a-z0-9])"],"n":42},{"id":"mg-novation-circuit-rhythm","manufacturer":"Novation","model":"Circuit Rhythm","match":["(^|[^a-z0-9])circuit[ _-]?rhythm($|[^a-z0-9])"],"n":58},{"id":"mg-teenage-engineering-ep-133-k-o-ii","manufacturer":"Teenage Engineering","model":"EP-133 K.O. II","match":["(^|[^a-z0-9])ep\\-133[ _-]?k\\.o\\.[ _-]?ii($|[^a-z0-9])"],"n":4},{"id":"mg-zoom-livetrak-l6max","manufacturer":"Zoom","model":"LiveTrak L6max","match":["(^|[^a-z0-9])livetrak[ _-]?l6max($|[^a-z0-9])"],"n":94},{"id":"mg-audiothingies-micromonsta-2","manufacturer":"Audiothingies","model":"Micromonsta 2","match":["(^|[^a-z0-9])micromonsta[ _-]?2($|[^a-z0-9])"],"n":62},{"id":"mg-chase-bliss-bliss-factory","manufacturer":"Chase Bliss","model":"Bliss Factory","match":["(^|[^a-z0-9])bliss[ _-]?factory($|[^a-z0-9])"],"n":12},{"id":"mg-chase-bliss-wombtone-mkii","manufacturer":"Chase Bliss","model":"Wombtone MKII","match":["(^|[^a-z0-9])wombtone[ _-]?mkii($|[^a-z0-9])"],"n":12},{"id":"mg-elektron-model-samples","manufacturer":"Elektron","model":"Model Samples","match":["(^|[^a-z0-9])model[ _-]?samples($|[^a-z0-9])"],"n":29},{"id":"mg-enjoy-electronics-the-godfather","manufacturer":"Enjoy Electronics","model":"The GodFather","match":["(^|[^a-z0-9])the[ _-]?godfather($|[^a-z0-9])"],"n":66},{"id":"mg-erica-synths-p-rkons-hd-01","manufacturer":"Erica Synths","model":"PĒRKONS HD-01","match":["(^|[^a-z0-9])pērkons[ _-]?hd\\-01($|[^a-z0-9])"],"n":44},{"id":"mg-m-vave-fm1-community","manufacturer":"M-VAVE","model":"FM1 Community","match":["(^|[^a-z0-9])fm1[ _-]?community($|[^a-z0-9])"],"n":25},{"id":"mg-manikin-electronic-schrittmacher","manufacturer":"Manikin Electronic","model":"Schrittmacher","match":["(^|[^a-z0-9])schrittmacher($|[^a-z0-9])"],"n":121},{"id":"mg-moog-subharmonicon","manufacturer":"Moog","model":"Subharmonicon","match":["(^|[^a-z0-9])subharmonicon($|[^a-z0-9])"],"n":11},{"id":"mg-moog-subsequent-25","manufacturer":"Moog","model":"Subsequent 25","match":["(^|[^a-z0-9])subsequent[ _-]?25($|[^a-z0-9])"],"n":73},{"id":"mg-moog-subsequent-37","manufacturer":"Moog","model":"Subsequent 37","match":["(^|[^a-z0-9])subsequent[ _-]?37($|[^a-z0-9])"],"n":124},{"id":"mg-roland-verselab-mv-1","manufacturer":"Roland","model":"VERSELAB MV-1","match":["(^|[^a-z0-9])verselab[ _-]?mv\\-1($|[^a-z0-9])"],"n":25},{"id":"mg-sonicware-elz-1-play-v2","manufacturer":"Sonicware","model":"ELZ_1 play V2","match":["(^|[^a-z0-9])elz_1[ _-]?play[ _-]?v2($|[^a-z0-9])"],"n":144},{"id":"mg-sonicware-liven-lofi-12","manufacturer":"Sonicware","model":"LIVEN Lofi-12","match":["(^|[^a-z0-9])liven[ _-]?lofi\\-12($|[^a-z0-9])"],"n":43},{"id":"mg-syntecno-teebee-mark-1","manufacturer":"Syntecno","model":"TeeBee Mark 1","match":["(^|[^a-z0-9])teebee[ _-]?mark[ _-]?1($|[^a-z0-9])"],"n":6},{"id":"mg-discodsp-discovery-pro","manufacturer":"discoDSP","model":"Discovery Pro","match":["(^|[^a-z0-9])discovery[ _-]?pro($|[^a-z0-9])"],"n":112},{"id":"mg-animal-factory-amplification-dirty-mirror","manufacturer":"Animal Factory Amplification","model":"Dirty Mirror","match":["(^|[^a-z0-9])dirty[ _-]?mirror($|[^a-z0-9])"],"n":10},{"id":"mg-arturia-polybrute-12","manufacturer":"Arturia","model":"PolyBrute 12","match":["(^|[^a-z0-9])polybrute[ _-]?12($|[^a-z0-9])"],"n":74},{"id":"mg-chase-bliss-chompi-tempo","manufacturer":"Chase Bliss","model":"CHOMPI TEMPO","match":["(^|[^a-z0-9])chompi[ _-]?tempo($|[^a-z0-9])"],"n":14},{"id":"mg-chase-bliss-tonal-recall","manufacturer":"Chase Bliss","model":"Tonal Recall","match":["(^|[^a-z0-9])tonal[ _-]?recall($|[^a-z0-9])"],"n":12},{"id":"mg-critter-guitari-organelle-s2","manufacturer":"Critter & Guitari","model":"Organelle S2","match":["(^|[^a-z0-9])organelle[ _-]?s2($|[^a-z0-9])"],"n":7},{"id":"mg-dave-smith-instruments-prophet-rev2","manufacturer":"Dave Smith Instruments","model":"Prophet Rev2","match":["(^|[^a-z0-9])prophet[ _-]?rev2($|[^a-z0-9])"],"n":174},{"id":"mg-elektron-model-cycles","manufacturer":"Elektron","model":"Model Cycles","match":["(^|[^a-z0-9])model[ _-]?cycles($|[^a-z0-9])"],"n":30},{"id":"mg-groove-synthesis-3rd-wave-24k","manufacturer":"Groove Synthesis","model":"3rd Wave 24K","match":["(^|[^a-z0-9])3rd[ _-]?wave[ _-]?24k($|[^a-z0-9])"],"n":101},{"id":"mg-groove-synthesis-3rd-wave-24m","manufacturer":"Groove Synthesis","model":"3rd Wave 24M","match":["(^|[^a-z0-9])3rd[ _-]?wave[ _-]?24m($|[^a-z0-9])"],"n":94},{"id":"mg-korg-wavestate-se","manufacturer":"KORG","model":"Wavestate SE","match":["(^|[^a-z0-9])wavestate[ _-]?se($|[^a-z0-9])"],"n":50},{"id":"mg-korg-minilogue-xd","manufacturer":"KORG","model":"minilogue xd","match":["(^|[^a-z0-9])minilogue[ _-]?xd($|[^a-z0-9])"],"n":63},{"id":"mg-korg-volca-nubass","manufacturer":"KORG","model":"volca nubass","match":["(^|[^a-z0-9])volca[ _-]?nubass($|[^a-z0-9])"],"n":11},{"id":"mg-korg-volca-sample","manufacturer":"KORG","model":"volca sample","match":["(^|[^a-z0-9])volca[ _-]?sample($|[^a-z0-9])"],"n":11},{"id":"mg-mfb-tanzbar-lite","manufacturer":"MFB","model":"Tanzbar Lite","match":["(^|[^a-z0-9])tanzbar[ _-]?lite($|[^a-z0-9])"],"n":25},{"id":"mg-manikin-electronic-memotron-m2d","manufacturer":"Manikin Electronic","model":"Memotron m2d","match":["(^|[^a-z0-9])memotron[ _-]?m2d($|[^a-z0-9])"],"n":6},{"id":"mg-manikin-electronic-memotron-m2k","manufacturer":"Manikin Electronic","model":"Memotron m2k","match":["(^|[^a-z0-9])memotron[ _-]?m2k($|[^a-z0-9])"],"n":6},{"id":"mg-pioneer-dj-toraiz-sp-16","manufacturer":"Pioneer DJ","model":"Toraiz SP-16","match":["(^|[^a-z0-9])toraiz[ _-]?sp\\-16($|[^a-z0-9])"],"n":35},{"id":"mg-polyend-tracker-mini","manufacturer":"Polyend","model":"Tracker Mini","match":["(^|[^a-z0-9])tracker[ _-]?mini($|[^a-z0-9])"],"n":90},{"id":"mg-sequential-prophet-rev2","manufacturer":"Sequential","model":"Prophet Rev2","match":["(^|[^a-z0-9])prophet[ _-]?rev2($|[^a-z0-9])"],"n":63},{"id":"mg-sequential-prophet-5-10","manufacturer":"Sequential","model":"Prophet-5 10","match":["(^|[^a-z0-9])prophet\\-5[ _-]?10($|[^a-z0-9])"],"n":59},{"id":"mg-sonicware-liven-lofi-6","manufacturer":"Sonicware","model":"LIVEN Lofi-6","match":["(^|[^a-z0-9])liven[ _-]?lofi\\-6($|[^a-z0-9])"],"n":43},{"id":"mg-arturia-matrixbrute","manufacturer":"Arturia","model":"MatrixBrute","match":["(^|[^a-z0-9])matrixbrute($|[^a-z0-9])"],"n":78},{"id":"mg-audiothingies-micromonsta","manufacturer":"Audiothingies","model":"Micromonsta","match":["(^|[^a-z0-9])micromonsta($|[^a-z0-9])"],"n":79},{"id":"mg-behringer-deepmind-12","manufacturer":"Behringer","model":"Deepmind 12","match":["(^|[^a-z0-9])deepmind[ _-]?12($|[^a-z0-9])"],"n":105},{"id":"mg-behringer-pro-vs-mini","manufacturer":"Behringer","model":"Pro VS Mini","match":["(^|[^a-z0-9])pro[ _-]?vs[ _-]?mini($|[^a-z0-9])"],"n":35},{"id":"mg-chase-bliss-brothers-am","manufacturer":"Chase Bliss","model":"Brothers AM","match":["(^|[^a-z0-9])brothers[ _-]?am($|[^a-z0-9])"],"n":30},{"id":"mg-chase-bliss-chompi-tape","manufacturer":"Chase Bliss","model":"CHOMPI TAPE","match":["(^|[^a-z0-9])chompi[ _-]?tape($|[^a-z0-9])"],"n":9},{"id":"mg-chase-bliss-preamp-mkii","manufacturer":"Chase Bliss","model":"Preamp MKII","match":["(^|[^a-z0-9])preamp[ _-]?mkii($|[^a-z0-9])"],"n":14},{"id":"mg-critter-guitari-organelle-m","manufacturer":"Critter & Guitari","model":"Organelle M","match":["(^|[^a-z0-9])organelle[ _-]?m($|[^a-z0-9])"],"n":7},{"id":"mg-dave-smith-instruments-prophet-08","manufacturer":"Dave Smith Instruments","model":"Prophet '08","match":["(^|[^a-z0-9])prophet[ _-]?'08($|[^a-z0-9])"],"n":40},{"id":"mg-elektron-analog-four","manufacturer":"Elektron","model":"Analog Four","match":["(^|[^a-z0-9])analog[ _-]?four($|[^a-z0-9])"],"n":32},{"id":"mg-elektron-analog-heat","manufacturer":"Elektron","model":"Analog Heat","match":["(^|[^a-z0-9])analog[ _-]?heat($|[^a-z0-9])"],"n":42},{"id":"mg-elektron-digitakt-ii","manufacturer":"Elektron","model":"Digitakt II","match":["(^|[^a-z0-9])digitakt[ _-]?ii($|[^a-z0-9])"],"n":276},{"id":"mg-elektron-digitone-ii","manufacturer":"Elektron","model":"Digitone II","match":["(^|[^a-z0-9])digitone[ _-]?ii($|[^a-z0-9])"],"n":341},{"id":"mg-elektron-machinedrum","manufacturer":"Elektron","model":"MachineDrum","match":["(^|[^a-z0-9])machinedrum($|[^a-z0-9])"],"n":416},{"id":"mg-elektron-monomachine","manufacturer":"Elektron","model":"MonoMachine","match":["(^|[^a-z0-9])monomachine($|[^a-z0-9])"],"n":60},{"id":"mg-erica-synths-echolocator","manufacturer":"Erica Synths","model":"Echolocator","match":["(^|[^a-z0-9])echolocator($|[^a-z0-9])"],"n":13},{"id":"mg-expert-sleepers-disting-mk4","manufacturer":"Expert Sleepers","model":"disting mk4","match":["(^|[^a-z0-9])disting[ _-]?mk4($|[^a-z0-9])"],"n":9},{"id":"mg-groove-synthesis-3rd-wave-8m","manufacturer":"Groove Synthesis","model":"3rd Wave 8M","match":["(^|[^a-z0-9])3rd[ _-]?wave[ _-]?8m($|[^a-z0-9])"],"n":47},{"id":"mg-ik-multimedia-tonex-pedal","manufacturer":"IK Multimedia","model":"ToneX Pedal","match":["(^|[^a-z0-9])tonex[ _-]?pedal($|[^a-z0-9])"],"n":39},{"id":"mg-korg-volca-beats","manufacturer":"KORG","model":"volca beats","match":["(^|[^a-z0-9])volca[ _-]?beats($|[^a-z0-9])"],"n":20},{"id":"mg-knobula-pianophonic","manufacturer":"Knobula","model":"Pianophonic","match":["(^|[^a-z0-9])pianophonic($|[^a-z0-9])"],"n":12},{"id":"mg-lzx-industries-videomancer","manufacturer":"LZX Industries","model":"Videomancer","match":["(^|[^a-z0-9])videomancer($|[^a-z0-9])"],"n":12},{"id":"mg-line-6-hx-stomp-xl","manufacturer":"Line 6","model":"HX Stomp XL","match":["(^|[^a-z0-9])hx[ _-]?stomp[ _-]?xl($|[^a-z0-9])"],"n":27},{"id":"mg-line-6-helix-floor","manufacturer":"Line 6","model":"Helix Floor","match":["(^|[^a-z0-9])helix[ _-]?floor($|[^a-z0-9])"],"n":33},{"id":"mg-moog-grandmother","manufacturer":"Moog","model":"Grandmother","match":["(^|[^a-z0-9])grandmother($|[^a-z0-9])"],"n":22},{"id":"mg-neural-dsp-nano-cortex","manufacturer":"Neural DSP","model":"Nano Cortex","match":["(^|[^a-z0-9])nano[ _-]?cortex($|[^a-z0-9])"],"n":11},{"id":"mg-neural-dsp-quad-cortex","manufacturer":"Neural DSP","model":"Quad Cortex","match":["(^|[^a-z0-9])quad[ _-]?cortex($|[^a-z0-9])"],"n":29},{"id":"mg-nord-lead-rack","manufacturer":"Nord","model":"Lead (Rack)","match":["(^|[^a-z0-9])lead[ _-]?\\(rack\\)($|[^a-z0-9])"],"n":41},{"id":"mg-pioneer-dj-toraiz-as-1","manufacturer":"Pioneer DJ","model":"Toraiz AS-1","match":["(^|[^a-z0-9])toraiz[ _-]?as\\-1($|[^a-z0-9])"],"n":254},{"id":"mg-schmidt-synthesizer","manufacturer":"Schmidt","model":"Synthesizer","match":["(^|[^a-z0-9])synthesizer($|[^a-z0-9])"],"n":321},{"id":"mg-sonicware-liven-evoke","manufacturer":"Sonicware","model":"LIVEN Evoke","match":["(^|[^a-z0-9])liven[ _-]?evoke($|[^a-z0-9])"],"n":61},{"id":"mg-tc-helicon-voicelive-3","manufacturer":"TC Helicon","model":"VoiceLive 3","match":["(^|[^a-z0-9])voicelive[ _-]?3($|[^a-z0-9])"],"n":26},{"id":"mg-universal-audio-woodrow-55","manufacturer":"Universal Audio","model":"Woodrow '55","match":["(^|[^a-z0-9])woodrow[ _-]?'55($|[^a-z0-9])"],"n":15},{"id":"mg-waldorf-streichfett","manufacturer":"Waldorf","model":"Streichfett","match":["(^|[^a-z0-9])streichfett($|[^a-z0-9])"],"n":23},{"id":"mg-zoom-livetrak-l6","manufacturer":"Zoom","model":"LiveTrak L6","match":["(^|[^a-z0-9])livetrak[ _-]?l6($|[^a-z0-9])"],"n":65},{"id":"mg-asm-hydrasynth","manufacturer":"ASM","model":"Hydrasynth","match":["(^|[^a-z0-9])hydrasynth($|[^a-z0-9])"],"n":115},{"id":"mg-asm-leviasynth","manufacturer":"ASM","model":"Leviasynth","match":["(^|[^a-z0-9])leviasynth($|[^a-z0-9])"],"n":107},{"id":"mg-animal-factory-amplification-ozymandias","manufacturer":"Animal Factory Amplification","model":"Ozymandias","match":["(^|[^a-z0-9])ozymandias($|[^a-z0-9])"],"n":3},{"id":"mg-chase-bliss-dark-world","manufacturer":"Chase Bliss","model":"Dark World","match":["(^|[^a-z0-9])dark[ _-]?world($|[^a-z0-9])"],"n":12},{"id":"mg-dave-smith-instruments-prophet-12","manufacturer":"Dave Smith Instruments","model":"Prophet 12","match":["(^|[^a-z0-9])prophet[ _-]?12($|[^a-z0-9])"],"n":108},{"id":"mg-empress-echosystem","manufacturer":"Empress","model":"Echosystem","match":["(^|[^a-z0-9])echosystem($|[^a-z0-9])"],"n":32},{"id":"mg-expert-sleepers-disting-ex","manufacturer":"Expert Sleepers","model":"disting EX","match":["(^|[^a-z0-9])disting[ _-]?ex($|[^a-z0-9])"],"n":913},{"id":"mg-headrush-pedalboard","manufacturer":"HeadRush","model":"Pedalboard","match":["(^|[^a-z0-9])pedalboard($|[^a-z0-9])"],"n":34},{"id":"mg-ik-multimedia-tonex-one","manufacturer":"IK Multimedia","model":"ToneX One+","match":["(^|[^a-z0-9])tonex[ _-]?one\\+($|[^a-z0-9])"],"n":96},{"id":"mg-jomox-airbase-99","manufacturer":"Jomox","model":"Airbase 99","match":["(^|[^a-z0-9])airbase[ _-]?99($|[^a-z0-9])"],"n":58},{"id":"mg-jomox-alpha-base","manufacturer":"Jomox","model":"Alpha Base","match":["(^|[^a-z0-9])alpha[ _-]?base($|[^a-z0-9])"],"n":160},{"id":"mg-korg-arp-2600-m","manufacturer":"KORG","model":"ARP 2600 M","match":["(^|[^a-z0-9])arp[ _-]?2600[ _-]?m($|[^a-z0-9])"],"n":3},{"id":"mg-korg-microkorg2","manufacturer":"KORG","model":"microKORG2","match":["(^|[^a-z0-9])microkorg2($|[^a-z0-9])"],"n":73},{"id":"mg-korg-multi-poly","manufacturer":"KORG","model":"multi-poly","match":["(^|[^a-z0-9])multi\\-poly($|[^a-z0-9])"],"n":115},{"id":"mg-korg-volca-bass","manufacturer":"KORG","model":"volca bass","match":["(^|[^a-z0-9])volca[ _-]?bass($|[^a-z0-9])"],"n":12},{"id":"mg-korg-volca-drum","manufacturer":"KORG","model":"volca drum","match":["(^|[^a-z0-9])volca[ _-]?drum($|[^a-z0-9])"],"n":31},{"id":"mg-korg-volca-kick","manufacturer":"KORG","model":"volca kick","match":["(^|[^a-z0-9])volca[ _-]?kick($|[^a-z0-9])"],"n":10},{"id":"mg-line-6-hx-effects","manufacturer":"Line 6","model":"HX Effects","match":["(^|[^a-z0-9])hx[ _-]?effects($|[^a-z0-9])"],"n":25},{"id":"mg-line-6-helix-rack","manufacturer":"Line 6","model":"Helix Rack","match":["(^|[^a-z0-9])helix[ _-]?rack($|[^a-z0-9])"],"n":33},{"id":"mg-meris-ottobit-jr","manufacturer":"Meris","model":"Ottobit Jr","match":["(^|[^a-z0-9])ottobit[ _-]?jr($|[^a-z0-9])"],"n":18},{"id":"mg-mooer-ge300-lite","manufacturer":"Mooer","model":"GE300 Lite","match":["(^|[^a-z0-9])ge300[ _-]?lite($|[^a-z0-9])"],"n":7},{"id":"mg-moog-sub-phatty","manufacturer":"Moog","model":"Sub Phatty","match":["(^|[^a-z0-9])sub[ _-]?phatty($|[^a-z0-9])"],"n":70},{"id":"mg-mutable-instruments-yarns-loom","manufacturer":"Mutable Instruments","model":"Yarns Loom","match":["(^|[^a-z0-9])yarns[ _-]?loom($|[^a-z0-9])"],"n":181},{"id":"mg-roland-gaia-sh-01","manufacturer":"Roland","model":"GAIA SH-01","match":["(^|[^a-z0-9])gaia[ _-]?sh\\-01($|[^a-z0-9])"],"n":6},{"id":"mg-roland-sp-404mkii","manufacturer":"Roland","model":"SP-404MKII","match":["(^|[^a-z0-9])sp\\-404mkii($|[^a-z0-9])"],"n":51},{"id":"mg-roland-spd-20-pro","manufacturer":"Roland","model":"SPD-20 PRO","match":["(^|[^a-z0-9])spd\\-20[ _-]?pro($|[^a-z0-9])"],"n":10},{"id":"mg-roland-spd-sx-pro","manufacturer":"Roland","model":"SPD-SX PRO","match":["(^|[^a-z0-9])spd\\-sx[ _-]?pro($|[^a-z0-9])"],"n":105},{"id":"mg-sequential-prophet-vs","manufacturer":"Sequential","model":"Prophet VS","match":["(^|[^a-z0-9])prophet[ _-]?vs($|[^a-z0-9])"],"n":102},{"id":"mg-sherman-filterbank","manufacturer":"Sherman","model":"Filterbank","match":["(^|[^a-z0-9])filterbank($|[^a-z0-9])"],"n":10},{"id":"mg-sonicware-lofi-12-xt","manufacturer":"Sonicware","model":"Lofi-12 XT","match":["(^|[^a-z0-9])lofi\\-12[ _-]?xt($|[^a-z0-9])"],"n":100},{"id":"mg-supercritical-redshift-6","manufacturer":"Supercritical","model":"Redshift 6","match":["(^|[^a-z0-9])redshift[ _-]?6($|[^a-z0-9])"],"n":116},{"id":"mg-teenage-engineering-op-1-field","manufacturer":"Teenage Engineering","model":"OP-1 field","match":["(^|[^a-z0-9])op\\-1[ _-]?field($|[^a-z0-9])"],"n":60},{"id":"mg-underscores-recurboy","manufacturer":"Underscores","model":"_recurBOY_","match":["(^|[^a-z0-9])_recurboy_($|[^a-z0-9])"],"n":24},{"id":"mg-vongon-polyphrase","manufacturer":"VONGON","model":"Polyphrase","match":["(^|[^a-z0-9])polyphrase($|[^a-z0-9])"],"n":15},{"id":"mg-animal-factory-amplification-godeater","manufacturer":"Animal Factory Amplification","model":"Godeater+","match":["(^|[^a-z0-9])godeater\\+($|[^a-z0-9])"],"n":7},{"id":"mg-arturia-minifreak","manufacturer":"Arturia","model":"MiniFreak","match":["(^|[^a-z0-9])minifreak($|[^a-z0-9])"],"n":41},{"id":"mg-arturia-polybrute","manufacturer":"Arturia","model":"PolyBrute","match":["(^|[^a-z0-9])polybrute($|[^a-z0-9])"],"n":68},{"id":"mg-chase-bliss-mood-mkii","manufacturer":"Chase Bliss","model":"MOOD MKII","match":["(^|[^a-z0-9])mood[ _-]?mkii($|[^a-z0-9])"],"n":51},{"id":"mg-dreadbox-telepathy","manufacturer":"Dreadbox","model":"Telepathy","match":["(^|[^a-z0-9])telepathy($|[^a-z0-9])"],"n":49},{"id":"mg-elektron-octatrack","manufacturer":"Elektron","model":"Octatrack","match":["(^|[^a-z0-9])octatrack($|[^a-z0-9])"],"n":223},{"id":"mg-ensoniq-asr-x-pro","manufacturer":"Ensoniq","model":"ASR-X Pro","match":["(^|[^a-z0-9])asr\\-x[ _-]?pro($|[^a-z0-9])"],"n":16},{"id":"mg-erica-synths-nightverb","manufacturer":"Erica Synths","model":"Nightverb","match":["(^|[^a-z0-9])nightverb($|[^a-z0-9])"],"n":10},{"id":"mg-hologram-microcosm","manufacturer":"Hologram","model":"Microcosm","match":["(^|[^a-z0-9])microcosm($|[^a-z0-9])"],"n":35},{"id":"mg-ik-multimedia-uno-synth","manufacturer":"IK Multimedia","model":"UNO Synth","match":["(^|[^a-z0-9])uno[ _-]?synth($|[^a-z0-9])"],"n":67},{"id":"mg-korg-wavestate","manufacturer":"KORG","model":"Wavestate","match":["(^|[^a-z0-9])wavestate($|[^a-z0-9])"],"n":116},{"id":"mg-korg-drumlogue","manufacturer":"KORG","model":"drumlogue","match":["(^|[^a-z0-9])drumlogue($|[^a-z0-9])"],"n":245},{"id":"mg-korg-microkorg","manufacturer":"KORG","model":"microKORG","match":["(^|[^a-z0-9])microkorg($|[^a-z0-9])"],"n":47},{"id":"mg-korg-minilogue","manufacturer":"KORG","model":"minilogue","match":["(^|[^a-z0-9])minilogue($|[^a-z0-9])"],"n":39},{"id":"mg-korg-monologue","manufacturer":"KORG","model":"monologue","match":["(^|[^a-z0-9])monologue($|[^a-z0-9])"],"n":22},{"id":"mg-kodamo-essencefm","manufacturer":"Kodamo","model":"EssenceFM","match":["(^|[^a-z0-9])essencefm($|[^a-z0-9])"],"n":29},{"id":"mg-lambda-synthetics-polypulse","manufacturer":"Lambda Synthetics","model":"PolyPulse","match":["(^|[^a-z0-9])polypulse($|[^a-z0-9])"],"n":128},{"id":"mg-mfb-tanzbar-1","manufacturer":"MFB","model":"Tanzbar 1","match":["(^|[^a-z0-9])tanzbar[ _-]?1($|[^a-z0-9])"],"n":63},{"id":"mg-mfb-tanzbar-2","manufacturer":"MFB","model":"Tanzbar 2","match":["(^|[^a-z0-9])tanzbar[ _-]?2($|[^a-z0-9])"],"n":30},{"id":"mg-moog-matriarch","manufacturer":"Moog","model":"Matriarch","match":["(^|[^a-z0-9])matriarch($|[^a-z0-9])"],"n":34},{"id":"mg-moog-messenger","manufacturer":"Moog","model":"Messenger","match":["(^|[^a-z0-9])messenger($|[^a-z0-9])"],"n":56},{"id":"mg-moog-mother-32","manufacturer":"Moog","model":"Mother-32","match":["(^|[^a-z0-9])mother\\-32($|[^a-z0-9])"],"n":7},{"id":"mg-plinky-plinky-12","manufacturer":"Plinky","model":"Plinky 12","match":["(^|[^a-z0-9])plinky[ _-]?12($|[^a-z0-9])"],"n":86},{"id":"mg-sequential-prophet-6","manufacturer":"Sequential","model":"Prophet-6","match":["(^|[^a-z0-9])prophet\\-6($|[^a-z0-9])"],"n":48},{"id":"mg-sonicware-liven-xfm","manufacturer":"Sonicware","model":"LIVEN XFM","match":["(^|[^a-z0-9])liven[ _-]?xfm($|[^a-z0-9])"],"n":43},{"id":"mg-twisted-electrons-therapsid","manufacturer":"Twisted Electrons","model":"TherapSID","match":["(^|[^a-z0-9])therapsid($|[^a-z0-9])"],"n":58},{"id":"mg-universal-audio-anti-1992","manufacturer":"Universal Audio","model":"ANTI 1992","match":["(^|[^a-z0-9])anti[ _-]?1992($|[^a-z0-9])"],"n":31},{"id":"mg-universal-audio-dream-65","manufacturer":"Universal Audio","model":"Dream '65","match":["(^|[^a-z0-9])dream[ _-]?'65($|[^a-z0-9])"],"n":19},{"id":"mg-vermona-melodicer","manufacturer":"Vermona","model":"meloDICER","match":["(^|[^a-z0-9])melodicer($|[^a-z0-9])"],"n":29},{"id":"mg-yamaha-reface-cp","manufacturer":"Yamaha","model":"reface CP","match":["(^|[^a-z0-9])reface[ _-]?cp($|[^a-z0-9])"],"n":12},{"id":"mg-yamaha-reface-cs","manufacturer":"Yamaha","model":"reface CS","match":["(^|[^a-z0-9])reface[ _-]?cs($|[^a-z0-9])"],"n":17},{"id":"mg-yamaha-reface-dx","manufacturer":"Yamaha","model":"reface DX","match":["(^|[^a-z0-9])reface[ _-]?dx($|[^a-z0-9])"],"n":25},{"id":"mg-yamaha-reface-yc","manufacturer":"Yamaha","model":"reface YC","match":["(^|[^a-z0-9])reface[ _-]?yc($|[^a-z0-9])"],"n":18},{"id":"mg-discodsp-discovery","manufacturer":"discoDSP","model":"Discovery","match":["(^|[^a-z0-9])discovery($|[^a-z0-9])"],"n":55},{"id":"mg-access-virus-ti","manufacturer":"Access","model":"Virus TI","match":["(^|[^a-z0-9])virus[ _-]?ti($|[^a-z0-9])"],"n":124},{"id":"mg-audiothingies-doctor-a","manufacturer":"Audiothingies","model":"Doctor A","match":["(^|[^a-z0-9])doctor[ _-]?a($|[^a-z0-9])"],"n":20},{"id":"mg-chase-bliss-brothers","manufacturer":"Chase Bliss","model":"Brothers","match":["(^|[^a-z0-9])brothers($|[^a-z0-9])"],"n":12},{"id":"mg-chase-bliss-cxm-1978","manufacturer":"Chase Bliss","model":"CXM 1978","match":["(^|[^a-z0-9])cxm[ _-]?1978($|[^a-z0-9])"],"n":19},{"id":"mg-chase-bliss-gravitas","manufacturer":"Chase Bliss","model":"Gravitas","match":["(^|[^a-z0-9])gravitas($|[^a-z0-9])"],"n":12},{"id":"mg-conductive-labs-the-ndlr","manufacturer":"Conductive Labs","model":"The NDLR","match":["(^|[^a-z0-9])the[ _-]?ndlr($|[^a-z0-9])"],"n":56},{"id":"mg-dave-smith-instruments-mopho-x4","manufacturer":"Dave Smith Instruments","model":"Mopho x4","match":["(^|[^a-z0-9])mopho[ _-]?x4($|[^a-z0-9])"],"n":43},{"id":"mg-elektron-digitakt","manufacturer":"Elektron","model":"Digitakt","match":["(^|[^a-z0-9])digitakt($|[^a-z0-9])"],"n":56},{"id":"mg-elektron-digitone","manufacturer":"Elektron","model":"Digitone","match":["(^|[^a-z0-9])digitone($|[^a-z0-9])"],"n":124},{"id":"mg-endorphin-es-evil-pet","manufacturer":"Endorphin.es","model":"Evil Pet","match":["(^|[^a-z0-9])evil[ _-]?pet($|[^a-z0-9])"],"n":39},{"id":"mg-headrush-gigboard","manufacturer":"HeadRush","model":"Gigboard","match":["(^|[^a-z0-9])gigboard($|[^a-z0-9])"],"n":26},{"id":"mg-ik-multimedia-uno-drum","manufacturer":"IK Multimedia","model":"UNO Drum","match":["(^|[^a-z0-9])uno[ _-]?drum($|[^a-z0-9])"],"n":69},{"id":"mg-instru-seashell","manufacturer":"Instruō","model":"Seashell","match":["(^|[^a-z0-9])seashell($|[^a-z0-9])"],"n":128},{"id":"mg-jomox-mbase-11","manufacturer":"Jomox","model":"MBase 11","match":["(^|[^a-z0-9])mbase[ _-]?11($|[^a-z0-9])"],"n":16},{"id":"mg-korg-prologue","manufacturer":"KORG","model":"prologue","match":["(^|[^a-z0-9])prologue($|[^a-z0-9])"],"n":52},{"id":"mg-kurzweil-k2000-v3","manufacturer":"Kurzweil","model":"K2000 V3","match":["(^|[^a-z0-9])k2000[ _-]?v3($|[^a-z0-9])"],"n":99},{"id":"mg-line-6-helix-lt","manufacturer":"Line 6","model":"Helix LT","match":["(^|[^a-z0-9])helix[ _-]?lt($|[^a-z0-9])"],"n":33},{"id":"mg-mfb-synth-ii","manufacturer":"MFB","model":"Synth II","match":["(^|[^a-z0-9])synth[ _-]?ii($|[^a-z0-9])"],"n":34},{"id":"mg-mfb-tanzmaus","manufacturer":"MFB","model":"Tanzmaus","match":["(^|[^a-z0-9])tanzmaus($|[^a-z0-9])"],"n":33},{"id":"mg-meris-mercury7","manufacturer":"Meris","model":"Mercury7","match":["(^|[^a-z0-9])mercury7($|[^a-z0-9])"],"n":16},{"id":"mg-meris-polymoon","manufacturer":"Meris","model":"Polymoon","match":["(^|[^a-z0-9])polymoon($|[^a-z0-9])"],"n":20},{"id":"mg-modal-electronics-cobalt5s","manufacturer":"Modal Electronics","model":"COBALT5S","match":["(^|[^a-z0-9])cobalt5s($|[^a-z0-9])"],"n":95},{"id":"mg-moog-minitaur","manufacturer":"Moog","model":"Minitaur","match":["(^|[^a-z0-9])minitaur($|[^a-z0-9])"],"n":41},{"id":"mg-novation-mininova","manufacturer":"Novation","model":"MiniNova","match":["(^|[^a-z0-9])mininova($|[^a-z0-9])"],"n":418},{"id":"mg-red-panda-particle","manufacturer":"Red Panda","model":"Particle","match":["(^|[^a-z0-9])particle($|[^a-z0-9])"],"n":33},{"id":"mg-roland-system-8","manufacturer":"Roland","model":"System-8","match":["(^|[^a-z0-9])system\\-8($|[^a-z0-9])"],"n":78},{"id":"mg-sonicware-smpltrek","manufacturer":"Sonicware","model":"SmplTrek","match":["(^|[^a-z0-9])smpltrek($|[^a-z0-9])"],"n":33},{"id":"mg-strymon-nightsky","manufacturer":"Strymon","model":"NightSky","match":["(^|[^a-z0-9])nightsky($|[^a-z0-9])"],"n":49},{"id":"mg-strymon-timeline","manufacturer":"Strymon","model":"TimeLine","match":["(^|[^a-z0-9])timeline($|[^a-z0-9])"],"n":60},{"id":"mg-suonobuono-polyvera","manufacturer":"Suonobuono","model":"Polyvera","match":["(^|[^a-z0-9])polyvera($|[^a-z0-9])"],"n":115},{"id":"mg-universal-audio-ruby-63","manufacturer":"Universal Audio","model":"Ruby '63","match":["(^|[^a-z0-9])ruby[ _-]?'63($|[^a-z0-9])"],"n":19},{"id":"mg-abildgard-droid-3","manufacturer":"Abildgard","model":"Droid-3","match":["(^|[^a-z0-9])droid\\-3($|[^a-z0-9])"],"n":32},{"id":"mg-access-virus-a","manufacturer":"Access","model":"Virus A","match":["(^|[^a-z0-9])virus[ _-]?a($|[^a-z0-9])"],"n":91},{"id":"mg-boss-sy-1000","manufacturer":"BOSS","model":"SY-1000","match":["(^|[^a-z0-9])sy\\-1000($|[^a-z0-9])"],"n":63},{"id":"mg-beetlecrab-audio-tempera","manufacturer":"Beetlecrab.audio","model":"Tempera","match":["(^|[^a-z0-9])tempera($|[^a-z0-9])"],"n":104},{"id":"mg-behringer-lm-drum","manufacturer":"Behringer","model":"LM DRUM","match":["(^|[^a-z0-9])lm[ _-]?drum($|[^a-z0-9])"],"n":17},{"id":"mg-behringer-pro-800","manufacturer":"Behringer","model":"Pro 800","match":["(^|[^a-z0-9])pro[ _-]?800($|[^a-z0-9])"],"n":67},{"id":"mg-bradshaw-instruments-drumkid","manufacturer":"Bradshaw Instruments","model":"Drumkid","match":["(^|[^a-z0-9])drumkid($|[^a-z0-9])"],"n":16},{"id":"mg-chase-bliss-spectre","manufacturer":"Chase Bliss","model":"Spectre","match":["(^|[^a-z0-9])spectre($|[^a-z0-9])"],"n":12},{"id":"mg-chase-bliss-thermae","manufacturer":"Chase Bliss","model":"Thermae","match":["(^|[^a-z0-9])thermae($|[^a-z0-9])"],"n":17},{"id":"mg-chase-bliss-blooper","manufacturer":"Chase Bliss","model":"blooper","match":["(^|[^a-z0-9])blooper($|[^a-z0-9])"],"n":27},{"id":"mg-darkglass-anagram","manufacturer":"Darkglass","model":"Anagram","match":["(^|[^a-z0-9])anagram($|[^a-z0-9])"],"n":28},{"id":"mg-dave-smith-instruments-evolver","manufacturer":"Dave Smith Instruments","model":"Evolver","match":["(^|[^a-z0-9])evolver($|[^a-z0-9])"],"n":50},{"id":"mg-dreadbox-artemis","manufacturer":"Dreadbox","model":"Artemis","match":["(^|[^a-z0-9])artemis($|[^a-z0-9])"],"n":83},{"id":"mg-dreadbox-nymphes","manufacturer":"Dreadbox","model":"Nymphes","match":["(^|[^a-z0-9])nymphes($|[^a-z0-9])"],"n":82},{"id":"mg-elektron-syntakt","manufacturer":"Elektron","model":"Syntakt","match":["(^|[^a-z0-9])syntakt($|[^a-z0-9])"],"n":409},{"id":"mg-elektron-tonverk","manufacturer":"Elektron","model":"Tonverk","match":["(^|[^a-z0-9])tonverk($|[^a-z0-9])"],"n":896},{"id":"mg-eowave-portail","manufacturer":"Eowave","model":"Portail","match":["(^|[^a-z0-9])portail($|[^a-z0-9])"],"n":32},{"id":"mg-flame-m-ander","manufacturer":"Flame","model":"Mäander","match":["(^|[^a-z0-9])mäander($|[^a-z0-9])"],"n":33},{"id":"mg-fred-s-lab-buzzzy","manufacturer":"Fred's Lab","model":"Buzzzy!","match":["(^|[^a-z0-9])buzzzy!($|[^a-z0-9])"],"n":28},{"id":"mg-fred-s-lab-manatee","manufacturer":"Fred's Lab","model":"Manatee","match":["(^|[^a-z0-9])manatee($|[^a-z0-9])"],"n":88},{"id":"mg-kinotone-ribbons","manufacturer":"Kinotone","model":"Ribbons","match":["(^|[^a-z0-9])ribbons($|[^a-z0-9])"],"n":48},{"id":"mg-kodamo-mask1ex","manufacturer":"Kodamo","model":"MASK1EX","match":["(^|[^a-z0-9])mask1ex($|[^a-z0-9])"],"n":76},{"id":"mg-make-noise-0-coast","manufacturer":"Make Noise","model":"0-Coast","match":["(^|[^a-z0-9])0\\-coast($|[^a-z0-9])"],"n":17},{"id":"mg-modal-electronics-argon8m","manufacturer":"Modal Electronics","model":"ARGON8M","match":["(^|[^a-z0-9])argon8m($|[^a-z0-9])"],"n":104},{"id":"mg-modal-electronics-carbon8","manufacturer":"Modal Electronics","model":"CARBON8","match":["(^|[^a-z0-9])carbon8($|[^a-z0-9])"],"n":108},{"id":"mg-modal-electronics-cobalt8","manufacturer":"Modal Electronics","model":"COBALT8","match":["(^|[^a-z0-9])cobalt8($|[^a-z0-9])"],"n":105},{"id":"mg-modbap-trinity","manufacturer":"Modbap","model":"Trinity","match":["(^|[^a-z0-9])trinity($|[^a-z0-9])"],"n":16},{"id":"mg-moog-voyager","manufacturer":"Moog","model":"Voyager","match":["(^|[^a-z0-9])voyager($|[^a-z0-9])"],"n":46},{"id":"mg-morphor-echon-6","manufacturer":"Morphor","model":"ECHON 6","match":["(^|[^a-z0-9])echon[ _-]?6($|[^a-z0-9])"],"n":92},{"id":"mg-mutable-instruments-shruthi","manufacturer":"Mutable Instruments","model":"Shruthi","match":["(^|[^a-z0-9])shruthi($|[^a-z0-9])"],"n":39},{"id":"mg-nord-drum-3p","manufacturer":"Nord","model":"Drum 3P","match":["(^|[^a-z0-9])drum[ _-]?3p($|[^a-z0-9])"],"n":34},{"id":"mg-nord-lead-a1","manufacturer":"Nord","model":"Lead A1","match":["(^|[^a-z0-9])lead[ _-]?a1($|[^a-z0-9])"],"n":57},{"id":"mg-nord-piano-5","manufacturer":"Nord","model":"Piano 5","match":["(^|[^a-z0-9])piano[ _-]?5($|[^a-z0-9])"],"n":65},{"id":"mg-nord-stage-3","manufacturer":"Nord","model":"Stage 3","match":["(^|[^a-z0-9])stage[ _-]?3($|[^a-z0-9])"],"n":109},{"id":"mg-nord-stage-4","manufacturer":"Nord","model":"Stage 4","match":["(^|[^a-z0-9])stage[ _-]?4($|[^a-z0-9])"],"n":144},{"id":"mg-oto-machines-fx-biscuit","manufacturer":"OTO Machines FX","model":"BISCUIT","match":["(^|[^a-z0-9])biscuit($|[^a-z0-9])"],"n":25},{"id":"mg-polyend-tracker","manufacturer":"Polyend","model":"Tracker","match":["(^|[^a-z0-9])tracker($|[^a-z0-9])"],"n":32},{"id":"mg-red-sound-elevata","manufacturer":"RED Sound","model":"eleVAta","match":["(^|[^a-z0-9])elevata($|[^a-z0-9])"],"n":51},{"id":"mg-roland-jv-1010","manufacturer":"Roland","model":"JV-1010","match":["(^|[^a-z0-9])jv\\-1010($|[^a-z0-9])"],"n":24},{"id":"mg-roland-mc-2oh2","manufacturer":"Roland","model":"MC-2oh2","match":["(^|[^a-z0-9])mc\\-2oh2($|[^a-z0-9])"],"n":43},{"id":"mg-roland-tr-1000","manufacturer":"Roland","model":"TR-1000","match":["(^|[^a-z0-9])tr\\-1000($|[^a-z0-9])"],"n":66},{"id":"mg-roland-xv-5050","manufacturer":"Roland","model":"XV-5050","match":["(^|[^a-z0-9])xv\\-5050($|[^a-z0-9])"],"n":33},{"id":"mg-sleepy-circuits-hypno-2","manufacturer":"Sleepy Circuits","model":"Hypno 2","match":["(^|[^a-z0-9])hypno[ _-]?2($|[^a-z0-9])"],"n":261},{"id":"mg-sonicware-cydrums","manufacturer":"Sonicware","model":"CyDrums","match":["(^|[^a-z0-9])cydrums($|[^a-z0-9])"],"n":121},{"id":"mg-strymon-volante","manufacturer":"Strymon","model":"Volante","match":["(^|[^a-z0-9])volante($|[^a-z0-9])"],"n":52},{"id":"mg-tasty-chips-gr-mega","manufacturer":"Tasty Chips","model":"GR-Mega","match":["(^|[^a-z0-9])gr\\-mega($|[^a-z0-9])"],"n":189},{"id":"mg-tubbutec-juno-66","manufacturer":"Tubbutec","model":"Juno-66","match":["(^|[^a-z0-9])juno\\-66($|[^a-z0-9])"],"n":25},{"id":"mg-twisted-electrons-twistfm","manufacturer":"Twisted Electrons","model":"TWISTfm","match":["(^|[^a-z0-9])twistfm($|[^a-z0-9])"],"n":80},{"id":"mg-udo-audio-super-6","manufacturer":"UDO Audio","model":"Super 6","match":["(^|[^a-z0-9])super[ _-]?6($|[^a-z0-9])"],"n":77},{"id":"mg-waldorf-blofeld","manufacturer":"Waldorf","model":"Blofeld","match":["(^|[^a-z0-9])blofeld($|[^a-z0-9])"],"n":112},{"id":"mg-waldorf-iridium","manufacturer":"Waldorf","model":"Iridium","match":["(^|[^a-z0-9])iridium($|[^a-z0-9])"],"n":115},{"id":"mg-waldorf-micro-q","manufacturer":"Waldorf","model":"Micro Q","match":["(^|[^a-z0-9])micro[ _-]?q($|[^a-z0-9])"],"n":111},{"id":"mg-waldorf-protein","manufacturer":"Waldorf","model":"Protein","match":["(^|[^a-z0-9])protein($|[^a-z0-9])"],"n":132},{"id":"mg-waldorf-pulse-1","manufacturer":"Waldorf","model":"Pulse 1","match":["(^|[^a-z0-9])pulse[ _-]?1($|[^a-z0-9])"],"n":62},{"id":"mg-waldorf-pulse-2","manufacturer":"Waldorf","model":"Pulse 2","match":["(^|[^a-z0-9])pulse[ _-]?2($|[^a-z0-9])"],"n":90},{"id":"mg-yamaha-seqtrak","manufacturer":"Yamaha","model":"SEQTRAK","match":["(^|[^a-z0-9])seqtrak($|[^a-z0-9])"],"n":40},{"id":"mg-discodsp-ob-xd-2","manufacturer":"discoDSP","model":"OB-Xd 2","match":["(^|[^a-z0-9])ob\\-xd[ _-]?2($|[^a-z0-9])"],"n":74},{"id":"mg-discodsp-ob-xd-3","manufacturer":"discoDSP","model":"OB-Xd 3","match":["(^|[^a-z0-9])ob\\-xd[ _-]?3($|[^a-z0-9])"],"n":81},{"id":"mg-boss-gm-800","manufacturer":"BOSS","model":"GM-800","match":["(^|[^a-z0-9])gm\\-800($|[^a-z0-9])"],"n":82},{"id":"mg-bastl-instruments-thyme","manufacturer":"Bastl Instruments","model":"Thyme+","match":["(^|[^a-z0-9])thyme\\+($|[^a-z0-9])"],"n":92},{"id":"mg-beetlecrab-audio-vector","manufacturer":"Beetlecrab.audio","model":"Vector","match":["(^|[^a-z0-9])vector($|[^a-z0-9])"],"n":56},{"id":"mg-chase-bliss-condor","manufacturer":"Chase Bliss","model":"Condor","match":["(^|[^a-z0-9])condor($|[^a-z0-9])"],"n":12},{"id":"mg-chase-bliss-onward","manufacturer":"Chase Bliss","model":"Onward","match":["(^|[^a-z0-9])onward($|[^a-z0-9])"],"n":52},{"id":"mg-cwejman-s1-mk2","manufacturer":"Cwejman","model":"S1 MK2","match":["(^|[^a-z0-9])s1[ _-]?mk2($|[^a-z0-9])"],"n":128},{"id":"mg-dreadbox-typhon","manufacturer":"Dreadbox","model":"Typhon","match":["(^|[^a-z0-9])typhon($|[^a-z0-9])"],"n":98},{"id":"mg-empress-reverb","manufacturer":"Empress","model":"Reverb","match":["(^|[^a-z0-9])reverb($|[^a-z0-9])"],"n":17},{"id":"mg-erica-synths-lxr-02","manufacturer":"Erica Synths","model":"LXR-02","match":["(^|[^a-z0-9])lxr\\-02($|[^a-z0-9])"],"n":121},{"id":"mg-expressive-e-osmose","manufacturer":"Expressive E","model":"Osmose","match":["(^|[^a-z0-9])osmose($|[^a-z0-9])"],"n":20},{"id":"mg-flame-curves","manufacturer":"Flame","model":"Curves","match":["(^|[^a-z0-9])curves($|[^a-z0-9])"],"n":27},{"id":"mg-korg-ms2000","manufacturer":"KORG","model":"MS2000","match":["(^|[^a-z0-9])ms2000($|[^a-z0-9])"],"n":45},{"id":"mg-korg-radias","manufacturer":"KORG","model":"RADIAS","match":["(^|[^a-z0-9])radias($|[^a-z0-9])"],"n":173},{"id":"mg-korg-triton","manufacturer":"KORG","model":"TRITON","match":["(^|[^a-z0-9])triton($|[^a-z0-9])"],"n":53},{"id":"mg-korg-phase8","manufacturer":"KORG","model":"phase8","match":["(^|[^a-z0-9])phase8($|[^a-z0-9])"],"n":23},{"id":"mg-kinotone-ghosts","manufacturer":"Kinotone","model":"Ghosts","match":["(^|[^a-z0-9])ghosts($|[^a-z0-9])"],"n":27},{"id":"mg-kinotone-sparks","manufacturer":"Kinotone","model":"Sparks","match":["(^|[^a-z0-9])sparks($|[^a-z0-9])"],"n":59},{"id":"mg-line-6-pod-go","manufacturer":"Line 6","model":"POD Go","match":["(^|[^a-z0-9])pod[ _-]?go($|[^a-z0-9])"],"n":20},{"id":"mg-meeblip-triode","manufacturer":"MeeBlip","model":"triode","match":["(^|[^a-z0-9])triode($|[^a-z0-9])"],"n":21},{"id":"mg-modal-electronics-skulpt","manufacturer":"Modal Electronics","model":"Skulpt","match":["(^|[^a-z0-9])skulpt($|[^a-z0-9])"],"n":99},{"id":"mg-mutable-instruments-ambika","manufacturer":"Mutable Instruments","model":"Ambika","match":["(^|[^a-z0-9])ambika($|[^a-z0-9])"],"n":60},{"id":"mg-nord-drum-2","manufacturer":"Nord","model":"Drum 2","match":["(^|[^a-z0-9])drum[ _-]?2($|[^a-z0-9])"],"n":35},{"id":"mg-nord-wave-2","manufacturer":"Nord","model":"Wave 2","match":["(^|[^a-z0-9])wave[ _-]?2($|[^a-z0-9])"],"n":84},{"id":"mg-pwm-mantis","manufacturer":"PWM","model":"Mantis","match":["(^|[^a-z0-9])mantis($|[^a-z0-9])"],"n":89},{"id":"mg-plinky-plinky","manufacturer":"Plinky","model":"Plinky","match":["(^|[^a-z0-9])plinky($|[^a-z0-9])"],"n":65},{"id":"mg-red-panda-raster","manufacturer":"Red Panda","model":"Raster","match":["(^|[^a-z0-9])raster($|[^a-z0-9])"],"n":17},{"id":"mg-roland-ju-06a","manufacturer":"Roland","model":"JU-06A","match":["(^|[^a-z0-9])ju\\-06a($|[^a-z0-9])"],"n":39},{"id":"mg-roland-mc-101","manufacturer":"Roland","model":"MC-101","match":["(^|[^a-z0-9])mc\\-101($|[^a-z0-9])"],"n":25},{"id":"mg-roland-mc-808","manufacturer":"Roland","model":"MC-808","match":["(^|[^a-z0-9])mc\\-808($|[^a-z0-9])"],"n":45},{"id":"mg-roland-mc-909","manufacturer":"Roland","model":"MC-909","match":["(^|[^a-z0-9])mc\\-909($|[^a-z0-9])"],"n":55},{"id":"mg-roland-sh-01a","manufacturer":"Roland","model":"SH-01A","match":["(^|[^a-z0-9])sh\\-01a($|[^a-z0-9])"],"n":42},{"id":"mg-sequential-take-5","manufacturer":"Sequential","model":"Take 5","match":["(^|[^a-z0-9])take[ _-]?5($|[^a-z0-9])"],"n":86},{"id":"mg-squarp-instruments-hermod","manufacturer":"Squarp instruments","model":"Hermod","match":["(^|[^a-z0-9])hermod($|[^a-z0-9])"],"n":119},{"id":"mg-squarp-instruments-rample","manufacturer":"Squarp instruments","model":"Rample","match":["(^|[^a-z0-9])rample($|[^a-z0-9])"],"n":77},{"id":"mg-strymon-bigsky","manufacturer":"Strymon","model":"BigSky","match":["(^|[^a-z0-9])bigsky($|[^a-z0-9])"],"n":60},{"id":"mg-studiologic-sledge","manufacturer":"Studiologic","model":"Sledge","match":["(^|[^a-z0-9])sledge($|[^a-z0-9])"],"n":66},{"id":"mg-synthstrom-deluge","manufacturer":"Synthstrom","model":"Deluge","match":["(^|[^a-z0-9])deluge($|[^a-z0-9])"],"n":128},{"id":"mg-twisted-electrons-megafm","manufacturer":"Twisted Electrons","model":"MEGAfm","match":["(^|[^a-z0-9])megafm($|[^a-z0-9])"],"n":41},{"id":"mg-vongon-replay","manufacturer":"VONGON","model":"replay","match":["(^|[^a-z0-9])replay($|[^a-z0-9])"],"n":34},{"id":"mg-waldorf-rocket","manufacturer":"Waldorf","model":"Rocket","match":["(^|[^a-z0-9])rocket($|[^a-z0-9])"],"n":23},{"id":"mg-discodsp-corona","manufacturer":"discoDSP","model":"Corona","match":["(^|[^a-z0-9])corona($|[^a-z0-9])"],"n":88},{"id":"mg-1010music-bento","manufacturer":"1010music","model":"bento","match":["(^|[^a-z0-9])bento($|[^a-z0-9])"],"n":315},{"id":"mg-chase-bliss-clean","manufacturer":"Chase Bliss","model":"Clean","match":["(^|[^a-z0-9])clean($|[^a-z0-9])"],"n":43},{"id":"mg-chase-bliss-habit","manufacturer":"Chase Bliss","model":"Habit","match":["(^|[^a-z0-9])habit($|[^a-z0-9])"],"n":17},{"id":"mg-chase-bliss-lossy","manufacturer":"Chase Bliss","model":"Lossy","match":["(^|[^a-z0-9])lossy($|[^a-z0-9])"],"n":42},{"id":"mg-dave-smith-instruments-pro-3","manufacturer":"Dave Smith Instruments","model":"Pro 3","match":["(^|[^a-z0-9])pro[ _-]?3($|[^a-z0-9])"],"n":111},{"id":"mg-dave-smith-instruments-tetra","manufacturer":"Dave Smith Instruments","model":"TETRA","match":["(^|[^a-z0-9])tetra($|[^a-z0-9])"],"n":44},{"id":"mg-dreadbox-abyss","manufacturer":"Dreadbox","model":"Abyss","match":["(^|[^a-z0-9])abyss($|[^a-z0-9])"],"n":3},{"id":"mg-fred-s-lab-tooro","manufacturer":"Fred's Lab","model":"Tooro","match":["(^|[^a-z0-9])tooro($|[^a-z0-9])"],"n":79},{"id":"mg-gs-music-bree6","manufacturer":"GS Music","model":"Bree6","match":["(^|[^a-z0-9])bree6($|[^a-z0-9])"],"n":47},{"id":"mg-headrush-prime","manufacturer":"HeadRush","model":"Prime","match":["(^|[^a-z0-9])prime($|[^a-z0-9])"],"n":37},{"id":"mg-intellijel-umidi","manufacturer":"Intellijel","model":"uMidi","match":["(^|[^a-z0-9])umidi($|[^a-z0-9])"],"n":10},{"id":"mg-korg-emx-1","manufacturer":"KORG","model":"EMX-1","match":["(^|[^a-z0-9])emx\\-1($|[^a-z0-9])"],"n":181},{"id":"mg-korg-nts-1","manufacturer":"KORG","model":"NTS-1","match":["(^|[^a-z0-9])nts\\-1($|[^a-z0-9])"],"n":29},{"id":"mg-korg-opsix","manufacturer":"KORG","model":"opsix","match":["(^|[^a-z0-9])opsix($|[^a-z0-9])"],"n":39},{"id":"mg-kurzweil-k2661","manufacturer":"Kurzweil","model":"K2661","match":["(^|[^a-z0-9])k2661($|[^a-z0-9])"],"n":28},{"id":"mg-lpzw-tram8","manufacturer":"LPZW","model":"Tram8","match":["(^|[^a-z0-9])tram8($|[^a-z0-9])"],"n":8},{"id":"mg-meeblip-geode","manufacturer":"MeeBlip","model":"geode","match":["(^|[^a-z0-9])geode($|[^a-z0-9])"],"n":17},{"id":"mg-melbourne-instruments-delia","manufacturer":"Melbourne Instruments","model":"Delia","match":["(^|[^a-z0-9])delia($|[^a-z0-9])"],"n":61},{"id":"mg-modal-electronics-craft","manufacturer":"Modal Electronics","model":"Craft","match":["(^|[^a-z0-9])craft($|[^a-z0-9])"],"n":49},{"id":"mg-mooer-ge300","manufacturer":"Mooer","model":"GE300","match":["(^|[^a-z0-9])ge300($|[^a-z0-9])"],"n":7},{"id":"mg-moog-sirin","manufacturer":"Moog","model":"Sirin","match":["(^|[^a-z0-9])sirin($|[^a-z0-9])"],"n":40},{"id":"mg-mutable-instruments-yarns","manufacturer":"Mutable Instruments","model":"Yarns","match":["(^|[^a-z0-9])yarns($|[^a-z0-9])"],"n":154},{"id":"mg-oxi-coral","manufacturer":"OXI","model":"Coral","match":["(^|[^a-z0-9])coral($|[^a-z0-9])"],"n":27},{"id":"mg-oberheim-ob-x8","manufacturer":"Oberheim","model":"OB-X8","match":["(^|[^a-z0-9])ob\\-x8($|[^a-z0-9])"],"n":107},{"id":"mg-oberheim-teo-5","manufacturer":"Oberheim","model":"TEO-5","match":["(^|[^a-z0-9])teo\\-5($|[^a-z0-9])"],"n":114},{"id":"mg-polyend-synth","manufacturer":"Polyend","model":"Synth","match":["(^|[^a-z0-9])synth($|[^a-z0-9])"],"n":101},{"id":"mg-reliq-instruments-reliq","manufacturer":"Reliq Instruments","model":"Reliq","match":["(^|[^a-z0-9])reliq($|[^a-z0-9])"],"n":47},{"id":"mg-roland-jd-08","manufacturer":"Roland","model":"JD-08","match":["(^|[^a-z0-9])jd\\-08($|[^a-z0-9])"],"n":81},{"id":"mg-roland-jd-xa","manufacturer":"Roland","model":"JD-XA","match":["(^|[^a-z0-9])jd\\-xa($|[^a-z0-9])"],"n":81},{"id":"mg-roland-jp-08","manufacturer":"Roland","model":"JP-08","match":["(^|[^a-z0-9])jp\\-08($|[^a-z0-9])"],"n":48},{"id":"mg-roland-ju-06","manufacturer":"Roland","model":"JU-06","match":["(^|[^a-z0-9])ju\\-06($|[^a-z0-9])"],"n":34},{"id":"mg-roland-jx-03","manufacturer":"Roland","model":"JX-03","match":["(^|[^a-z0-9])jx\\-03($|[^a-z0-9])"],"n":42},{"id":"mg-roland-jx-08","manufacturer":"Roland","model":"JX-08","match":["(^|[^a-z0-9])jx\\-08($|[^a-z0-9])"],"n":49},{"id":"mg-roland-se-02","manufacturer":"Roland","model":"SE-02","match":["(^|[^a-z0-9])se\\-02($|[^a-z0-9])"],"n":58},{"id":"mg-roland-sh-4d","manufacturer":"Roland","model":"SH-4d","match":["(^|[^a-z0-9])sh\\-4d($|[^a-z0-9])"],"n":31},{"id":"mg-roland-tb-03","manufacturer":"Roland","model":"TB-03","match":["(^|[^a-z0-9])tb\\-03($|[^a-z0-9])"],"n":10},{"id":"mg-roland-tr-06","manufacturer":"Roland","model":"TR-06","match":["(^|[^a-z0-9])tr\\-06($|[^a-z0-9])"],"n":43},{"id":"mg-roland-tr-08","manufacturer":"Roland","model":"TR-08","match":["(^|[^a-z0-9])tr\\-08($|[^a-z0-9])"],"n":38},{"id":"mg-roland-tr-09","manufacturer":"Roland","model":"TR-09","match":["(^|[^a-z0-9])tr\\-09($|[^a-z0-9])"],"n":39},{"id":"mg-roland-tr-6s","manufacturer":"Roland","model":"TR-6S","match":["(^|[^a-z0-9])tr\\-6s($|[^a-z0-9])"],"n":34},{"id":"mg-roland-tr-8s","manufacturer":"Roland","model":"TR-8S","match":["(^|[^a-z0-9])tr\\-8s($|[^a-z0-9])"],"n":55},{"id":"mg-roland-vp-03","manufacturer":"Roland","model":"VP-03","match":["(^|[^a-z0-9])vp\\-03($|[^a-z0-9])"],"n":31},{"id":"mg-siel-dk-80","manufacturer":"SIEL","model":"DK 80","match":["(^|[^a-z0-9])dk[ _-]?80($|[^a-z0-9])"],"n":47},{"id":"mg-sequential-fourm","manufacturer":"Sequential","model":"Fourm","match":["(^|[^a-z0-9])fourm($|[^a-z0-9])"],"n":91},{"id":"mg-sequential-pro-3","manufacturer":"Sequential","model":"Pro 3","match":["(^|[^a-z0-9])pro[ _-]?3($|[^a-z0-9])"],"n":107},{"id":"mg-sleepy-circuits-hypno","manufacturer":"Sleepy Circuits","model":"Hypno","match":["(^|[^a-z0-9])hypno($|[^a-z0-9])"],"n":49},{"id":"mg-studio-electronics-atc-1","manufacturer":"Studio Electronics","model":"ATC-1","match":["(^|[^a-z0-9])atc\\-1($|[^a-z0-9])"],"n":34},{"id":"mg-studio-electronics-se-1x","manufacturer":"Studio Electronics","model":"SE-1X","match":["(^|[^a-z0-9])se\\-1x($|[^a-z0-9])"],"n":50},{"id":"mg-tc-electronic-d-two","manufacturer":"TC Electronic","model":"D-TWO","match":["(^|[^a-z0-9])d\\-two($|[^a-z0-9])"],"n":43},{"id":"mg-teenage-engineering-op-xy","manufacturer":"Teenage Engineering","model":"OP-XY","match":["(^|[^a-z0-9])op\\-xy($|[^a-z0-9])"],"n":61},{"id":"mg-yamaha-nsx-1","manufacturer":"Yamaha","model":"NSX-1","match":["(^|[^a-z0-9])nsx\\-1($|[^a-z0-9])"],"n":26},{"id":"mg-chase-bliss-mood","manufacturer":"Chase Bliss","model":"MOOD","match":["(^|[^a-z0-9])mood($|[^a-z0-9])"],"n":12},{"id":"mg-dave-smith-instruments-ob-6","manufacturer":"Dave Smith Instruments","model":"OB-6","match":["(^|[^a-z0-9])ob\\-6($|[^a-z0-9])"],"n":44},{"id":"mg-expert-sleepers-fh-2","manufacturer":"Expert Sleepers","model":"FH-2","match":["(^|[^a-z0-9])fh\\-2($|[^a-z0-9])"],"n":119},{"id":"mg-gem-rp-x","manufacturer":"GEM","model":"rp-x","match":["(^|[^a-z0-9])rp\\-x($|[^a-z0-9])"],"n":20},{"id":"mg-kiviak-instruments-wofi","manufacturer":"Kiviak Instruments","model":"WoFi","match":["(^|[^a-z0-9])wofi($|[^a-z0-9])"],"n":128},{"id":"mg-melbourne-instruments-nina","manufacturer":"Melbourne Instruments","model":"Nina","match":["(^|[^a-z0-9])nina($|[^a-z0-9])"],"n":35},{"id":"mg-modor-nf-1","manufacturer":"Modor","model":"NF-1","match":["(^|[^a-z0-9])nf\\-1($|[^a-z0-9])"],"n":104},{"id":"mg-moog-muse","manufacturer":"Moog","model":"Muse","match":["(^|[^a-z0-9])muse($|[^a-z0-9])"],"n":102},{"id":"mg-neuzeit-instruments-drop","manufacturer":"Neuzeit Instruments","model":"Drop","match":["(^|[^a-z0-9])drop($|[^a-z0-9])"],"n":53},{"id":"mg-neuzeit-instruments-warp","manufacturer":"Neuzeit Instruments","model":"Warp","match":["(^|[^a-z0-9])warp($|[^a-z0-9])"],"n":125},{"id":"mg-norand-mono","manufacturer":"Norand","model":"Mono","match":["(^|[^a-z0-9])mono($|[^a-z0-9])"],"n":29},{"id":"mg-novation-nova","manufacturer":"Novation","model":"Nova","match":["(^|[^a-z0-9])nova($|[^a-z0-9])"],"n":110},{"id":"mg-oto-machines-fx-boum","manufacturer":"OTO Machines FX","model":"BOUM","match":["(^|[^a-z0-9])boum($|[^a-z0-9])"],"n":13},{"id":"mg-oberheim-ob-6","manufacturer":"Oberheim","model":"OB-6","match":["(^|[^a-z0-9])ob\\-6($|[^a-z0-9])"],"n":109},{"id":"mg-roland-d-05","manufacturer":"Roland","model":"D-05","match":["(^|[^a-z0-9])d\\-05($|[^a-z0-9])"],"n":5},{"id":"mg-roland-mx-1","manufacturer":"Roland","model":"MX-1","match":["(^|[^a-z0-9])mx\\-1($|[^a-z0-9])"],"n":55},{"id":"mg-roland-tb-3","manufacturer":"Roland","model":"TB-3","match":["(^|[^a-z0-9])tb\\-3($|[^a-z0-9])"],"n":13},{"id":"mg-roland-tr-8","manufacturer":"Roland","model":"TR-8","match":["(^|[^a-z0-9])tr\\-8($|[^a-z0-9])"],"n":50},{"id":"mg-strymon-deco","manufacturer":"Strymon","model":"Deco","match":["(^|[^a-z0-9])deco($|[^a-z0-9])"],"n":21},{"id":"mg-tasty-chips-gr-1","manufacturer":"Tasty Chips","model":"GR-1","match":["(^|[^a-z0-9])gr\\-1($|[^a-z0-9])"],"n":36},{"id":"mg-teenage-engineering-op-1","manufacturer":"Teenage Engineering","model":"OP-1","match":["(^|[^a-z0-9])op\\-1($|[^a-z0-9])"],"n":4},{"id":"mg-teenage-engineering-op-z","manufacturer":"Teenage Engineering","model":"OP-Z","match":["(^|[^a-z0-9])op\\-z($|[^a-z0-9])"],"n":48},{"id":"mg-yamaha-an1x","manufacturer":"Yamaha","model":"AN1x","match":["(^|[^a-z0-9])an1x($|[^a-z0-9])"],"n":73},{"id":"mg-yamaha-rm1x","manufacturer":"Yamaha","model":"RM1x","match":["(^|[^a-z0-9])rm1x($|[^a-z0-9])"],"n":33},{"id":"mg-cyma-alt","manufacturer":"Cyma","model":"ALT","match":[],"n":5},{"id":"mg-cyma-rnd","manufacturer":"Cyma","model":"RND","match":[],"n":6},{"id":"mg-headrush-mx5","manufacturer":"HeadRush","model":"MX5","match":[],"n":25},{"id":"mg-meris-lvx","manufacturer":"Meris","model":"LVX","match":[],"n":106},{"id":"mg-moog-one","manufacturer":"Moog","model":"One","match":[],"n":356},{"id":"mg-nonlinear-labs-c15","manufacturer":"Nonlinear Labs","model":"C15","match":[],"n":8},{"id":"mg-oto-machines-fx-bam","manufacturer":"OTO Machines FX","model":"BAM","match":[],"n":12},{"id":"mg-oto-machines-fx-bim","manufacturer":"OTO Machines FX","model":"BIM","match":[],"n":20},{"id":"mg-roland-p-6","manufacturer":"Roland","model":"P-6","match":[],"n":40},{"id":"mg-roland-s-1","manufacturer":"Roland","model":"S-1","match":[],"n":54},{"id":"mg-dirtywave-m8","manufacturer":"Dirtywave","model":"M8","match":[],"n":128},{"id":"mg-gs-music-e7","manufacturer":"GS Music","model":"e7","match":[],"n":88},{"id":"mg-korg-m3","manufacturer":"KORG","model":"M3","match":[],"n":75},{"id":"mg-korg-r3","manufacturer":"KORG","model":"R3","match":[],"n":127},{"id":"mg-torso-electronics-s4","manufacturer":"Torso Electronics","model":"S4","match":[],"n":128},{"id":"mg-torso-electronics-t1","manufacturer":"Torso Electronics","model":"T1","match":[],"n":14},{"id":"mg-waldorf-m","manufacturer":"Waldorf","model":"M","match":[],"n":46}];

// MIDI Gear's device library. One entry per device; adding a device is adding an entry here.
//
//   id, manufacturer, model     who it is
//   match                        regular expressions tried against LUNA's MIDI port name
//   channel                      default MIDI channel, 0-15 (the unit's channel 1 is 0)
//   programs                     { count, first: 0|1 (how the unit numbers them), names?, bank? }
//   sections                     [{ title, color, params: [{ id, label, msg, values?, format?, default? }] }]
//   status                       'tested' once checked on the real unit, else 'draft'
//   source                       where the MIDI details come from
// logic.js explains `msg`, `values` and `format`.


// Units whose MIDI chart is not in the dataset yet: program change for now, and MIDI learn for
// their controls. Each says what is known; fill in its controls once checked on the real unit.
const pcOnly = (id, manufacturer, model, match, note, programs = { count: 128, first: 1 }) => ({
  id, manufacturer, model, match, channel: 0, status: 'draft', programs, sections: [],
  note: `${note} Program change only for now: use Learn a control to add its knobs.`,
});

const ONOFF = [{ label: 'Off', value: 0 }, { label: 'On', value: 127 }];
const cc = (id, label, n, extra = {}) => ({ id, label, msg: { type: 'cc', cc: n }, ...extra });

// Zoom 9150 owner's manual, Utility mode 3-2/3-3 and MIDI implementation (defaults listed;
// each number can be changed on the unit). Program change follows the unit's program change map;
// in Direct mode bank 0 is USER and bank 1 PRESET.
const ZOOM_9150 = {
  id: 'zoom-9150', manufacturer: 'Zoom', model: 'Valve DSP 9150', match: ['9150'], channel: 0, status: 'draft',
  source: 'Zoom 9150 owner’s manual (MIDI Assign defaults, MIDI implementation)',
  note: 'CC numbers are the unit’s defaults (Utility 3-2, 3-3). Real-time modulation (RTM) uses CC 1-31 as set in each patch: learn those. 99 USER + 99 PRESET patches. Which patch each program number calls depends on the unit’s program change map (Utility 2-3/2-4): check it in the studio.',
  programs: { count: 99, first: 1 },
  sections: [
    { title: 'Output', color: '#7fb6ff', params: [
      cc('vol', 'Volume', 7, { default: 100 }),
      cc('mute', 'Mute', 80, { options: ONOFF }),
      cc('bypass', 'Bypass all', 91, { options: ONOFF }),
    ] },
    { title: 'Modules on/off', color: '#ffb35c', params: [
      cc('ext1', 'EXT1 loop', 70, { options: ONOFF }),
      cc('pre', 'Preamp', 72, { options: ONOFF }),
      cc('eq', 'EQ', 73, { options: ONOFF }),
      cc('mod', 'Modulation', 75, { options: ONOFF }),
      cc('dly', 'Delay', 76, { options: ONOFF }),
      cc('rev', 'Reverb', 77, { options: ONOFF }),
      cc('ext2', 'EXT2 loop', 78, { options: ONOFF }),
    ] },
  ],
};

// Yamaha SPX2000 owner's manual, "MIDI Control Change Parameter Assignment Table": the CC numbers
// change the parameters of the effect that is loaded, so each effect type has its own section.
// Use the section of the effect you have loaded; the others move other parameters.
const spx = (type, color, names) => ({
  title: type, color,
  params: names.map(([n, label]) => cc(`${type.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${n}`, label, n)),
});
const SPX2000 = {
  id: 'yamaha-spx2000', manufacturer: 'Yamaha', model: 'SPX2000', match: ['spx'], channel: 0, status: 'draft', pickSection: true,
  source: 'Yamaha SPX2000 owner’s manual, MIDI Control Change Parameter Assignment Table and preset list',
  note: 'Pick the effect that is loaded on the unit: CC 1-31 move that effect’s parameters. Set it up once on the unit, UTILITY > MIDI: over USB set PORT GENERAL to USB 1 (it is MIDI, the DIN sockets, from the factory), set the channel to this one or OMNI, and in RECEIVE turn on PGM CHANGE and CTL CHANGE. Program change follows its PGM CHANGE table (A-C); the names are the presets P01-P97 in order, so they match while program 1 calls P01. Not mapped yet: Reverb, Early ref., delays, chorus, phaser, pitch and the Rev+/Rev-> combinations (the table in the PDF does not read cleanly).',
  programs: { count: 128, first: 1, names: ["REV-X LARGE HALL", "REV-X MED HALL", "REV-X SMALL HALL", "REV-X TINY HALL", "REV-X WARM HALL", "REV-X BRITE HALL", "REV-X HUGE HALL", "AMBIENCE", "STEREO HALL", "VOCAL CHAMBER", "BRIGHT HALL", "BREATHY REVERB", "CONCERT HALL", "REVERB FLANGE", "REVERB STAGE", "REV-X VOCAL PLT", "REV-X BRIGHT PLT", "REV-X SNARE PLT", "VOCAL PLATE", "ECHO ROOM 1", "ECHO ROOM 2", "PRESENCE REVERB", "ARENA", "THIN PLATE", "OLD PLATE", "DARK PLATE", "REV-X CHAMBER", "REV-X WOOD ROOM", "REV-X WARM ROOM", "REV-X LARGE ROOM", "REV-X MED ROOM", "REV-X SMALL ROOM", "REV-X SLAP ROOM", "FAT REFLECTIONS", "BIG SNARE", "BAMBOO ROOM", "REFLECTIONS", "STONE ROOM", "CONCRETE ROOM", "REVERSE PURPLE", "FULL METAL GATE", "REVERSE GATE", "DRUM MACH. AMB S", "DRUM MACH. AMB L", "ELECT.SNR PLATE", "MONO DELAY", "120 BPM MONO DDL", "120 BPM X-DDL", "STEREO DELAY", "DELAY L,C,R", "KARAOKE ECHO", "GOOD OL P.CHANGE", "VOCAL SHIFT", "STEREO PITCH", "PITCH SLAP", "HALO COMB", "GRUMPY FLUTTER", "ROGER ON THE 12", "BOTTOM WHACKER", "VOICE DOUBLER", "SYMPHONIC", "REV+SYMPHONIC", "DETUNE CHORUS", "CHORUS & REVERB", "BASS CHORUS", "STEREO PHASING", "CLASSY GLASSY", "SILKY SWEEP", "UP DOWN FLANGE", "TREMOLO", "ROTARY SPEAKER", "AUTO PAN", "PHASER", "RING MODULATION", "MOD FILTER", "DYNA FLANGE", "DYNA PHASER", "DYNA FILTER", "M. BAND DYNA", "MULTI FILTER", "FILTERED VOICE", "DISTORTION", "AMP SIMULATOR", "DIST->FLANGE", "DIST->DELAY", "REV->CHORUS", "REV+FLANGE", "REV->SYMPHONIC", "REV->PAN", "DELAY+ER 1", "DELAY+ER 2", "DELAY->ER 1", "DELAY->ER 2", "DELAY+REV", "DELAY->REV", "RESO DRONE", "FREEZE"] },
  sections: [
    spx('REV-X', '#7fb6ff', [[1, 'Rev time'], [2, 'Ini. delay'], [3, 'Hi ratio'], [4, 'Lo ratio'], [5, 'Diffusion'], [6, 'Room size'], [7, 'Decay'], [8, 'Lo freq'], [9, 'HPF'], [10, 'LPF'], [11, 'Out level'], [31, 'Mix bal.']]),
    spx('Stereo reverb', '#9ad1c4', [[1, 'Rev time'], [2, 'Rev type'], [3, 'Ini. delay'], [4, 'Hi ratio'], [5, 'Lo ratio'], [6, 'Diffusion'], [7, 'Density'], [8, 'HPF'], [9, 'LPF'], [10, 'E/R bal.'], [11, 'Out level'], [31, 'Mix bal.']]),
    spx('Echo', '#ffb35c', [[1, 'Delay L'], [2, 'Delay R'], [3, 'FB delay L'], [4, 'FB delay R'], [5, 'FB gain L'], [6, 'FB gain R'], [7, 'L→R FB gain'], [8, 'R→L FB gain'], [9, 'Hi ratio'], [10, 'HPF'], [11, 'LPF'], [12, 'Sync'], [13, 'Note L'], [14, 'Note R'], [15, 'Note FB L'], [16, 'Note FB R'], [17, 'Out level'], [31, 'Mix bal.']]),
    spx('Flanger', '#c9a2ff', [[1, 'Freq'], [2, 'Depth'], [3, 'Mod. delay'], [4, 'FB gain'], [5, 'Wave'], [6, 'Lo shelf F'], [7, 'Lo shelf G'], [8, 'EQ F'], [9, 'EQ G'], [10, 'EQ Q'], [11, 'Hi shelf F'], [12, 'Hi shelf G'], [13, 'Sync'], [14, 'Note'], [15, 'Out level'], [31, 'Mix bal.']]),
    spx('Ring mod', '#ff8a8a', [[1, 'Source'], [2, 'Osc freq'], [3, 'Direction'], [4, 'FM freq'], [5, 'FM depth'], [6, 'Sync'], [7, 'Note FM'], [8, 'Out level'], [31, 'Mix bal.']]),
    spx('Dynamic filter', '#e6d36b', [[1, 'Source'], [2, 'Sense'], [3, 'Direction'], [4, 'Decay'], [5, 'Type'], [6, 'Offset'], [7, 'Resonance'], [8, 'Out level'], [31, 'Mix bal.']]),
    spx('Rotary', '#c9a2ff', [[1, 'Rotate'], [2, 'Speed'], [3, 'Slow'], [4, 'Fast'], [5, 'Drive'], [6, 'Accel'], [7, 'Low'], [8, 'High'], [31, 'Mix bal.']]),
    spx('Distortion', '#ff8a8a', [[1, 'Dist type'], [2, 'Drive'], [3, 'Master'], [4, 'Tone'], [5, 'Noise gate'], [31, 'Mix bal.']]),
    spx('Amp simulator', '#ff8a8a', [[1, 'Amp type'], [2, 'Dist type'], [3, 'Drive'], [4, 'Master'], [5, 'Bass'], [6, 'Middle'], [7, 'Treble'], [8, 'Cab depth'], [9, 'EQ F'], [10, 'EQ G'], [11, 'EQ Q'], [12, 'Noise gate'], [31, 'Mix bal.']]),
    spx('Multi filter', '#e6d36b', [[1, 'Type 1'], [2, 'Type 2'], [3, 'Type 3'], [4, 'Freq 1'], [5, 'Freq 2'], [6, 'Freq 3'], [7, 'Level 1'], [8, 'Level 2'], [9, 'Level 3'], [10, 'Reso 1'], [11, 'Reso 2'], [12, 'Reso 3'], [31, 'Mix bal.']]),
    spx('Multi-band dynamics', '#9ad1c4', [[1, 'Low gain'], [2, 'Mid gain'], [3, 'Hi gain'], [4, 'Presence'], [5, 'Exp thresh'], [6, 'Exp ratio'], [7, 'Exp release'], [8, 'Exp bypass'], [9, 'Comp thresh'], [10, 'Comp ratio'], [11, 'Comp release'], [12, 'Comp attack'], [13, 'Comp knee'], [14, 'Comp bypass'], [15, 'Lim thresh'], [16, 'Lim release'], [17, 'Lim attack'], [18, 'Lim knee'], [19, 'Lim bypass'], [20, 'Lookahead'], [21, 'L-M xover'], [22, 'M-H xover'], [23, 'Slope'], [24, 'Ceiling'], [31, 'Mix bal.']]),
    spx('Delay + reverb', '#7fd18b', [[1, 'Delay L'], [2, 'Delay R'], [3, 'FB delay'], [4, 'FB gain'], [5, 'Delay hi'], [6, 'HPF'], [7, 'LPF'], [8, 'Dly/rev'], [9, 'Ini. delay'], [10, 'Rev time'], [11, 'Rev hi'], [12, 'Diffusion'], [13, 'Density'], [14, 'Sync'], [15, 'Note L'], [16, 'Note R'], [17, 'Note FB'], [18, 'Out level'], [31, 'Mix bal.']]),
    spx('Delay -> reverb', '#7fd18b', [[1, 'Delay L'], [2, 'Delay R'], [3, 'FB delay'], [4, 'FB gain'], [5, 'Delay hi'], [6, 'HPF'], [7, 'LPF'], [8, 'Delay bal.'], [9, 'Ini. delay'], [10, 'Rev time'], [11, 'Rev hi'], [12, 'Diffusion'], [13, 'Density'], [14, 'Sync'], [15, 'Note L'], [16, 'Note R'], [17, 'Note FB'], [18, 'Out level'], [31, 'Mix bal.']]),
    spx('Freeze', '#b0b0b0', [[1, 'Rec mode'], [2, 'Rec delay'], [3, 'Trigger level'], [4, 'Trigger mask'], [5, 'Play mode'], [6, 'Start'], [8, 'End'], [10, 'Loop'], [12, 'Loop num'], [13, 'Pitch'], [14, 'Fine'], [15, 'MIDI trigger'], [16, 'Out level'], [31, 'Mix bal.']]),
  ],
};

// Avid Eleven Rack User Guide v8.0.4, chapter 11 "Controlling Eleven Rack with MIDI".
// Switches: 0-63 off, 64-127 on. The amp knobs' CCs are the same for every amp model, but what
// each knob does depends on the model (e.g. Plexi: 13 Presence, 14 Bass, 15 Middle, 16 Treble).
// MOD, FX1 and FX2 knobs follow the effect loaded in each slot (knob 1-6 of that effect).
const sw = (id, label, n) => cc(id, label, n, { options: [{ label: 'Off', value: 0, max: 63 }, { label: 'On', value: 127 }] });
const knobs = (pfx, ccs) => ccs.map((n, i) => cc(`${pfx}${i + 1}`, `Knob ${i + 1}`, n));
// Amp models as the chapter 11 tables list them, with what each amp CC does on that model
// (CC 13, 14, 15, 16, 21, 10, 112, 3, 84, 24, 22, 23, 45 = Amp knobs 1-13 here).
const ER_AMP_CC = { 13: 'amp1', 14: 'amp2', 15: 'amp3', 16: 'amp4', 21: 'amp5', 10: 'amp6', 112: 'amp7', 3: 'amp8', 84: 'amp9', 24: 'amp10', 22: 'amp11', 23: 'amp12', 45: 'amp13' };
const erAmp = (label, pairs) => ({ label, labels: Object.fromEntries(pairs.map(([n, l]) => [ER_AMP_CC[n], l])) });
const NG = (a, b) => [[a, 'Gate thresh'], [b, 'Gate release']];
const ER_AMPS = [
  erAmp('Tweed Lux', [[13, 'Tone'], [14, 'Inst volume'], [15, 'Mic volume'], ...NG(16, 21)]),
  erAmp('Tweed Bass', [[13, 'Presence'], [14, 'Middle'], [15, 'Bass'], [16, 'Treble'], [21, 'Bright vol'], [10, 'Normal vol'], ...NG(112, 3)]),
  erAmp('Black Panel Lux Vibrato', [[13, 'Volume'], [14, 'Treble'], [15, 'Bass'], [16, 'Vib speed'], [21, 'Vib sync'], [10, 'Vib intensity'], [112, 'Vibrato on'], ...NG(3, 84)]),
  erAmp('Black Panel Lux Normal', [[13, 'Volume'], [14, 'Treble'], [15, 'Bass'], [16, 'Vib speed'], [21, 'Vib sync'], [10, 'Vib intensity'], ...NG(3, 84)]),
  erAmp('AC Hi Boost', [[13, 'Normal vol'], [14, 'Brilliant vol'], [15, 'Bass'], [16, 'Treble'], [21, 'Cut'], [10, 'Trem speed'], [112, 'Trem sync'], [3, 'Trem depth'], [22, 'Tremolo on'], ...NG(84, 24)]),
  erAmp('Black Panel Duo', [[13, 'Volume'], [14, 'Treble'], [15, 'Middle'], [16, 'Bass'], [21, 'Bright'], [10, 'Vib speed'], [112, 'Vib sync'], [3, 'Vib intensity'], [22, 'Vibrato on'], ...NG(84, 24)]),
  erAmp('Plexiglas 100W', [[13, 'Presence'], [14, 'Bass'], [15, 'Middle'], [16, 'Treble'], [21, 'Volume 1'], [10, 'Volume 2'], ...NG(112, 3)]),
  erAmp('Lead 800 100W', [[13, 'Presence'], [14, 'Bass'], [15, 'Middle'], [16, 'Treble'], [10, 'Preamp vol'], [21, 'Master vol'], ...NG(112, 3)]),
  erAmp('M-2 Lead', [[13, 'Volume'], [14, 'Treble'], [15, 'Bass'], [16, 'Middle'], [21, 'Drive'], [10, 'Master'], [112, 'Bright'], [3, 'Presence'], ...NG(84, 24)]),
  erAmp('SL-100 Drive', [[13, 'Preamp'], [14, 'Bass'], [15, 'Middle'], [16, 'Treble'], [21, 'Presence'], [10, 'Master'], [112, 'Mod'], ...NG(3, 84)]),
  erAmp('SL-100 Crunch', [[13, 'Preamp'], [14, 'Bass'], [15, 'Middle'], [16, 'Treble'], [21, 'Presence'], [10, 'Master'], [112, 'Bright'], ...NG(3, 84)]),
  erAmp('SL-100 Clean', [[13, 'Preamp'], [14, 'Bass'], [15, 'Middle'], [16, 'Treble'], [21, 'Presence'], [10, 'Master'], [112, 'Bright'], ...NG(3, 84)]),
  erAmp('Treadplate Modern', [[13, 'Master'], [14, 'Presence'], [15, 'Bass'], [16, 'Middle'], [21, 'Treble'], [10, 'Gain'], ...NG(112, 3)]),
  erAmp('Treadplate Vintage', [[13, 'Master'], [14, 'Presence'], [15, 'Bass'], [16, 'Middle'], [21, 'Treble'], [10, 'Gain'], ...NG(112, 3)]),
  erAmp('DC Modern Crunch', [[13, 'Gain'], [14, 'Bass'], [15, 'Middle'], [16, 'Treble'], [21, 'Presence'], [10, 'Master'], [112, 'Bright'], [3, 'Trem speed'], [84, 'Trem sync'], [24, 'Trem depth'], [45, 'Tremolo on'], ...NG(23, 22)]),
  erAmp('DC Vintage Overdrive', [[13, 'Gain'], [14, 'Bass'], [15, 'Middle'], [16, 'Treble'], [21, 'Presence'], [10, 'Master'], [112, 'Bright'], [3, 'Trem speed'], [84, 'Trem sync'], [24, 'Trem depth'], [45, 'Tremolo on'], ...NG(23, 22)]),
].map((o, i) => ({ ...o, value: i }));
// A chooser kept only here: the Eleven Rack does not take its amp or effect model over MIDI.
const localPick = (id, label, opts) => ({ id, label, variant: true, msg: { type: 'local' }, noRecall: true, options: opts.map((o, i) => ({ ...o, value: i })) });
const slotLabels = (pfx, names) => Object.fromEntries(names.map((n, i) => [`${pfx}${i + 1}`, n]));
const ER_MODS = (pfx) => [
  { label: 'C1 Chorus/Vibrato', labels: slotLabels(pfx, ['Chorus', 'Rate', 'Sync', 'Depth', 'Chorus/Vibrato']) },
  { label: 'Flanger', labels: slotLabels(pfx, ['Pre-delay', 'Depth', 'Rate', 'Sync', 'Feedback']) },
  { label: 'Orange Phaser', labels: slotLabels(pfx, ['Rate', 'Sync']) },
  { label: 'Roto Speaker', labels: slotLabels(pfx, ['Speed', 'Balance', 'Type']) },
  { label: 'Vibe Phaser', labels: slotLabels(pfx, ['Volume', 'Depth', 'Rate', 'Sync', 'Chorus/Vibrato']) },
];
const ER_FX = (pfx) => [...ER_MODS(pfx),
  { label: 'Graphic EQ', labels: slotLabels(pfx, ['100 Hz', '370 Hz', '800 Hz', '2 kHz', '3.25 kHz', 'Output']) },
  { label: 'Gray Compressor', labels: slotLabels(pfx, ['Sustain', 'Level']) },
];
const vary = (list) => list.map((p) => ({ ...p, vary: true }));
const ELEVEN_RACK = {
  id: 'avid-eleven-rack', manufacturer: 'Avid', model: 'Eleven Rack', match: ['eleven ?rack(?! ?external)'], channel: 0, status: 'draft',
  source: 'Eleven Rack User Guide v8.0.4, chapter 11 (MIDI CC tables)',
  note: 'Rigs by program change; bank CC 32: 0 = User rigs, 1 = Factory rigs. The Eleven Rack does not say over MIDI which amp or effect a rig uses: pick them in each block and its knobs take their names (kept with the session). Use the “Eleven Rack Rig” port; “Eleven Rack External” is its MIDI DIN pass-through.',
  programs: { count: 104, first: 1, bank: { lsb: 0 } },
  sections: [
    { title: 'Rig', color: '#7fb6ff', params: [
      cc('rigvol', 'Rig volume', 17), cc('ampout', 'Amp output', 92),
      sw('amp', 'Amp on', 111), sw('cab', 'Cab/mic on', 71), sw('tuner', 'Tuner', 69),
      cc('tap', 'Tap tempo', 64, { trigger: true, value: 127 }),
    ] },
    { title: 'Amp', color: '#ffb35c', params: [
      localPick('ampmodel', 'Amp model', ER_AMPS),
      ...vary([...knobs('amp', [13, 14, 15, 16, 21, 10]),
        cc('amp7', 'Knob 7', 112), cc('amp8', 'Knob 8', 3), cc('amp9', 'Knob 9', 84), cc('amp10', 'Knob 10', 24), cc('amp11', 'Knob 11', 22), cc('amp12', 'Knob 12', 23), cc('amp13', 'Knob 13', 45)]),
    ] },
    { title: 'Distortion', color: '#ff8a8a', params: [sw('dist', 'On', 25),
      localPick('distmodel', 'Pedal', [
        { label: 'Black Op Distortion', labels: { dist1: 'Distortion', dist2: 'Cut', dist3: 'Volume' } },
        { label: 'Green JRC Overdrive', labels: { dist1: 'Drive', dist2: 'Tone', dist3: 'Level' } },
        { label: 'Tri-Knob Fuzz', labels: { dist1: 'Volume', dist2: 'Sustain', dist3: 'Tone' } },
      ]),
      ...vary([cc('dist1', 'Knob 1', 27), cc('dist2', 'Knob 2', 78), cc('dist3', 'Knob 3', 79)])] },
    { title: 'Wah', color: '#e6d36b', params: [sw('wah', 'On', 43), cc('wahpos', 'Position', 4)] },
    { title: 'Modulation', color: '#c9a2ff', params: [sw('mod', 'On', 50), localPick('modmodel', 'Effect', ER_MODS('mod')), ...vary(knobs('mod', [61, 52, 53, 54, 57]))] },
    { title: 'FX1', color: '#9ad1c4', params: [sw('fx1', 'On', 63), localPick('fx1model', 'Effect', ER_FX('fx1')), ...vary(knobs('fx1', [20, 42, 60, 77, 116, 117]))] },
    { title: 'FX2', color: '#9ad1c4', params: [sw('fx2', 'On', 86), localPick('fx2model', 'Effect', ER_FX('fx2')), ...vary(knobs('fx2', [113, 114, 115, 96, 97, 98]))] },
    { title: 'Delay', color: '#7fd18b', params: [
      sw('dly', 'On', 28), cc('dlytime', 'Delay', 62), cc('dlysync', 'Sync', 33), cc('dlymix', 'Mix', 85), cc('dlyfb', 'Feedback', 35),
      cc('dlyin', 'Input / rec level', 87), cc('dlymod', 'Mod / head', 34), cc('dlydepth', 'Depth / wow', 48), sw('dlynoise', 'Noise / hiss', 55), sw('dlyexp', 'Expanded delay', 49),
    ] },
    { title: 'Reverb', color: '#7fb6ff', params: [sw('rev', 'On', 36), cc('revmix', 'Mix', 18), cc('revdecay', 'Decay', 38), cc('revtone', 'Tone', 40), cc('revpre', 'Pre-delay', 39), cc('revtype', 'Type', 76)] },
    { title: 'FX loop', color: '#b0b0b0', params: [sw('loop', 'On', 107), cc('loopsend', 'Send', 19), cc('loopret', 'Return', 108), cc('loopmix', 'Mix', 88)] },
    { title: 'Pedals', color: '#ffb35c', params: [sw('volped', 'Volume pedal on', 75), cc('volpos', 'Volume pedal', 7), cc('multifx', 'Multi FX pedal', 11)] },
  ],
};

// Lexicon MX200 owner's manual (p. 37): "CC Mapping" and MIDI implementation chart; program list p. 40-41.
// Program change 0-98 = programs 1-99; bank CC 32: 0 = Factory, 1 = User.
// The 32 effects in front-panel order: 16 reverbs, 6 delays, 2 dbx dynamics, 8 modulation.
// Knob names from the manual's "control values" tables (p. 16-22). Effect type is sent as its
// value: 31 for the first (Small Hall) down to 0 for the last (Detune), checked on the unit.
const MXR = (n, k3 = 'Liveliness', k2 = 'Decay') => [n, ['Pre delay', k2, k3]];
const MX_EFFECTS = [
  MXR('Small Hall'), MXR('Large Hall'), MXR('Small Plate'), MXR('Large Plate'), MXR('Room'), MXR('Chamber'),
  MXR('Gated', 'Diffusion'), MXR('Reverse', 'Diffusion'), MXR('Vocal Hall'), MXR('Vocal Plate'), MXR('Drum Hall'), MXR('Drum Plate'),
  MXR('Ambience', 'Liveliness', 'Shape'), MXR('Studio'), MXR('Arena'), MXR('Spring', 'Boing'),
  ['Studio Delay', ['Time range', 'Feedback', 'Duck thresh']], ['Digital Delay', ['Time range', 'Feedback', 'Duck thresh']],
  ['Tape Delay', ['Time range', 'Feedback', 'Smear']], ['Pong Delay', ['Time range', 'Feedback', 'Tap ratio']],
  ['Mod Delay', ['Time range', 'Feedback', 'Mod depth']], ['Reverse Delay', ['Time range', 'Feedback', 'Smear']],
  ['De-Esser', ['Ratio', 'Freq range', 'Bandwidth']], ['Compressor', ['Threshold', 'Ratio', 'Makeup gain']],
  ['Chorus', ['Speed', 'Depth', 'Voices']], ['Flanger', ['Speed', 'Depth', 'Regeneration']], ['Phaser', ['Speed', 'Depth', 'Regeneration']],
  ['Tremolo/Pan', ['Speed', 'Depth', 'Phase']], ['Rotary', ['Speed', 'Doppler', 'Stereo spread']], ['Vibrato', ['Speed', 'Depth', 'Phase']],
  ['Pitch Shift', ['Shift amount', 'Down/up', 'Cutoff']], ['Detune', ['Left shift', 'Right shift', 'Stereo spread']],
];
const mxTypes = (n) => MX_EFFECTS.map(([label, k], i) => ({ label, value: 31 - i, labels: { [`p${n}k1`]: k[0], [`p${n}k2`]: k[1], [`p${n}k3`]: k[2] } }));
const MX200_PROC = (n, b) => ({
  title: `Processor ${n}`, color: n === 1 ? '#7fd18b' : '#ff8a8a', params: [
    cc(`p${n}type`, 'Effect', b, { variant: true, options: mxTypes(n) }),
    cc(`p${n}byp`, 'Bypass', b + 1, { options: [{ label: 'Off', value: 0, max: 63 }, { label: 'On', value: 127 }] }),
    cc(`p${n}k1`, 'Knob 1', b + 2, { vary: true }),
    cc(`p${n}k2`, 'Knob 2', b + 3, { vary: true }),
    cc(`p${n}k3`, 'Knob 3', b + 4, { vary: true }),
    cc(`p${n}tap`, 'Tempo', b + 5, { trigger: true }),
    cc(`p${n}mix`, 'Mix', n === 1 ? 26 : 27),
  ],
});
const MX200 = {
  id: 'lexicon-mx200', manufacturer: 'Lexicon', model: 'MX200', match: ['mx ?200'], channel: 0, status: 'draft',
  source: 'Lexicon MX200 owner’s manual, CC Mapping and MIDI implementation chart (p. 37), program list (p. 40-41)',
  note: 'Receives on channel 1 by default (Store + Audition → Ch). Program 1-99 by program change; this profile calls the factory bank (CC 32 = 0). Knobs 1-3 do what the front-panel knobs do for the loaded effect. Over USB its port is “Lexicon MX200 Control”: close MX-Edit first. To confirm in the studio: that picking a routing here selects that same one on the unit.',
  programs: { count: 99, first: 1, bank: { lsb: 0 }, names: ["BIG POP VOCAL", "POP VOCALS", "RETROVERB", "CHORUS + PLATE", "VOCAL HALL+PLATE", "EXTRA ROOMY", "TUNED ROOM", "ECHOVERB", "QUICKIE", "ACOUSTIC CHAMBER", "AMBIENT CHAMBER", "ACOUSTIC BLISS", "GUITAR WORLD", "SPRINGTIME", "GIANT SNARE", "SMOOTH DRM PLATE", "RICH DRUM HALL", "BIG TIME", "VOICE OF EVIL", "WAYBACK MACHINE", "BIG VOCAL VERB", "TWO ROOMS", "BIG EASY", "NASHVILLE", "LA-LA LAND", "SMOOTH VOCALS", "COMPRESSED VOX", "NO \"S\" VOCALS", "DE-ESSER+COMPR", "COMPRESSOR", "DE-ESSER", "STUDIO DELAY", "60'S DELAY", "SLAPBACK", "DELAY + VERB", "VOCAL CHORUS", "CHORAL HALL", "TAPE CHOURUS", "CORE US", "DOUBLE TRACKS", "SHIFTED ROOM", "LIKE THAT!", "PLATE + HALL", "VOCAL + INST 1", "VOCAL + INST 2", "VOCAL + INST 3", "GET SMALL", "ALIVE N' KICKING", "MUY GRANDE", "BIGGER BAND", "TAPS", "TAP CHAMBER", "SPACED OUT", "DUAL HALLS", "TRIED AND TRUE", "MORE & MORE", "SPRING STUDIO", "HIT ME", "PRECISION DELAY", "MODULATED DELAY", "ROCK LEAD", "PONG VERB", "MOD-U-VERB", "ROTO-VERB", "ROTARY", "HAM 'N EGGS", "VIBROLUX", "SIDE BY SIDE", "WOBBLERS", "RHODES PANNER", "BREWED AWAKENING", "JET FLANGE", "PHASE GATE", "PHASED PLATE", "PHAME", "PHASER TASER", "DUALING GUITARS", "THE LOW DOWN", "AND THEN SOME", "SQUISHED KICK", "GATED SNARE", "SNARE DELAY", "DRUM DELAY", "DRUM ECHO", "TEMPO GATE", "FLANGE DRUMS", "TOM-TOM", "SNARE + TOMS", "DRUM PLATE/HALL", "VIBRATO", "VIBRA-SLAP", "SPIN CYCLE", "ROLE REVERSAL", "GET SOME", "REWIND", "BACK AT YA", "DELAY WARS", "PITCH OUT", "HUH?"] },
  sections: [
    MX200_PROC(1, 12),
    MX200_PROC(2, 19),
    { title: 'Routing', color: '#7fb6ff', params: [cc('routing', 'Routing', 28, { options: ['Dual Mono', 'Cascade', 'Dual Stereo', 'Mono Split'].map((label, i) => ({ label, value: i })) })] },
  ],
};

// Yamaha EMP700 operation manual: MIDI SETUP / PGM CHANGE (p. 15), MIDI CONTROL and Controller Assign (p. 16-19),
// preset list (p. 59-63), MIDI data format and implementation chart (Add-1..8).
// It has no fixed CC map: two "controllers" listen to the CC numbers chosen in UTILITY > MIDI CONTROL (1-31, 64-95),
// and each program decides which parameter each controller moves (ASSIGN key, MIN-MAX range).
const EMP700 = {
  id: 'yamaha-emp700', manufacturer: 'Yamaha', model: 'EMP700', match: ['emp ?700'], channel: 0, status: 'draft',
  source: 'Yamaha EMP700 operation manual (MIDI SETUP, MIDI CONTROL, Controller Assign, MIDI data format)',
  note: 'Set it up once on the unit: UTILITY > MIDI CONTROL, controller 1 = CC 12 and controller 2 = CC 13. Then, in each program, press ASSIGN and pick the parameter each controller moves (any parameter marked MIDI in the manual: reverb time, mix, delay, speed, depth…). Program change calls the memory set in the bank’s PGM CHANGE table (UTILITY > MIDI PGM CHANGE); the names here are the presets P00-P90 in order, so they match if program 1 calls P00. Program change is ignored while ASSIGN mode is open.',
  programs: { count: 128, first: 1, names: ["P00 Initial Data", "P01 MEDIUM HALL REV", "P02 LARGE HALL REV", "P03 DYNAMIC HALL REV", "P04 TIGHT ROOM REV", "P05 DEEP ROOM REV", "P06 LARGE ROOM REV", "P07 OPEN AMBIENCE", "P08 COMPACT AMBIENCE", "P09 GATE REVERB", "P10 BRIGHT PLATE REV", "P11 LONG PLATE REV", "P12 DUAL COMPRESSOR", "P13 STEREO PHASER", "P14 STEREO ENHANCER", "P15 SERENE CHORUS", "P16 SWEET SYMPHONIC", "P17 BIG TOM & SNARE", "P18 SPACIOUS BASS", "P19 DAMP HEADS", "P20 LIVE ROOM", "P21 PERCUSSION REV", "P22 HOUSE DRUM REV", "P23 SHARP SNARE", "P24 SNARE ROOM", "P25 CRISP ER", "P26 DOUBLE DEPTH", "P27 LOW REFLECTIONS", "P28 RICOCHET SNARE", "P29 CANNED SNARE", "P30 WAH PERCUSSION", "P31 FAT VOCAL ER", "P32 FAT VOCAL ER+EQ", "P33 WARM VOCAL REV", "P34 ROCK 'N ROLL!", "P35 STRAIGHT VOCAL", "P36 DOUBLE REVERB", "P37 VOCAL PLATE", "P38 DOUBLE PLATE", "P39 VOCAL SPREADER", "P40 VOCAL DOUBLER", "P41 LONG VOCAL REV", "P42 FLANGE REVERB", "P43 ANSWER REVERB", "P44 PAD ENHANCER", "P45 PAD REVERB", "P46 STRING REVERB", "P47 MOD REVERB", "P48 BRASS ATTACK", "P49 SHORT ATTACK", "P50 BRASS ER", "P51 PHASE ORGAN", "P52 FULL ORGAN", "P53 SQUEEZE ORGAN", "P54 SHIMMER PIANO", "P55 WIDE PIANO", "P56 PIANO DELAY", "P57 SPINNING PIANO", "P58 BRITE PIANO REV", "P59 SYNTH SWIRL", "P60 SYNTH VIBRATO", "P61 SYNTH PHASE", "P62 RHYTHMIC MOD", "P63 SOLAR WIND", "P64 HYPER MOD", "P65 MODULATED DELAY", "P66 ROADS REVERB", "P67 SLOW PAN", "P68 LONG DELAY", "P69 FLANGED FLANGE", "P70 ECCENTRIC REVERB", "P71 RESONANT BASS", "P72 GLITTER REVERB", "P73 LIQUID PHASE", "P74 ATTACK SOFTENER", "P75 CHAPEL REVERB", "P76 SYNTH SOLO", "P77 SYNTH SOLO DELAY", "P78 AFTER DELAY", "P79 BASIC BASS", "P80 SLAPPER", "P81 SUBTLE RHYTHM", "P82 SOLID DRIVE", "P83 BOUNCE WOW", "P84 SPIRAL STAIRS", "P85 ESCALATOR", "P86 TEMPO 120", "P87 METAL PERCUSSION", "P88 BOOM ROOM", "P89 SINGLE GATE REV", "P90 MULTI FLAM"] },
  sections: [
    { title: 'Controllers', color: '#7fb6ff', params: [
      cc('ctrl1', 'Controller 1', 12),
      cc('ctrl2', 'Controller 2', 13),
    ] },
  ],
};

// DigiTech Vx400 user's guide: CC Parameter List and Factory Preset List (appendix, p. 35-36).
// Presets 1-40 are user copies of the factory presets 41-80. The manual gives no value scaling: on/off is sent as 0/127.
const vxSw = (id, label, n) => cc(id, label, n, { options: [{ label: 'Off', value: 0 }, { label: 'On', value: 127 }] });
const VX400 = {
  id: 'digitech-vx400', manufacturer: 'DigiTech', model: 'Vx400', match: ['vx ?400', 'digitech usb'], channel: 0, status: 'draft',
  source: 'DigiTech Vx400 user’s guide, CC Parameter List and Factory Preset List',
  note: 'Its MIDI runs over USB only (port “DigiTech USB Control” or similar). Presets 1-40 are user, 41-80 factory. The CC numbers come from the manual; how each value maps to its range is to confirm in the studio. Drum samples play from MIDI notes on channel 10 (36 kick, 38 snare, 42 closed hat, 46 open hat).',
  programs: { count: 80, first: 1, names: ["Vocal Delay (user)", "Monster (user)", "50's Slapback Delay (user)", "Grunge Vocal (user)", "Thicken (user)", "Vocal Plate (user)", "Wah Voice (user)", "Vibrato (user)", "Tube Mic Preamp (user)", "Oh Yeah! (user)", "Breathy (user)", "5th Up Pitch Shift (user)", "Telephone (user)", "Alvin (user)", "Strobovoice (user)", "Rich Detune (user)", "Lo-Fi (user)", "Phased Pong (user)", "Compressed (user)", "Dark Force (user)", "Wizard (user)", "Warm Tube Delay (user)", "Distorted Tremolo (user)", "Karaoke Delay (user)", "Mars Man (user)", "Whammy Man (user)", "Big Verb (user)", "Distorted Delay (user)", "Helium (user)", "Cyborg (user)", "Billy Goat (user)", "Invaders (user)", "Megaphone (user)", "Chorus Verb (user)", "Wiggly (user)", "Monster Pong (user)", "Robot (user)", "Stutterer (user)", "Pixelator (user)", "Space Reverb (user)", "Vocal Delay", "Monster", "50's Slapback Delay", "Grunge Vocal", "Thicken", "Vocal Plate", "Wah Voice", "Vibrato", "Tube Mic Preamp", "Oh Yeah!", "Breathy", "5th Up Pitch Shift", "Telephone", "Alvin", "Strobovoice", "Rich Detune", "Lo-Fi", "Phased Pong", "Compressed", "Dark Force", "Wizard", "Warm Tube Delay", "Distorted Tremolo", "Karaoke Delay", "Mars Man", "Whammy Man", "Big Verb", "Distorted Delay", "Helium", "Cyborg", "Billy Goat", "Invaders", "Megaphone", "Chorus Verb", "Wiggly", "Monster Pong", "Robot", "Stutterer", "Pixelator", "Space Reverb"] },
  sections: [
    { title: 'Mic model', color: '#7fb6ff', params: [vxSw('mic', 'On', 12), cc('micsrc', 'Source mic', 13), cc('micmodel', 'Model', 14)] },
    { title: 'Compressor and gate', color: '#9ad1c4', params: [vxSw('comp', 'Comp on', 15), cc('comptype', 'Amount', 16), cc('compgain', 'Gain', 17), vxSw('gate', 'Gate on', 28), cc('gateth', 'Gate threshold', 29)] },
    { title: 'Voice', color: '#c9a2ff', params: [vxSw('voice', 'On', 18), cc('voicetype', 'Type', 19), cc('voicep1', 'Param 1', 20), cc('voicep2', 'Param 2', 21), cc('voicelvl', 'Level', 22), cc('voicebyp', 'Bypass level', 23)] },
    { title: 'EQ', color: '#e6d36b', params: [cc('eqbass', 'Bass', 25), cc('eqmid', 'Mid', 26), cc('eqmidf', 'Mid freq', 24), cc('eqtreb', 'Treble', 27)] },
    { title: 'Effect', color: '#ffb35c', params: [vxSw('fx', 'On', 30), cc('fxtype', 'Type', 31), cc('fxp1', 'Param 1', 32), cc('fxp2', 'Param 2', 33), cc('fxlvl', 'Level / mix', 34)] },
    { title: 'Delay', color: '#7fd18b', params: [vxSw('dly', 'On', 35), cc('dlytype', 'Type', 36), cc('dlytime', 'Time', 37), cc('dlyfb', 'Feedback', 38), cc('dlylvl', 'Level', 39)] },
    { title: 'Reverb', color: '#7fb6ff', params: [vxSw('rvb', 'On', 40), cc('rvbtype', 'Type', 41), cc('rvbdamp', 'Damping', 42), cc('rvbdecay', 'Decay', 43), cc('rvblvl', 'Level', 44)] },
    { title: 'Pedal and master', color: '#b0b0b0', params: [cc('pedal', 'Pedal position', 4), cc('master', 'Master level', 7), cc('p1a', 'Pedal 1 assign', 45), cc('p1min', 'Pedal 1 min', 46), cc('p1max', 'Pedal 1 max', 47), cc('p2a', 'Pedal 2 assign', 48), cc('p2min', 'Pedal 2 min', 49), cc('p2max', 'Pedal 2 max', 50), cc('p3a', 'Pedal 3 assign', 51), cc('p3min', 'Pedal 3 min', 52), cc('p3max', 'Pedal 3 max', 53)] },
    { title: 'Setup (global)', color: '#b0b0b0', params: [cc('insroute', 'Instrument route', 75, { noRecall: true }), cc('lineroute', 'Line in route', 76, { noRecall: true }), cc('usb1', 'USB 1-2 source', 77, { noRecall: true }), cc('usb2', 'USB 3-4 source', 78, { noRecall: true }), cc('outroute', 'Output mode', 79, { noRecall: true }), cc('usb1lvl', 'USB 1-2 level', 80, { noRecall: true }), cc('usb2lvl', 'USB 3-4 level', 81, { noRecall: true }), cc('usbmix', 'USB playback mix', 82, { noRecall: true })] },
  ],
};

// DigiTech Vocalist VHM5 manual: program list (p. 16-17), Utility > MIDI parameters and CC Assignments (p. 19-21),
// MIDI implementation chart (p. 44). It has no fixed CC map: in Utility > CC Assignments you pick which CC edits
// each parameter (e.g. Vibrato Depth by CC 1). Program change 0-255 = programs 1-256 (remappable).
const VHM5 = {
  id: 'digitech-vhm5', manufacturer: 'DigiTech', model: 'Vocalist VHM5', match: ['vhm'], channel: 0, status: 'draft',
  source: 'DigiTech Vocalist VHM5 manual (program list, MIDI parameters, CC Assignments, MIDI chart)',
  note: 'Programs 1-128 are editable, 129-256 the factory copies (256 = bypass). Program change above 128 needs the unit’s MIDI program map. MIDI notes or chords on the Key Change channel pick the key and variation (Utility > MIDI Parameters > Key Change from). Controls: assign them on the unit in Utility > CC Assignments (for example Vibrato Depth to CC 1), then learn them here.',
  programs: { count: 128, first: 1, names: ["Barber Shop", "Gospel", "Thick 3 part", "Full Harmony", "Jazz Harmony", "AutoPitchCorrect", "4 Voice Vocoder", "DJ Voices", "Vocal Unisons", "Happy Birthday", "Folk Harmony", "Thick 2 part", "Gregorian Chant", "Bach-Solo on the", "Hip BarberShop", "Push Note n Talk", "Chord 2 above", "Chord 2 above", "Chord 1abv1bel C", "Chord 1abv1bel C", "Chord 2 below", "Chord 2 below", "Chord 1abv1bel O", "Chord 1abv1bel O", "Chord 3 above", "Chord 3 above", "Chord 2abv 1bel", "Chord 2abv 1bel", "Chord 1abv 2bel", "Chord 1abv 2bel", "Chord 3 below", "Chord 3 below", "Chord 3abv 1bel", "Chord 3abv 1bel", "Chord 2abv 2bel", "Chord 2abv 2bel", "Chord 1abv 3bel", "Chord 1abv 3bel", "2 above and Bass", "1abv 1bel Bass C", "2 below and Bass", "1abv 1bel Bass O", "1abv 2bel n Bass", "Fixed Chords", "Fixed Chords", "BassFixed Chords", "BassFixed Chords", "1 Voice Vocoder", "2 Voice Vocoder", "Manual PitchCor", "Choral Unisons", "Computer Voices", "Monsters", "Carpenters", "Beach Boys", "1940s", "Mancini 5 part", "Freshmen", "Mamas and Papas", "Supremes", "Chromatics Above", "Chromatics Below", "Chromatics Mixed", "Diatonics 2nd Up", "Diatonics 2nd Dn", "Diatonics 3rd Up", "Diatonics 3rd Dn", "Diatonics 4th Up", "Diatonics 4th Dn", "Diatonics 5th Up", "Diatonics 5th Dn", "Diatonics 6th Up", "Diatonics 6th Dn", "Diatonics 7th Up", "Diatonics 7th Dn", "Diatonic 1-3-5", "Diatonic 5-1-3", "Diatonic 3-5-1", "Diatonic 3-1-5", "Diatonic 1-3-6", "Diatonic 6-1-3", "Diatonic 3-6-1", "Diatonic 3-1-6", "Diatonic 1-3-7", "Diatonic 7-1-3", "Diatonic 3-7-1", "Diatonic 3-1-7", "Diatonic 1-4-5", "Diatonic 5-1-4", "Diatonic 4-5-1", "Diatonic 4-1-5", "Diatonic 1-4-6", "Diatonic 6-1-4", "Diatonic 4-6-1", "Diatonic 4-1-6", "Diatonic 1-4-7", "Diatonic 7-1-4", "Diatonic 4-7-1", "Diatonic 4-1-7", "Diatonic 1-5-7", "Diatonic 7-1-5", "Diatonic 5-7-1", "Diatonic 5-1-7", "Diatonic 1-2-4", "Diatonic 4-1-2", "Diatonic 2-4-1", "Diatonic 2-1-4", "Diatonic 1-2-5", "Diatonic 5-1-2", "Diatonic 2-5-1", "Diatonic 2-1-5", "Diatonic 1-2-6", "Diatonic 6-1-2", "Diatonic 2-6-1", "Diatonic 2-1-6", "Diatonic 1-2-7", "Diatonic 7-1-2", "Diatonic 2-7-1", "Diatonic 2-1-7", "Diat 1-2-3-5-6", "Diat 5-6-1-2-3", "Diat 2-6-1-3-5", "Diat 2-5-1-3-6", "Diat 1-2-3-5-7", "Diat 5-7-1-2-3", "Diat 2-7-1-3-5", "Diat 2-5-1-3-7", "Empty Preset"] },
  sections: [],
};

// Program names read from the unit itself.
const JDXI_ADDR = { 'roland-jdxi-digital-1': [0x19, 0x01, 0x00, 0x00], 'roland-jdxi-digital-2': [0x19, 0x21, 0x00, 0x00], 'roland-jdxi-analog': [0x19, 0x42, 0x00, 0x00], 'roland-jdxi-drums': [0x19, 0x70, 0x00, 0x00] };
const withNames = (p) => {
  // Drum kits are bank 86/64, kits 1-33 (JD-Xi MIDI implementation); without the bank the kit does not change.
  if (p.id === 'roland-jdxi-drums') p = { ...p, programs: { ...p.programs, count: 33, bank: { msb: 86, lsb: 64 } } };
  if (JDXI_ADDR[p.id]) return { ...p, programs: { ...p.programs, nameRead: { kind: 'roland', model: [0, 0, 0, 0x0e], addr: JDXI_ADDR[p.id], len: 12 } } };
  if (p.id === 'arturia-microfreak') return { ...p, programs: { ...p.programs, nameRead: { kind: 'microfreak' } } };
  return p;
};

const PROFILES = [
  ...DATA_PROFILES.map(withNames),
  SPX2000,
  ZOOM_9150,
  ELEVEN_RACK,
  MX200,
  EMP700,
  VX400,
  VHM5,
  pcOnly('korg-a3', 'KORG', 'A3', ['\\ba3\\b'], 'Programs 1-100. Its effect parameters cannot be changed over MIDI: only program change (and a bulk dump from its Utility page).', { count: 100, first: 1 }),
  pcOnly('behringer-v-amp-2', 'Behringer', 'V-AMP 2', ['v-?amp'], 'Its controls answer CCs listed in Behringer’s MIDI table (gain, EQ, presence, effects).'),
  pcOnly('m-audio-venom', 'M-Audio', 'Venom', ['venom'], 'Synth; its knobs send and receive CCs that you can learn.'),
  pcOnly('art-digital-mpa-2', 'ART', 'Digital MPA II', ['\\bdigital ?mpa', '\\bmpa ?(ii|2)\\b'], 'Preamp with MIDI program change for its presets.'),
];

/** For a unit with no profile: program change and the controls learned from it. */
const GENERIC = {
  id: 'generic',
  manufacturer: '',
  model: 'MIDI device',
  match: [],
  channel: 0,
  status: 'tested',
  programs: { count: 128, first: 1 },
  sections: [],
};

// MIDI Gear strings in Catalan, French, German, Italian and Portuguese, and the guide strings in every language.
const I18N_MORE = {
"en": {
"beta": "Beta",
"winNote": "Not tested on Windows yet. If something fails, Alt-click the version number to copy a report and send it to fedetrillo@gmail.com.",
"help": "Quick guide",
"helpBtn": "Guide",
"tNext": "Next",
"tBack": "Back",
"tSkip": "Skip",
"tDone": "Got it",
"langT": "Choose your language",
"langX": "MIDI Gear and this short guide will use it.",
"g1t": "Your units",
"g1": "Every MIDI unit LUNA sees, with a dot that blinks when it sends something. × hides one (controllers and DAW surfaces start hidden); Panic silences them all and reconnects.",
"g2t": "Profile and programs",
"g2": "Profile ▾ picks the unit’s profile: search among 450 models, or + Add your hardware. Pick a program in the list; ✎ names it, and some units can send their names.",
"g3t": "Control it like a plugin",
"g3": "Turn the knobs and switches: each sends its message at once. Learn takes any control you move on the unit. Send all sends every value you see.",
"g4t": "Presets and sessions",
"g4": "Presets ▾ saves how the unit is set now and loads it with one click. Everything is saved with the session; turn on “Send to the units when the session opens” to get the sound back.",
"zt": "Always at hand",
"aboutT": "About MIDI Gear",
"about": "MIDI Gear is an independent project and is not affiliated with, endorsed by or sponsored by any of the hardware manufacturers named. All product names and trademarks belong to their respective owners and are used only to identify compatible devices.",
"z": "Open this guide again with the Guide button."
},
"es": {
"beta": "Beta",
"winNote": "Aún no se ha probado en Windows. Si algo falla, haz Alt + clic en el número de versión para copiar un informe y envíalo a fedetrillo@gmail.com.",
"help": "Guía rápida",
"helpBtn": "Guía",
"tNext": "Siguiente",
"tBack": "Atrás",
"tSkip": "Saltar",
"tDone": "Entendido",
"langT": "Elige tu idioma",
"langX": "MIDI Gear y esta guía lo usarán.",
"g1t": "Tus aparatos",
"g1": "Todos los aparatos MIDI que ve LUNA, con un punto que parpadea cuando envían algo. × oculta uno (los controladores y superficies DAW salen ocultos); Pánico los silencia todos y reconecta.",
"g2t": "Ficha y programas",
"g2": "Ficha ▾ elige la ficha del aparato: busca entre 450 modelos o + Añadir tu hardware. Elige un programa en la lista; ✎ le pone nombre, y algunos aparatos envían sus nombres.",
"g3t": "Contrólalo como un plugin",
"g3": "Mueve los mandos e interruptores: cada uno envía su mensaje al momento. Aprender recoge cualquier control que muevas en el aparato. Enviar todo manda todos los valores que ves.",
"g4t": "Presets y sesiones",
"g4": "Presets ▾ guarda cómo está ahora el aparato y lo carga con un clic. Todo se guarda con la sesión; activa «Enviar a los aparatos al abrir la sesión» para recuperar el sonido.",
"zt": "Siempre a mano",
"aboutT": "Sobre MIDI Gear",
"about": "MIDI Gear es un proyecto independiente y no está afiliado, respaldado ni patrocinado por ninguno de los fabricantes de hardware mencionados. Todos los nombres de productos y marcas pertenecen a sus respectivos propietarios y se usan solo para identificar los aparatos compatibles.",
"z": "Vuelve a abrir esta guía con el botón Guía."
},
"ca": {
"_name": "Català",
"recall": "Enviar als aparells en obrir la sessió",
"devices": "Aparells",
"none": "LUNA no veu cap aparell MIDI amb sortida MIDI. Connecta’l o encén-lo i apareixerà aquí.",
"noOut": "Aquest dispositiu no té sortida MIDI, així que no es pot controlar.",
"program": "Programa",
"prev": "Programa anterior",
"next": "Programa següent",
"sendAll": "Enviar-ho tot",
"sentAll": "Enviats {n} missatges a {u}",
"channel": "Canal",
"profile": "Fitxa",
"generic": "Encara sense fitxa: aprèn els seus controls",
"draft": "esborrany",
"learn": "Aprendre",
"learning": "Mou un comandament a l’aparell…",
"learned": "Après: CC {cc}",
"learnedT": "Apresos",
"remove": "Oblidar aquest control",
"rename": "Canviar el nom",
"reset": "Tornar al valor desat",
"sent": "{p} → {v}",
"got": "A l’aparell: {p} → {v}",
"saved": "Desat amb la sessió",
"notSaved": "Obre una sessió per desar-hi aquests ajustos",
"recalled": "Ajustos de la sessió enviats a {n} aparell(s)",
"failed": "Error: {e}",
"waiting": "Esperant LUNA…",
"report": "Informe copiat",
"libraryNote": "Biblioteca: {n} fitxes. Un aparell sense fitxa funciona amb MIDI learn.",
"noControls": "Aquesta fitxa encara no té controls.",
"unknownVal": "sense llegir",
"brand": "Marca",
"model": "Model",
"noProfile": "— sense fitxa —",
"addDevice": "+ Afegir el teu maquinari",
"editDevice": "Editar aquest maquinari",
"copyDevice": "Fer-ne la meva còpia",
"programs": "Programes",
"search": "Cercar…",
"renameProg": "Posar nom a aquest programa",
"presets": "Presets",
"savePreset": "+ Desar preset",
"presetName": "Nom del preset",
"presetSaved": "Preset «{n}» desat",
"presetLoaded": "«{n}» carregat",
"fav": "Preferit",
"unfav": "Treure de preferits",
"allPresets": "Tots els presets ▾",
"noPresets": "Desa com està ara l’aparell com a preset i torna’l a carregar amb un clic, com el preset d’un plugin.",
"edTitle": "El teu maquinari",
"edHelp": "Busca la taula d’implementació MIDI al manual de l’aparell (o a la web del fabricant) i copia’n aquí els controls, un per línia.",
"edFind": "Buscar la seva taula MIDI al web",
"edMatch": "El nom del port MIDI conté",
"edCount": "Programes",
"edFirst": "Numerats des de",
"edNames": "Noms dels programes (un per línia, opcional)",
"edControls": "Controls: Secció; Nom; número de CC (o NRPN msb lsb); mín; màx",
"edSave": "Desar",
"edCancel": "Cancel·lar",
"edDelete": "Esborrar aquest maquinari",
"edCopyJson": "Copiar com a text",
"edPasteJson": "Enganxar una fitxa compartida",
"edBad": "Línies que no entenc: {l}",
"edSaved": "{n} desat a la teva biblioteca",
"copied": "Copiat",
"pasteHere": "Enganxa aquí el text de la fitxa i prem Desar",
"readNames": "Llegir els noms de l’aparell",
"edUser": "teva",
"followProg": "Programa a l’aparell: {n}",
"panic": "Pànic",
"panicT": "Silencia tots els aparells i reconnecta el MIDI",
"panicked": "Pànic: notes apagades a {n} aparell(s) i MIDI reconnectat",
"hide": "Amagar",
"hidden": "Amagats ({n})",
"hideOff": "Amagar-los",
"show": "Mostrar",
"profileBtn": "Fitxa ▾",
"info": "Sobre aquest aparell",
"byCC": "fitxa per CC",
"byPC": "canvi de programa",
"bySx": "fitxa per SysEx",
"port": "Port",
"inNone": "Entrada MIDI: encara no ha arribat res",
"inNo": "Aquest LUNA no passa l’entrada MIDI als Add Ons: els canvis fets als aparells no es veuran aquí",
"inGot": "De {u}: {m}",
"reading": "Llegint noms… {i}/{n}",
"readDone": "Llegits {n} noms",
"readNone": "L’aparell no contesta (comprova que rep i envia SysEx)",
"stop": "Aturar",
"loaded": "Carregat a l’aparell",
"presetsBtn": "Presets ▾",
"noPresetsYet": "Encara no hi ha presets",
"parts": "Part",
"effect": "Efecte carregat",
"on": "On",
"off": "Off",
"nameThis": "✎ Posar nom a aquest programa",
"libLoading": "Carregant els seus controls…",
"fromGuide": "MIDI Guide · sense provar",
"searchModels": "Cercar entre {n} models…",
"whichModel": "Quin té carregat?",
"localHint": "Només posa nom als comandaments: aquest aparell no deixa canviar el model d’ampli o d’efecte per MIDI. Tria el que fa servir el teu rig.",
"beta": "Beta",
"winNote": "Encara no s’ha provat a Windows. Si alguna cosa falla, fes Alt + clic al número de versió per copiar un informe i envia’l a fedetrillo@gmail.com.",
"help": "Guia ràpida",
"helpBtn": "Guia",
"tNext": "Següent",
"tBack": "Enrere",
"tSkip": "Saltar",
"tDone": "Entesos",
"langT": "Tria el teu idioma",
"langX": "MIDI Gear i aquesta guia el faran servir.",
"g1t": "Els teus aparells",
"g1": "Tots els aparells MIDI que veu LUNA, amb un punt que parpelleja quan envien alguna cosa. × n’amaga un (els controladors i superfícies DAW surten amagats); Pànic els silencia tots i reconnecta.",
"g2t": "Fitxa i programes",
"g2": "Fitxa ▾ tria la fitxa de l’aparell: cerca entre 450 models o + Afegir el teu maquinari. Tria un programa a la llista; ✎ li posa nom, i alguns aparells envien els seus noms.",
"g3t": "Controla’l com un plugin",
"g3": "Mou els comandaments i interruptors: cadascun envia el seu missatge a l’instant. Aprendre recull qualsevol control que moguis a l’aparell. Enviar-ho tot envia tots els valors que veus.",
"g4t": "Presets i sessions",
"g4": "Presets ▾ desa com està ara l’aparell i el carrega amb un clic. Tot es desa amb la sessió; activa «Enviar als aparells en obrir la sessió» per recuperar el so.",
"zt": "Sempre a mà",
"aboutT": "Sobre MIDI Gear",
"about": "MIDI Gear és un projecte independent i no està afiliat, avalat ni patrocinat per cap dels fabricants de maquinari esmentats. Tots els noms de productes i marques pertanyen als seus propietaris respectius i s'utilitzen només per identificar els aparells compatibles.",
"z": "Torna a obrir aquesta guia amb el botó Guia.",
"del": "Esborrar"
},
"fr": {
"_name": "Français",
"recall": "Envoyer aux appareils à l’ouverture de la session",
"devices": "Appareils",
"none": "LUNA ne voit aucun appareil MIDI avec une sortie MIDI. Branchez-en un ou allumez-le, il apparaîtra ici.",
"noOut": "Cet appareil n’a pas de sortie MIDI, il ne peut donc pas être piloté.",
"program": "Programme",
"prev": "Programme précédent",
"next": "Programme suivant",
"sendAll": "Tout envoyer",
"sentAll": "{n} messages envoyés à {u}",
"channel": "Canal",
"profile": "Fiche",
"generic": "Pas encore de fiche : apprenez ses contrôles",
"draft": "brouillon",
"learn": "Apprendre",
"learning": "Tournez un bouton sur l’appareil…",
"learned": "Appris : CC {cc}",
"learnedT": "Appris",
"remove": "Oublier ce contrôle",
"rename": "Renommer",
"reset": "Revenir à la valeur enregistrée",
"sent": "{p} → {v}",
"got": "Sur l’appareil : {p} → {v}",
"saved": "Enregistré avec la session",
"notSaved": "Ouvrez une session pour y enregistrer ces réglages",
"recalled": "Réglages de la session envoyés à {n} appareil(s)",
"failed": "Erreur : {e}",
"waiting": "En attente de LUNA…",
"report": "Rapport copié",
"libraryNote": "Bibliothèque : {n} fiches. Un appareil sans fiche fonctionne avec le MIDI learn.",
"noControls": "Cette fiche n’a pas encore de contrôles.",
"unknownVal": "non lu",
"brand": "Marque",
"model": "Modèle",
"noProfile": "— sans fiche —",
"addDevice": "+ Ajouter votre matériel",
"editDevice": "Modifier ce matériel",
"copyDevice": "Faire ma propre copie",
"programs": "Programmes",
"search": "Rechercher…",
"renameProg": "Nommer ce programme",
"presets": "Presets",
"savePreset": "+ Enregistrer un preset",
"presetName": "Nom du preset",
"presetSaved": "Preset « {n} » enregistré",
"presetLoaded": "« {n} » chargé",
"fav": "Favori",
"unfav": "Retirer des favoris",
"allPresets": "Tous les presets ▾",
"noPresets": "Enregistrez le réglage actuel de l’appareil comme preset et rechargez-le en un clic, comme le preset d’un plugin.",
"edTitle": "Votre matériel",
"edHelp": "Cherchez le tableau d’implémentation MIDI dans le manuel de l’appareil (ou sur le site du fabricant) et copiez ici ses contrôles, un par ligne.",
"edFind": "Chercher son tableau MIDI sur le web",
"edMatch": "Le nom du port MIDI contient",
"edCount": "Programmes",
"edFirst": "Numérotés à partir de",
"edNames": "Noms des programmes (un par ligne, facultatif)",
"edControls": "Contrôles : Section ; Nom ; numéro de CC (ou NRPN msb lsb) ; min ; max",
"edSave": "Enregistrer",
"edCancel": "Annuler",
"edDelete": "Supprimer ce matériel",
"edCopyJson": "Copier en texte",
"edPasteJson": "Coller une fiche partagée",
"edBad": "Lignes non comprises : {l}",
"edSaved": "{n} enregistré dans votre bibliothèque",
"copied": "Copié",
"pasteHere": "Collez ici le texte de la fiche et appuyez sur Enregistrer",
"readNames": "Lire les noms depuis l’appareil",
"edUser": "à vous",
"followProg": "Programme sur l’appareil : {n}",
"panic": "Panique",
"panicT": "Coupe le son de tous les appareils et reconnecte le MIDI",
"panicked": "Panique : notes coupées sur {n} appareil(s), MIDI reconnecté",
"hide": "Masquer",
"hidden": "Masqués ({n})",
"hideOff": "Les masquer",
"show": "Afficher",
"profileBtn": "Fiche ▾",
"info": "À propos de cet appareil",
"byCC": "fiche par CC",
"byPC": "changement de programme",
"bySx": "fiche par SysEx",
"port": "Port",
"inNone": "Entrée MIDI : rien reçu pour l’instant",
"inNo": "Ce LUNA ne transmet pas l’entrée MIDI aux Add Ons : les changements faits sur les appareils n’apparaîtront pas ici",
"inGot": "De {u} : {m}",
"reading": "Lecture des noms… {i}/{n}",
"readDone": "{n} noms lus",
"readNone": "L’appareil ne répond pas (vérifiez qu’il reçoit et envoie du SysEx)",
"stop": "Arrêter",
"loaded": "Chargé sur l’appareil",
"presetsBtn": "Presets ▾",
"noPresetsYet": "Pas encore de presets",
"parts": "Partie",
"effect": "Effet chargé",
"on": "On",
"off": "Off",
"nameThis": "✎ Nommer ce programme",
"libLoading": "Chargement de ses contrôles…",
"fromGuide": "MIDI Guide · non vérifiée",
"searchModels": "Rechercher parmi {n} modèles…",
"whichModel": "Lequel est chargé ?",
"localHint": "Ne fait que nommer les boutons : cet appareil ne permet pas de changer de modèle d’ampli ou d’effet par MIDI. Choisissez celui de votre rig.",
"beta": "Bêta",
"winNote": "Pas encore testé sous Windows. En cas de problème, Alt-cliquez sur le numéro de version pour copier un rapport et envoyez-le à fedetrillo@gmail.com.",
"help": "Guide rapide",
"helpBtn": "Guide",
"tNext": "Suivant",
"tBack": "Retour",
"tSkip": "Passer",
"tDone": "Compris",
"langT": "Choisissez votre langue",
"langX": "MIDI Gear et ce guide l’utiliseront.",
"g1t": "Vos appareils",
"g1": "Tous les appareils MIDI que voit LUNA, avec un point qui clignote quand ils envoient quelque chose. × en masque un (contrôleurs et surfaces DAW sont masqués au départ) ; Panique les fait tous taire et reconnecte.",
"g2t": "Fiche et programmes",
"g2": "Fiche ▾ choisit la fiche de l’appareil : cherchez parmi 450 modèles ou + Ajouter votre matériel. Choisissez un programme dans la liste ; ✎ le nomme, et certains appareils envoient leurs noms.",
"g3t": "Pilotez-le comme un plugin",
"g3": "Tournez les boutons et les interrupteurs : chacun envoie son message aussitôt. Apprendre capte tout contrôle que vous bougez sur l’appareil. Tout envoyer envoie toutes les valeurs affichées.",
"g4t": "Presets et sessions",
"g4": "Presets ▾ enregistre le réglage actuel de l’appareil et le recharge en un clic. Tout est enregistré avec la session ; activez « Envoyer aux appareils à l’ouverture de la session » pour retrouver le son.",
"zt": "Toujours à portée",
"aboutT": "À propos de MIDI Gear",
"about": "MIDI Gear est un projet indépendant, ni affilié, ni approuvé, ni sponsorisé par aucun des fabricants de matériel cités. Tous les noms de produits et marques appartiennent à leurs propriétaires respectifs et ne servent qu'à identifier les appareils compatibles.",
"z": "Rouvrez ce guide avec le bouton Guide.",
"del": "Supprimer"
},
"de": {
"_name": "Deutsch",
"recall": "Beim Öffnen der Session an die Geräte senden",
"devices": "Geräte",
"none": "LUNA sieht kein MIDI-Gerät mit MIDI-Ausgang. Schließe eines an oder schalte es ein, dann erscheint es hier.",
"noOut": "Dieses Gerät hat keinen MIDI-Ausgang und lässt sich daher nicht steuern.",
"program": "Programm",
"prev": "Vorheriges Programm",
"next": "Nächstes Programm",
"sendAll": "Alles senden",
"sentAll": "{n} Nachrichten an {u} gesendet",
"channel": "Kanal",
"profile": "Profil",
"generic": "Noch kein Profil: lerne seine Regler",
"draft": "Entwurf",
"learn": "Lernen",
"learning": "Dreh einen Regler am Gerät…",
"learned": "Gelernt: CC {cc}",
"learnedT": "Gelernt",
"remove": "Diesen Regler vergessen",
"rename": "Umbenennen",
"reset": "Zurück zum gespeicherten Wert",
"sent": "{p} → {v}",
"got": "Am Gerät: {p} → {v}",
"saved": "Mit der Session gespeichert",
"notSaved": "Öffne eine Session, um diese Einstellungen darin zu speichern",
"recalled": "Session-Einstellungen an {n} Gerät(e) gesendet",
"failed": "Fehler: {e}",
"waiting": "Warte auf LUNA…",
"report": "Bericht kopiert",
"libraryNote": "Bibliothek: {n} Profile. Ein Gerät ohne Profil funktioniert mit MIDI Learn.",
"noControls": "Dieses Profil hat noch keine Regler.",
"unknownVal": "nicht gelesen",
"brand": "Hersteller",
"model": "Modell",
"noProfile": "— kein Profil —",
"addDevice": "+ Eigene Hardware hinzufügen",
"editDevice": "Diese Hardware bearbeiten",
"copyDevice": "Eigene Kopie anlegen",
"programs": "Programme",
"search": "Suchen…",
"renameProg": "Dieses Programm benennen",
"presets": "Presets",
"savePreset": "+ Preset speichern",
"presetName": "Preset-Name",
"presetSaved": "Preset „{n}“ gespeichert",
"presetLoaded": "„{n}“ geladen",
"fav": "Favorit",
"unfav": "Kein Favorit mehr",
"allPresets": "Alle Presets ▾",
"noPresets": "Speichere die aktuelle Einstellung des Geräts als Preset und lade sie mit einem Klick wieder, wie ein Plugin-Preset.",
"edTitle": "Deine Hardware",
"edHelp": "Suche die MIDI-Implementierungstabelle im Handbuch des Geräts (oder auf der Herstellerseite) und kopiere seine Regler hierher, einen pro Zeile.",
"edFind": "Seine MIDI-Tabelle im Web suchen",
"edMatch": "Name des MIDI-Ports enthält",
"edCount": "Programme",
"edFirst": "Nummeriert ab",
"edNames": "Programmnamen (einer pro Zeile, optional)",
"edControls": "Regler: Bereich; Name; CC-Nummer (oder NRPN msb lsb); min; max",
"edSave": "Speichern",
"edCancel": "Abbrechen",
"edDelete": "Diese Hardware löschen",
"edCopyJson": "Als Text kopieren",
"edPasteJson": "Geteiltes Profil einfügen",
"edBad": "Nicht verstandene Zeilen: {l}",
"edSaved": "{n} in deiner Bibliothek gespeichert",
"copied": "Kopiert",
"pasteHere": "Füge hier den Profiltext ein und drücke Speichern",
"readNames": "Namen vom Gerät lesen",
"edUser": "deins",
"followProg": "Programm am Gerät: {n}",
"panic": "Panik",
"panicT": "Alle Geräte stummschalten und MIDI neu verbinden",
"panicked": "Panik: Noten aus auf {n} Gerät(en), MIDI neu verbunden",
"hide": "Ausblenden",
"hidden": "Ausgeblendet ({n})",
"hideOff": "Ausblenden",
"show": "Zeigen",
"profileBtn": "Profil ▾",
"info": "Über dieses Gerät",
"byCC": "Profil per CC",
"byPC": "Programmwechsel",
"bySx": "Profil per SysEx",
"port": "Port",
"inNone": "MIDI-Eingang: noch nichts empfangen",
"inNo": "Dieses LUNA gibt den MIDI-Eingang nicht an Add Ons weiter: Änderungen an den Geräten erscheinen hier nicht",
"inGot": "Von {u}: {m}",
"reading": "Lese Namen… {i}/{n}",
"readDone": "{n} Namen gelesen",
"readNone": "Das Gerät antwortet nicht (prüfe, ob es SysEx empfängt und sendet)",
"stop": "Stopp",
"loaded": "Am Gerät geladen",
"presetsBtn": "Presets ▾",
"noPresetsYet": "Noch keine Presets",
"parts": "Part",
"effect": "Geladener Effekt",
"on": "On",
"off": "Off",
"nameThis": "✎ Dieses Programm benennen",
"libLoading": "Lade seine Regler…",
"fromGuide": "MIDI Guide · ungeprüft",
"searchModels": "In {n} Modellen suchen…",
"whichModel": "Welches ist geladen?",
"localHint": "Benennt nur die Regler: Dieses Gerät lässt Amp- oder Effektmodell nicht per MIDI wechseln. Wähle das, was dein Rig nutzt.",
"beta": "Beta",
"winNote": "Unter Windows noch nicht getestet. Wenn etwas nicht klappt, Alt-Klick auf die Versionsnummer, um einen Bericht zu kopieren, und an fedetrillo@gmail.com schicken.",
"help": "Kurzanleitung",
"helpBtn": "Anleitung",
"tNext": "Weiter",
"tBack": "Zurück",
"tSkip": "Überspringen",
"tDone": "Verstanden",
"langT": "Wähle deine Sprache",
"langX": "MIDI Gear und diese Anleitung verwenden sie.",
"g1t": "Deine Geräte",
"g1": "Jedes MIDI-Gerät, das LUNA sieht, mit einem Punkt, der blinkt, wenn es etwas sendet. × blendet eines aus (Controller und DAW-Oberflächen sind anfangs ausgeblendet); Panik schaltet alle stumm und verbindet neu.",
"g2t": "Profil und Programme",
"g2": "Profil ▾ wählt das Profil des Geräts: suche in 450 Modellen oder + Eigene Hardware hinzufügen. Wähle ein Programm in der Liste; ✎ benennt es, manche Geräte senden ihre Namen.",
"g3t": "Steuere es wie ein Plugin",
"g3": "Dreh Regler und schalte Schalter: jeder sendet seine Nachricht sofort. Lernen übernimmt jeden Regler, den du am Gerät bewegst. Alles senden schickt alle angezeigten Werte.",
"g4t": "Presets und Sessions",
"g4": "Presets ▾ speichert die aktuelle Einstellung des Geräts und lädt sie mit einem Klick. Alles wird mit der Session gespeichert; schalte „Beim Öffnen der Session an die Geräte senden“ ein, um den Sound zurückzuholen.",
"zt": "Immer zur Hand",
"aboutT": "Über MIDI Gear",
"about": "MIDI Gear ist ein unabhängiges Projekt und steht in keiner Verbindung zu den genannten Hardware-Herstellern, wird von ihnen weder unterstützt noch gesponsert. Alle Produktnamen und Marken gehören ihren jeweiligen Inhabern und dienen nur zur Kennzeichnung kompatibler Geräte.",
"z": "Öffne diese Anleitung wieder mit dem Button Anleitung.",
"del": "Löschen"
},
"it": {
"_name": "Italiano",
"recall": "Invia agli apparecchi all’apertura della sessione",
"devices": "Apparecchi",
"none": "LUNA non vede nessun apparecchio MIDI con uscita MIDI. Collegane uno o accendilo e apparirà qui.",
"noOut": "Questo dispositivo non ha uscita MIDI, quindi non si può controllare.",
"program": "Programma",
"prev": "Programma precedente",
"next": "Programma successivo",
"sendAll": "Invia tutto",
"sentAll": "Inviati {n} messaggi a {u}",
"channel": "Canale",
"profile": "Scheda",
"generic": "Ancora senza scheda: impara i suoi controlli",
"draft": "bozza",
"learn": "Impara",
"learning": "Muovi una manopola sull’apparecchio…",
"learned": "Imparato: CC {cc}",
"learnedT": "Imparati",
"remove": "Dimentica questo controllo",
"rename": "Rinomina",
"reset": "Torna al valore salvato",
"sent": "{p} → {v}",
"got": "Sull’apparecchio: {p} → {v}",
"saved": "Salvato con la sessione",
"notSaved": "Apri una sessione per salvarci queste impostazioni",
"recalled": "Impostazioni della sessione inviate a {n} apparecchio/i",
"failed": "Errore: {e}",
"waiting": "In attesa di LUNA…",
"report": "Report copiato",
"libraryNote": "Libreria: {n} schede. Un apparecchio senza scheda funziona con il MIDI learn.",
"noControls": "Questa scheda non ha ancora controlli.",
"unknownVal": "non letto",
"brand": "Marca",
"model": "Modello",
"noProfile": "— senza scheda —",
"addDevice": "+ Aggiungi il tuo hardware",
"editDevice": "Modifica questo hardware",
"copyDevice": "Fai una mia copia",
"programs": "Programmi",
"search": "Cerca…",
"renameProg": "Dai un nome a questo programma",
"presets": "Preset",
"savePreset": "+ Salva preset",
"presetName": "Nome del preset",
"presetSaved": "Preset «{n}» salvato",
"presetLoaded": "«{n}» caricato",
"fav": "Preferito",
"unfav": "Togli dai preferiti",
"allPresets": "Tutti i preset ▾",
"noPresets": "Salva come è impostato ora l’apparecchio come preset e ricaricalo con un clic, come il preset di un plugin.",
"edTitle": "Il tuo hardware",
"edHelp": "Cerca la tabella di implementazione MIDI nel manuale dell’apparecchio (o sul sito del produttore) e copia qui i suoi controlli, uno per riga.",
"edFind": "Cerca la sua tabella MIDI sul web",
"edMatch": "Il nome della porta MIDI contiene",
"edCount": "Programmi",
"edFirst": "Numerati da",
"edNames": "Nomi dei programmi (uno per riga, facoltativo)",
"edControls": "Controlli: Sezione; Nome; numero CC (o NRPN msb lsb); min; max",
"edSave": "Salva",
"edCancel": "Annulla",
"edDelete": "Elimina questo hardware",
"edCopyJson": "Copia come testo",
"edPasteJson": "Incolla una scheda condivisa",
"edBad": "Righe non comprese: {l}",
"edSaved": "{n} salvato nella tua libreria",
"copied": "Copiato",
"pasteHere": "Incolla qui il testo della scheda e premi Salva",
"readNames": "Leggi i nomi dall’apparecchio",
"edUser": "tua",
"followProg": "Programma sull’apparecchio: {n}",
"panic": "Panico",
"panicT": "Silenzia tutti gli apparecchi e ricollega il MIDI",
"panicked": "Panico: note spente su {n} apparecchio/i, MIDI ricollegato",
"hide": "Nascondi",
"hidden": "Nascosti ({n})",
"hideOff": "Nascondili",
"show": "Mostra",
"profileBtn": "Scheda ▾",
"info": "Su questo apparecchio",
"byCC": "scheda via CC",
"byPC": "cambio programma",
"bySx": "scheda via SysEx",
"port": "Porta",
"inNone": "Ingresso MIDI: non è ancora arrivato nulla",
"inNo": "Questo LUNA non passa l’ingresso MIDI agli Add On: le modifiche fatte sugli apparecchi non si vedranno qui",
"inGot": "Da {u}: {m}",
"reading": "Lettura nomi… {i}/{n}",
"readDone": "Letti {n} nomi",
"readNone": "L’apparecchio non risponde (verifica che riceva e invii SysEx)",
"stop": "Ferma",
"loaded": "Caricato sull’apparecchio",
"presetsBtn": "Preset ▾",
"noPresetsYet": "Ancora nessun preset",
"parts": "Parte",
"effect": "Effetto caricato",
"on": "On",
"off": "Off",
"nameThis": "✎ Dai un nome a questo programma",
"libLoading": "Caricamento dei controlli…",
"fromGuide": "MIDI Guide · non verificata",
"searchModels": "Cerca tra {n} modelli…",
"whichModel": "Quale è caricato?",
"localHint": "Dà solo il nome alle manopole: questo apparecchio non permette di cambiare modello di ampli o effetto via MIDI. Scegli quello del tuo rig.",
"beta": "Beta",
"winNote": "Non ancora testato su Windows. Se qualcosa non va, Alt-clic sul numero di versione per copiare un report e invialo a fedetrillo@gmail.com.",
"help": "Guida rapida",
"helpBtn": "Guida",
"tNext": "Avanti",
"tBack": "Indietro",
"tSkip": "Salta",
"tDone": "Capito",
"langT": "Scegli la tua lingua",
"langX": "MIDI Gear e questa guida la useranno.",
"g1t": "I tuoi apparecchi",
"g1": "Ogni apparecchio MIDI che LUNA vede, con un punto che lampeggia quando invia qualcosa. × ne nasconde uno (controller e superfici DAW partono nascosti); Panico li zittisce tutti e ricollega.",
"g2t": "Scheda e programmi",
"g2": "Scheda ▾ sceglie la scheda dell’apparecchio: cerca tra 450 modelli o + Aggiungi il tuo hardware. Scegli un programma nella lista; ✎ gli dà un nome, e alcuni apparecchi inviano i loro nomi.",
"g3t": "Controllalo come un plugin",
"g3": "Muovi manopole e interruttori: ognuno invia subito il suo messaggio. Impara cattura qualsiasi controllo che muovi sull’apparecchio. Invia tutto manda tutti i valori che vedi.",
"g4t": "Preset e sessioni",
"g4": "Preset ▾ salva come è impostato ora l’apparecchio e lo ricarica con un clic. Tutto si salva con la sessione; attiva «Invia agli apparecchi all’apertura della sessione» per ritrovare il suono.",
"zt": "Sempre a portata di mano",
"aboutT": "Informazioni su MIDI Gear",
"about": "MIDI Gear è un progetto indipendente e non è affiliato, approvato né sponsorizzato da nessuno dei produttori di hardware citati. Tutti i nomi di prodotti e i marchi appartengono ai rispettivi proprietari e sono usati solo per identificare i dispositivi compatibili.",
"z": "Riapri questa guida con il pulsante Guida.",
"del": "Elimina"
},
"pt": {
"_name": "Português",
"recall": "Enviar aos aparelhos ao abrir a sessão",
"devices": "Aparelhos",
"none": "O LUNA não vê nenhum aparelho MIDI com saída MIDI. Liga um ou acende-o e aparecerá aqui.",
"noOut": "Este dispositivo não tem saída MIDI, por isso não pode ser controlado.",
"program": "Programa",
"prev": "Programa anterior",
"next": "Programa seguinte",
"sendAll": "Enviar tudo",
"sentAll": "Enviadas {n} mensagens para {u}",
"channel": "Canal",
"profile": "Ficha",
"generic": "Ainda sem ficha: aprende os seus controlos",
"draft": "rascunho",
"learn": "Aprender",
"learning": "Mexe num botão no aparelho…",
"learned": "Aprendido: CC {cc}",
"learnedT": "Aprendidos",
"remove": "Esquecer este controlo",
"rename": "Mudar o nome",
"reset": "Voltar ao valor guardado",
"sent": "{p} → {v}",
"got": "No aparelho: {p} → {v}",
"saved": "Guardado com a sessão",
"notSaved": "Abre uma sessão para guardar nela estas definições",
"recalled": "Definições da sessão enviadas para {n} aparelho(s)",
"failed": "Erro: {e}",
"waiting": "À espera do LUNA…",
"report": "Relatório copiado",
"libraryNote": "Biblioteca: {n} fichas. Um aparelho sem ficha funciona com MIDI learn.",
"noControls": "Esta ficha ainda não tem controlos.",
"unknownVal": "não lido",
"brand": "Marca",
"model": "Modelo",
"noProfile": "— sem ficha —",
"addDevice": "+ Adicionar o teu hardware",
"editDevice": "Editar este hardware",
"copyDevice": "Fazer a minha cópia",
"programs": "Programas",
"search": "Procurar…",
"renameProg": "Dar nome a este programa",
"presets": "Presets",
"savePreset": "+ Guardar preset",
"presetName": "Nome do preset",
"presetSaved": "Preset «{n}» guardado",
"presetLoaded": "«{n}» carregado",
"fav": "Favorito",
"unfav": "Tirar dos favoritos",
"allPresets": "Todos os presets ▾",
"noPresets": "Guarda como está agora o aparelho como preset e volta a carregá-lo com um clique, como o preset de um plugin.",
"edTitle": "O teu hardware",
"edHelp": "Procura a tabela de implementação MIDI no manual do aparelho (ou no site do fabricante) e copia aqui os seus controlos, um por linha.",
"edFind": "Procurar a tabela MIDI na web",
"edMatch": "O nome da porta MIDI contém",
"edCount": "Programas",
"edFirst": "Numerados a partir de",
"edNames": "Nomes dos programas (um por linha, opcional)",
"edControls": "Controlos: Secção; Nome; número de CC (ou NRPN msb lsb); mín; máx",
"edSave": "Guardar",
"edCancel": "Cancelar",
"edDelete": "Apagar este hardware",
"edCopyJson": "Copiar como texto",
"edPasteJson": "Colar uma ficha partilhada",
"edBad": "Linhas que não percebo: {l}",
"edSaved": "{n} guardado na tua biblioteca",
"copied": "Copiado",
"pasteHere": "Cola aqui o texto da ficha e carrega em Guardar",
"readNames": "Ler os nomes do aparelho",
"edUser": "tua",
"followProg": "Programa no aparelho: {n}",
"panic": "Pânico",
"panicT": "Silencia todos os aparelhos e volta a ligar o MIDI",
"panicked": "Pânico: notas desligadas em {n} aparelho(s), MIDI religado",
"hide": "Ocultar",
"hidden": "Ocultos ({n})",
"hideOff": "Ocultá-los",
"show": "Mostrar",
"profileBtn": "Ficha ▾",
"info": "Sobre este aparelho",
"byCC": "ficha por CC",
"byPC": "mudança de programa",
"bySx": "ficha por SysEx",
"port": "Porta",
"inNone": "Entrada MIDI: ainda não chegou nada",
"inNo": "Este LUNA não passa a entrada MIDI aos Add Ons: as alterações feitas nos aparelhos não aparecem aqui",
"inGot": "De {u}: {m}",
"reading": "A ler nomes… {i}/{n}",
"readDone": "Lidos {n} nomes",
"readNone": "O aparelho não responde (verifica se recebe e envia SysEx)",
"stop": "Parar",
"loaded": "Carregado no aparelho",
"presetsBtn": "Presets ▾",
"noPresetsYet": "Ainda não há presets",
"parts": "Parte",
"effect": "Efeito carregado",
"on": "On",
"off": "Off",
"nameThis": "✎ Dar nome a este programa",
"libLoading": "A carregar os seus controlos…",
"fromGuide": "MIDI Guide · por testar",
"searchModels": "Procurar entre {n} modelos…",
"whichModel": "Qual está carregado?",
"localHint": "Só dá nome aos botões: este aparelho não deixa mudar o modelo de amp ou de efeito por MIDI. Escolhe o que o teu rig usa.",
"beta": "Beta",
"winNote": "Ainda não testado no Windows. Se algo falhar, faz Alt + clique no número da versão para copiar um relatório e envia-o para fedetrillo@gmail.com.",
"help": "Guia rápido",
"helpBtn": "Guia",
"tNext": "Seguinte",
"tBack": "Voltar",
"tSkip": "Saltar",
"tDone": "Percebi",
"langT": "Escolhe o teu idioma",
"langX": "O MIDI Gear e este guia vão usá-lo.",
"g1t": "Os teus aparelhos",
"g1": "Todos os aparelhos MIDI que o LUNA vê, com um ponto que pisca quando enviam algo. × oculta um (controladores e superfícies DAW começam ocultos); Pânico silencia-os todos e volta a ligar.",
"g2t": "Ficha e programas",
"g2": "Ficha ▾ escolhe a ficha do aparelho: procura entre 450 modelos ou + Adicionar o teu hardware. Escolhe um programa na lista; ✎ dá-lhe nome, e alguns aparelhos enviam os seus nomes.",
"g3t": "Controla-o como um plugin",
"g3": "Mexe nos botões e interruptores: cada um envia a sua mensagem de imediato. Aprender apanha qualquer controlo que mexas no aparelho. Enviar tudo manda todos os valores que vês.",
"g4t": "Presets e sessões",
"g4": "Presets ▾ guarda como está agora o aparelho e carrega-o com um clique. Tudo é guardado com a sessão; ativa «Enviar aos aparelhos ao abrir a sessão» para recuperar o som.",
"zt": "Sempre à mão",
"aboutT": "Sobre o MIDI Gear",
"about": "O MIDI Gear é um projeto independente e não é afiliado, endossado nem patrocinado por nenhum dos fabricantes de hardware mencionados. Todos os nomes de produtos e marcas pertencem aos respetivos proprietários e são usados apenas para identificar os dispositivos compatíveis.",
"z": "Volta a abrir este guia com o botão Guia.",
"del": "Apagar"
}
};

// MIDI Gear: the page. It lists the MIDI devices LUNA sees, shows the selected unit's controls
// from its profile (profiles.js), sends what you change, follows what you change on the unit,
// and keeps each unit's settings in the session so they can be sent again when it opens.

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

})();
