/** @xvdp
 * Lean 4 declarations from a Lake package's build output, without a language server.
 *
 * Two sources:
 * - `.ilean` (per module, written by `lake build` for editor features): declarations with ranges; per enclosing
 *   declaration the constants its source names, with positions ("written" uses). Format version 5 (Lean 4.35).
 * - kernel export (lean/v<major.minor>/GaffyDeps.lean, run in the package): per declaration the constants of its
 *   checked type and value, generated constants replaced by what they use ("checked" uses); transitive axioms; own
 *   `sorry`; kinds, flags and docstrings.
 *
 * Uses split by declaration part, Lean's `name : type := value`: `type` (statement of a theorem, type of a
 * definition) and `value` (proof of a theorem, body of a definition). Written uses split by position at the
 * value start (`valueStart`); checked uses split exactly.
 * Proof status: `proved` (theorem whose transitive axioms are standard: propext, Classical.choice, Quot.sound),
 * `sorry` (own terms use sorryAx), `depends` (sorryAx below it), `axiom` (a non-standard axiom below it).
 */

/** 0-based line, column (UTF-16), end line, end column. */
export type Range4 = [number, number, number, number];

export interface IleanDecl { name: string; range: Range4; sel: Range4 }
/** Constant named in a declaration's source: defining module, first position. */
export interface IleanUse { target: string; module: string; line: number; col: number }
export interface IleanModule {
    module: string;
    decls: IleanDecl[];
    /** Enclosing declaration => constants it names, first use each, source order. */
    uses: Map<string, IleanUse[]>;
    /** Constant => defining module, for every constant the module names. */
    defs: Map<string, string>;
}

export const ILEAN_VERSIONS = new Set([5]);
export type Part = 'type' | 'value';

/** Name as written: `_private.<module>.<n>.<name>` => `<name>`. */
export function userName(n: string): string {
    if (!n.startsWith('_private.')) return n;
    const m = /^_private\.(?:[^.]+\.)*?\d+\.(.+)$/.exec(n);
    return m ? m[1] : n;
}

const isUse = (x: unknown): x is [number, number, number, number, unknown] => Array.isArray(x) && x.length >= 4 && x.slice(0, 4).every((v) => Number.isInteger(v) && v >= 0);

/**
 * Parses one `.ilean` file. Throws on another format version or a malformed file. Constants only: local
 * variables and other identifiers dropped; uses outside any declaration (variables, `open`) dropped.
 */
export function parseIlean(text: string): IleanModule {
    const j = JSON.parse(text) as { version?: unknown; module?: unknown; decls?: unknown; references?: unknown };
    if (!ILEAN_VERSIONS.has(j.version as number)) throw new Error(`.ilean format ${String(j.version)} (gaffy reads ${[...ILEAN_VERSIONS].join(', ')})`);
    if (typeof j.module !== 'string') throw new Error('.ilean without module');
    const decls: IleanDecl[] = [];
    if (j.decls && typeof j.decls === 'object') {
        for (const [name, r] of Object.entries(j.decls as Record<string, unknown>)) {
            if (!Array.isArray(r) || r.length < 8 || !r.every((v) => Number.isInteger(v) && v >= 0)) continue;
            decls.push({ name: userName(name), range: r.slice(0, 4) as Range4, sel: r.slice(4, 8) as Range4 });
        }
    }
    decls.sort((a, b) => a.range[0] - b.range[0] || a.range[1] - b.range[1]);
    const uses = new Map<string, IleanUse[]>();
    const defs = new Map<string, string>();
    const first = new Map<string, Map<string, IleanUse>>();
    if (j.references && typeof j.references === 'object') {
        for (const [k, v] of Object.entries(j.references as Record<string, unknown>)) {
            let id: { c?: { m?: unknown; n?: unknown } };
            try { id = JSON.parse(k); } catch { continue; }
            const m = id?.c?.m, n = id?.c?.n;
            if (typeof m !== 'string' || typeof n !== 'string') continue;
            const target = userName(n);
            defs.set(target, m);
            const us = (v as { usages?: unknown })?.usages;
            if (!Array.isArray(us)) continue;
            for (const u of us) {
                if (!isUse(u) || typeof u[4] !== 'string') continue;
                const parent = userName(u[4]);
                if (parent === target) continue;
                let byTarget = first.get(parent);
                if (!byTarget) first.set(parent, byTarget = new Map());
                const prev = byTarget.get(target);
                if (!prev || u[0] < prev.line || (u[0] === prev.line && u[1] < prev.col)) byTarget.set(target, { target, module: m, line: u[0], col: u[1] });
            }
        }
    }
    for (const [parent, byTarget] of first) uses.set(parent, [...byTarget.values()].sort((a, b) => a.line - b.line || a.col - b.col));
    return { module: j.module, decls, uses, defs };
}

/** Constant name at a source position: a use or a definition. */
export interface IleanSpan { line: number; col: number; endLine: number; endCol: number; target: string; module: string }

/** Constant names of a module's source with their positions (uses and definitions), from its `.ilean` text. */
export function spansOf(text: string): IleanSpan[] {
    const j = JSON.parse(text) as { references?: unknown };
    const out: IleanSpan[] = [];
    if (!j.references || typeof j.references !== 'object') return out;
    for (const [k, v] of Object.entries(j.references as Record<string, unknown>)) {
        let id: { c?: { m?: unknown; n?: unknown } };
        try { id = JSON.parse(k); } catch { continue; }
        const m = id?.c?.m, n = id?.c?.n;
        if (typeof m !== 'string' || typeof n !== 'string') continue;
        const target = userName(n);
        const def = (v as { definition?: unknown })?.definition;
        const us = (v as { usages?: unknown })?.usages;
        for (const r of [...(isUse(def) ? [def] : []), ...(Array.isArray(us) ? us.filter(isUse) : [])]) {
            out.push({ line: r[0], col: r[1], endLine: r[2], endCol: r[3], target, module: m });
        }
    }
    return out;
}

/** Innermost constant name at (line, col): the span holding it, shortest first. */
export function spanAt(spans: readonly IleanSpan[], line: number, col: number): IleanSpan | undefined {
    let best: IleanSpan | undefined;
    for (const s of spans) {
        const inside = (line > s.line || (line === s.line && col >= s.col)) && (line < s.endLine || (line === s.endLine && col <= s.endCol));
        if (inside && (!best || (s.endLine - s.line) * 1e6 + s.endCol - s.col < (best.endLine - best.line) * 1e6 + best.endCol - best.col)) best = s;
    }
    return best;
}

/** Innermost declaration whose range holds (line, col). */
export function declAt(m: IleanModule, line: number, col: number): IleanDecl | undefined {
    let best: IleanDecl | undefined;
    for (const d of m.decls) {
        const [sl, sc, el, ec] = d.range;
        const inside = (line > sl || (line === sl && col >= sc)) && (line < el || (line === el && col <= ec));
        if (inside && (!best || d.range[0] >= best.range[0])) best = d;
    }
    return best;
}

/**
 * Value start of a declaration in its source: the first `:=`, `where` or line-leading `|` after the name at bracket
 * depth 0, comments and strings skipped. `lines`: the file's lines. Undefined when none (axioms, opaque constants).
 */
export function valueStart(lines: readonly string[], d: IleanDecl): { line: number; col: number } | undefined {
    const open = new Set(['(', '[', '{', '⟨', '⦃', '⟦']), close = new Set([')', ']', '}', '⟩', '⦄', '⟧']);
    let depth = 0, block = 0;
    for (let l = d.sel[2]; l <= Math.min(d.range[2], lines.length - 1); l++) {
        const s = lines[l];
        let c = l === d.sel[2] ? d.sel[3] : 0;
        let inString = false;
        for (; c < s.length; c++) {
            const ch = s[c], two = s.slice(c, c + 2);
            if (block) {
                if (two === '/-') { block++; c++; } else if (two === '-/') { block--; c++; }
                continue;
            }
            if (inString) {
                if (ch === '\\') c++;
                else if (ch === '"') inString = false;
                continue;
            }
            if (two === '--') break;
            if (two === '/-') { block++; c++; continue; }
            if (ch === '"') { inString = true; continue; }
            if (open.has(ch)) depth++;
            else if (close.has(ch)) depth = Math.max(0, depth - 1);
            else if (depth === 0) {
                if (two === ':=') return { line: l, col: c };
                if (/^where\b/.test(s.slice(c)) && (c === 0 || /[\s)\]}]/.test(s[c - 1]))) return { line: l, col: c };
                if (ch === '|' && s.slice(0, c).trim() === '') return { line: l, col: c };
            }
        }
    }
    return undefined;
}

/** Part of a use at (line, col), given the value start. */
export const partAt = (start: { line: number; col: number } | undefined, line: number, col: number): Part =>
    !start || line > start.line || (line === start.line && col >= start.col) ? 'value' : 'type';

// ---- kernel export --------------------------------------------------------------------------------------------

export const KINDS = ['theorem', 'def', 'axiom', 'opaque', 'inductive', 'constructor', 'recursor', 'quot'] as const;
/** Constant flags of the export (GaffyDeps.lean): `type`: declares a type (structure, inductive, type-valued definition). */
export const FLAG = { instance: 1, class: 2, classProjection: 4, projection: 8, generated: 16, core: 32, type: 64 } as const;
/** Hidden by default: instances, class projections (`HMul.hMul`, parent classes), generated constants, Lean core. */
export const HIDDEN = FLAG.instance | FLAG.classProjection | FLAG.generated | FLAG.core;
/** Data field of a structure: a structure projection that is a definition (fields holding propositions are theorems). */
export const isDataField = (c: Pick<KernelConst, 'kind' | 'flags'>) => c.kind === 1 && (c.flags & FLAG.projection) !== 0;
export const STANDARD_AXIOMS: ReadonlySet<string> = new Set(['propext', 'Classical.choice', 'Quot.sound']);

export interface KernelConst { name: string; kind: number; module?: string; flags: number; line: number; axioms: number }
export interface KernelDecl { name: string; type: Int32Array; value: Int32Array; axioms: number; ownSorry: boolean }
export interface KernelData {
    lean: string;
    names: string[];
    /** By constant name index. */
    consts: Map<number, KernelConst>;
    /** Declarations written in the exported modules, by user name. */
    decls: Map<string, KernelDecl>;
    byName: Map<string, number>;
    axioms: string[];
    docs: Map<string, string>;
    /** Statement as LaTeX rows, newline-separated (GaffyTex.lean), by user name. */
    tex: Map<string, string>;
    /** Statement read as English (GaffyTex.lean), by user name. */
    en: Map<string, string>;
    /** Theorems stated by name (GaffyTex.byName): the propositions they point to, by user name. */
    named: Map<string, string[]>;
}

/** Parses a kernel export (format 1). Throws on another format or a malformed file. */
export function parseKernel(text: string): KernelData {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (j.gaffy !== 'lean-deps' || j.format !== 1) throw new Error('not a gaffy Lean export (format 1)');
    const names = Array.isArray(j.names) ? j.names.map((x) => (typeof x === 'string' ? x : '')) : [];
    const axioms = Array.isArray(j.axioms) ? j.axioms.filter((x): x is string => typeof x === 'string') : [];
    const nameOf = (i: unknown) => (Number.isInteger(i) && (i as number) >= 0 && (i as number) < names.length ? names[i as number] : undefined);
    const consts = new Map<number, KernelConst>();
    for (const r of Array.isArray(j.consts) ? j.consts : []) {
        if (!Array.isArray(r) || r.length < 5) continue;
        const name = nameOf(r[0]);
        if (!name) continue;
        consts.set(r[0], { name: userName(name), kind: Number(r[1]), module: r[2] >= 0 ? nameOf(r[2]) : undefined,
            flags: Number(r[3]) || 0, line: Number(r[4]) || 0, axioms: Number(r[5]) || 0 });
    }
    const ids = (x: unknown) => Int32Array.from(Array.isArray(x) ? x.filter((i) => Number.isInteger(i) && i >= 0 && i < names.length) : []);
    const decls = new Map<string, KernelDecl>();
    for (const r of Array.isArray(j.decls) ? j.decls : []) {
        if (!Array.isArray(r) || r.length < 5) continue;
        const name = nameOf(r[0]);
        if (!name) continue;
        const u = userName(name);
        decls.set(u, { name: u, type: ids(r[1]), value: ids(r[2]), axioms: Number(r[3]) || 0, ownSorry: r[4] === 1 });
    }
    const byName = new Map<string, number>();
    for (const [i, c] of consts) byName.set(c.name, i);
    const docs = new Map<string, string>();
    for (const r of Array.isArray(j.docs) ? j.docs : []) {
        const name = Array.isArray(r) ? nameOf(r[0]) : undefined;
        if (name && typeof r[1] === 'string') docs.set(userName(name), r[1]);
    }
    const tex = new Map<string, string>();
    const en = new Map<string, string>();
    const named = new Map<string, string[]>();
    for (const r of Array.isArray(j.tex) ? j.tex : []) {
        const name = Array.isArray(r) ? nameOf(r[0]) : undefined;
        if (!name) continue;
        if (typeof r[1] === 'string') tex.set(userName(name), r[1].slice(0, 20000));
        if (typeof r[2] === 'string') en.set(userName(name), r[2].slice(0, 20000));
        const refs = Array.isArray(r[3]) ? r[3].filter((x: unknown): x is string => typeof x === 'string').slice(0, 20).map(userName) : [];
        if (refs.length) named.set(userName(name), refs);
    }
    return { lean: typeof j.lean === 'string' ? j.lean : '', names, consts, decls, byName, axioms, docs, tex, en, named };
}

/** Axiom names of a bit set. */
export const axiomNames = (k: KernelData, bits: number): string[] => k.axioms.filter((_, i) => Math.floor(bits / 2 ** i) % 2 === 1);

export type ProofStatus = 'proved' | 'sorry' | 'depends' | 'axiom';

/** Status from transitive axioms; `proved` for theorems only. */
export function statusOf(k: KernelData, kind: number, bits: number, ownSorry: boolean): ProofStatus | undefined {
    if (ownSorry) return 'sorry';
    const ax = axiomNames(k, bits);
    if (ax.includes('sorryAx')) return 'depends';
    if (ax.some((a) => !STANDARD_AXIOMS.has(a))) return 'axiom';
    return kind === 0 ? 'proved' : undefined;
}

/** Checked uses of a declaration, default filter (`HIDDEN`) applied, statement uses first. */
export function checkedUses(k: KernelData, d: KernelDecl, hidden = HIDDEN): { name: string; part: Part }[] {
    const out: { name: string; part: Part }[] = [];
    const add = (ids: Int32Array, part: Part) => {
        for (const i of ids) {
            const c = k.consts.get(i);
            if (!c || c.flags & hidden || c.name === d.name) continue;
            out.push({ name: c.name, part });
        }
    };
    add(d.type, 'type');
    add(d.value, 'value');
    return out;
}

/** Kind label: instance and class from flags, else the kernel kind. */
export function kindLabel(c: KernelConst | undefined): string | undefined {
    if (!c) return undefined;
    if (c.flags & FLAG.instance) return 'instance';
    if (c.flags & FLAG.class) return 'class';
    return KINDS[c.kind];
}

// ---- toolchain ---------------------------------------------------------------------------------------------------

/** `leanprover/lean4:v4.35.0` (or `v4.35.0-rc1`, `4.35.0`) => [4, 35, 0]. */
export function leanVersion(toolchain: string): [number, number, number] | undefined {
    const m = /(?:^|[:\s])v?(\d+)\.(\d+)\.(\d+)/.exec(toolchain.trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/**
 * Export script folder for a toolchain: `v<major>.<minor>` equal to the toolchain's, else the newest older one
 * (`exact` false). `available`: folder names under lean/. Undefined when every script is newer.
 */
export function scriptFor(toolchain: string, available: readonly string[]): { dir: string; exact: boolean } | undefined {
    const v = leanVersion(toolchain);
    if (!v) return undefined;
    const vs = available.map((d) => ({ d, m: /^v(\d+)\.(\d+)$/.exec(d) })).filter((x) => x.m)
        .map((x) => ({ dir: x.d, major: Number(x.m![1]), minor: Number(x.m![2]) }))
        .filter((x) => x.major < v[0] || (x.major === v[0] && x.minor <= v[1]))
        .sort((a, b) => b.major - a.major || b.minor - a.minor);
    return vs.length ? { dir: vs[0].dir, exact: vs[0].major === v[0] && vs[0].minor === v[1] } : undefined;
}

/** elan toolchain folder name: `leanprover/lean4:v4.35.0` => `leanprover--lean4---v4.35.0`. */
export const toolchainDir = (toolchain: string) => toolchain.trim().replace(/\//g, '--').replace(/:/g, '---');

/** Module name from a build path below `lib/lean/`: `Lib/Base.ilean` => `Lib.Base`. */
export const moduleOfPath = (rel: string) => rel.replace(/\.(ilean|olean)$/, '').split(/[\\/]/).join('.');

/* secure tooling: module names passed to `lean --run` as arguments (no shell); letters, digits, `_`, `'`, `!`, `?`,
 * `«»`, Unicode letters; components non-empty. */
export const validModule = (m: string) => m.length > 0 && m.length < 512 && m.split('.').every((c) => /^[\p{L}\p{N}_'!?«»\p{S}]+$/u.test(c));
