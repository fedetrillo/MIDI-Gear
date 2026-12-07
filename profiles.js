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

import { DATA_PROFILES } from './profiles-data.js';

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

export const PROFILES = [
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
export const GENERIC = {
  id: 'generic',
  manufacturer: '',
  model: 'MIDI device',
  match: [],
  channel: 0,
  status: 'tested',
  programs: { count: 128, first: 1 },
  sections: [],
};
