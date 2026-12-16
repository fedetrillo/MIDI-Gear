# Changelog

## Unreleased

- **LUNA Builder SDK 3.1.3:** `vendor/luna.global.js` is now the 3.1.3 build (was 3.1.2). The manifest drops the unused `engines` field.
- Your own profiles are kept with `luna.storage.context()`, the new name of `luna.preferences.context()` (same values, nothing to migrate).

## 0.9.1 — 2026-12-07 (Beta)

- Added a disclaimer: MIDI Gear is independent and not affiliated with or endorsed by any
  manufacturer named. It is in the README, the Add On's description, the last step of the quick
  guide and the version number's tooltip, in all 7 languages.

## 0.9.0 — 2026-12-07 (Beta)

First public version.

- Units list with live MIDI activity, hide/show, and Panic.
- Profiles: hand-made ones from the manuals (Eleven Rack, SPX2000, EMP700, MX200, Vx400, VHM5,
  Zoom 9150, JD-Xi, MicroFreak, Circuit, volcas, HX Stomp…) and 430 from the MIDI Guide library,
  with search; MIDI learn and your own hardware for anything else.
- Program column with names; names read from the JD-Xi and the MicroFreak.
- Knobs named after the loaded amp or effect (Eleven Rack, MX200, SPX2000).
- Presets and favourites; everything saved with the session, and sent back when it opens if you
  want.
- Quick guide and 7 languages.
- Tested on macOS; not yet on Windows (a notice says so there).
