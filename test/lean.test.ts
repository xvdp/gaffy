// Lean 4 data (core/lean.ts): .ilean parsing, value start, kernel export, proof status, script choice; Lean labels and
// arrowheads (labels.ts, grid.ts). Made-up declarations.
import { describe, expect, it } from 'vitest';
import { toText } from '../src/core/grid';
import { nodeLabel } from '../src/core/labels';
import {
    checkedUses, declAt, kindLabel, spanAt, spansOf, leanVersion, moduleOfPath, parseIlean, parseKernel, partAt, scriptFor, statusOf,
    toolchainDir, userName, validModule, valueStart,
} from '../src/core/lean';
import { GNode, NodeKey } from '../src/core/model';
import { buildScene } from '../src/core/scene';
import { deepMerge, DEFAULT_STYLE, glyphSet } from '../src/core/style';
import { emptyDoc } from '../src/core/viewdoc';

const SRC = [
    'import Moo.Base',                                            // 0
    '',                                                           // 1
    'namespace Zoinks',                                           // 2
    '/-- Doc of `magoo`: `x := 1` in a comment. -/',              // 3
    'theorem magoo (n : Nat) (k : Nat := 0) -- a := in a comment', // 4
    '    : shoo n = doo n := by',                                 // 5
    '  rw [scoobie]',                                             // 6
    '',                                                           // 7
    'def jinkies : Nat → Nat',                                    // 8
    '  | 0 => doo 0',                                             // 9
    '  | n + 1 => shoo n',                                        // 10
    'structure Wibble where',                                     // 11
    '  x : Nat',                                                  // 12
    'end Zoinks',                                                 // 13
];

const ILEAN = JSON.stringify({
    version: 5, module: 'Moo.Zoinks', directImports: [],
    decls: {
        'Zoinks.magoo': [3, 0, 6, 15, 4, 8, 4, 13],
        'Zoinks.jinkies': [8, 0, 10, 19, 8, 4, 8, 11],
        '_private.Moo.Zoinks.0.Zoinks.Wibble': [11, 0, 12, 9, 11, 10, 11, 16],
    },
    references: {
        [JSON.stringify({ c: { m: 'Moo.Base', n: 'Moo.shoo' } })]: { definition: null, usages: [[5, 6, 5, 10, 'Zoinks.magoo'], [10, 13, 10, 17, 'Zoinks.jinkies']] },
        [JSON.stringify({ c: { m: 'Moo.Base', n: 'Moo.doo' } })]: { definition: null, usages: [[5, 15, 5, 18, 'Zoinks.magoo'], [9, 9, 9, 12, 'Zoinks.jinkies']] },
        [JSON.stringify({ c: { m: 'Moo.Base', n: 'Moo.scoobie' } })]: { definition: null, usages: [[6, 6, 6, 13, 'Zoinks.magoo'], [6, 6, 6, 13, 'Zoinks.magoo']] },
        [JSON.stringify({ c: { m: 'Moo.Zoinks', n: 'Zoinks.magoo' } })]: { definition: [4, 8, 4, 13], usages: [] },
        [JSON.stringify({ f: 'n' })]: { definition: [4, 15, 4, 16], usages: [[5, 11, 5, 12, 'Zoinks.magoo']] },
        [JSON.stringify({ c: { m: 'Init.Prelude', n: 'Nat' } })]: { definition: null, usages: [[4, 19, 4, 22]] },
    },
});

describe('.ilean files', () => {
    const m = parseIlean(ILEAN);
    it('reads declarations, user names of private ones, first use per constant, constants only', () => {
        expect(m.module).toBe('Moo.Zoinks');
        expect(m.decls.map((d) => d.name)).toEqual(['Zoinks.magoo', 'Zoinks.jinkies', 'Zoinks.Wibble']);
        expect(m.uses.get('Zoinks.magoo')!.map((u) => [u.target, u.line, u.col])).toEqual([['Moo.shoo', 5, 6], ['Moo.doo', 5, 15], ['Moo.scoobie', 6, 6]]);
        expect(m.uses.get('Zoinks.jinkies')!.map((u) => u.target)).toEqual(['Moo.doo', 'Moo.shoo']);
        expect(m.defs.get('Moo.scoobie')).toBe('Moo.Base');
        expect([...m.uses.keys()]).not.toContain(undefined);
        expect(userName('_private.Moo.Zoinks.0.Zoinks.Wibble')).toBe('Zoinks.Wibble');
        expect(() => parseIlean(JSON.stringify({ version: 4, module: 'X' }))).toThrow(/format 4/);
    });
    it('finds the constant named at a position: uses and definitions, innermost span', () => {
        const spans = spansOf(ILEAN);
        expect(spanAt(spans, 5, 8)).toMatchObject({ target: 'Moo.shoo', module: 'Moo.Base' });
        expect(spanAt(spans, 4, 10)).toMatchObject({ target: 'Zoinks.magoo', module: 'Moo.Zoinks' });
        expect(spanAt(spans, 4, 2)).toBeUndefined();
        expect(spans.some((s) => s.target === 'n')).toBe(false);
    });
    it('finds the declaration at a position', () => {
        expect(declAt(m, 6, 4)?.name).toBe('Zoinks.magoo');
        expect(declAt(m, 9, 2)?.name).toBe('Zoinks.jinkies');
        expect(declAt(m, 1, 0)).toBeUndefined();
    });
    it('splits uses at the value start: `:=` outside brackets, line-leading `|`, `where`; comments and defaults skipped', () => {
        const [magoo, jinkies, wibble] = m.decls;
        expect(valueStart(SRC, magoo)).toEqual({ line: 5, col: 21 });
        expect(valueStart(SRC, jinkies)).toEqual({ line: 9, col: 2 });
        expect(valueStart(SRC, wibble)).toEqual({ line: 11, col: 17 });
        const start = valueStart(SRC, magoo);
        expect(partAt(start, 5, 6)).toBe('type');
        expect(partAt(start, 6, 6)).toBe('value');
        expect(partAt(undefined, 0, 0)).toBe('value');
    });
});

const KERNEL = JSON.stringify({
    gaffy: 'lean-deps', format: 1, lean: '4.35.0', modules: 2,
    names: ['Moo.Base', 'Moo.Zoinks', 'Zoinks.magoo', 'Moo.shoo', 'Moo.doo', 'Moo.scoobie', 'instAddNat', 'Zoinks.jinkies', 'Zoinks.open', 'sorryAx', 'Zoinks.uses_open', 'Zoinks.ax', 'Zoinks.uses_ax', 'Moo.Bar'],
    consts: [
        [2, 0, 1, 0, 5, 7], [3, 1, 0, 0, 10, 0], [4, 1, 0, 0, 12, 0], [5, 0, 0, 0, 14, 7], [6, 1, 0, 1, 0, 0],
        [7, 1, 1, 0, 9, 0], [8, 0, 1, 0, 20, 8], [9, 2, -1, 0, 0, 8], [10, 0, 1, 0, 25, 8], [11, 2, 1, 0, 30, 16], [12, 0, 1, 0, 31, 16], [13, 4, 0, 2, 3, 0],
    ],
    decls: [
        [2, [3, 4, 13], [5, 6], 7, 0],
        [7, [], [4, 3], 0, 0],
        [8, [3], [9], 8, 1],
        [10, [8], [], 8, 0],
        [12, [11], [], 16, 0],
    ],
    axioms: ['propext', 'Quot.sound', 'Classical.choice', 'sorryAx', 'Zoinks.ax'],
    docs: [[2, 'Doc of `magoo`.']],
});

describe('kernel export', () => {
    const k = parseKernel(KERNEL);
    it('reads uses by part, default filter drops instances', () => {
        expect(checkedUses(k, k.decls.get('Zoinks.magoo')!)).toEqual([
            { name: 'Moo.shoo', part: 'type' }, { name: 'Moo.doo', part: 'type' }, { name: 'Moo.Bar', part: 'type' }, { name: 'Moo.scoobie', part: 'value' },
        ]);
        expect(k.docs.get('Zoinks.magoo')).toBe('Doc of `magoo`.');
        expect(kindLabel(k.consts.get(13))).toBe('class');
        expect(kindLabel(k.consts.get(6))).toBe('instance');
        expect(() => parseKernel('{"gaffy": "lean-deps", "format": 2}')).toThrow();
    });
    it('status: proved theorems on standard axioms, own sorry, sorry below, other axioms; definitions carry no ∎', () => {
        const st = (n: string) => { const d = k.decls.get(n)!; const c = k.consts.get(k.byName.get(n)!)!; return statusOf(k, c.kind, d.axioms, d.ownSorry); };
        expect(st('Zoinks.magoo')).toBe('proved');
        expect(st('Zoinks.jinkies')).toBeUndefined();
        expect(st('Zoinks.open')).toBe('sorry');
        expect(st('Zoinks.uses_open')).toBe('depends');
        expect(st('Zoinks.uses_ax')).toBe('axiom');
    });
});

describe('toolchain', () => {
    it('versions, script folders (exact, else the newest older), elan folder, module names', () => {
        expect(leanVersion('leanprover/lean4:v4.35.0')).toEqual([4, 35, 0]);
        expect(leanVersion('leanprover/lean4:v4.36.0-rc1')).toEqual([4, 36, 0]);
        expect(scriptFor('leanprover/lean4:v4.35.0', ['v4.35', 'v4.33'])).toEqual({ dir: 'v4.35', exact: true });
        expect(scriptFor('leanprover/lean4:v4.37.2', ['v4.35', 'v4.36', 'v5.0'])).toEqual({ dir: 'v4.36', exact: false });
        expect(scriptFor('leanprover/lean4:v4.20.0', ['v4.35'])).toBeUndefined();
        expect(toolchainDir('leanprover/lean4:v4.35.0')).toBe('leanprover--lean4---v4.35.0');
        expect(moduleOfPath('Lib/Zoinks/Base.ilean')).toBe('Lib.Zoinks.Base');
        expect(validModule('Lib.Zoinks.Base')).toBe(true);
        expect(validModule('Lib..Base')).toBe(false);
        expect(validModule('Lib.$(rm)')).toBe(false);
    });
});

describe('Lean labels and arrowheads', () => {
    const file = 'lean:src/Moo/Zoinks.lean';
    const node = (qual: string, extra: Partial<GNode> = {}): GNode => ({ key: `${file}#${qual}`, kind: 'function', name: qual.split('.').pop()!, qual,
        module: 'Moo.Zoinks', parent: file, path: 'src/Moo/Zoinks.lean', ...extra });
    it('labels: status mark, full name, no parentheses; relative inside a namespace box', () => {
        expect(nodeLabel(node('Zoinks.magoo', { proof: 'proved' }), { strip: [], parens: true })).toBe('∎ Zoinks.magoo');
        expect(nodeLabel(node('Zoinks.open', { proof: 'sorry' }), { strip: [], parens: true }, 'Zoinks')).toBe('sorry open');
        expect(nodeLabel(node('Zoinks.uses_open', { proof: 'depends' }), { strip: [], parens: true })).toBe('Zoinks.uses_open');
    });
    it('arrowheads: `:` for statement uses, `:=` for proof uses', () => {
        const nodes: Record<NodeKey, GNode> = {
            [file]: { key: file, kind: 'module', name: 'Zoinks', qual: '', module: 'Moo.Zoinks', parent: null, path: 'src/Moo/Zoinks.lean' },
            [`${file}#magoo`]: node('magoo', { proof: 'depends' }),
            [`${file}#shoo`]: node('shoo'),
            [`${file}#scoobie`]: node('scoobie', { proof: 'proved' }),
            [`${file}#doo`]: node('doo', { proof: 'sorry' }),
        };
        const doc = emptyDoc('lean', { seeds: [`${file}#magoo`], direction: 'out', depthUp: 0, depthDown: 'all', arrange: 'auto' });
        doc.view.boxes = false;
        doc.graph = { nodes, edges: [
            { from: `${file}#magoo`, to: `${file}#shoo`, part: 'type', line: 1 },
            { from: `${file}#magoo`, to: `${file}#scoobie`, part: 'value', line: 2 },
            { from: `${file}#magoo`, to: `${file}#doo`, part: 'value', line: 3 },
        ] };
        doc.explored = Object.fromEntries(Object.keys(nodes).map((x) => [x, 'both' as const]));
        const style = deepMerge(DEFAULT_STYLE, { boxes: { enabled: false } });
        const sc = buildScene(doc, style);
        const text = toText(sc.grid, glyphSet(style));
        if (process.env.SHOW) console.log(text);
        expect(text).toMatch(/: shoo\b/);
        expect(text).toMatch(/:= ∎ scoobie\b/);
        expect(text).toMatch(/:= sorry doo\b/);
        // the use of `doo` (sorry) is drawn in the sorry color: its own cells carry the sorry kind
        expect([...sc.grid.kinds.values()]).toContain('sorry');
    });
});
