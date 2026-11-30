/** @xvdp
 * Lean kernel data gathered declaration by declaration (lean/v<x.y>/GaffyWorker.lean, host/leanworker.ts): records,
 * their files, and the `KernelData` the provider reads, filled as records arrive.
 *
 * Files (JSON):
 *   own module   `{gaffy: 'lean-records', format: 1, module, fp, script, status, decls?, records}`: declarations of a
 *                module of the package; `fp`: the module's .olean (size:mtime), `script`: worker script hash (LaTeX),
 *                `status`: package fingerprint the axioms were computed under, `decls`: the module's declarations
 *                (all records present: module complete)
 *   external     `{gaffy: 'lean-external', format: 1, fp, records}`: constants of other packages the package uses:
 *                kind, module, flags, line, axioms; `fp`: lake-manifest.json and toolchain
 *   shared       `{gaffy: 'lean-shared', format: 1, module, script, decls?, records}`: statements of a module of another
 *                package (Mathlib, ...), shared by every project on that package version
 */
import { FLAG, KernelData, STANDARD_AXIOMS, userName } from './lean';

/** One constant: what the worker reported. Uses only for the package's own declarations. */
export interface LeanRecord {
    kind: number;              // 0 theorem, 1 def, 2 axiom, 3 opaque, 4 inductive, 5 constructor, 6 recursor, 7 quot
    module: string;
    flags: number;
    line: number;              // 1-based, 0 unknown
    type?: string[];           // statement uses
    value?: string[];          // proof uses
    tex?: string;              // statement as LaTeX rows
    en?: string;               // statement in English
    named?: string[];          // propositions a theorem stated by name points to
    doc?: string;
    axioms?: string[];         // transitive axioms; absent: not computed
    sorry?: boolean;           // own `sorry`
}

export interface ModuleFile { module: string; fp: string; script: string; status: string; decls?: string[]; records: Map<string, LeanRecord> }
export interface ExternalFile { fp: string; records: Map<string, LeanRecord> }
export interface SharedFile { module: string; script: string; decls?: string[]; records: Map<string, LeanRecord> }

// ---- worker lines ------------------------------------------------------------------------------------------------

const str = (x: unknown, n = 20000): string | undefined => (typeof x === 'string' ? x.slice(0, n) : undefined);
const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const names = (x: unknown): string[] | undefined => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string').map(userName) : undefined);

/** A worker line as a partial record: `s` statement (uses when sent), `c` constant, `a` axioms. */
export function lineRecord(j: Record<string, unknown>): { name: string; rec: Partial<LeanRecord> } | undefined {
    const name = typeof j.n === 'string' ? userName(j.n) : undefined;
    if (!name) return undefined;
    if (j.t === 'c' || j.t === 's') {
        const rec: Partial<LeanRecord> = { kind: num(j.k), module: str(j.m, 512) ?? '', flags: num(j.f), line: num(j.l) };
        if (j.t === 's') {
            const ty = names(j.ty), va = names(j.va);
            if (ty) rec.type = ty;
            if (va) rec.value = va;
            rec.tex = str(j.tex) ?? '';
            rec.en = str(j.en) ?? '';
            rec.named = names(j.nm) ?? [];
            rec.doc = str(j.doc, 4000) ?? '';
        }
        return { name, rec };
    }
    if (j.t === 'a') return { name, rec: { axioms: names(j.x) ?? [], sorry: j.so === true } };
    return undefined;
}

export const hasStatement = (r: Partial<LeanRecord> | undefined): boolean => r?.tex !== undefined;

// ---- KernelData filled incrementally ----------------------------------------------------------------------------

export function emptyKernel(lean = ''): KernelData {
    return { lean, names: [], consts: new Map(), decls: new Map(), byName: new Map(), axioms: [], docs: new Map(), tex: new Map(), en: new Map(), named: new Map() };
}

const idOf = (k: KernelData, name: string): number => {
    let i = k.byName.get(name);
    if (i === undefined) { i = k.names.length; k.names.push(name); k.byName.set(name, i); }
    return i;
};

/** Axiom names as bits over `k.axioms` (extended with new axioms). */
function bitsOf(k: KernelData, axioms: string[]): number {
    let bits = 0;
    for (const a of axioms) {
        let i = k.axioms.indexOf(a);
        if (i < 0) { i = k.axioms.length; k.axioms.push(a); }
        bits += 2 ** i;
    }
    return bits;
}

/**
 * Adds a record's fields to `k`: constant (kind, module, flags, line), axioms (bits; -1 until known), statement, and
 * for the package's own declarations (`own`) the uses as a declaration.
 */
export function putRecord(k: KernelData, name: string, r: Partial<LeanRecord>, own: boolean): void {
    const i = idOf(k, name);
    const prev = k.consts.get(i);
    if (r.kind !== undefined) {
        k.consts.set(i, { name, kind: r.kind, module: r.module || prev?.module, flags: r.flags ?? 0, line: r.line ?? 0, axioms: prev?.axioms ?? -1 });
    }
    if (r.axioms) {
        const bits = bitsOf(k, r.axioms);
        const c = k.consts.get(i);
        if (c) c.axioms = bits;
        const d = k.decls.get(name);
        if (d) { d.axioms = bits; d.ownSorry = !!r.sorry; }
    }
    if (own && r.type) {
        const c = k.consts.get(i);
        const d = k.decls.get(name);
        k.decls.set(name, { name, type: Int32Array.from(r.type.map((n) => idOf(k, n))), value: Int32Array.from((r.value ?? []).map((n) => idOf(k, n))),
            axioms: d?.axioms ?? c?.axioms ?? -1, ownSorry: r.sorry ?? d?.ownSorry ?? false });
    }
    if (r.tex !== undefined) k.tex.set(name, r.tex);
    if (r.en !== undefined) k.en.set(name, r.en);
    if (r.named?.length) k.named.set(name, r.named);
    if (r.doc) k.docs.set(name, r.doc);
}

/** Merges `r` into the record `name` of `m` (fields present in `r` replace). */
export function mergeRecord(m: Map<string, LeanRecord>, name: string, r: Partial<LeanRecord>): LeanRecord {
    const prev = m.get(name);
    const next = { kind: -1, module: '', flags: 0, line: 0, ...prev, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)) } as LeanRecord;
    m.set(name, next);
    return next;
}

/** Status of a constant from its axioms: `undefined` until computed. */
export function statusOfRecord(r: Pick<LeanRecord, 'kind' | 'axioms' | 'sorry'>): 'proved' | 'sorry' | 'depends' | 'axiom' | undefined {
    if (!r.axioms) return undefined;
    if (r.sorry) return 'sorry';
    if (r.axioms.includes('sorryAx')) return 'depends';
    if (r.axioms.some((a) => !STANDARD_AXIOMS.has(a))) return 'axiom';
    return r.kind === 0 ? 'proved' : undefined;
}

/** Constants a statement pass of the package's own declaration names for the next stage: own ones, others. */
export function usesOf(r: LeanRecord, own: (module: string) => boolean, k: KernelData): { own: string[]; other: string[] } {
    const out = { own: [] as string[], other: [] as string[] };
    for (const n of [...(r.type ?? []), ...(r.value ?? [])]) {
        const c = k.consts.get(k.byName.get(n) ?? -1);
        if (!c || c.flags & (FLAG.generated | FLAG.instance | FLAG.classProjection)) continue;
        (c.module && own(c.module) ? out.own : out.other).push(n);
    }
    return out;
}

// ---- files -------------------------------------------------------------------------------------------------------

const recordsOut = (m: Map<string, LeanRecord>) => Object.fromEntries(m);

function recordsIn(x: unknown): Map<string, LeanRecord> {
    const out = new Map<string, LeanRecord>();
    if (!x || typeof x !== 'object') return out;
    for (const [name, v] of Object.entries(x as Record<string, unknown>)) {
        if (!v || typeof v !== 'object') continue;
        const o = v as Record<string, unknown>;
        const r: LeanRecord = { kind: num(o.kind), module: str(o.module, 512) ?? '', flags: num(o.flags), line: num(o.line) };
        const ty = Array.isArray(o.type) ? o.type.filter((y): y is string => typeof y === 'string') : undefined;
        const va = Array.isArray(o.value) ? o.value.filter((y): y is string => typeof y === 'string') : undefined;
        if (ty) r.type = ty;
        if (va) r.value = va;
        if (typeof o.tex === 'string') r.tex = o.tex.slice(0, 20000);
        if (typeof o.en === 'string') r.en = o.en.slice(0, 20000);
        if (Array.isArray(o.named)) r.named = o.named.filter((y): y is string => typeof y === 'string');
        if (typeof o.doc === 'string') r.doc = o.doc.slice(0, 4000);
        if (Array.isArray(o.axioms)) r.axioms = o.axioms.filter((y): y is string => typeof y === 'string');
        if (typeof o.sorry === 'boolean') r.sorry = o.sorry;
        out.set(name, r);
    }
    return out;
}

const declsIn = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : undefined);

export function moduleFileText(f: ModuleFile): string {
    return JSON.stringify({ gaffy: 'lean-records', format: 1, module: f.module, fp: f.fp, script: f.script, status: f.status, decls: f.decls, records: recordsOut(f.records) });
}

export function parseModuleFile(text: string): ModuleFile | undefined {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (j.gaffy !== 'lean-records' || j.format !== 1 || typeof j.module !== 'string') return undefined;
    return { module: j.module, fp: str(j.fp) ?? '', script: str(j.script) ?? '', status: str(j.status) ?? '', decls: declsIn(j.decls), records: recordsIn(j.records) };
}

export function externalFileText(f: ExternalFile): string {
    return JSON.stringify({ gaffy: 'lean-external', format: 1, fp: f.fp, records: recordsOut(f.records) });
}

export function parseExternalFile(text: string): ExternalFile | undefined {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (j.gaffy !== 'lean-external' || j.format !== 1) return undefined;
    return { fp: str(j.fp) ?? '', records: recordsIn(j.records) };
}

export function sharedFileText(f: SharedFile): string {
    return JSON.stringify({ gaffy: 'lean-shared', format: 1, module: f.module, script: f.script, decls: f.decls, records: recordsOut(f.records) });
}

export function parseSharedFile(text: string): SharedFile | undefined {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (j.gaffy !== 'lean-shared' || j.format !== 1 || typeof j.module !== 'string') return undefined;
    return { module: j.module, script: str(j.script) ?? '', decls: declsIn(j.decls), records: recordsIn(j.records) };
}
