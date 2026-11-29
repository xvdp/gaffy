/** @xvdp
 * Node label: one string per vertex; length = grid width.
 *
 * definition:          `<module>.<qual>()`, e.g. `foo.scoobie.do()`
 * module-level code:   `<module>.<module>`
 * collapsed container: `[<container label>] (<members>)`
 * in namespace box:    relative to box, e.g. `magoo()` for `foo.magoo()` in box `foo`
 * Lean declaration:    `<status mark><name>`, no parentheses, no module: `∎ Foo.bar` (proved), `sorry Foo.baz`;
 *                      namespaces from the name (`Foo` box: `∎ bar`)
 */
import { relativeName } from './boxes';
import { GNode, isContainer, visible } from './model';

export interface LabelOptions {
    strip: string[];
    parens: boolean;
}

export function stripModule(module: string, strip: readonly string[]): string {
    for (const p of strip) if (p && module.startsWith(p) && module.length > p.length) return module.slice(p.length);
    return module;
}

/** Lean proof status mark before a declaration's name (core/lean.ts `statusOf`). */
export const PROOF_MARK: Readonly<Record<string, string>> = { proved: '∎ ', sorry: 'sorry ' };

export function containerLabel(n: GNode, strip: readonly string[], ns = ''): string {
    const lean = n.key.startsWith('lean:') && n.kind === 'class';
    const full = lean ? n.qual : n.kind === 'class' ? `${n.module}.${n.qual}` : n.module || n.name;
    return ns ? relativeName(full, ns) || n.name : stripModule(full, strip);
}

export function nodeLabel(n: GNode, opts: LabelOptions, ns = '', members = 0, collapsed = false): string {
    return visible(rawLabel(n, opts, ns, members, collapsed));
}

function rawLabel(n: GNode, opts: LabelOptions, ns: string, members: number, collapsed: boolean): string {
    if (collapsed) return `[${containerLabel(n, opts.strip, ns)}] (${members})`;
    if (isContainer(n) && n.kind !== 'class') return containerLabel(n, opts.strip, ns);
    if (n.key.startsWith('lean:')) return (PROOF_MARK[n.proof ?? ''] ?? '') + (ns ? relativeName(n.qual, ns) || n.qual : n.qual);
    const call = opts.parens && n.qual !== '<module>' ? '()' : '';
    const module = ns ? relativeName(n.module, ns) : stripModule(n.module, opts.strip);
    if (!n.qual) return module;
    return module ? `${module}.${n.qual}${call}` : `${n.qual}${call}`;
}
