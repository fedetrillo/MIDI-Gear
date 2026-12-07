#!/usr/bin/env python3
"""Build profiles from the MIDI Guide dataset (github.com/pencilresearch/midi, CC BY-SA 4.0).
Usage: from-midiguide.py <repo dir> > profiles-data.js"""
import csv, json, re, sys
REPO = sys.argv[1]
PAL = ['#f2a33a', '#5fd38d', '#4fb3ff', '#b98cff', '#ef6f6c', '#e7c84a', '#4fd1c5', '#f582ae']

def slug(s): return re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')

def options(usage):
    if not usage or '~' in usage: return None
    out = []
    for part in usage.split(';'):
        m = re.match(r'\s*(\d+)(?:\s*-\s*(\d+))?\s*:\s*(.+?)\s*$', part)
        if not m: return None
        lo, hi, label = int(m[1]), int(m[2] or m[1]), m[3]
        o = {'label': label, 'value': lo}
        if hi != lo: o['max'] = hi
        out.append(o)
    return out if len(out) >= 2 else None

def is_trigger(r):
    u = r['usage']
    return bool(re.search(r'Noop', u)) or (bool(re.match(r'\s*0~127:', u)) and not re.search(r'pedal|knob', r['parameter_name'], re.I))

def param(r, prefix=''):
    name = r['parameter_name'].strip()
    if r['cc_msb'] and r['cc_msb'].isdigit():
        msg = {'type': 'cc', 'cc': int(r['cc_msb'])}
        if r['cc_lsb'] and r['cc_lsb'].isdigit(): msg = {'type': 'cc14', 'msb': int(r['cc_msb']), 'lsb': int(r['cc_lsb'])}
        lo, hi = r['cc_min_value'], r['cc_max_value']
    elif r['nrpn_msb'] and r['nrpn_lsb']:
        hi = r['nrpn_max_value']; lo = r['nrpn_min_value']
        msg = {'type': 'nrpn', 'msb': int(r['nrpn_msb']), 'lsb': int(r['nrpn_lsb']), 'hiRes': bool(hi and int(hi) > 127)}
    else:
        return None
    p = {'id': prefix + slug(f"{r['section']}-{name}"), 'label': name[0].upper() + name[1:], 'msg': msg}
    if lo and lo.isdigit() and int(lo) != 0: p['min'] = int(lo)
    if hi and hi.isdigit() and int(hi) not in (127, 16383): p['max'] = int(hi)
    if is_trigger(r): p['trigger'] = True
    else:
        o = options(r['usage'])
        if o: p['options'] = o
    if r['cc_default_value'] and r['cc_default_value'].isdigit(): p['default'] = int(r['cc_default_value'])
    return p

def build(file, pid, model, manufacturer, match, keep=lambda r: True, channelOffset=0, prefix='', programs=None, note=None, rename=lambda s: s):
    rows = [r for r in csv.DictReader(open(f'{REPO}/{file}')) if keep(r) and not re.match(r'bank (select|msb|lsb)|data entry|(n)?rpn|all (notes|sound)|reset all|local (on|off)|omni|mono mode|poly mode', r['parameter_name'], re.I)]
    sections = []
    for r in rows:
        p = param(r, prefix)
        if not p: continue
        if channelOffset: p['channelOffset'] = channelOffset
        title = rename(r['section'])
        s = next((x for x in sections if x['title'] == title), None)
        if not s:
            s = {'title': title, 'color': PAL[len(sections) % len(PAL)], 'params': []}
            sections.append(s)
        s['params'].append(p)
    if channelOffset: (programs or {}).setdefault('channelOffset', channelOffset)
    prof = {'id': pid, 'manufacturer': manufacturer, 'model': model, 'match': match, 'channel': 0, 'status': 'draft',
            'source': f'MIDI Guide dataset, {file} (pencilresearch/midi, CC BY-SA 4.0)',
            'programs': programs or {'count': 128, 'first': 1}, 'sections': sections}
    if note: prof['note'] = note
    return prof

P = []
P.append(build('Arturia/MicroFreak.csv', 'arturia-microfreak', 'MicroFreak', 'Arturia', ['microfreak'],
    keep=lambda r: 'hold button' not in r['parameter_name'].lower(),
    note='Programs 1-128 by program change. Arturia keeps preset names and dumps in its own MIDI Control Center, so names are not read: name them here.'))
for i, (part, off, keep) in enumerate([
        ('Digital 1', 0, lambda r: r['section'] != 'Drums'),
        ('Digital 2', 1, lambda r: r['section'] != 'Drums'),
        ('Analog', 2, lambda r: r['section'] != 'Drums' and not re.match(r'Partial [23]', r['section'])),
        ('Drums', 9, lambda r: r['section'] in ('Drums', 'Effects', 'General'))]):
    prog = {'count': 128, 'first': 1, 'bank': {'msb': 94 if part == 'Analog' else 95, 'lsb': 64}} if part != 'Drums' else {'count': 128, 'first': 1}
    P.append(build('Roland/JD-Xi.csv', f'roland-jdxi-{slug(part)}', f'JD-Xi · {part}', 'Roland', ['jd-?xi'], keep=keep, channelOffset=off,
        prefix=f'{slug(part)}-', programs=prog,
        note=f'The {part} part listens on its own MIDI channel: the unit channel + {off} (JD-Xi defaults: Digital 1 = 1, Digital 2 = 2, Analog = 3, Drums = 10). Choose another part in Model.'))
for i, part in enumerate(['Synth 1', 'Synth 2']):
    P.append(build('Novation/Circuit.csv', f'novation-circuit-{slug(part)}', f'Circuit · {part}', 'Novation', ['circuit'],
        keep=lambda r: r['section'] != 'Mod Matrix' and not (r['section'] == 'Macro Knob' and 'position' not in r['parameter_name']),
        channelOffset=i, prefix=f's{i+1}-', programs={'count': 64, 'first': 1},
        note=f'{part} listens on MIDI channel {i+1} (the unit channel + {i}). Patches 1-64 by program change on that channel.'))
P.append(build('KORG/volca keys.csv', 'korg-volca-keys', 'volca keys', 'KORG', ['volca ?keys'], programs={'count': 0, 'first': 1},
    note='No program change: the volca keys keeps no presets over MIDI. Save your sounds here as presets.'))
P.append(build('KORG/volca fm.csv', 'korg-volca-fm', 'volca fm', 'KORG', ['volca ?fm'], programs={'count': 32, 'first': 1},
    note='Programs 1-32 by program change. Turn on MIDI RX ShortMessage in the global settings, or the CCs are ignored.'))
hx = build('Line 6/HX Stomp.csv', 'line6-hx-stomp', 'HX Stomp', 'Line 6', ['hx ?stomp'], programs={'count': 126, 'first': 0},
    note='Presets 0-125 by program change. Snapshots with Snapshot Select; footswitches, tap and tuner are buttons.')
P.append(hx)
print('// Generated by tools/from-midiguide.py from the MIDI Guide dataset by Pencil Research')
print('// (https://github.com/pencilresearch/midi), licensed CC BY-SA 4.0. This file is CC BY-SA 4.0 too.')
print('export const DATA_PROFILES = ' + json.dumps(P, ensure_ascii=False, indent=1) + ';')
