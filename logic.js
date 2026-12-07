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
export function rangeOf(param) {
  if (Array.isArray(param.values)) return { min: 0, max: param.values.length - 1 };
  const m = param.msg ?? {};
  const bits = m.type === 'cc14' || (m.type === 'nrpn' && m.hiRes) ? 16383 : 127;
  return { min: param.min ?? 0, max: param.max ?? bits };
}

/** A raw value as the unit shows it: its value name, or its number with the profile's format. */
export function display(param, raw) {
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
export function optionAt(param, raw) {
  const o = param.options ?? [];
  return o.find((x) => raw >= x.value && raw <= (x.max ?? x.value)) ?? o.filter((x) => x.value <= raw).pop() ?? null;
}

/** 0..1 position of a raw value, for knobs and sliders. */
export function norm(param, raw) {
  const { min, max } = rangeOf(param);
  return isNum(raw) ? clamp((raw - min) / Math.max(1, max - min), 0, 1) : 0;
}
export function fromNorm(param, x) {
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
export function fillSysex(tpl, channel, value = 0) {
  const out = tpl.flatMap((t) => token(t, channel, value));
  if (out[0] !== 0xf0 || out[out.length - 1] !== 0xf7) throw new Error('a SysEx template must start with 0xF0 and end with 0xF7');
  return out;
}

/**
 * The messages that set `param` to `raw` on `channel` (0-15), each as
 * { kind: 'cc', cc, value, channel } or { kind: 'sysex', bytes }.
 */
export function encode(param, raw, channel = 0) {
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
export function request(param, channel = 0) {
  const m = param.msg ?? {};
  return m.type === 'sysex' && m.req ? fillSysex(m.req, param.channel ?? channel, 0) : null;
}

/** Messages that select `program` (0-based) and, when given, its bank. */
export function programChange(profile, program, channel = 0, bank) {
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
export function paramsOf(profile) {
  return (profile.sections ?? []).flatMap((s) => (s.params ?? []).map((p) => ({ ...p, section: s.title })));
}

/**
 * Which parameter an incoming CC sets, with its raw value. The caller keeps only messages on the
 * unit's channel; `pending` holds the first half of a 14-bit pair until the second arrives.
 */
export function decodeCC(params, cc, value, pending = {}, offset = 0) {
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
export function decodeSysex(profile, bytes, channel = 0) {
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
export function sectionLabels(section, values = {}) {
  const chooser = (section.params ?? []).find((p) => p.variant);
  const out = {};
  if (!chooser) return out;
  const opt = isNum(values[chooser.id]) ? optionAt(chooser, values[chooser.id]) : null;
  if (!opt?.labels) return out;
  for (const p of section.params) if (p.vary) out[p.id] = opt.labels[p.id] ?? null;
  return out;
}

/** Messages that silence every channel of a unit: All Sound Off and All Notes Off. */
export function panicMessages() {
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
export function nameRequest(profile, program = 0) {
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
export const nameNeedsLoad = (profile) => profile.programs?.nameRead?.kind === 'roland';

/** The program name in a unit's answer to `nameRequest`, or null when the bytes are not one. */
export function parseName(profile, bytes) {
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
export function matchProfile(profiles, portName) {
  const name = String(portName ?? '');
  return profiles.find((p) => (p.match ?? []).some((m) => new RegExp(m, 'i').test(name))) ?? null;
}

/** A unit's settings as saved with the session. */
export function blankUnit(profile, portName) {
  const values = {};
  for (const p of paramsOf(profile)) if (p.default !== undefined) values[p.id] = p.default;
  return { port: portName, profile: profile.id, channel: profile.channel ?? 0, program: null, values, learned: [] };
}

/** The messages that bring a unit back to its saved settings: program first, then every value. */
export function recallMessages(profile, unit) {
  const out = [];
  if (isNum(unit.program)) out.push(...programChange(profile, unit.program, unit.channel));
  const all = [...paramsOf(profile), ...(unit.learned ?? [])];
  for (const p of all) if (isNum(unit.values?.[p.id]) && !p.noRecall && !p.trigger) out.push(...encode(p, unit.values[p.id], unit.channel));
  return out;
}

/** A parameter made by MIDI learn: a plain CC on the unit's channel. */
export function learnedParam(cc, label) {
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
export function parseControls(text) {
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
export function controlsText(profile) {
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
export function profileFromForm(f) {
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
export function byBrand(profiles) {
  const map = new Map();
  for (const p of profiles) { const b = p.manufacturer || '—'; if (!map.has(b)) map.set(b, []); map.get(b).push(p); }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([brand, list]) => ({ brand, models: list.sort((a, b) => a.model.localeCompare(b.model)) }));
}

/** A preset: what a unit is set to, under a name. */
export function makePreset(unit, name) {
  return { name: String(name ?? '').trim() || 'Preset', program: unit.program ?? null, values: { ...(unit.values ?? {}) }, fav: false, at: Date.now() };
}
/** The messages that load a preset into a unit (program first, then the values it holds). */
export function presetMessages(profile, unit, preset) {
  return recallMessages(profile, { ...unit, program: preset.program, values: preset.values });
}
