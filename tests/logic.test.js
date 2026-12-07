import { describe, it, expect } from 'vitest';
import * as L from '../logic.js';
import { PROFILES } from '../profiles.js';

const mf = PROFILES.find((p) => p.id === 'arturia-microfreak');
const cutoff = L.paramsOf(mf).find((p) => p.id === 'filter-cutoff');

describe('encode', () => {
  it('sends a CC on the unit channel', () => {
    expect(L.encode(cutoff, 74, 2)).toEqual([{ kind: 'cc', cc: 23, value: 74, channel: 2 }]);
  });
  it('clamps to the range', () => {
    expect(L.encode(cutoff, 300, 0)[0].value).toBe(127);
  });
  it('splits 14-bit CC and NRPN', () => {
    expect(L.encode({ id: 'x', msg: { type: 'cc14', msb: 1, lsb: 33 } }, 8192 + 5, 0).map((m) => [m.cc, m.value])).toEqual([[1, 64], [33, 5]]);
    expect(L.encode({ id: 'y', msg: { type: 'nrpn', msb: 1, lsb: 2, hiRes: true } }, 300, 0).map((m) => [m.cc, m.value])).toEqual([[99, 1], [98, 2], [6, 2], [38, 44]]);
  });
  it('fills SysEx templates with channel and value', () => {
    const p = { id: 'rt', msg: { type: 'sysex', set: [0xf0, 0x43, '0x10+n', 0x1e, 0x09, 0x01, 0, 3, 0, 'vH', 'vL', 0xf7], req: [0xf0, 0x43, '0x30+n', 0x1e, 0x09, 0x01, 0, 3, 0, 0xf7] }, max: 1000 };
    expect(L.encode(p, 300, 1)[0].bytes).toEqual([0xf0, 0x43, 0x11, 0x1e, 0x09, 0x01, 0, 3, 0, 2, 44, 0xf7]);
    expect(L.request(p, 1)).toEqual([0xf0, 0x43, 0x31, 0x1e, 0x09, 0x01, 0, 3, 0, 0xf7]);
    expect(L.decodeSysex({ sections: [{ params: [p] }] }, [0xf0, 0x43, 0x11, 0x1e, 0x09, 0x01, 0, 3, 0, 2, 44, 0xf7], 1)).toEqual({ id: 'rt', raw: 300 });
    expect(L.decodeSysex({ sections: [{ params: [p] }] }, [0xf0, 0x43, 0x12, 0x1e, 0x09, 0x01, 0, 3, 0, 2, 44, 0xf7], 1)).toBe(null);
  });
});

describe('decode and recall', () => {
  it('reads a CC back into its parameter', () => {
    expect(L.decodeCC(L.paramsOf(mf), 83, 40)).toEqual({ id: 'filter-resonance', raw: 40 });
    expect(L.decodeCC(L.paramsOf(mf), 120, 0)).toBe(null);
  });
  it('matches profiles by port name', () => {
    expect(L.matchProfile(PROFILES, 'Arturia MicroFreak')?.id).toBe('arturia-microfreak');
    expect(L.matchProfile(PROFILES, 'SPX2000 MIDI')?.id).toBe('yamaha-spx2000');
    expect(L.matchProfile(PROFILES, 'IAC Bus 1')).toBe(null);
  });
  it('recalls program first, then every saved value', () => {
    const u = { ...L.blankUnit(mf, 'MicroFreak'), program: 111, channel: 0, values: { 'filter-cutoff': 74, 'filter-resonance': 40 } };
    const msgs = L.recallMessages(mf, u);
    expect(msgs[0]).toEqual({ kind: 'pc', program: 111, channel: 0 });
    expect(msgs.slice(1).map((m) => [m.cc, m.value])).toEqual([[23, 74], [83, 40]]);
  });
  it('shows values with their format', () => {
    const type = L.paramsOf(mf).find((p) => p.id === 'oscillator-type');
    expect(L.display(type, 14)).toBe('SuperWave');
    expect(L.display({ values: ['Off', 'On'] }, 1)).toBe('On');
    expect(L.display({ msg: { type: 'cc' }, format: { from: 0, to: 10, decimals: 1, unit: 's' } }, 127)).toBe('10.0 s');
  });
  it('learned CCs are recalled too', () => {
    const u = { ...L.blankUnit({ sections: [] }, 'X'), learned: [L.learnedParam(74, 'Cutoff')], values: { cc74: 10 } };
    expect(L.recallMessages({ sections: [] }, u)).toEqual([{ kind: 'cc', cc: 74, value: 10, channel: 0 }]);
  });
});

describe('parts, buttons and named values', () => {
  const jd = PROFILES.find((p) => p.id === 'roland-jdxi-analog');
  it('a part sends on its own channel, program with its bank', () => {
    const cut = L.paramsOf(jd).find((p) => p.label === 'Cutoff');
    expect(L.encode(cut, 50, 0)).toEqual([{ kind: 'cc', cc: 74, value: 50, channel: 2 }]);
    expect(L.programChange(jd, 3, 0)).toEqual([{ kind: 'cc', cc: 0, value: 94, channel: 2 }, { kind: 'cc', cc: 32, value: 64, channel: 2 }, { kind: 'pc', program: 3, channel: 2 }]);
    expect(L.decodeCC(L.paramsOf(jd), 74, 9, {}, 2)).toEqual({ id: cut.id, raw: 9 });
    expect(L.decodeCC(L.paramsOf(jd), 74, 9, {}, 0)).toBe(null);
  });
  it('HX Stomp footswitches are buttons and are not recalled', () => {
    const hx = PROFILES.find((p) => p.id === 'line6-hx-stomp');
    const fs = L.paramsOf(hx).find((p) => p.label === 'Footswitch 1');
    expect(fs.trigger).toBe(true);
    expect(L.recallMessages(hx, { ...L.blankUnit(hx, 'HX'), values: { [fs.id]: 127 } })).toEqual([]);
  });
});

describe('user profiles and presets', () => {
  it('reads controls typed from a MIDI chart', () => {
    const { params, errors } = L.parseControls('Filter; Cutoff; 74\nFilter; Reso; CC 71; 0; 100\nAmp | Level | NRPN14 1 20\nbad line\nX; Y; 300');
    expect(params.map((p) => [p.section, p.label, p.msg.type, p.msg.cc ?? p.msg.lsb, p.max])).toEqual([['Filter', 'Cutoff', 'cc', 74, undefined], ['Filter', 'Reso', 'cc', 71, 100], ['Amp', 'Level', 'nrpn', 20, undefined]]);
    expect(errors).toEqual([4, 5]);
  });
  it('builds a profile from the form and round-trips its controls', () => {
    const { profile } = L.profileFromForm({ manufacturer: 'Korg', model: 'Minilogue XD', channel: 2, controls: 'Filter; Cutoff; 43\nEG; Attack; 16', names: 'Init\nBass 1\n' });
    expect(profile.sections.map((s) => s.title)).toEqual(['Filter', 'EG']);
    expect(profile.channel).toBe(1);
    expect(profile.programs.names).toEqual(['Init', 'Bass 1']);
    expect(L.matchProfile([profile], 'minilogue xd SOUND')).toBeTruthy();
    expect(L.controlsText(profile)).toBe('Filter; Cutoff; 43\nEG; Attack; 16');
  });
  it('groups by brand', () => {
    expect(L.byBrand(PROFILES).map((g) => g.brand).slice(0, 4)).toEqual(['ART', 'Arturia', 'Avid', 'Behringer']);
  });
  it('a preset loads program and values', () => {
    const u = { ...L.blankUnit(mf, 'MicroFreak'), values: { 'filter-cutoff': 10 } };
    const pre = L.makePreset({ ...u, program: 4, values: { 'filter-cutoff': 90 } }, 'Lead');
    expect(L.presetMessages(mf, u, pre).map((m) => m.kind === 'pc' ? `pc${m.program}` : `${m.cc}:${m.value}`)).toEqual(['pc4', '23:90']);
  });
});

describe('studio feedback 0.2', () => {
  it('does not take a Softube Console 1 for an ART MPA II, nor Eleven Rack External for the rack', () => {
    expect(L.matchProfile(PROFILES, 'Softube Console 1 Compact DAW FA0040014174')).toBeNull();
    expect(L.matchProfile(PROFILES, 'Eleven Rack External')).toBeNull();
    expect(L.matchProfile(PROFILES, 'Eleven Rack Rig')?.id).toBe('avid-eleven-rack');
  });
  it('names the knobs after the chosen amp, and hides the ones that model does not use', () => {
    const er = PROFILES.find((p) => p.id === 'avid-eleven-rack');
    const amp = er.sections.find((s) => s.title === 'Amp');
    const plexi = amp.params[0].options.find((o) => o.label === 'Plexiglas 100W').value;
    const n = L.sectionLabels(amp, { ampmodel: plexi });
    expect(n.amp1).toBe('Presence'); expect(n.amp6).toBe('Volume 2'); expect(n.amp13).toBeNull();
    expect(L.encode(amp.params[0], plexi)).toEqual([]);
  });
  it('asks a JD-Xi for its tone name with a correct Roland checksum, and reads the answer', () => {
    const jd = PROFILES.find((p) => p.id === 'roland-jdxi-digital-1');
    expect(L.nameRequest(jd)).toEqual([0xf0, 0x41, 0x10, 0, 0, 0, 0x0e, 0x11, 0x19, 0x01, 0, 0, 0, 0, 0, 0x0c, 0x5a, 0xf7]);
    const name = [...'Saw Lead    '].map((c) => c.charCodeAt(0));
    expect(L.parseName(jd, [0xf0, 0x41, 0x10, 0, 0, 0, 0x0e, 0x12, 0x19, 0x01, 0, 0, ...name, 0x00, 0xf7])).toBe('Saw Lead');
  });
  it('panic silences all 16 channels', () => {
    const m = L.panicMessages();
    expect(m).toHaveLength(32);
    expect(m.filter((x) => x.cc === 123).map((x) => x.channel)).toEqual([...Array(16).keys()]);
  });
});

describe('studio feedback 0.2.2', () => {
  it('MX200 effects run backwards: Small Hall is 31, Detune 0', () => {
    const mx = PROFILES.find((p) => p.id === 'lexicon-mx200');
    const type = mx.sections[0].params[0];
    expect(type.options.find((o) => o.label === 'Small Hall').value).toBe(31);
    expect(type.options.find((o) => o.label === 'Detune').value).toBe(0);
    expect(type.options.find((o) => o.label === 'Studio Delay').value).toBe(15);
  });
  it('JD-Xi drum kits are selected with bank 86/64', () => {
    const d = PROFILES.find((p) => p.id === 'roland-jdxi-drums');
    expect(L.programChange(d, 4, 0).map((m) => [m.cc ?? 'pc', m.value ?? m.program, m.channel])).toEqual([[0, 86, 9], [32, 64, 9], ['pc', 4, 9]]);
  });
});
