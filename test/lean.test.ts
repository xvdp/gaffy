// Lean 4 data (core/lean.ts): .ilean parsing, value start, kernel export, proof status, script choice; Lean labels and
// arrowheads (labels.ts, grid.ts). Made-up declarations.
import katex from 'katex';
import { describe, expect, it } from 'vitest';
import { sourceTex } from '../src/core/leantex';
import { emptyKernel, lineRecord, putRecord } from '../src/core/leanstore';
import { docsUrl, goalChange, goalMath, parseSteps, rowsMath, stepList, stepsMarkdown } from '../src/core/leansteps';
import { classOf, docCitations, knownMarkdown, referencesByModule } from '../src/core/leanknown';
import { toText } from '../src/core/grid';
import { nodeLabel } from '../src/core/labels';
import {
    checkedUses, declAt, kindLabel, spanAt, spansOf, leanVersion, moduleOfPath, parseIlean, partAt, scriptFor, statusOf,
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

// worker lines (lean/v4.35/GaffyWorker.lean): statements with uses, constants, axioms
const LINES = [
    { t: 'c', n: 'Moo.shoo', k: 1, m: 'Moo.Base', f: 0, l: 10 }, { t: 'c', n: 'Moo.doo', k: 1, m: 'Moo.Base', f: 0, l: 12 },
    { t: 'c', n: 'Moo.scoobie', k: 0, m: 'Moo.Base', f: 0, l: 14 }, { t: 'c', n: 'instAddNat', k: 1, m: 'Moo.Base', f: 1, l: 0 },
    { t: 'c', n: 'Moo.Bar', k: 4, m: 'Moo.Base', f: 2, l: 3 }, { t: 'c', n: 'sorryAx', k: 2, m: '', f: 0, l: 0 },
    { t: 's', n: 'Zoinks.magoo', k: 0, m: 'Moo.Zoinks', f: 0, l: 5, ty: ['Moo.shoo', 'Moo.doo', 'Moo.Bar'], va: ['Moo.scoobie', 'instAddNat'],
        tex: '\\forall n : \\mathbb{N},\\ n = n', en: 'For every natural number $n$, $n = n$.', nm: [], doc: 'Doc of `magoo`.' },
    { t: 's', n: 'Zoinks.jinkies', k: 1, m: 'Moo.Zoinks', f: 0, l: 9, ty: [], va: ['Moo.doo', 'Moo.shoo'], tex: '', en: '', nm: [], doc: '' },
    { t: 's', n: 'Zoinks.open', k: 0, m: 'Moo.Zoinks', f: 0, l: 20, ty: ['Moo.shoo'], va: ['sorryAx'], tex: '', en: '', nm: [], doc: '' },
    { t: 's', n: '_private.Moo.Zoinks.0.Zoinks.uses_open', k: 0, m: 'Moo.Zoinks', f: 0, l: 25, ty: ['Zoinks.open'], va: [], tex: '', en: '', nm: [], doc: '' },
    { t: 'a', n: 'Zoinks.magoo', x: ['propext', 'Quot.sound', 'Classical.choice'], so: false },
    { t: 'a', n: 'Zoinks.open', x: ['sorryAx'], so: true },
    { t: 'a', n: '_private.Moo.Zoinks.0.Zoinks.uses_open', x: ['sorryAx'], so: false },
];

function kernelOf(lines: Record<string, unknown>[]) {
    const k = emptyKernel('4.35.0');
    for (const j of lines) {
        const got = lineRecord(j);
        if (got) putRecord(k, got.name, got.rec, got.rec.module === 'Moo.Zoinks' || got.name.startsWith('Zoinks.'));
    }
    return k;
}

describe('kernel records', () => {
    const k = kernelOf(LINES);
    it('reads uses by part, default filter drops instances; private names as written', () => {
        expect(checkedUses(k, k.decls.get('Zoinks.magoo')!)).toEqual([
            { name: 'Moo.shoo', part: 'type' }, { name: 'Moo.doo', part: 'type' }, { name: 'Moo.Bar', part: 'type' }, { name: 'Moo.scoobie', part: 'value' },
        ]);
        expect(k.docs.get('Zoinks.magoo')).toBe('Doc of `magoo`.');
        expect(k.tex.get('Zoinks.magoo')).toBe('\\forall n : \\mathbb{N},\\ n = n');
        expect(kindLabel(k.consts.get(k.byName.get('Moo.Bar')!))).toBe('class');
        expect(kindLabel(k.consts.get(k.byName.get('instAddNat')!))).toBe('instance');
        expect(k.decls.has('Zoinks.uses_open')).toBe(true);
    });
    it('status: proved on standard axioms, own sorry, sorry below; definitions and declarations not read yet carry none', () => {
        const st = (n: string) => { const d = k.decls.get(n)!; const c = k.consts.get(k.byName.get(n)!)!; return statusOf(k, c.kind, d.axioms, d.ownSorry); };
        expect(st('Zoinks.magoo')).toBe('proved');
        expect(st('Zoinks.jinkies')).toBeUndefined();
        expect(st('Zoinks.open')).toBe('sorry');
        expect(st('Zoinks.uses_open')).toBe('depends');
        // statement read, axioms not yet: no status, no axioms
        const k2 = kernelOf(LINES.filter((j) => j.t !== 'a'));
        const d = k2.decls.get('Zoinks.magoo')!;
        expect(d.axioms).toBe(-1);
        expect(statusOf(k2, 0, d.axioms, d.ownSorry)).toBeUndefined();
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

describe('LaTeX from source text', () => {
    const render = (tex: string) => katex.renderToString(tex, { throwOnError: true, strict: 'ignore' });
    it('maps symbols, names, subscripts and exponents; keeps rows; output renders', () => {
        const r = sourceTex('/-- doc -/\nlemma Zoinks.magoo {M} (hβ : 1 / 2 < β) (x₁ : ℝ) :\n    ∀ᶠ t in atTop, ‖f t‖ ≤ x₁ ^ (β - 1) ∧ χ.IsPrimitive -- note');
        expect(r.head).toBe('lemma Zoinks.magoo');
        expect(r.tex).toContain('\\mathbb{R}');
        expect(r.tex).toContain('x_{1}');
        expect(r.tex).toContain('^{(\\beta  - 1)}');
        expect(r.tex).toContain('\\forall^{\\mathrm{f}}');
        expect(r.tex).toContain('\\operatorname{h\\beta{}}');
        expect(r.tex).toContain(' \\\\ ');
        expect(r.tex).not.toContain('note');
        expect(() => render(r.tex)).not.toThrow();
        const d = sourceTex('def Zoinks.P : Prop :=\n  ∀ (N : ℕ) [NeZero N], ∃ n, n = N % 2 ∧ {x | x ∈ s} ⊆ t');
        expect(d.head).toBe('def Zoinks.P');
        expect(() => render(d.tex)).not.toThrow();
    });
});

describe('proof steps', () => {
    const G = (target: string, hyps = ['n : \\mathbb{N}']) => ({ text: `n : ℕ\n⊢ ${target}`, hyps, target });
    const STEPS = JSON.stringify({ gaffy: 'lean-steps', format: 2, file: 'src/Moo/Zoinks.lean', module: 'Moo.Zoinks', messages: [],
        statement: { tex: '\\forall n : \\mathbb{N},\n\\operatorname{shoo}(n) = \\operatorname{doo}(n)', en: 'For every natural number $n$, $\\operatorname{shoo}(n) = \\operatorname{doo}(n)$.' },
        steps: [
            { line: 5, col: 25, endLine: 5, endCol: 27, tactic: 'by', before: [G('\\operatorname{shoo}(n) = \\operatorname{doo}(n)')], after: [] },
            { line: 6, col: 2, endLine: 6, endCol: 15, tactic: 'rw [scoobie]', before: [G('a')], after: [G('\\operatorname{doo}(n) = \\operatorname{doo}(n)')] },
            { line: 6, col: 14, endLine: 6, endCol: 15, tactic: ']', before: [G('b')], after: [] },
            { line: 7, col: 2, endLine: 7, endCol: 6, tactic: 'simp', before: [G('c')], after: [] },
        ],
        consts: [{ name: 'Moo.doo', kind: 'def', module: 'Moo.Base', line: 3, doc: 'The doo of n.', tex: '\\mathbb{N} \\to \\mathbb{N}', en: '' },
            { name: 'Real.exp', kind: 'def', module: 'Mathlib.Analysis.SpecialFunctions.Exp', line: 0, doc: 'The real exponential.', tex: '\\mathbb{R} \\to \\mathbb{R}', en: '' }] });
    it('starting goal from `by`, punctuation steps dropped; statement, reading, links, definitions, notation; formulas render', () => {
        const d = parseSteps(STEPS);
        const l = stepList(d);
        expect(l.steps.map((s) => s.tactic)).toEqual(['rw [scoobie]', 'simp']);
        const md = stepsMarkdown({ name: 'Zoinks.magoo', kind: 'theorem', path: 'src/Moo/Zoinks.lean', line: 4, doc: 'Shoo is doo.',
            lineLink: (n) => `../src/Moo/Zoinks.lean#L${n}`, constLink: (c) => (c.module.startsWith('Moo') ? `../src/Moo/Base.lean#L${c.line}` : docsUrl(c.name, c.module)),
            moduleOf: (n) => (n === 'Nat' ? 'Init.Prelude' : undefined) }, d);
        expect(md).toContain('[src/Moo/Zoinks.lean:5](../src/Moo/Zoinks.lean#L5)');
        expect(md).toContain('> Shoo is doo.');
        expect(md).toContain('Reading: For every natural number');
        expect(md).toContain('### Step 1: `rw [scoobie]`, [line 6](../src/Moo/Zoinks.lean#L6)');
        expect(md).toContain('Goals after: none (this branch is proved).');
        expect(md).toContain('[`Real.exp`](https://leanprover-community.github.io/mathlib4_docs/Mathlib/Analysis/SpecialFunctions/Exp.html#Real.exp)');
        expect(md).toContain('[`Nat`](https://leanprover-community.github.io/mathlib4_docs/Init/Prelude.html#Nat)');
        expect(md).not.toContain('```lean');
        expect(stepsMarkdown({ name: 'x', path: 'p', statement: 'theorem x : True' }, d, true)).toContain('```lean');
        for (const b of [...md.matchAll(/\$\$\n([\s\S]*?)\n\$\$/g)].map((m) => m[1])) {
            expect(() => katex.renderToString(b, { throwOnError: true, strict: 'ignore' })).not.toThrow();
        }
        expect(rowsMath('a\nb')).toContain('\\quad b');
        expect(goalMath(G('x', ['h : x'])).includes('\\vdash x')).toBe(true);
        expect(() => parseSteps('{"gaffy": "lean-steps", "format": 1}')).toThrow();
    });
});

describe('known-results report', () => {
    it('citations from docstrings and REFERENCES.md; classes in order', () => {
        expect(docCitations('Lemma 4.1 of Alon–Shapira (2003); see arXiv:2101.01234 and [Ser73].')).toEqual(expect.arrayContaining(['Lemma 4.1', 'arXiv:2101.01234', '[Ser73]']));
        expect(docCitations('The columns are orthonormal.')).toEqual([]);
        const refs = referencesByModule('| citation | state | files |\n|---|---|---|\n| J. Doe, On shoo | found | `Lib/Moo/Zoinks`, `New/Doo` |\n');
        expect(refs.get('Lib.Moo.Zoinks')).toEqual(['J. Doe, On shoo']);
        expect(refs.get('New.Doo')).toEqual(['J. Doe, On shoo']);
        const row = (o: object) => ({ name: 'Zoinks.magoo', module: 'Lib.Moo.Zoinks', projectStatement: false, search: 'not found' as const, by: [], docCites: [], moduleCites: [], ...o });
        expect(classOf(row({ search: 'found', by: ['two_mul'] }))).toBe('dependency');
        expect(classOf(row({ moduleCites: ['J. Doe'] }))).toBe('cited');
        expect(classOf(row({ projectStatement: true, search: 'skipped' }))).toBe('project');
        expect(classOf(row({}))).toBe('neither');
        const md = knownMarkdown('moo', 'View x', [row({ search: 'found', by: ['two_mul'] }), row({ name: 'Zoinks.doo' })], 100, 12);
        expect(md).toContain('| A dependency proves the statement directly (library search found a lemma) | 1 |');
        expect(md).toContain('found: `two_mul`');
    });
});

