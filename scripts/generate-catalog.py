#!/usr/bin/env python3
"""Generate characterSets.js and unicodeNames.js from QuickAccent's MIT mappings.

Usage:
    python3 scripts/generate-catalog.py <mappings.rs> <script_mappings.rs> <out_dir>
"""

import json
import re
import sys
import unicodedata
from pathlib import Path

KEY_MAP = {
    **{chr(c): [chr(c).lower()] for c in range(ord("A"), ord("Z") + 1)},
    **{f"Num{d}": [str(d)] for d in range(10)},
    "Comma": [","],
    "Period": ["."],
    "Minus": ["-"],
    "Plus": ["+", "="],
    "Slash": ["/"],
    "Backslash": ["\\"],
    "Divide": ["/"],
    "Multiply": ["*"],
    "Quote": ["'", '"'],
}

DISPLAY_NAMES = {
    "CanadianAboriginalSyllabics": "Canadian Aboriginal Syllabics",
    "CanadianAboriginalSyllabicsExtended": "Canadian Syllabics (Extended)",
    "CanadianAboriginalSyllabicsExtendedA": "Canadian Syllabics (Extended-A)",
    "CrimeanTatar": "Crimean Tatar",
    "CurrencyExtended": "Currency (Extended)",
    "IPA": "IPA (Phonetic)",
    "ProtoIndoEuropean": "Proto-Indo-European",
    "ScottishGaelic": "Scottish Gaelic",
}

SYMBOL_IDS = ["Special", "Currency", "Typography", "Arrows", "Math", "CurrencyExtended"]
SCRIPT_IDS = [
    "Hebrew",
    "Yiddish",
    "Cherokee",
    "Osage",
    "CanadianAboriginalSyllabics",
    "CanadianAboriginalSyllabicsExtended",
    "CanadianAboriginalSyllabicsExtendedA",
]

# Sets whose variants stay identical when Shift is held.
CASE_STABLE_IDS = {
    "Special",
    "Currency",
    "Typography",
    "Arrows",
    "Math",
    "CurrencyExtended",
    "IPA",
    "Hebrew",
    "Yiddish",
    "CanadianAboriginalSyllabics",
    "CanadianAboriginalSyllabicsExtended",
    "CanadianAboriginalSyllabicsExtendedA",
}

# Sets whose uppercase Latin letters use standard .upper(), with explicit overrides below.
UPPERCASE_OVERRIDES = {
    "German": {
        "S": ["ẞ", "SS"],  # Capital Eszett first, classic SS fallback second
    },
    "Turkish": {
        "I": ["İ", "ı", "Î"],
        "i": ["ı", "İ", "î"],
    },
    "CrimeanTatar": {
        "I": ["İ", "ı"],
        "i": ["ı", "İ"],
    },
}

DEFAULT_ENABLED_SETS = [
    "German",
    "French",
    "Spanish",
    "Turkish",
    "Kurdish",
    "Currency",
    "Special",
    "Typography",
    "Arrows",
    "Math",
]


def unescape_rust_str(raw: str) -> str:
    return re.sub(
        r"\\u\{([0-9a-fA-F]+)\}|\\([\\\"\'])",
        lambda m: chr(int(m.group(1), 16)) if m.group(1) else m.group(2),
        raw,
    )


def parse_entries(block: str) -> list[tuple[str, list[str]]]:
    entries: list[tuple[str, list[str]]] = []
    # Match (MappingKey::Foo, &[ ... ]) allowing newlines and comments.
    pattern = re.compile(
        r"\(\s*MappingKey::([A-Za-z0-9]+)\s*,\s*&\[(.*?)\]\s*,?\s*\)",
        re.DOTALL,
    )
    for m in pattern.finditer(block):
        key_name = m.group(1)
        body = m.group(2)
        items = [unescape_rust_str(s) for s in re.findall(r'"((?:[^"\\]|\\.)*)"', body)]
        if items:
            entries.append((key_name, items))
    return entries


def extract_bracketed(text: str, open_pos: int) -> tuple[str, int]:
    """Return contents inside matching [...] starting at open_pos (handling strings/comments)."""
    depth = 0
    i = open_pos
    n = len(text)
    in_str = False
    while i < n:
        ch = text[i]
        if in_str:
            if ch == "\\":
                i += 2
                continue
            if ch == '"':
                in_str = False
        else:
            if ch == "/" and i + 1 < n and text[i + 1] == "/":
                nl = text.find("\n", i)
                i = n if nl == -1 else nl + 1
                continue
            if ch == '"':
                in_str = True
            elif ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
                if depth == 0:
                    return text[open_pos + 1:i], i + 1
        i += 1
    raise ValueError(f"Unclosed bracket starting at {open_pos}")


def parse_script_consts(text: str) -> dict[str, list[tuple[str, list[str]]]]:
    consts: dict[str, list[tuple[str, list[str]]]] = {}
    pat = re.compile(r"pub\(super\)\s+const\s+([A-Z_]+)\s*:\s*LangData\s*=\s*&\[")
    for m in pat.finditer(text):
        body, _ = extract_bracketed(text, m.end() - 1)
        consts[m.group(1)] = parse_entries(body)
    return consts


def parse_match_arms(text: str, script_consts: dict[str, list[tuple[str, list[str]]]]) -> dict[str, list[tuple[str, list[str]]]]:
    sets: dict[str, list[tuple[str, list[str]]]] = {}
    fn_start = text.index("fn get_language_data")
    fn_end = text.index("#[cfg(test)]", fn_start)
    body = text[fn_start:fn_end]

    script_ref = re.compile(r'"([A-Za-z0-9]+)"\s*=>\s*Some\(script_mappings::([A-Z_]+)\)')
    for m in script_ref.finditer(body):
        sets[m.group(1)] = script_consts[m.group(2)]

    inline_pat = re.compile(r'"([A-Za-z0-9]+)"\s*=>\s*Some\(&\[')
    for m in inline_pat.finditer(body):
        arm_body, _ = extract_bracketed(body, m.end() - 1)
        sets[m.group(1)] = parse_entries(arm_body)
    return sets


def build_table_for_set(set_id: str, entries: list[tuple[str, list[str]]]) -> dict[str, list[str]]:
    table: dict[str, list[str]] = {}
    case_stable = set_id in CASE_STABLE_IDS
    overrides = UPPERCASE_OVERRIDES.get(set_id, {})

    def add(base: str, vals: list[str]) -> None:
        bucket = table.setdefault(base, [])
        for v in vals:
            if v and v not in bucket:
                bucket.append(v)

    for key_name, vals in entries:
        bases = KEY_MAP[key_name]
        for base in bases:
            if base in overrides:
                add(base, overrides[base])
            else:
                add(base, vals)
            if base.isalpha() and len(base) == 1 and base.islower():
                up = base.upper()
                if up in overrides:
                    add(up, overrides[up])
                elif case_stable:
                    add(up, vals)
                else:
                    up_vals = []
                    for v in vals:
                        uv = v.upper()
                        if uv not in up_vals:
                            up_vals.append(uv)
                    add(up, up_vals)

    # Ensure explicit overrides appear even if lowercase key only existed.
    for k, vals in overrides.items():
        table[k] = list(vals)

    return table


def category_of(set_id: str) -> str:
    if set_id in SYMBOL_IDS:
        return "symbols"
    if set_id in SCRIPT_IDS:
        return "scripts"
    return "languages"


def display_name(set_id: str) -> str:
    return DISPLAY_NAMES.get(set_id, set_id)


def make_preview(table: dict[str, list[str]]) -> str:
    seen = []
    # Prefer lowercase / primary keys for readable previews.
    for k, vals in table.items():
        if len(k) == 1 and k.isupper():
            continue
        for v in vals:
            if v not in seen and not unicodedata.category(v[0]).startswith("M"):
                seen.append(v)
                if len(seen) >= 6:
                    return " ".join(seen)
    return " ".join(seen)


def main() -> None:
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    mappings_path, script_path, out_dir = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    script_consts = parse_script_consts(script_path.read_text(encoding="utf-8"))
    raw_sets = parse_match_arms(mappings_path.read_text(encoding="utf-8"), script_consts)

    ordered_ids = sorted(
        raw_sets.keys(),
        key=lambda sid: (
            {"languages": 0, "symbols": 1, "scripts": 2}[category_of(sid)],
            SYMBOL_IDS.index(sid) if sid in SYMBOL_IDS else 0,
            display_name(sid).lower(),
        ),
    )

    catalog = []
    codepoints: set[int] = set()
    for sid in ordered_ids:
        table = build_table_for_set(sid, raw_sets[sid])
        for vals in table.values():
            for v in vals:
                for ch in v:
                    codepoints.add(ord(ch))
        catalog.append({
            "id": sid,
            "name": display_name(sid),
            "category": category_of(sid),
            "caseStable": sid in CASE_STABLE_IDS,
            "preview": make_preview(table),
            "table": table,
        })

    unicode_names: dict[str, str] = {}
    missing_names = 0
    for cp in sorted(codepoints):
        try:
            unicode_names[f"{cp:X}"] = unicodedata.name(chr(cp))
        except ValueError:
            missing_names += 1

    # Write characterSets.js
    cs_lines = [
        "// AUTO-GENERATED by scripts/generate-catalog.py — do not edit by hand.",
        "// Sources: victormasson/QuickAccent (MIT), microsoft/PowerToys (MIT), Unicode Data.",
        "",
        f"export const DEFAULT_ENABLED_SETS = {json.dumps(DEFAULT_ENABLED_SETS)};",
        "",
        f"export const CHARACTER_SETS = {json.dumps(catalog, ensure_ascii=False, separators=(',', ':'))};",
        "",
        "export const CHARACTER_SET_BY_ID = new Map(CHARACTER_SETS.map(s => [s.id, s]));",
        "",
        "// Parse a user JSON table (object mapping non-empty base string -> non-empty string[]).",
        "export function parseTable(json) {",
        "    if (!json || typeof json !== 'string' || json.trim() === '')",
        "        return {};",
        "    let table;",
        "    try {",
        "        table = JSON.parse(json);",
        "    } catch {",
        "        return null;",
        "    }",
        "    if (typeof table !== 'object' || table === null || Array.isArray(table))",
        "        return null;",
        "    for (const [base, variants] of Object.entries(table)) {",
        "        if (base === '' || !Array.isArray(variants))",
        "            return null;",
        "        if (!variants.every(v => typeof v === 'string' && v !== ''))",
        "            return null;",
        "    }",
        "    return table;",
        "}",
        "",
        "// Pretty one-line-per-key JSON for the custom editor.",
        "export function formatTable(table) {",
        "    const lines = Object.entries(table).map(([base, variants]) =>",
        "        `  ${JSON.stringify(base)}: [${variants.map(v => JSON.stringify(v)).join(', ')}]`);",
        "    return lines.length ? `{\\n${lines.join(',\\n')}\\n}` : '{}';",
        "}",
        "",
        "// Merge `extra` into `base` preserving order and deduplicating.",
        "export function mergeTables(base, extra) {",
        "    const out = {};",
        "    for (const [key, variants] of Object.entries(base))",
        "        out[key] = [...variants];",
        "    for (const [key, variants] of Object.entries(extra))",
        "        out[key] = [...new Set([...(out[key] ?? []), ...variants])];",
        "    return out;",
        "}",
        "",
        "// Compile the active lookup table from ordered enabledSets + optional custom JSON.",
        "export function compileCharacterTable(enabledSets, customTable = {}, options = {}) {",
        "    const {customFirst = true, overrideOnly = false} = options;",
        "    const safeCustom = customTable && typeof customTable === 'object' ? customTable : {};",
        "    if (overrideOnly)",
        "        return mergeTables({}, safeCustom);",
        "",
        "    let out = {};",
        "    if (customFirst)",
        "        out = mergeTables(out, safeCustom);",
        "",
        "    const seen = new Set();",
        "    for (const id of enabledSets ?? []) {",
        "        if (seen.has(id))",
        "            continue;",
        "        seen.add(id);",
        "        const entry = CHARACTER_SET_BY_ID.get(id);",
        "        if (entry)",
        "            out = mergeTables(out, entry.table);",
        "    }",
        "",
        "    if (!customFirst)",
        "        out = mergeTables(out, safeCustom);",
        "    return out;",
        "}",
        "",
        "// Return {sets, keys, chars} summary stats for a compiled table.",
        "export function tableStats(enabledSets, table) {",
        "    const keys = Object.keys(table);",
        "    let chars = 0;",
        "    for (const k of keys)",
        "        chars += table[k].length;",
        "    return {",
        "        sets: (enabledSets ?? []).filter(id => CHARACTER_SET_BY_ID.has(id)).length,",
        "        keys: keys.length,",
        "        chars,",
        "    };",
        "}",
        "",
        "// Filter CHARACTER_SETS by query (matches id, display name, category, or any sample char).",
        "export function searchCharacterSets(query) {",
        "    const q = (query ?? '').trim().toLowerCase();",
        "    if (!q)",
        "        return CHARACTER_SETS;",
        "    return CHARACTER_SETS.filter(set => {",
        "        if (set.id.toLowerCase().includes(q) || set.name.toLowerCase().includes(q) || set.category.includes(q))",
        "            return true;",
        "        for (const vals of Object.values(set.table)) {",
        "            if (vals.some(v => v.toLowerCase().includes(q) || v.includes(query.trim())))",
        "                return true;",
        "        }",
        "        return false;",
        "    });",
        "}",
        "",
        "// Shareable preset file helpers (compatible with upstream Accent Hold).",
        "export function serializePreset(name, table) {",
        "    const accents = formatTable(table).replace(/\\n/g, '\\n  ');",
        '    return `{\\n  "name": ${JSON.stringify(name)},\\n  "accents": ${accents}\\n}\\n`;',
        "}",
        "",
        "export function parsePresetFile(text) {",
        "    let data;",
        "    try {",
        "        data = JSON.parse(text);",
        "    } catch {",
        "        return null;",
        "    }",
        "    if (typeof data !== 'object' || data === null || Array.isArray(data))",
        "        return null;",
        "    if (data.accents !== undefined && typeof data.accents === 'object' &&",
        "        data.accents !== null && !Array.isArray(data.accents) &&",
        "        (data.name === undefined || typeof data.name === 'string')) {",
        "        const table = parseTable(JSON.stringify(data.accents));",
        "        if (table === null)",
        "            return null;",
        "        return {name: (data.name ?? '').trim(), table};",
        "    }",
        "    const table = parseTable(text);",
        "    return table === null ? null : {name: '', table};",
        "}",
        "",
        "export function parseUserPresets(json) {",
        "    let data;",
        "    try {",
        "        data = JSON.parse(json);",
        "    } catch {",
        "        return {};",
        "    }",
        "    if (typeof data !== 'object' || data === null || Array.isArray(data))",
        "        return {};",
        "    const out = {};",
        "    for (const [name, table] of Object.entries(data)) {",
        "        if (name.trim() === '')",
        "            continue;",
        "        const ok = parseTable(JSON.stringify(table));",
        "        if (ok !== null)",
        "            out[name] = ok;",
        "    }",
        "    return out;",
        "}",
        "",
    ]
    (out_dir / "characterSets.js").write_text("\n".join(cs_lines), encoding="utf-8")

    # Write unicodeNames.js
    un_lines = [
        "// AUTO-GENERATED by scripts/generate-catalog.py — do not edit by hand.",
        f"// Official Unicode names (Unicode {unicodedata.unidata_version}) for all catalog code points.",
        "",
        f"const UNICODE_NAMES = {json.dumps(unicode_names, ensure_ascii=False, separators=(',', ':'))};",
        "",
        "export function codePointLabel(ch) {",
        "    const cp = ch.codePointAt(0);",
        "    const key = cp.toString(16).toUpperCase();",
        "    const hex = key.padStart(4, '0');",
        "    const name = UNICODE_NAMES[key];",
        "    return name ? `U+${hex} · ${name}` : `U+${hex}`;",
        "}",
        "",
        "export function describeText(text) {",
        "    if (!text)",
        "        return '';",
        "    if (text.length === 1)",
        "        return codePointLabel(text);",
        "    if (text.length === 2) {",
        "        const c0 = text.charCodeAt(0);",
        "        const c1 = text.charCodeAt(1);",
        "        if (c0 >= 0xd800 && c0 <= 0xdbff && c1 >= 0xdc00 && c1 <= 0xdfff)",
        "            return codePointLabel(text);",
        "    }",
        "    const chars = Array.from(text);",
        "    let out = '';",
        "    for (let i = 0; i < chars.length; i++) {",
        "        const cp = chars[i].codePointAt(0);",
        "        const key = cp.toString(16).toUpperCase();",
        "        const hex = key.padStart(4, '0');",
        "        const name = UNICODE_NAMES[key];",
        "        if (i > 0)",
        "            out += ' + ';",
        "        out += name ? `U+${hex} ${name}` : `U+${hex}`;",
        "    }",
        "    return out;",
        "}",
        "",
        "// Render standalone combining marks (e.g. Arabic tashkeel, Hebrew niqqud) on a dotted circle",
        "// so chips stay legible while still committing the raw combining mark.",
        "export function displayChipText(text) {",
        "    if (!text)",
        "        return '';",
        "    // General_Category=Mn starts at U+0300; skip the regex for ordinary letters/symbols.",
        "    if (text.charCodeAt(0) < 0x300)",
        "        return text;",
        "    return /^\\p{Mn}+$/u.test(text) ? `\\u25CC${text}` : text;",
        "}",
        "",
    ]
    (out_dir / "unicodeNames.js").write_text("\n".join(un_lines), encoding="utf-8")

    print(
        f"Generated {len(catalog)} sets, {len(unicode_names)} Unicode names "
        f"({missing_names} newer than Unicode {unicodedata.unidata_version})"
    )


if __name__ == "__main__":
    main()
