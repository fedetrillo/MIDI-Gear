# MIDI Gear for LUNA (Beta)

Use your MIDI hardware like a plugin, from a window in LUNA. Pick programs by name, turn the
unit's knobs and switches on screen, save presets and favourites, and get every unit's sound back
when you open the session.

![MIDI Gear with a Lexicon MX200](docs/screenshot.png)

> **Beta.** MIDI Gear works with real hardware, and hardware differs: check each control on your
> unit before you rely on it. Tested on macOS; **not yet tested on Windows**. If something fails,
> Alt-click the version number to copy a report and send it to fedetrillo@gmail.com.

## What it does

- **Every MIDI unit LUNA sees**, in a list. A dot blinks when the unit sends something.
  Controllers and DAW surfaces start hidden; × hides any other, and **Panic** silences every unit
  and reconnects MIDI.
- **Profiles:** each unit gets its controls, grouped like its front panel. Search among 450 models
  in **Profile ▾**:
  - hand-made profiles from the manuals: Avid Eleven Rack, Yamaha SPX2000 and EMP700,
    Lexicon MX200, DigiTech Vx400 and Vocalist VHM5, Zoom 9150, Roland JD-Xi, Arturia MicroFreak,
    Novation Circuit, Korg volca keys and volca fm, Line 6 HX Stomp, and more;
  - 430 more from the MIDI Guide library (marked "not checked");
  - for anything else, **Learn** takes a control you move on the unit, and **+ Add your hardware**
    builds a profile from its MIDI chart.
- **Programs by name** in a column, like a plugin's browser. ✎ names any program; the JD-Xi and the
  MicroFreak can send their names.
- **Knobs follow the model:** pick the amp or effect a block has loaded (Eleven Rack, MX200,
  SPX2000) and its knobs take their real names.
- **Presets and favourites:** save how the unit is set now and load it in one click.
- **With the session:** everything is saved in the LUNA session. Turn on *Send to the units when
  the session opens* to get the sound back.
- A short guide and 7 languages: English, Español, Català, Français, Deutsch, Italiano, Português.

![The Eleven Rack with its amp and effects named](docs/screenshot-eleven-rack.png)

## Good to know

- MIDI Gear sends what each unit's manual says it receives. Some units need MIDI turned on in their
  own menus first (for example the SPX2000: UTILITY > MIDI, port and receive filters).
- Seeing changes made on the unit needs the unit to send MIDI back to the computer, and a LUNA that
  passes MIDI input to Add Ons.
- The Eleven Rack does not take its amp or effect model over MIDI: the model menus only name the
  knobs.

## Open it

Install it from UA Universe or double-click the `.lunaaddon` file, then choose
**Add Ons > Windows > MIDI Gear** in LUNA.

## En español

Usa tu hardware MIDI como un plugin, desde una ventana en LUNA: elige programas por su nombre,
mueve sus mandos e interruptores en pantalla, guarda presets y favoritos y recupera el sonido de
cada aparato al abrir la sesión. Fichas hechas a mano a partir de los manuales (Eleven Rack,
SPX2000, MX200, JD-Xi, MicroFreak…), 430 más de la librería MIDI Guide y MIDI learn para todo lo
demás. **Beta:** probado en macOS, **todavía no en Windows**. Si algo falla, haz Alt + clic en el
número de versión para copiar un informe y envíalo a fedetrillo@gmail.com.

## Disclaimer

MIDI Gear is an independent project and is not affiliated with, endorsed by or sponsored by any of
the hardware manufacturers named. All product names and trademarks belong to their respective owners
and are used only to identify compatible devices.

MIDI Gear es un proyecto independiente y no está afiliado, respaldado ni patrocinado por ninguno de
los fabricantes de hardware mencionados. Todos los nombres de productos y marcas pertenecen a sus
respectivos propietarios y se usan solo para identificar los aparatos compatibles.

## Credits

The device library comes from the [MIDI Guide](https://github.com/pencilresearch/midi) dataset by
Pencil Research, CC BY-SA 4.0. See THIRD_PARTY_NOTICES.md.

© 2026 Fede Trillo
