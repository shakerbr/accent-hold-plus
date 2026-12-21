#!/usr/bin/env python3
"""Extend characterSets.js and unicodeNames.js with curated Arabic, Kurdish (Sorani),
Persian, Tashkeel/Diacritics, Arabic Numerals, Latin-to-Arabic, Cyrillic, Russian,
Greek Polytonic, and Extended Symbols sets.

Sources cross-referenced:
  - Existing 50 sets from victormasson/QuickAccent (MIT) & microsoft/PowerToys (MIT)
  - Unicode CLDR exemplarCharacters (Unicode License v3: ar, ckb, fa, ru, uk, el)
  - Linux xkeyboard-config ara symbols table (/usr/share/X11/xkb/symbols/ara)
  - Python unicodedata (official Unicode character names)

Idempotent: replaces/appends curated EXTRA_SETS cleanly while preserving the 50 base sets.
"""

import json
import re
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CS_PATH = ROOT / "characterSets.js"
UN_PATH = ROOT / "unicodeNames.js"

# Starter sets enabled on fresh install / Reset All.
# Arabic & ArabicKurdish use strictly Arabic-script trigger keys so they have zero collision with English typing.
DEFAULT_ENABLED_SETS = [
    "German",
    "French",
    "Spanish",
    "Turkish",
    "Kurdish",
    "Arabic",
    "ArabicKurdish",
    "Currency",
    "Special",
    "Typography",
    "Arrows",
    "Math",
]

# Helper to add both lowercase and uppercase triggers when a Latin/Cyrillic/Greek set has case.
def _cased_table(pairs: dict[str, list[str]], *, case_stable: bool = False) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for k, vals in pairs.items():
        out[k] = list(dict.fromkeys(vals))
        if len(k) == 1 and k.isalpha() and k.islower():
            up = k.upper()
            if up not in out:
                if case_stable:
                    out[up] = list(out[k])
                else:
                    out[up] = list(dict.fromkeys(v.upper() for v in vals))
    return out


EXTRA_SETS = [
    # 1. Native Arabic layout (strictly Arabic-script trigger keys; zero English collision)
    {
        "id": "Arabic",
        "name": "Arabic",
        "category": "languages",
        "caseStable": True,
        "table": {
            "ا": ["أ", "إ", "آ", "ٱ", "ء", "ٰ"],
            "و": ["ؤ", "ۆ", "ۇ", "ۉ", "ۊ", "ۋ", "ۏ"],
            "ي": ["ى", "ئ", "ی", "ێ", "ے", "ې", "ۍ"],
            "ى": ["ي", "ئ", "ی", "ێ"],
            "ه": ["ة", "ە", "ھ", "ہ", "ۀ"],
            "ة": ["ه", "ە", "ت"],
            "ت": ["ة", "ط", "ث"],
            "ث": ["ت", "س"],
            "ب": ["پ"],
            "ج": ["چ", "ځ", "څ"],
            "ح": ["خ", "ﷲ", "ﷻ"],
            "خ": ["ح"],
            "د": ["ذ", "ڈ", "ڌ", "ۮ"],
            "ذ": ["د", "\u064E", "\u064B", "\u064F", "\u064C", "\u0650", "\u064D", "\u0651", "\u0652", "\u0670"],
            "ر": ["ڕ", "ڑ", "ڒ", "ز"],
            "ز": ["ژ", "ذ", "ض"],
            "س": ["ص", "ث", "ش"],
            "ش": ["ڜ", "س", "ض"],
            "ص": ["ض", "س"],
            "ض": ["ص", "ظ"],
            "ط": ["ظ", "ت"],
            "ظ": ["ط", "ض"],
            "ع": ["غ", "؏"],
            "غ": ["ع"],
            "ف": ["ڤ", "ڥ", "ڢ", "ڡ"],
            "ق": ["ڨ", "گ", "ک"],
            "ك": ["ک", "گ", "ڪ"],
            "ل": ["ڵ", "لا", "لأ", "لإ", "لآ", "ڶ", "ڷ", "ڸ"],
            "م": ["ﷺ", "ﷴ"],
            "ء": ["أ", "إ", "آ", "ؤ", "ئ", "ٱ", "\u0654", "\u0655"],
            "ؤ": ["و", "ۆ"],
            "ئ": ["ي", "ى", "ی", "ێ"],
            "ـ": ["\u064E", "\u064B", "\u064F", "\u064C", "\u0650", "\u064D", "\u0651", "\u0652", "\u0670", "\u0653", "\u0654", "\u0655", "\u0656"],
            "،": ["؛", "؟", "٫", "٬", "«", "»", "ـ", "…"],
            "؛": ["،", "؟", ":", "«", "»"],
            "؟": ["،", "؛", "!", "«", "»", "٪", "‰", "؉"],
            "٪": ["‰", "؉", "٫", "٬"],
        },
    },
    # 2. Native Central Kurdish / Sorani Arabic-script layout extensions (zero English collision)
    {
        "id": "ArabicKurdish",
        "name": "Kurdish (Sorani / Arabic)",
        "category": "languages",
        "caseStable": True,
        "table": {
            "ر": ["ڕ", "ڒ"],
            "ڕ": ["ر", "ڑ"],
            "ل": ["ڵ", "ڶ", "ڷ", "ڸ"],
            "ڵ": ["ل"],
            "و": ["ۆ", "ۇ", "ۉ", "ۊ", "ۋ", "ۏ", "ؤ"],
            "ۆ": ["و", "ؤ", "ۇ", "ۊ", "ۋ", "ۏ"],
            "ي": ["ێ", "ی", "ې", "ۍ", "ے", "ئ", "ى"],
            "ی": ["ێ", "ي", "ې", "ۍ", "ے", "ئ", "ى"],
            "ێ": ["ی", "ي", "ئ", "ى"],
            "ه": ["ە", "ھ", "ہ", "ۀ", "ة"],
            "ە": ["ه", "ھ", "ة"],
            "ھ": ["ه", "ە", "ہ"],
            "ف": ["ڤ", "ڥ", "ڢ"],
            "ڤ": ["ف"],
            "ك": ["ک", "گ", "ڪ"],
            "ک": ["گ", "ك", "ڪ"],
            "گ": ["ک", "ك"],
            "ب": ["پ"],
            "پ": ["ب"],
            "ج": ["چ"],
            "چ": ["ج"],
            "ز": ["ژ"],
            "ژ": ["ز"],
        },
    },
    # 3. Native Persian / Farsi extensions (zero English collision)
    {
        "id": "ArabicPersian",
        "name": "Persian (Arabic Script)",
        "category": "languages",
        "caseStable": True,
        "table": {
            "ب": ["پ"],
            "ج": ["چ"],
            "ز": ["ژ"],
            "ك": ["ک", "گ", "ڪ"],
            "ک": ["گ", "ك"],
            "ي": ["ی", "ئ", "ى", "ے"],
            "ی": ["ي", "ئ", "ى", "ے"],
            "ه": ["ۀ", "ہ", "ھ", "ة"],
            "ت": ["ة"],
            "ا": ["آ", "أ", "إ", "ٱ"],
            "و": ["ؤ"],
            "؟": ["،", "؛", "«", "»", "‹", "›", "﷼"],
            "،": ["٫", "٬", "؛", "؟", "«", "»", "ـ"],
        },
    },
    # 4. Arabic Tashkeel, Harakat & Quranic/Classical marks (strictly Arabic triggers)
    {
        "id": "ArabicDiacritics",
        "name": "Arabic (Tashkeel and Marks)",
        "category": "languages",
        "caseStable": True,
        "table": {
            "ـ": [
                "\u064E", "\u064B", "\u064F", "\u064C", "\u0650", "\u064D",
                "\u0651", "\u0652", "\u0670", "\u0656", "\u0653", "\u0654",
                "\u0655", "\u0657", "\u0658", "\u065E",
            ],
            "ذ": [
                "\u064E", "\u064B", "\u064F", "\u064C", "\u0650", "\u064D",
                "\u0651", "\u0652", "\u0670", "\u0653",
            ],
            "ء": ["\u0654", "\u0655", "\u0653", "\u0670", "أ", "إ", "آ", "ؤ", "ئ", "ٱ"],
            "ب": ["﷽"],
            "ح": ["ﷲ", "ﷻ", "ؑ", "ؒ", "ؓ", "ؔ"],
            "م": ["ﷺ", "ﷴ", "۝", "۞", "۩"],
            "ع": ["؏", "ؑ", "ؒ", "ؓ"],
            "،": ["﴾", "﴿", "۞", "۝", "٭", "۩", "؎", "؏"],
            "؟": ["﴾", "﴿", "۝", "۞", "٪", "‰", "؉", "٭"],
        },
    },
    # 5. Eastern Arabic & Persian numerals (opt-in so English digit keys stay untouched by default)
    {
        "id": "ArabicNumerals",
        "name": "Arabic Numerals",
        "category": "symbols",
        "caseStable": True,
        "table": {
            "0": ["٠", "۰"],
            "1": ["١", "۱"],
            "2": ["٢", "۲"],
            "3": ["٣", "۳"],
            "4": ["٤", "۴"],
            "5": ["٥", "۵"],
            "6": ["٦", "۶"],
            "7": ["٧", "۷"],
            "8": ["٨", "۸"],
            "9": ["٩", "۹"],
            "%": ["٪", "‰", "؉"],
            ",": ["،", "٬", "٫"],
            ";": ["؛"],
            "?": ["؟"],
            ".": ["٫", "٬", "٭"],
            "r": ["﷼"],
            "R": ["﷼"],
        },
    },
    # 6. Latin-to-Arabic phonetic script set (like Hebrew & Greek sets — type Arabic from English layout)
    {
        "id": "ArabicScript",
        "name": "Arabic (From Latin Keys)",
        "category": "scripts",
        "caseStable": True,
        "table": _cased_table({
            "a": ["ا", "أ", "إ", "آ", "ٱ", "ء", "ى"],
            "b": ["ب", "پ"],
            "c": ["چ", "ع"],
            "d": ["د", "ض", "ذ"],
            "e": ["ە", "ێ", "ع", "إ"],
            "f": ["ف", "ڤ"],
            "g": ["غ", "گ"],
            "h": ["ه", "ح", "ة", "ھ", "ۀ"],
            "i": ["ي", "ى", "ئ", "ی", "ێ"],
            "j": ["ج", "ژ"],
            "k": ["ك", "ک", "خ", "ق"],
            "l": ["ل", "ڵ", "لا"],
            "m": ["م", "ﷺ"],
            "n": ["ن"],
            "o": ["و", "ۆ", "ؤ", "ة"],
            "p": ["پ", "ف"],
            "q": ["ق", "ڨ"],
            "r": ["ر", "ڕ", "﷼"],
            "s": ["س", "ش", "ص", "ث"],
            "t": ["ت", "ط", "ة", "ث"],
            "u": ["و", "ؤ", "ۆ", "ۇ"],
            "v": ["ڤ", "چ"],
            "w": ["و", "ؤ", "ۆ"],
            "x": ["خ", "ح"],
            "y": ["ي", "ى", "ئ", "ی", "ێ"],
            "z": ["ز", "ذ", "ظ", "ژ"],
            "0": ["٠", "۰"],
            "1": ["١", "۱"],
            "2": ["٢", "۲"],
            "3": ["٣", "۳"],
            "4": ["٤", "۴"],
            "5": ["٥", "۵"],
            "6": ["٦", "۶"],
            "7": ["٧", "۷"],
            "8": ["٨", "۸"],
            "9": ["٩", "۹"],
            ",": ["،", "٫", "٬"],
            ";": ["؛"],
            "?": ["؟"],
            "%": ["٪", "؉"],
            "-": ["ـ"],
            ".": [
                "\u064E", "\u064B", "\u064F", "\u064C", "\u0650", "\u064D",
                "\u0651", "\u0652", "\u0670", "\u0653", "\u0654", "\u0655",
            ],
            "(": ["﴾", "«", "‹"],
            ")": ["﴿", "»", "›"],
        }, case_stable=True),
    },
    # 7. Native Russian & Ukrainian Cyrillic layout variants (CLDR ru.xml / uk.xml)
    {
        "id": "Russian",
        "name": "Cyrillic (Russian / Ukrainian)",
        "category": "languages",
        "caseStable": False,
        "table": _cased_table({
            "а": ["а\u0301"],
            "г": ["ґ"],
            "е": ["ё", "є", "ѐ", "е\u0301"],
            "и": ["й", "і", "ї", "ѝ", "и\u0301"],
            "і": ["ї", "і\u0301"],
            "о": ["о\u0301"],
            "у": ["ў", "у\u0301"],
            "ы": ["ы\u0301"],
            "ь": ["ъ", "ʼ"],
            "э": ["є", "э\u0301"],
            "ю": ["ю\u0301"],
            "я": ["я\u0301"],
            "№": ["₽", "«", "»", "—"],
        }),
    },
    # 8. Latin-to-Cyrillic phonetic script set (from CLDR ru/uk)
    {
        "id": "Cyrillic",
        "name": "Cyrillic (From Latin Keys)",
        "category": "scripts",
        "caseStable": False,
        "table": _cased_table({
            "a": ["а", "я"],
            "b": ["б"],
            "c": ["ц", "ч", "с"],
            "d": ["д"],
            "e": ["е", "ё", "є", "э"],
            "f": ["ф"],
            "g": ["г", "ґ"],
            "h": ["х", "г"],
            "i": ["и", "і", "ї", "й"],
            "j": ["й", "ж"],
            "k": ["к"],
            "l": ["л"],
            "m": ["м"],
            "n": ["н", "№"],
            "o": ["о", "ё"],
            "p": ["п"],
            "r": ["р"],
            "s": ["с", "ш", "щ"],
            "t": ["т"],
            "u": ["у", "ю", "ў"],
            "v": ["в"],
            "w": ["в", "ш", "щ"],
            "x": ["х", "кс"],
            "y": ["ы", "й", "у"],
            "z": ["з", "ж"],
            "'": ["ь", "ъ", "ʼ"],
        }),
    },
    # 9. Native Greek polytonic & modern variants (CLDR el.xml)
    {
        "id": "GreekPolytonic",
        "name": "Greek (Modern and Polytonic)",
        "category": "languages",
        "caseStable": False,
        "table": _cased_table({
            "α": ["ά", "ἀ", "ἁ", "ἄ", "ἅ", "ἂ", "ἃ", "ἆ", "ἇ", "ὰ", "ᾶ"],
            "ε": ["έ", "ἐ", "ἑ", "ἔ", "ἕ", "ἒ", "ἓ", "ὲ"],
            "η": ["ή", "ἠ", "ἡ", "ἤ", "ἥ", "ἢ", "ἣ", "ἦ", "ἧ", "ὴ", "ῆ"],
            "ι": ["ί", "ϊ", "ΐ", "ἰ", "ἱ", "ἴ", "ἵ", "ἲ", "ἳ", "ἶ", "ἷ", "ὶ", "ῖ"],
            "ο": ["ό", "ὀ", "ὁ", "ὄ", "ὅ", "ὂ", "ὃ", "ὸ"],
            "σ": ["ς"],
            "υ": ["ύ", "ϋ", "ΰ", "ὐ", "ὑ", "ὔ", "ὕ", "ὒ", "ὓ", "ὖ", "ὗ", "ὺ", "ῦ"],
            "ω": ["ώ", "ὠ", "ὡ", "ὤ", "ὥ", "ὢ", "ὣ", "ὦ", "ὧ", "ὼ", "ῶ"],
        }),
    },
    # 10. Extended UI, Keycaps, Shapes & Box Drawing (beyond PowerToys/QuickAccent)
    {
        "id": "SymbolsExtended",
        "name": "UI, Shapes and Box Drawing",
        "category": "symbols",
        "caseStable": True,
        "table": _cased_table({
            "k": ["⌘", "⌥", "⌃", "⇧", "⌫", "⌦", "↵", "⇥", "⎋", "␣", "⇪"],
            "s": ["★", "☆", "✦", "✧", "♠", "♥", "♦", "♣", "§", "¶"],
            "b": ["•", "●", "○", "■", "□", "▪", "▫", "◆", "◇", "▲", "△", "▼", "▽"],
            "-": ["─", "━", "═", "╌", "┄", "┈"],
            "|": ["│", "┃", "║", "╎", "┆", "┊"],
            "+": ["┼", "├", "┤", "┬", "┴", "┌", "┐", "└", "┘", "╬", "╠", "╣", "╦", "╩", "╔", "╗", "╚", "╝"],
            "v": ["✓", "✔", "☑", "✅"],
            "x": ["✗", "✘", "☒", "❌", "✕", "✖"],
            "!": ["⚠", "ⓘ", "‽", "¡", "¿"],
            "c": ["©", "®", "™", "℗", "№", "℠"],
        }, case_stable=True),
    },
]


def make_preview(table: dict[str, list[str]]) -> str:
    seen: list[str] = []
    for k, vals in table.items():
        if len(k) == 1 and k.isalpha() and k.isupper():
            continue
        for v in vals:
            if v not in seen and not unicodedata.category(v[0]).startswith("M"):
                seen.append(v)
                if len(seen) >= 6:
                    return " ".join(seen)
    return " ".join(seen)


def main() -> None:
    text = CS_PATH.read_text(encoding="utf-8")
    m = re.search(r"export const CHARACTER_SETS = (\[.*\]);", text)
    if not m:
        raise SystemExit("Could not locate CHARACTER_SETS array in characterSets.js")
    existing = json.loads(m.group(1))
    extra_ids = {s["id"] for s in EXTRA_SETS}
    base_sets = [s for s in existing if s["id"] not in extra_ids]

    merged = list(base_sets)
    for spec in EXTRA_SETS:
        merged.append({
            "id": spec["id"],
            "name": spec["name"],
            "category": spec["category"],
            "caseStable": spec["caseStable"],
            "preview": make_preview(spec["table"]),
            "table": spec["table"],
        })

    cat_order = {"languages": 0, "symbols": 1, "scripts": 2}
    merged.sort(key=lambda s: (cat_order.get(s["category"], 9), s["name"].lower()))

    # Update header + DEFAULT_ENABLED_SETS + CHARACTER_SETS line while keeping all helper functions intact.
    # Use lambdas so re.sub never interprets backslashes inside JSON strings (e.g. "\\" or "\"").
    new_text = re.sub(
        r"^// Sources:.*$",
        lambda _m: "// Sources: victormasson/QuickAccent (MIT), microsoft/PowerToys (MIT), Unicode CLDR (Unicode-3.0), Linux XKB, Unicode Data.",
        text,
        count=1,
        flags=re.MULTILINE,
    )
    default_line = f"export const DEFAULT_ENABLED_SETS = {json.dumps(DEFAULT_ENABLED_SETS, ensure_ascii=False)};"
    sets_line = f"export const CHARACTER_SETS = {json.dumps(merged, ensure_ascii=False, separators=(',', ':'))};"
    new_text = re.sub(
        r"^export const DEFAULT_ENABLED_SETS = \[.*\];$",
        lambda _m: default_line,
        new_text,
        count=1,
        flags=re.MULTILINE,
    )
    new_text = re.sub(
        r"^export const CHARACTER_SETS = \[.*\];$",
        lambda _m: sets_line,
        new_text,
        count=1,
        flags=re.MULTILINE,
    )
    CS_PATH.write_text(new_text, encoding="utf-8")

    # Regenerate unicodeNames.js for ALL code points across all sets (including trigger keys!).
    codepoints: set[int] = set()
    for s in merged:
        for k, vals in s["table"].items():
            for ch in k:
                codepoints.add(ord(ch))
            for v in vals:
                for ch in v:
                    codepoints.add(ord(ch))

    names: dict[str, str] = {}
    missing = 0
    for cp in sorted(codepoints):
        try:
            names[f"{cp:X}"] = unicodedata.name(chr(cp))
        except ValueError:
            missing += 1

    names_line = f"const UNICODE_NAMES = {json.dumps(names, ensure_ascii=False, separators=(',', ':'))};"
    un_text = UN_PATH.read_text(encoding="utf-8")
    un_text = re.sub(
        r"^const UNICODE_NAMES = \{.*\};$",
        lambda _m: names_line,
        un_text,
        count=1,
        flags=re.MULTILINE,
    )
    UN_PATH.write_text(un_text, encoding="utf-8")

    print(
        f"Updated catalog: {len(base_sets)} base + {len(EXTRA_SETS)} curated = {len(merged)} sets, "
        f"{len(names)} Unicode names ({missing} missing vs Unicode {unicodedata.unidata_version})"
    )


if __name__ == "__main__":
    main()
