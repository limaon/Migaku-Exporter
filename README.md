# Migaku to Anki Exporter

A Tampermonkey/Violentmonkey userscript that exports decks from Migaku (https://study.migaku.com) to Anki `.apkg` files.

---

## Attribution

The Migaku -> Anki Exporter was originally created by **SirOlaf**.
Original repository: https://github.com/SirOlaf/migaku-anki-exporter/

---

## Features

- Floating **Export to Anki** button in the bottom-right corner of the Memory page.
- Searchable deck dropdown - filter by language, scroll through 50+ decks.
- Multi-deck export:
  - Export each deck separately as `.apkg`.
  - Or merge multiple decks into one `.apkg`.
- Simplified & Advanced modes:
  - Simple mode -> quick presets (smaller, normal, better quality).
  - Advanced mode -> full control of media conversion, dimensions, sample rates.
- Media options:
  - Toggle image/audio export independently.
  - Auto-resize/compress images and audio to reduce package size.
- Anki field mapping - popup editor for customising exported field names.
- Built-in Anki model templates for Migaku card types (with fallback).
- Progress bar + status display for every export step.
- IndexedDB media cache - prevents redundant downloads across exports.
- Background SQL.js pre-load - WASM is fetched on page load so the modal opens instantly.

---

## Installation

1. Install [Tampermonkey](https://www.tampermonkey.net/) (Chrome/Edge) or [Violentmonkey](https://violentmonkey.github.io/) (Firefox/Chromium).
2. Add the userscript:
   - Copy the contents of `migaku-to-anki.user.js` into a new userscript in your manager.
3. Visit `https://study.migaku.com/` and wait for the site to fully load.

---

## How to use

### Exporting Decks

1. Click the floating **Export to Anki** button in the bottom-right corner of the Memory page.
2. Pick your decks from the searchable dropdown (filter by language if needed).
3. Choose options — simplified presets or switch to Advanced mode.
4. Click Export selected decks.
   - One `.apkg` per deck, or enable Merge decks for a single combined file.

---

## Development / Contributing

- Uses `sql.js` (v1.13) to parse Migaku's compressed SQLite deck blobs from IndexedDB.
- Media fetched from Migaku's sync worker using a Firebase bearer token.
- Anki card models defined in-script with auto-generated templates per card type.
- SQL.js WASM is pre-fetched at `document-idle` so it's resolved before first user interaction.

### Future ideas

- Frequency-based word sorting
- One-click cache clearing in UI
- More export presets (e.g. "Study-ready")
