// Pure-GJS unit tests for Accent Hold Plus (run with: gjs -m tests/run.js).
import {
    HoldMachine, makeKey, surroundingInfo, surroundingRun, deletableCount,
    snapshotSurrounding, planReplacement, installKeyFilter,
    normalizePageSize, effectivePageSize,
} from '../holdMachine.js';
import {
    monitorAt, clampToMonitor, cursorRectUsable, anchorPoint, computePopupPosition,
    resolvePopupClasses, popupInlineStyle, resolveIsDark,
} from '../popupUtils.js';
import {
    CHARACTER_SETS,
    CHARACTER_SET_BY_ID,
    DEFAULT_ENABLED_SETS,
    applyRecentPicks,
    compileCharacterTable,
    parsePresetFile,
    searchCharacterSets,
    serializePreset,
    tableStats,
} from '../characterSets.js';
import {describeText, displayChipText} from '../unicodeNames.js';
import {MODES, play} from '../demoScript.js';

let passed = 0;
let failed = 0;

function assert(cond, msg) {
    if (!cond)
        throw new Error(msg);
}

function assertEq(actual, expected, msg) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e)
        throw new Error(`${msg}: expected ${e}, got ${a}`);
}

function test(name, fn) {
    try {
        fn();
        passed++;
        print(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        printerr(`  ✗ ${name}: ${e.message}`);
    }
}

print('Accent Hold Plus v1.0.0 — Pure GJS Test Suite');

const BIG_TABLE = {
    a: ['ä', 'à', 'â', 'á', 'ã', 'æ', 'ȧ', 'ǽ', '∀', 'ᵃ', 'ₐ', '∧'],
    A: ['Ä', 'À', 'Â', 'Á', 'Ã', 'Æ'],
    e: ['é', 'è', 'ê', 'ë'],
    E: ['É', 'È', 'Ê', 'Ë'],
    s: ['ß'],
    S: ['ẞ', 'SS'],
};

const keyA = (extra = {}) => makeKey({keyval: 0x61, keycode: 30, char: 'a', ...extra});
const keySpace = (extra = {}) => makeKey({keyval: 0x20, keycode: 57, name: 'space', ...extra});
const keyShift = (extra = {}) => makeKey({keyval: 0xffe1, keycode: 42, modifier: true, shiftKey: true, ...extra});
const keyLeft = (extra = {}) => makeKey({keyval: 0xff51, keycode: 105, name: 'Left', ...extra});
const keyRight = (extra = {}) => makeKey({keyval: 0xff53, keycode: 106, name: 'Right', ...extra});
const keyPageDown = (extra = {}) => makeKey({keyval: 0xff56, keycode: 109, name: 'Page_Down', ...extra});
const keyPageUp = (extra = {}) => makeKey({keyval: 0xff55, keycode: 104, name: 'Page_Up', ...extra});
const keyDigit = (d, extra = {}) => makeKey({keyval: 0x30 + d, keycode: 1 + d, char: String(d), ...extra});
const keyEnter = (extra = {}) => makeKey({keyval: 0xff0d, keycode: 28, name: 'Return', ...extra});

test('quick tap passes through immediately (zero lag)', () => {
    const m = new HoldMachine(() => BIG_TABLE);
    const down = m.key(keyA(), 0);
    assertEq(down.consumed, false, 'press consumed');
    assertEq(down.actions[0][0], 'arm', 'armed');
    const up = m.key(keyA({release: true}), 50);
    assertEq(up.consumed, false, 'release consumed');
    assertEq(up.actions, [['disarm']], 'disarmed');
});

test('activationMode=space never opens on hold timer, opens on Key+Space', () => {
    const m = new HoldMachine(() => BIG_TABLE, {
        activationMode: () => 'space',
        pickMode: () => 'release',
        spaceMinHoldMs: () => 90,
    });
    const arm = m.key(keyA(), 1000);
    assertEq(arm.actions[0][0], 'track', 'tracks key without hold timer');
    assertEq(m.holdElapsed(), [], 'hold timer does nothing in space mode');

    // Rollover guard (<90ms)
    const fast = m.key(keySpace(), 1040);
    assertEq(fast.consumed, false, 'fast rollover space passes through');
    assertEq(m.state, 'idle', 'back to idle');

    // Intentional Key + Space
    m.key(keyA(), 2000);
    const open = m.key(keySpace(), 2120);
    assertEq(open.consumed, true, 'Key+Space opens popup');
    assert(open.actions.some(a => a[0] === 'show'), 'show action emitted');
    assertEq(m.key(keySpace(), 2150).actions, [], 'Space repeat swallowed');
    assertEq(m.key(keySpace({release: true}), 2160).consumed, true, 'Space release swallowed');
    const next = m.key(keySpace(), 2200);
    assertEq(next.actions, [['move', 1]], 'second Space cycles');
    m.key(keySpace({release: true}), 2210);
    const pick = m.key(keyA({release: true}), 2250);
    assertEq(pick.actions, [['hide'], ['replace', 'a', 'à']], 'release commits à');
});

test('activationMode=arrows triggers with Left/Right arrows', () => {
    const m = new HoldMachine(() => BIG_TABLE, {
        activationMode: () => 'arrows',
        pickMode: () => 'release',
        spaceMinHoldMs: () => 50,
    });
    m.key(keyA(), 1000);
    const openLeft = m.key(keyLeft(), 1100);
    assert(openLeft.actions.some(a => a[0] === 'show' && a[1].index === 11), 'Left opens on last item');
    m.key(keyLeft({release: true}), 1120);
    m.cancel();

    m.key(keyA(), 2000);
    const openRight = m.key(keyRight(), 2100);
    assert(openRight.actions.some(a => a[0] === 'show' && a[1].index === 0), 'Right opens on first item');
});

test('activationMode=hold-or-space opens either on timer or Key+Space', () => {
    const m = new HoldMachine(() => BIG_TABLE, {
        activationMode: () => 'hold-or-space',
        spaceMinHoldMs: () => 80,
    });
    m.key(keyA(), 0);
    assertEq(m.holdElapsed()[1][0], 'show', 'timer opens');
    m.cancel();

    m.key(keyA(), 1000);
    const early = m.key(keySpace(), 1100);
    assert(early.actions.some(a => a[0] === 'show'), 'Space opens early');
});

test('spaceWhenOpen supports dismiss, cycle, and confirm in hold mode', () => {
    for (const [sp, expectedConsumed, expectedKind] of [
        ['dismiss', false, 'hide'],
        ['cycle', true, 'move'],
        ['confirm', true, 'replace'],
    ]) {
        const m = new HoldMachine(() => BIG_TABLE, {
            activationMode: () => 'hold',
            spaceWhenOpen: () => sp,
        });
        m.key(keyA(), 0);
        m.holdElapsed();
        m.key(keyA({release: true}), 400);
        const res = m.key(keySpace(), 500);
        assertEq(res.consumed, expectedConsumed, `spaceWhenOpen=${sp} consumed`);
        assert(res.actions.some(a => a[0] === expectedKind), `spaceWhenOpen=${sp} action`);
    }
});

test('arbitrary pageSize (including 0=All and >9) works cleanly', () => {
    assertEq(normalizePageSize(0), 0, '0 stays All');
    assertEq(normalizePageSize(15), 15, '15 kept');
    assertEq(effectivePageSize(0, 22), 22, 'All spans total count');

    const mAll = new HoldMachine(() => BIG_TABLE, {pageSize: () => 0});
    mAll.key(keyA(), 0);
    const shownAll = mAll.holdElapsed();
    assertEq(shownAll[1][1].pageSize, 0, 'payload pageSize=0');
    assertEq(mAll.stepPage(1), [], 'no paging when All');
    mAll.cancel();

    const m9 = new HoldMachine(() => BIG_TABLE, {pageSize: () => 9});
    m9.key(keyA(), 0);
    m9.holdElapsed();
    assertEq(m9.key(keyPageDown()).actions, [['move', 9]], 'Page_Down moves to page 2');
    assertEq(m9.key(keyDigit(2)).actions, [['hide'], ['replace', 'a', 'ₐ']], 'digit 2 picks index 10');
    m9.key(keyA(), 0);
    m9.holdElapsed();
    assertEq(m9.key(keyPageUp()).actions, [['move', 9]], 'Page_Up wraps to last page');
});

test('keycode-based _swallowed cleans up even if Shift alters release keyval', () => {
    const m = new HoldMachine(() => BIG_TABLE);
    m.key(keyA(), 0);
    m.holdElapsed();
    assertEq(m.key(keyRight()).consumed, true, 'Right press swallowed');
    assertEq(m.key(keyRight({keyval: 0xff98, release: true})).consumed, true, 'Right release swallowed');
    assertEq(m._swallowed.size, 0, '_swallowed cleared');
});

test('Shift tap toggles case and still replaces originalBase', () => {
    const m = new HoldMachine(() => BIG_TABLE, {shiftCaseToggle: () => true});
    m.key(keyA(), 0);
    m.holdElapsed();
    m.key(keyA({release: true}), 450);
    m.key(keyShift());
    const toggled = m.key(keyShift({release: true}));
    assertEq(toggled.actions[0][1].base, 'A', 'switched to A');
    assertEq(m.key(keyEnter()).actions, [['hide'], ['replace', 'a', 'Ä']], 'replaces lowercase a with Ä');
});

test('surroundingRun and deletableCount handle GNOME 45 and 46+ formats', () => {
    assertEq(surroundingRun(['heee', 4], 'e'), 3, 'GNOME 45');
    assertEq(surroundingRun(['heee', 4, 4], 'e'), 3, 'GNOME 46+');
    assertEq(surroundingRun(['heee', 2, 4], 'e'), -1, 'selection rejected');
    assertEq(deletableCount(1, 3), 2, 'deletes newly inserted chars');
    assertEq(deletableCount(-1, 2), 1, 'fallback deletes 1');
});

test('surrounding scans handle astral code points and bounds', () => {
    assertEq(surroundingRun(['a😀😀', 3], '😀'), 2, 'trailing astral run');
    assertEq(surroundingRun(['x😀a', 3], 'a'), 1, 'BMP after astral');
    assertEq(surroundingRun(['a😀😀', 4], '😀'), -1, 'out of range');
    assertEq(surroundingInfo(['a😀b', 1, 2], 'a'), {run: 1, hasSelection: true}, 'selection after astral');
    assertEq(surroundingInfo(['😀😀', 2], '😀'), {run: 2, hasSelection: false}, 'full astral run');
});

test('applyRecentPicks promotes without mutating the cached base table', () => {
    const base = compileCharacterTable(['German']);
    const snapshot = JSON.stringify(base);
    const out = applyRecentPicks(base, {a: ['ä', '✕', 'ä'], o: ['ö']});
    assertEq(out.a[0], 'ä', 'promoted');
    assert(!out.a.includes('✕'), 'unknown not injected');
    assertEq(out.o[0], 'ö', 'promoted o');
    assertEq(JSON.stringify(base), snapshot, 'base unchanged');
    assert(base !== out, 'copy returned');
    assertEq(applyRecentPicks(base, {}), base, 'identity when nothing changes');
});

const MON = [{x: 0, y: 0, width: 1920, height: 1080}, {x: 1920, y: 0, width: 1920, height: 1080}];
test('placement helpers select monitor and clamp inside edges', () => {
    assertEq(monitorAt(MON, MON[0], 2100, 100), MON[1], 'second monitor');
    const [cx, cy] = clampToMonitor(1900, 1060, 200, 80, MON[0]);
    assert(cx <= 1920 - 200 - 6 && cy <= 1080 - 80 - 6, 'clamped');
    assertEq(cursorRectUsable({x: 0, y: 0, width: 2, height: 18}, MON[0]), false, 'origin ignored');
    assertEq(anchorPoint({x: 500, y: 300, width: 2, height: 18}, MON[0], [10, 10]), [500, 326], 'cursor anchor');
    assertEq(computePopupPosition('center', {width: 200, height: 60, monitor: MON[0]}), [860, 510], 'center');
    assertEq(computePopupPosition('top', {width: 200, height: 60, monitor: MON[0]}), [860, 12], 'top');
    assertEq(computePopupPosition('bottom', {width: 200, height: 60, monitor: MON[0]}), [860, 1008], 'bottom');
    assertEq(computePopupPosition('top-left', {width: 200, height: 60, monitor: MON[0]}), [12, 12], 'top-left');
    assertEq(computePopupPosition('top-right', {width: 200, height: 60, monitor: MON[0]}), [1708, 12], 'top-right');
    assertEq(computePopupPosition('bottom-left', {width: 200, height: 60, monitor: MON[0]}), [12, 1008], 'bottom-left');
    assertEq(computePopupPosition('bottom-right', {width: 200, height: 60, monitor: MON[0]}), [1708, 1008], 'bottom-right');
    assertEq(computePopupPosition('above-cursor', {rect: {x: 500, y: 300, width: 2, height: 18}, frame: MON[0], width: 200, height: 60, monitor: MON[0]}), [500, 232], 'above-cursor');
    assertEq(computePopupPosition('above-cursor', {rect: {x: 500, y: 20, width: 2, height: 18}, frame: MON[0], width: 200, height: 60, monitor: MON[0]}), [500, 46], 'above-cursor flips below near top edge');
});

test('imPatch chains cleanly and becomes inert when removed out of order', () => {
    const calls = [];
    const proto = {
        process_key_event_async(kv) {
            calls.push(['orig', kv]);
        },
        process_key_event_async_finish() {
            return false;
        },
    };
    const p1 = installKeyFilter(proto, kv => kv === 1);
    const p2 = installKeyFilter(proto, kv => kv === 2);
    let handled = null;
    proto.process_key_event_async(1, 0, 0, null, (_o, r) => {
        handled = proto.process_key_event_async_finish(r);
    });
    assertEq(handled, true, 'p1 swallowed 1');
    p1.remove();
    proto.process_key_event_async(1, 0, 0, null, () => {});
    assertEq(calls.length, 1, 'p1 inert');
    p2.remove();
});

test('all 60 sets, German ẞ, Arabic/Sorani, presets, search, and Unicode names', () => {
    assertEq(CHARACTER_SETS.length, 60, '60 sets');
    for (const s of CHARACTER_SETS)
        assert(Object.keys(s.table).length > 0, `non-empty ${s.id}`);
    assertEq(CHARACTER_SET_BY_ID.get('German').table.S, ['ẞ', 'SS'], 'German ẞ');
    for (const id of ['Arabic', 'ArabicKurdish', 'ArabicPersian', 'ArabicDiacritics', 'ArabicNumerals', 'ArabicScript', 'Russian', 'Cyrillic', 'GreekPolytonic', 'SymbolsExtended'])
        assert(CHARACTER_SET_BY_ID.has(id), `has ${id}`);

    // Native Arabic sets must never collide with ASCII English keys.
    for (const id of ['Arabic', 'ArabicKurdish', 'ArabicPersian', 'ArabicDiacritics']) {
        const asciiKeys = Object.keys(CHARACTER_SET_BY_ID.get(id).table).filter(k => k.codePointAt(0) < 128);
        assertEq(asciiKeys, [], `no ASCII collision in ${id}`);
    }

    const t1 = compileCharacterTable(DEFAULT_ENABLED_SETS, {a: ['★']}, {customFirst: true});
    assertEq(t1.a[0], '★', 'custom first');
    assertEq(t1.a[1], 'ä', 'German second');
    assertEq(t1['ا'].slice(0, 4), ['أ', 'إ', 'آ', 'ٱ'], 'Arabic hamzas first');
    assert(t1['ر'].includes('ڕ') && t1['ل'].includes('ڵ') && t1['ه'].includes('ە'), 'Sorani Kurdish variants');
    assertEq(displayChipText('\u064E'), '\u25CC\u064E', 'combining mark uses dotted circle');
    assertEq(displayChipText('أ'), 'أ', 'regular Arabic letter unchanged');

    assert(searchCharacterSets('kurd').some(s => s.id === 'Kurdish'), 'search name');
    assert(searchCharacterSets('arab').some(s => s.id === 'Arabic'), 'search Arabic');
    assert(searchCharacterSets('ڕ').some(s => s.id === 'ArabicKurdish'), 'search Sorani char');
    assert(searchCharacterSets('€').some(s => s.id === 'Currency'), 'search char');
    assertEq(parsePresetFile(serializePreset('T', {e: ['é']})), {name: 'T', table: {e: ['é']}}, 'preset round-trip');
    assertEq(describeText('ä'), 'U+00E4 · LATIN SMALL LETTER A WITH DIAERESIS', 'Unicode ä');
    assertEq(describeText('\u064E'), 'U+064E · ARABIC FATHA', 'Unicode fatha');
    assert(tableStats(DEFAULT_ENABLED_SETS, compileCharacterTable(DEFAULT_ENABLED_SETS)).chars > 650, 'rich default');
});

test('Arabic hold flow skips case toggle and replaces native letter cleanly', () => {
    const arTable = compileCharacterTable(['Arabic', 'ArabicKurdish']);
    const m = new HoldMachine(() => arTable);
    const keyAlef = (extra = {}) => makeKey({keyval: 0x05c7, keycode: 35, char: 'ا', ...extra});
    const down = m.key(keyAlef(), 0);
    assertEq(down.actions[0][0], 'arm', 'alef armed');
    const opened = m.holdElapsed();
    const show = opened.find(a => a[0] === 'show');
    assert(show && show[1].hasAltCase === false, 'no case toggle for Arabic');
    assertEq(show[1].candidates[0], 'أ', 'first variant is أ');
    m.key(keyAlef({release: true}), 350);
    assertEq(m.key(keyEnter()).actions, [['hide'], ['replace', 'ا', 'أ']], 'replaces ا with أ');
});

test('demo scripts replay cleanly', () => {
    for (const mode of MODES)
        assertEq(play(mode).frames.at(-1).text, 'trè', `demo ${mode}`);
});

test('all 4 popupStyle theme modes produce distinct class lists', () => {
    const auto = resolvePopupClasses('auto', true);
    const glass = resolvePopupClasses('glass', true);
    const dark = resolvePopupClasses('dark', true);
    const light = resolvePopupClasses('light', false);
    assert(auto.includes('bms-popup-blur-target') && auto.includes('ahp-auto'), 'auto');
    assert(glass.includes('bms-popup-blur-target') && glass.includes('ahp-glass'), 'glass');
    assert(!dark.includes('bms-popup-blur-target') && dark.includes('ahp-solid'), 'solid dark');
    assert(!light.includes('bms-popup-blur-target') && light.includes('ahp-solid'), 'solid light');
    assertEq(new Set([auto, glass, dark, light]).size, 4, 'all 4 distinct');
    assertEq(popupInlineStyle(18), 'border-radius: 18px;', 'radius');
    assertEq(resolveIsDark('light', null), false, 'forced light');
});

test('useNumberKeys=false lets digits pass through and wrapNavigation=false clamps', () => {
    const m = new HoldMachine(() => BIG_TABLE, {
        useNumberKeys: () => false,
        wrapNavigation: () => false,
    });
    m.key(keyA(), 0);
    m.holdElapsed();
    m.key(keyA({release: true}), 400);
    // Left at index 0 clamps instead of wrapping to 11
    assertEq(m.key(keyLeft()).actions, [['move', 0]], 'clamps at 0');
    // Pressing '2' does NOT pick a variant; closes popup and passes through as new key
    const d2 = m.key(keyDigit(2));
    assertEq(d2.consumed, false, 'digit passes through when disabled');
    assertEq(d2.actions[0], ['hide'], 'popup hides');
});

test('planReplacement handles normal, autocomplete, stale, manual selection, and Arabic', () => {
    const snap = (text, cursor, anchor = cursor, supported = true) =>
        ({supported, text, cursor, anchor});
    // Normal typing & duplicate trailing letter & auto-repeat
    assertEq(planReplacement(snap('', 0), snap('e', 1), 'e'), {strategy: 'delete_surrounding', count: 1}, 'normal');
    assertEq(planReplacement(snap('be', 2), snap('bee', 3), 'e'), {strategy: 'delete_surrounding', count: 1}, 'dup');
    assertEq(planReplacement(snap('', 0), snap('eee', 3), 'e'), {strategy: 'delete_surrounding', count: 3}, 'repeat');
    // Live inline autocomplete selection -> backspace(2); stale selection or frozen cache -> sentinel_delete(2)
    assertEq(planReplacement(snap('', 0), snap('docker', 1, 6), 'd'), {strategy: 'backspace', count: 2}, 'auto fwd');
    assertEq(planReplacement(snap('', 0), snap('docker', 6, 1), 'd'), {strategy: 'backspace', count: 2}, 'auto rev');
    assertEq(planReplacement(snap('docker', 1, 6), snap('docker', 1, 6), 'd'), {strategy: 'sentinel_delete', count: 2}, 'stale sel');
    // Manual selection replaced by base letter (and optionally autocompleted)
    assertEq(planReplacement(snap('hello', 0, 5), snap('d', 1), 'd'), {strategy: 'delete_surrounding', count: 1}, 'manual sel');
    assertEq(planReplacement(snap('hello', 0, 5), snap('docker', 1, 6), 'd'), {strategy: 'backspace', count: 2}, 'manual+auto');
    // Unsupported falls back to plain backspace(1); frozen surrounding cache uses sentinel_delete(2)
    assertEq(planReplacement(snapshotSurrounding(null), snapshotSurrounding(null), 'e'), {strategy: 'backspace', count: 1}, 'unsup');
    assertEq(planReplacement(snap('docker/', 7), snap('docker/', 7), 'o'), {strategy: 'sentinel_delete', count: 2}, 'frozen cache');
    // Arabic RTL normal & autocomplete
    assertEq(planReplacement(snap('مرحبا', 5), snap('مرحباا', 6), 'ا'), {strategy: 'delete_surrounding', count: 1}, 'ar normal');
    assertEq(planReplacement(snap('', 0), snap('محمد', 1, 4), 'م'), {strategy: 'backspace', count: 2}, 'ar auto');
});

test('rollover guard window triggers only between min and max ms', () => {
    const m = new HoldMachine(() => ({e: ['é', 'è']}), {
        activationMode: () => 'space',
        spaceMinHoldMs: () => 100,
        spaceMaxHoldMs: () => 500,
    });
    // Below min (50 ms) -> does not open
    m.key(makeKey({char: 'e', keycode: 18, name: 'e'}), 1000);
    let r = m.key(makeKey({char: ' ', keycode: 57, name: 'space'}), 1050);
    assert(!r.consumed && m.state === 'idle', 'below min blocked');

    // Above max (600 ms) -> does not open
    m.key(makeKey({char: 'e', keycode: 18, name: 'e'}), 2000);
    r = m.key(makeKey({char: ' ', keycode: 57, name: 'space'}), 2600);
    assert(!r.consumed && m.state === 'idle', 'above max blocked');

    // Inside window (250 ms) -> opens cleanly
    m.key(makeKey({char: 'e', keycode: 18, name: 'e'}), 3000);
    r = m.key(makeKey({char: ' ', keycode: 57, name: 'space'}), 3250);
    assert(r.consumed && m.state === 'open', 'inside window opens');
});

test('compileCharacterTable promotes recentPicks to front without leaking disabled variants', () => {
    const tbl = compileCharacterTable(['German'], {}, {recentPicks: {a: ['ä', '✕'], o: ['ö']}});
    assertEq(tbl.a[0], 'ä', 'ä promoted to front');
    assert(!tbl.a.includes('✕'), 'disabled/unknown variant not injected');
    assertEq(tbl.o[0], 'ö', 'ö promoted to front');
    // override-table-only must still honor sort-by-recent identically to Python/Rust engines.
    const ov = compileCharacterTable([], {a: ['★', 'ä']}, {overrideOnly: true, recentPicks: {a: ['ä']}});
    assertEq(ov.a, ['ä', '★'], 'recent promoted in override-only mode');
});

print(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0)
    imports.system.exit(1);
