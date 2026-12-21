# Third-Party Notices

**Accent Hold Plus** builds upon the following open-source projects:

## Accent Hold (`d101c/accent-hold` v2.10)
- **License:** GNU General Public License v2.0 (see `LICENSE`)
- **Source:** https://github.com/d101c/accent-hold
- **Used for:** Core zero-daemon IBus input-method hook (`imPatch.js`), press-and-hold engine foundation (`holdMachine.js`, `pressHold.js`), modal shortcut picker (`accentPicker.js`), XWayland clipboard paste fallback (`pasteInsert.js`), popup geometry (`placement.js`), panel indicator (`panelIndicator.js`), and animated pick-mode preference demos (`demo.js`, `demoScript.js`).

## QuickAccent (`victormasson/QuickAccent` v1.5.0)
- **License:** MIT License
- **Copyright:** (c) 2026 Victor Masson
- **Source:** https://github.com/victormasson/QuickAccent
- **Used for:** The character set definitions generated into `characterSets.js` (parsed from `src/mappings.rs` and `src/script_mappings.rs` via `scripts/generate-catalog.py`), plus UX inspiration for the Unicode name footer and modular language/symbol set toggles.

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

## Microsoft PowerToys (`PowerAccent.Common/CharacterMappings.cs`)
- **License:** MIT License
- **Copyright:** (c) Microsoft Corporation
- **Source:** https://github.com/microsoft/PowerToys
- **Used for:** `Special` symbol/punctuation/fraction/superscript mappings (sourced via QuickAccent).

## Unicode CLDR & Linux XKB Data
- **License:** Unicode License v3 (https://www.unicode.org/license.txt) and xkeyboard-config MIT/X11 license.
- **Sources:** https://github.com/unicode-org/cldr and `/usr/share/X11/xkb/symbols/ara`.
- **Used for:** Cross-referencing curated `Arabic`, `ArabicKurdish` (Sorani), `ArabicPersian`, `ArabicDiacritics`, `ArabicNumerals`, `ArabicScript`, `Russian` (Cyrillic), `Cyrillic`, `GreekPolytonic`, and `SymbolsExtended` sets in `scripts/extend-catalog.py`.

## Unicode Data
- Official Unicode character names in `unicodeNames.js` were generated using Python's standard `unicodedata` module (Unicode License v3: https://www.unicode.org/license.txt).
