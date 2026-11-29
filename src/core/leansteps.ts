/** @xvdp
 * Proof steps of a Lean declaration as Markdown, from the step export of lean/v<x.y>/GaffySteps.lean (format 2):
 * docstring, statement (LaTeX rows, English reading), starting goal, one section per tactic with the goals after it,
 * then the definitions the LaTeX names (docstring, statement, reading, link) and the notation it uses.
 * LaTeX: GaffyTex.lean (Lean side). `by` nodes give the starting goal; tactic nodes without a letter (the `]` closing a
 * `rw`) repeat a neighbour's goals and are dropped; nesting by source range. Lean source blocks: option `lean`, off.
 */

export interface StepGoal { text: string; hyps: string[]; target: string }
export interface StepRow { line: number; col: number; endLine: number; endCol: number; tactic: string; before: StepGoal[]; after: StepGoal[] }
export interface StepConst { name: string; kind: string; module: string; line: number; doc: string; tex: string; en: string }
export interface StepsData {
    file: string; module: string;
    statement?: { tex: string; en: string };
    steps: StepRow[]; consts: StepConst[]; messages: string[];
}

const str = (x: unknown, max = 20000) => (typeof x === 'string' ? x.slice(0, max) : '');
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []);
const num = (x: unknown) => (Number.isInteger(x) && (x as number) >= 0 ? (x as number) : 0);
const goal = (g: unknown): StepGoal => {
    const o = (g && typeof g === 'object' ? g : {}) as Record<string, unknown>;
    return { text: str(o.text, 4100), hyps: strs(o.hyps), target: str(o.target) };
};

export function parseSteps(text: string): StepsData {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (j.gaffy !== 'lean-steps' || j.format !== 2) throw new Error('not a gaffy Lean steps export (format 2)');
    const objs = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is Record<string, unknown> => !!y && typeof y === 'object') : []);
    const st = j.statement && typeof j.statement === 'object' ? j.statement as Record<string, unknown> : undefined;
    return {
        file: str(j.file), module: str(j.module),
        statement: st ? { tex: str(st.tex), en: str(st.en) } : undefined,
        steps: objs(j.steps).map((s) => ({ line: num(s.line), col: num(s.col), endLine: num(s.endLine), endCol: num(s.endCol),
            tactic: str(s.tactic, 4000), before: objs(s.before).map(goal), after: objs(s.after).map(goal) })),
        consts: objs(j.consts).map((c) => ({ name: str(c.name, 500), kind: str(c.kind, 40), module: str(c.module, 500), line: num(c.line),
            doc: str(c.doc, 600), tex: str(c.tex), en: str(c.en) })),
        messages: strs(j.messages),
    };
}

/** Steps kept, in source order, with nesting depth (a step inside another step's source range: one deeper). */
export function stepList(d: StepsData): { start?: StepGoal[]; steps: (StepRow & { depth: number })[] } {
    const byStart = d.steps.filter((s) => s.tactic.trim() === 'by');
    const kept = d.steps.filter((s) => s.tactic.trim() !== 'by' && /\p{L}/u.test(s.tactic));
    const inside = (a: StepRow, b: StepRow) => a !== b && (a.line > b.line || (a.line === b.line && a.col >= b.col))
        && (a.endLine < b.endLine || (a.endLine === b.endLine && a.endCol <= b.endCol));
    const steps = kept.map((s) => ({ ...s, depth: kept.filter((o) => inside(s, o)).length }));
    return { start: byStart[0]?.before ?? kept[0]?.before, steps };
}

/** Display math of rows (newline-separated LaTeX): one row as is, several stacked, continuation rows indented. */
export function rowsMath(rows: string): string {
    const rs = rows.split('\n').filter((r) => r.trim());
    if (rs.length <= 1) return `$$\n${rs[0] ?? ''}\n$$`;
    return `$$\n\\begin{array}{l}\n${rs.map((r, i) => (i ? `\\quad ${r}` : r)).join(' \\\\\n')}\n\\end{array}\n$$`;
}

/** A goal as display math: hypotheses one per row, then `⊢` and the target rows. */
export function goalMath(g: StepGoal): string {
    const target = g.target.split('\n').filter((r) => r.trim());
    const rows = [...g.hyps, ...target.map((r, i) => (i ? `\\quad ${r}` : `\\vdash ${r}`))];
    return `$$\n\\begin{array}{l}\n${rows.join(' \\\\\n')}\n\\end{array}\n$$`;
}

/**
 * Change of a goal across a step: hypotheses added and dropped (by their LaTeX), target when it changed. `before`:
 * the goal at the same position before the step, else the first.
 */
export function goalChange(before: StepGoal | undefined, after: StepGoal): { added: string[]; dropped: string[]; target?: string } {
    if (!before) return { added: after.hyps, dropped: [], target: after.target };
    const was = new Set(before.hyps), now = new Set(after.hyps);
    return { added: after.hyps.filter((h) => !was.has(h)), dropped: before.hyps.filter((h) => !now.has(h)),
        target: after.target === before.target ? undefined : after.target };
}

const mathRows = (rows: string[]) => (rows.length === 1 ? `$$\n${rows[0]}\n$$` : `$$\n\\begin{array}{l}\n${rows.join(' \\\\\n')}\n\\end{array}\n$$`);

/** Notation of the LaTeX output: pattern, symbol, meaning, Lean constant (for its documentation link). */
export const NOTATION: { re: RegExp; tex: string; meaning: string; lean?: string }[] = [
    { re: /\\forall(?!\^)/, tex: '\\forall x : T,\\ P', meaning: 'for every x of type T, P (Lean ∀, dependent function type)' },
    { re: /\\exists(?!\^)/, tex: '\\exists x,\\ P', meaning: 'there is an x with P', lean: 'Exists' },
    { re: /\\to/, tex: 'A \\to B', meaning: 'if A then B (between propositions); functions from A to B (between types)' },
    { re: /\\mapsto/, tex: 'x \\mapsto f(x)', meaning: 'the function sending x to f(x) (Lean fun)' },
    { re: /\\land/, tex: 'A \\land B', meaning: 'A and B', lean: 'And' },
    { re: /\\lor/, tex: 'A \\lor B', meaning: 'A or B', lean: 'Or' },
    { re: /\\neg/, tex: '\\neg A', meaning: 'not A', lean: 'Not' },
    { re: /\\iff/, tex: 'A \\iff B', meaning: 'A if and only if B', lean: 'Iff' },
    { re: /\\neq/, tex: 'a \\neq b', meaning: 'a is not equal to b', lean: 'Ne' },
    { re: /\\in(?![a-z])/, tex: 'a \\in s', meaning: 'a is an element of s', lean: 'Membership.mem' },
    { re: /\\forall\^\{\\mathrm\{f\}\}/, tex: '\\forall^{\\mathrm{f}} x \\text{ in } l,\\ P', meaning: 'P holds for all x in some set of the filter l; with l = atTop: for all sufficiently large x', lean: 'Filter.Eventually' },
    { re: /\\exists\^\{\\mathrm\{f\}\}/, tex: '\\exists^{\\mathrm{f}} x \\text{ in } l,\\ P', meaning: 'P holds for x in every set of the filter l; with l = atTop: for arbitrarily large x', lean: 'Filter.Frequently' },
    { re: /\\mathrm\{atTop\}/, tex: '\\mathrm{atTop}', meaning: 'the filter of neighbourhoods of +∞: sets containing [a, ∞) for some a', lean: 'Filter.atTop' },
    { re: /\\sum_\{[^}]*\\in/, tex: '\\sum_{x \\in s} f(x)', meaning: 'finite sum over the finite set s', lean: 'Finset.sum' },
    { re: /\\sum_\{[^}\\]*\}/, tex: '\\sum_{x} f(x)', meaning: 'unconditional infinite sum (0 when not summable)', lean: 'tsum' },
    { re: /\\prod/, tex: '\\prod_{x \\in s} f(x)', meaning: 'finite product over the finite set s', lean: 'Finset.prod' },
    { re: /\\int_/, tex: '\\int_a^b f(x)\\, dx', meaning: 'interval integral (oriented: minus the integral from b to a when b < a)', lean: 'intervalIntegral' },
    { re: /\\int(?!_)/, tex: '\\int f\\, d\\mu', meaning: 'Bochner integral against the measure μ (0 when not integrable)', lean: 'MeasureTheory.integral' },
    { re: /\\frac/, tex: '\\frac{a}{b}', meaning: 'a divided by b (in fields: a·b⁻¹, with x/0 = 0; in ℕ and ℤ: rounded down)', lean: 'HDiv.hDiv' },
    { re: /\^\{-1\}/, tex: 'a^{-1}', meaning: 'inverse of a (0⁻¹ = 0 in fields)', lean: 'Inv.inv' },
    { re: /\\bmod/, tex: 'a \\bmod n', meaning: 'remainder of a divided by n', lean: 'HMod.hMod' },
    { re: /\\cdot/, tex: 'a \\cdot b', meaning: 'product of a and b, or scalar a times b', lean: 'HMul.hMul' },
    { re: /\\left\|(?!\\)/, tex: '|a|', meaning: 'absolute value of a', lean: 'abs' },
    { re: /\\left\\\|/, tex: '\\|a\\|', meaning: 'norm of a', lean: 'Norm.norm' },
    { re: /\\operatorname\{Re\}/, tex: '\\operatorname{Re}(z)', meaning: 'real part of the complex number z', lean: 'Complex.re' },
    { re: /\\operatorname\{Im\}/, tex: '\\operatorname{Im}(z)', meaning: 'imaginary part of the complex number z', lean: 'Complex.im' },
    { re: /\\zeta/, tex: '\\zeta(s)', meaning: 'Riemann zeta function (Mathlib\'s riemannZeta, defined on all of ℂ)', lean: 'riemannZeta' },
    { re: /\\exp/, tex: '\\exp(x)', meaning: 'exponential function', lean: 'Real.exp' },
    { re: /\\log/, tex: '\\log(x)', meaning: 'natural logarithm (log 0 = 0, log(−x) = log x)', lean: 'Real.log' },
    { re: /\\mathbb\{N\}/, tex: '\\mathbb{N}', meaning: 'natural numbers 0, 1, 2, ...', lean: 'Nat' },
    { re: /\\mathbb\{Z\}/, tex: '\\mathbb{Z}', meaning: 'integers', lean: 'Int' },
    { re: /\\mathbb\{Q\}/, tex: '\\mathbb{Q}', meaning: 'rational numbers', lean: 'Rat' },
    { re: /\\mathbb\{R\}(?!_)/, tex: '\\mathbb{R}', meaning: 'real numbers', lean: 'Real' },
    { re: /\\mathbb\{C\}/, tex: '\\mathbb{C}', meaning: 'complex numbers', lean: 'Complex' },
    { re: /\\mathrm\{univ\}/, tex: '\\mathrm{univ}', meaning: 'the set of all elements of the type', lean: 'Finset.univ' },
    { re: /\\#/, tex: '\\#s', meaning: 'number of elements of the finite set s', lean: 'Finset.card' },
    { re: /\],\\ /, tex: '[C]', meaning: 'C holds as a typeclass instance (a structure Lean finds automatically, e.g. Fact (Prime d))' },
    { re: /\\vdash/, tex: 'H \\vdash G', meaning: 'goal: G remains to be proved under the hypotheses H above' },
    { re: /\\mathrm\{Prop\}/, tex: '\\mathrm{Prop}', meaning: 'the type of propositions' },
];

export interface StepsDoc {
    name: string; kind?: string; path: string; line?: number;
    /** The declaration's docstring. */
    doc?: string;
    /** Statement as written (Lean source; shown with `lean`). */
    statement?: string;
    /** Link to a source line of the declaration's file (local or web: gaffy.exportWebLinks). */
    lineLink?: (line: number) => string | undefined;
    /** Link to a constant: documentation for dependencies and core, source for the package's own. */
    constLink?: (c: { name: string; module: string; line: number }) => string | undefined;
    /** Module of a constant (notation links). */
    moduleOf?: (name: string) => string | undefined;
}

const fence = (code: string) => {
    const ticks = /`{3,}/.test(code) ? '````' : '```';
    return `${ticks}lean\n${code}\n${ticks}`;
};
const quote = (s: string) => s.trim().split('\n').map((l) => `> ${l}`).join('\n');
const tick = (s: string) => `\`${s.replace(/`/g, "'")}\``;

/** Markdown of a declaration's proof steps. `lean`: Lean source blocks (statement, goals) beside the mathematics. */
export function stepsMarkdown(doc: StepsDoc, d: StepsData, lean = false): string {
    const { start, steps } = stepList(d);
    const at = doc.line !== undefined && doc.lineLink ? doc.lineLink(doc.line + 1) : undefined;
    const where = `${doc.path}${doc.line !== undefined ? `:${doc.line + 1}` : ''}`;
    const out: string[] = [`# ${doc.kind ? `${doc.kind} ` : ''}${tick(doc.name)}`, '', at ? `[${where}](${at})` : where, ''];
    if (doc.doc) out.push(quote(doc.doc), '');
    out.push('## Statement', '');
    if (d.statement?.tex) out.push(rowsMath(d.statement.tex), '');
    if (d.statement?.en) out.push(`Reading: ${d.statement.en}`, '');
    if (lean && doc.statement) out.push(fence(doc.statement), '');
    if (start?.length) {
        out.push('## Goal', '');
        for (const g of start) { out.push(goalMath(g), ''); if (lean) out.push(fence(g.text), ''); }
    }
    if (steps.length) out.push('## Steps', '');
    steps.forEach((s, i) => {
        const link = doc.lineLink?.(s.line);
        const parent = s.depth ? steps.slice(0, i).reverse().find((o) => o.depth < s.depth) : undefined;
        const first = s.tactic.trim().split('\n')[0];
        const shown = first.length > 100 ? `${first.slice(0, 100)} ...` : first + (s.tactic.trim().includes('\n') ? ' ...' : '');
        out.push(`### Step ${i + 1}${parent ? ` (inside step ${steps.indexOf(parent) + 1})` : ''}: ${tick(shown)}, ${link ? `[line ${s.line}](${link})` : `line ${s.line}`}`, '');
        if (!s.after.length) out.push('Goals after: none (this branch is proved).', '');
        else {
            // what changed: new and dropped hypotheses, the target when it changed (the full goal: section Goal, option lean)
            if (s.after.length !== Math.max(1, s.before.length)) out.push(`Goals after: ${s.after.length}.`, '');
            s.after.forEach((g, j) => {
                const c = goalChange(s.before[j] ?? s.before[0], g);
                if (s.after.length > 1) out.push(`Goal ${j + 1}:`, '');
                if (c.added.length) out.push('New hypotheses:', '', mathRows(c.added), '');
                if (c.dropped.length) out.push(`Hypotheses no longer present: ${c.dropped.length}.`, '');
                if (c.target) {
                    const t = c.target.split('\n').filter((r) => r.trim());
                    out.push('Remaining to prove:', '', mathRows(t.map((r, i) => (i ? `\\quad ${r}` : `\\vdash ${r}`))), '');
                } else out.push('Target unchanged.', '');
                if (lean) out.push(fence(g.text), '');
            });
        }
    });
    if (d.consts.length) {
        out.push('## Definitions used', '');
        for (const c of [...d.consts].sort((a, b) => a.name.localeCompare(b.name))) {
            const href = doc.constLink?.(c);
            out.push(`### ${href ? `[${tick(c.name)}](${href})` : tick(c.name)}`, '', `${c.kind}, ${tick(c.module)}`, '');
            if (c.doc) out.push(quote(c.doc), '');
            if (c.tex) out.push(rowsMath(c.tex), '');
            if (c.en && c.kind !== 'def' && c.kind !== 'inductive' && c.kind !== 'class') out.push(`Reading: ${c.en}`, '');
        }
    }
    const text = [d.statement?.tex ?? '', ...steps.flatMap((s) => s.after.flatMap((g) => [...g.hyps, g.target])), ...(start ?? []).flatMap((g) => [...g.hyps, g.target])].join('\n');
    const used = NOTATION.filter((n) => n.re.test(text));
    if (used.length) {
        out.push('## Notation', '', '| symbol | meaning | Lean |', '|---|---|---|');
        for (const n of used) {
            const m = n.lean && doc.moduleOf?.(n.lean);
            const href = n.lean && m ? doc.constLink?.({ name: n.lean, module: m, line: 0 }) : undefined;
            out.push(`| $${n.tex.replace(/\|/g, '\\vert ')}$ | ${n.meaning} | ${n.lean ? (href ? `[${tick(n.lean)}](${href})` : tick(n.lean)) : ''} |`);
        }
        out.push('');
    }
    if (d.messages.length) out.push('## Errors while checking the file', '', ...d.messages.map((m) => `- ${m}`), '');
    return out.join('\n');
}

/** Documentation page of a dependency or core constant: doc-gen4 pages of Mathlib's documentation site. */
export const docsUrl = (name: string, module: string) => `https://leanprover-community.github.io/mathlib4_docs/${module.split('.').join('/')}.html#${encodeURIComponent(name).replace(/%2E/g, '.')}`;
