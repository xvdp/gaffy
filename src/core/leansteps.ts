/** @xvdp
 * Proof steps of a Lean declaration as Markdown: the step export of lean/v<x.y>/GaffySteps.lean (tactic, goals before
 * and after, per tactic of the declaration) => statement, starting goal, one section per step with the goals after
 * it, in Lean and in LaTeX (core/leantex.ts, symbol by symbol). `by` nodes give the starting goal; tactic nodes
 * without a letter (the `]` closing a `rw`) repeat a neighbour's goals and are dropped; nesting by source range.
 */
import { sourceTex } from './leantex';

export interface StepGoal { before: string[]; after: string[] }
export interface StepRow extends StepGoal { line: number; col: number; endLine: number; endCol: number; tactic: string }
export interface StepsData { file: string; module: string; steps: StepRow[]; messages: string[] }

export function parseSteps(text: string): StepsData {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (j.gaffy !== 'lean-steps' || j.format !== 1) throw new Error('not a gaffy Lean steps export (format 1)');
    const strs = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []);
    const num = (x: unknown) => (Number.isInteger(x) && (x as number) >= 0 ? (x as number) : 0);
    const steps = (Array.isArray(j.steps) ? j.steps : []).filter((s) => s && typeof s === 'object').map((s: Record<string, unknown>) => ({
        line: num(s.line), col: num(s.col), endLine: num(s.endLine), endCol: num(s.endCol),
        tactic: typeof s.tactic === 'string' ? s.tactic : '', before: strs(s.before), after: strs(s.after),
    }));
    return { file: typeof j.file === 'string' ? j.file : '', module: typeof j.module === 'string' ? j.module : '', steps, messages: strs(j.messages) };
}

/** Steps kept, in source order, with nesting depth (a step inside another step's source range: one deeper). */
export function stepList(d: StepsData): { start?: string[]; steps: (StepRow & { depth: number })[] } {
    const byStart = d.steps.filter((s) => s.tactic.trim() === 'by');
    const kept = d.steps.filter((s) => s.tactic.trim() !== 'by' && /\p{L}/u.test(s.tactic));
    const inside = (a: StepRow, b: StepRow) => (a.line > b.line || (a.line === b.line && a.col >= b.col)) && (a.endLine < b.endLine || (a.endLine === b.endLine && a.endCol <= b.endCol)) && a !== b;
    const steps = kept.map((s) => ({ ...s, depth: kept.filter((o) => inside(s, o)).length }));
    return { start: byStart[0]?.before ?? kept[0]?.before, steps };
}

const fence = (code: string) => {
    const ticks = /`{3,}/.test(code) ? '````' : '```';
    return `${ticks}lean\n${code}\n${ticks}`;
};

/** One goal (hypotheses, `⊢ target`) as display math: hypotheses one per row (instance hypotheses left out), then the target. */
export function goalTex(goal: string): string {
    const rows = goal.split('\n');
    const at = rows.findIndex((r) => r.startsWith('⊢'));
    // instance hypotheses (`inst✝ : Fintype n`) left out of the mathematics
    const hyps = (at < 0 ? rows : rows.slice(0, at)).filter((r) => r.trim() && !/^inst✝[⁰¹²³⁴⁵⁶⁷⁸⁹]* :/.test(r.trim()));
    const target = at < 0 ? '' : rows.slice(at).join(' ').replace(/^⊢\s*/, '');
    const body = (s: string) => sourceTex(s).tex.replace(/^\\begin\{array\}\{l\}|\\end\{array\}$/g, '');
    const lines = [...hyps.map(body), ...(target ? [`\\vdash ${body(target)}`] : [])];
    return `$$\n\\begin{array}{l}${lines.join(' \\\\ ')}\\end{array}\n$$`;
}

export interface StepsDoc {
    name: string; kind?: string; path: string; line?: number;
    /** Statement as written (hover text). */
    statement?: string;
    /** Statement as LaTeX: the checked statement (kernel export), else from the source text. */
    statementTex?: string;
}

/** Markdown of a declaration's proof steps. `math`: LaTeX blocks next to the Lean blocks. */
export function stepsMarkdown(doc: StepsDoc, d: StepsData, math = true): string {
    const { start, steps } = stepList(d);
    const out: string[] = [`# ${doc.kind ? `${doc.kind} ` : ''}\`${doc.name}\``, '',
        `${doc.path}${doc.line !== undefined ? `:${doc.line + 1}` : ''}; steps from gaffy's step export (Lean's goals after each tactic).`, ''];
    if (doc.statement) out.push('## Statement', '', fence(doc.statement), '');
    if (math && doc.statementTex) out.push(`$$\n${doc.statementTex}\n$$`, '');
    if (start?.length) {
        out.push('## Goal', '');
        for (const g of start) { out.push(fence(g), ''); if (math) out.push(goalTex(g), ''); }
    }
    steps.forEach((s, i) => {
        out.push(`## Step ${i + 1}${s.depth ? ` (inside step ${steps.slice(0, i).reverse().find((o) => o.depth < s.depth) ? steps.indexOf(steps.slice(0, i).reverse().find((o) => o.depth < s.depth)!) + 1 : ''})` : ''}: line ${s.line}`, '', fence(s.tactic.trim()), '');
        if (!s.after.length) out.push(s.before.length ? 'Goals after: none (this branch is proved).' : 'Goals after: none.', '');
        else {
            out.push(`Goals after (${s.after.length}):`, '');
            for (const g of s.after) { out.push(fence(g), ''); if (math) out.push(goalTex(g), ''); }
        }
    });
    if (d.messages.length) out.push('## Errors while checking the file', '', ...d.messages.map((m) => `- ${m}`), '');
    return out.join('\n');
}
