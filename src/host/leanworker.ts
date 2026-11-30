/** @xvdp
 * Lean kernel data in the background (lean/v<x.y>/GaffyWorker.lean): one worker process at a time over all packages,
 * fed from a queue by stage:
 *   1. declarations on open graphs: statements (LaTeX, uses) first, then axioms (status),
 *   2. constants they use: the package's own (statements, axioms), other packages' (statements),
 *   3. the rest of the package, module by module (then callers come from the kernel data: `kernelComplete`),
 *   4. other packages (Mathlib, ...): statements only; setting gaffy.leanMathlib (default: when idle).
 * Files (core/leanstore.ts): own modules in <workspace>/.baggy/gaffy/cache/lean/<package>/<Module>.json, valid
 * while the module's .olean is unchanged (statements, uses) and the package's build is unchanged (axioms); constants
 * of other packages the package uses in .../<package>/external.json; their statements in the shared store
 * <global storage>/lean/<toolchain>/<package>@<rev>/<Module>.json, one copy per dependency version.
 * Memory: no worker while less than gaffy.leanMemoryGB is available to other programs; lower CPU priority.
 */
import { ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import * as vscode from 'vscode';
import { KernelData, userName, validModule } from '../core/lean';
import {
    emptyKernel, ExternalFile, externalFileText, hasStatement, LeanRecord, lineRecord, mergeRecord, ModuleFile, moduleFileText,
    parseExternalFile, parseModuleFile, parseSharedFile, putRecord, SharedFile, sharedFileText, usesOf,
} from '../core/leanstore';
import { noLinks } from './safefs';
import { gaffyDir } from './style';

/** What the worker needs of a Lake package (host/lean.ts `Pkg`). */
export interface WorkPkg {
    root: string;
    folder: vscode.WorkspaceFolder;
    toolchain: string;
    build: string;
    own: Set<string>;
    /** Module root component => package folder. */
    roots: Map<string, string>;
    kernel?: KernelData;
    /** Every own module has its records: callers (incoming uses) from the kernel data. */
    kernelComplete?: boolean;
}

type Stage = 1 | 2 | 3 | 4;
type Job =
    | { pw: Pw; stage: Stage; cmd: 'S' | 'T' | 'A'; names: string[] }
    | { pw: Pw; stage: 3 | 4; cmd: 'L'; module: string }
    | { pw: Pw; stage: 4; cmd: 'M' };

/** Work of one package. */
interface Pw {
    pkg: WorkPkg;
    dir: string;
    fps: Map<string, string>;
    status: string;
    extFp: string;
    files: Map<string, ModuleFile>;
    ext: ExternalFile;
    dirty: Set<string>;           // own modules; '' the external file
    /** Dependency package folder => `<name>@<rev>` (lake-manifest.json); Lean core => `lean`. */
    versions: Map<string, string>;
    q: Record<'s1' | 'a1' | 't1' | 's2' | 'a2' | 't2' | 's3' | 'a3' | 't4', Set<string>>;
    mods3: string[];
    mods4?: string[];
    asked: Set<string>;           // statements asked (found or not)
    askedA: Set<string>;
    waiters: Map<string, (() => void)[]>;
    failed?: boolean;
}

interface Worker {
    pw: Pw;
    child: ChildProcess;
    lines?: (j: Record<string, unknown>) => void;
    done?: () => void;
    id: number;
}

const BATCH: Record<'S' | 'T' | 'A', number> = { S: 40, T: 200, A: 8 };
const CORE = new Set(['Init', 'Std', 'Lean', 'Lake']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hash = (...xs: (string | Buffer)[]) => { const h = createHash('sha256'); for (const x of xs) h.update(x).update('\u0000'); return h.digest('hex'); };

export interface LeanWorkHost {
    lake(): Promise<string | undefined>;
    /** Assembled worker script of the toolchain, else undefined. */
    script(toolchain: string): Promise<string | undefined>;
    warn(id: string, text: string): void;
    /** Folder of the shared store (extension global storage). */
    sharedRoot?: string;
}

export class LeanWork {
    private work = new Map<string, Promise<Pw>>();
    private worker?: Worker;
    private looping = false;
    private stopTimer?: ReturnType<typeof setTimeout>;
    private flushTimer?: ReturnType<typeof setTimeout>;
    private shared = new Map<string, Promise<SharedFile>>();
    private sharedDirty = new Set<string>();
    private scriptHash = new Map<string, string>();
    private lastBusy = Date.now();
    private bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, -100);
    private changed = new vscode.EventEmitter<string>();
    private notifyTimer?: ReturnType<typeof setTimeout>;
    private notifyRoots = new Set<string>();
    /** Fires with a package folder when records of its graphs, or its callers, arrive. */
    readonly onDidChange = this.changed.event;

    constructor(private host: LeanWorkHost) {}

    dispose(): void {
        void this.stop();
        void this.flush();
        this.bar.dispose();
    }

    // ---- packages ------------------------------------------------------------------------------------------------

    /** Kernel data of a package: records on disk, filled further in the background (`start`: queue the package). */
    async kernel(pkg: WorkPkg, start: boolean): Promise<KernelData> {
        const pw = await this.pwOf(pkg);
        if (start) this.kick();
        return pw.pkg.kernel!;
    }

    private pwOf(pkg: WorkPkg): Promise<Pw> {
        let p = this.work.get(pkg.root);
        if (!p) { p = this.load(pkg); this.work.set(pkg.root, p); }
        return p;
    }

    /** Build output changed: records written so far kept; validity checked again from the files. */
    async invalidate(pkg: WorkPkg): Promise<void> {
        const p = this.work.get(pkg.root);
        if (!p) return;
        if (this.worker?.pw.pkg.root === pkg.root) await this.stop();
        await this.flush();
        this.work.delete(pkg.root);
        pkg.kernel = undefined;
        pkg.kernelComplete = false;
    }

    private async scriptHashOf(toolchain: string): Promise<string> {
        let h = this.scriptHash.get(toolchain);
        if (!h) {
            const s = await this.host.script(toolchain);
            h = s ? hash(await fs.readFile(s).catch(() => Buffer.alloc(0))) : '';
            this.scriptHash.set(toolchain, h);
        }
        return h;
    }

    private async load(pkg: WorkPkg): Promise<Pw> {
        const script = await this.scriptHashOf(pkg.toolchain);
        const fps = new Map<string, string>();
        for (const m of [...pkg.own].sort()) {
            const s = await fs.stat(path.join(pkg.build, m.split('.').join(path.sep) + '.olean')).catch(() => undefined);
            fps.set(m, s ? `${s.size}:${Math.floor(s.mtimeMs)}` : '-');
        }
        const status = hash(pkg.toolchain, ...[...fps].map(([m, f]) => `${m}=${f}`));
        const manifest = await fs.readFile(path.join(pkg.root, 'lake-manifest.json'), 'utf8').catch(() => '');
        const extFp = hash(pkg.toolchain, manifest);
        const versions = new Map<string, string>();
        try {
            const j = JSON.parse(manifest) as { packages?: { name?: string; rev?: string }[] };
            for (const p of j.packages ?? []) if (p.name && p.rev) versions.set(path.join(pkg.root, '.lake', 'packages', p.name), `${p.name}@${p.rev}`);
        } catch { /* no manifest: no shared store for dependencies */ }
        const slug = (path.relative(pkg.folder.uri.fsPath, pkg.root) || path.basename(pkg.root)).replace(/[^A-Za-z0-9_.-]+/g, '_');
        const dir = vscode.Uri.joinPath(gaffyDir(pkg.folder.uri), 'cache', 'lean', slug).fsPath;
        const k = emptyKernel(pkg.toolchain);
        const pw: Pw = {
            pkg, dir, fps, status, extFp, files: new Map(), ext: { fp: extFp, records: new Map() }, dirty: new Set(), versions,
            q: { s1: new Set(), a1: new Set(), t1: new Set(), s2: new Set(), a2: new Set(), t2: new Set(), s3: new Set(), a3: new Set(), t4: new Set() },
            mods3: [], asked: new Set(), askedA: new Set(), waiters: new Map(),
        };
        // other packages' constants first: own records name them in their uses
        const ext = await fs.readFile(path.join(dir, 'external.json'), 'utf8').then(parseExternalFile, () => undefined).catch(() => undefined);
        if (ext && ext.fp === extFp) {
            pw.ext = ext;
            for (const [n, r] of ext.records) putRecord(k, n, r, false);
        }
        let complete = true;
        for (const m of fps.keys()) {
            const f = await fs.readFile(path.join(dir, `${m}.json`), 'utf8').then(parseModuleFile, () => undefined).catch(() => undefined);
            if (!f || f.fp !== fps.get(m) || f.script !== script) { complete = false; pw.mods3.push(m); continue; }
            const axiomsValid = f.status === status;
            for (const [n, r] of f.records) {
                if (!axiomsValid) { delete r.axioms; delete r.sorry; }
                putRecord(k, n, r, true);
                if (hasStatement(r) && !r.axioms && r.kind >= 0) pw.q.a3.add(n);
            }
            if (!axiomsValid) f.status = status;
            pw.files.set(m, f);
            if (!f.decls || f.decls.some((n) => !hasStatement(f.records.get(n)))) { complete = false; pw.mods3.push(m); }
        }
        pkg.kernel = k;
        pkg.kernelComplete = complete && !pw.q.a3.size;
        return pw;
    }

    private isOwn(pw: Pw, module: string | undefined): boolean { return !!module && pw.pkg.own.has(module); }

    private moduleOf(pw: Pw, name: string): string | undefined {
        const k = pw.pkg.kernel!;
        return k.consts.get(k.byName.get(name) ?? -1)?.module;
    }

    private ownValid(pw: Pw, module: string, name: string, axioms: boolean): boolean {
        const f = pw.files.get(module);
        const r = f?.records.get(name);
        if (!f || !r || f.fp !== pw.fps.get(module) || !hasStatement(r) || !r.type) return false;
        return !axioms || (!!r.axioms && f.status === pw.status);
    }

    /** Folder of the shared store of a module of another package; undefined without one (no manifest, no storage). */
    private sharedDir(pw: Pw, module: string): string | undefined {
        if (!this.host.sharedRoot) return undefined;
        const rootName = module.split('.')[0];
        const owner = pw.pkg.roots.get(rootName);
        const v = CORE.has(rootName) ? 'lean' : owner ? pw.versions.get(owner) : undefined;
        if (!v) return undefined;
        return path.join(this.host.sharedRoot, 'lean', pw.pkg.toolchain.replace(/[^A-Za-z0-9_.-]+/g, '_'), v.replace(/[^A-Za-z0-9_.@-]+/g, '_'));
    }

    private sharedFile(pw: Pw, module: string): Promise<SharedFile> | undefined {
        const dir = this.sharedDir(pw, module);
        if (!dir || !validModule(module)) return undefined;
        const file = path.join(dir, `${module}.json`);
        let p = this.shared.get(file);
        if (!p) {
            p = (async () => {
                const script = await this.scriptHashOf(pw.pkg.toolchain);
                const f = await fs.readFile(file, 'utf8').then(parseSharedFile, () => undefined).catch(() => undefined);
                return f && f.script === script ? f : { module, script, records: new Map() };
            })();
            this.shared.set(file, p);
        }
        return p;
    }

    // ---- requests --------------------------------------------------------------------------------------------------

    /** Declarations on an open graph (stage 1), `module` their Lean module. */
    want(pkg: WorkPkg, items: { name: string; module: string }[]): void {
        void (async () => {
            if (!items.length) return;
            const pw = await this.pwOf(pkg);
            let added = false;
            for (const { name, module } of items) {
                if (/\s/.test(name)) continue;
                if (this.isOwn(pw, module)) {
                    if (!this.ownValid(pw, module, name, false) && !pw.asked.has(name)) { pw.q.s1.add(name); added = true; }
                    if (!this.ownValid(pw, module, name, true) && !pw.askedA.has(name)) { pw.q.a1.add(name); added = true; }
                } else {
                    const f = await this.sharedFile(pw, module);
                    const r = f?.records.get(name);
                    if (r && hasStatement(r)) putRecord(pkg.kernel!, name, r, false);
                    else if (!pw.asked.has(name)) { pw.q.t1.add(name); added = true; }
                    // status of another package's constant on the graph (∎): its axioms
                    if (!pw.ext.records.get(name)?.axioms && !pw.askedA.has(name)) { pw.q.a1.add(name); added = true; }
                }
            }
            if (added) this.kick();
        })();
    }

    /**
     * Statement of a constant: from the records, else asked first (stage 1); `pending` ends when the worker answered.
     */
    async statement(pkg: WorkPkg, name: string, module: string): Promise<{ rec?: Partial<LeanRecord>; pending?: Promise<void> }> {
        const pw = await this.pwOf(pkg);
        const k = pkg.kernel!;
        if (k.tex.has(name)) return { rec: { tex: k.tex.get(name), en: k.en.get(name), doc: k.docs.get(name), named: k.named.get(name) } };
        if (!this.isOwn(pw, module)) {
            const r = (await this.sharedFile(pw, module))?.records.get(name);
            if (r && hasStatement(r)) { putRecord(k, name, r, false); return { rec: r }; }
        }
        if (pw.asked.has(name) || /\s/.test(name) || pw.failed) return {};
        const done = new Promise<void>((resolve) => { const l = pw.waiters.get(name) ?? []; l.push(resolve); pw.waiters.set(name, l); });
        (this.isOwn(pw, module) ? pw.q.s1 : pw.q.t1).add(name);
        this.kick();
        return { pending: done };
    }

    private resolve(pw: Pw, name: string): void {
        const l = pw.waiters.get(name);
        if (!l) return;
        pw.waiters.delete(name);
        for (const r of l) r();
    }

    // ---- scheduling ------------------------------------------------------------------------------------------------

    private kick(): void {
        clearTimeout(this.stopTimer);
        if (!this.looping) void this.loop();
    }

    private take(pw: Pw, set: Set<string>, cmd: 'S' | 'T' | 'A', stage: Stage): Job | undefined {
        if (!set.size) return undefined;
        const names: string[] = [];
        for (const n of set) {
            set.delete(n);
            if ((cmd === 'A' ? pw.askedA : pw.asked).has(n)) continue;
            names.push(n);
            if (names.length >= BATCH[cmd]) break;
        }
        return names.length ? { pw, stage, cmd, names } : undefined;
    }

    private async next(): Promise<Job | undefined> {
        const pws = (await Promise.all(this.work.values())).filter((pw) => !pw.failed);
        for (const stage of [1, 2] as const) {
            for (const pw of pws) {
                const q = pw.q;
                const j = stage === 1
                    ? this.take(pw, q.s1, 'S', 1) ?? this.take(pw, q.t1, 'T', 1) ?? this.take(pw, q.a1, 'A', 1)
                    : this.take(pw, q.s2, 'S', 2) ?? this.take(pw, q.t2, 'T', 2) ?? this.take(pw, q.a2, 'A', 2);
                if (j) return j;
            }
        }
        for (const pw of pws) {
            const j = this.take(pw, pw.q.s3, 'S', 3) ?? this.take(pw, pw.q.a3, 'A', 3);
            if (j) return j;
            const m = pw.mods3.shift();
            if (m) return { pw, stage: 3, cmd: 'L', module: m };
            if (!pw.pkg.kernelComplete && !pw.q.s3.size && !pw.q.a3.size) {
                pw.pkg.kernelComplete = true;
                this.notify(pw.pkg.root, true);
            }
        }
        if (!this.mathlibAllowed()) return undefined;
        for (const pw of pws) {
            const j = this.take(pw, pw.q.t4, 'T', 4);
            if (j) return j;
            if (!pw.mods4) return { pw, stage: 4, cmd: 'M' };
            const m = pw.mods4.shift();
            if (m) return { pw, stage: 4, cmd: 'L', module: m };
        }
        return undefined;
    }

    /** Stage 4: setting gaffy.leanMathlib; `idle`: nothing else queued for a minute and the processors mostly free. */
    private mathlibAllowed(): boolean {
        const mode = vscode.workspace.getConfiguration('gaffy').get<string>('leanMathlib') ?? 'idle';
        if (mode === 'off' || !this.host.sharedRoot) return false;
        if (mode === 'always') return true;
        return Date.now() - this.lastBusy > 60_000 && os.loadavg()[0] < os.cpus().length * 0.5;
    }

    private async loop(): Promise<void> {
        this.looping = true;
        try {
            for (;;) {
                const job = await this.next();
                if (!job) { this.idle(); return; }
                if (job.stage < 4) this.lastBusy = Date.now();
                // low memory: no new request (a running worker keeps its import); stopped only below a quarter of it
                const mem = await this.memory();
                if (mem.others < this.threshold()) {
                    this.requeue(job);
                    if (mem.available < this.threshold() / 4) await this.stop();
                    this.show(`$(watch) gaffy Lean: paused, ${mem.others.toFixed(0)} GB available to other programs (setting gaffy.leanMemoryGB: ${this.threshold()})`);
                    await sleep(30_000);
                    continue;
                }
                const w = await this.ensure(job.pw);
                if (!w) { job.pw.failed = true; this.releaseAll(job.pw); continue; }
                this.progress(job);
                await this.run(w, job);
                this.flushSoon();
            }
        } finally {
            this.looping = false;
        }
    }

    private requeue(job: Job): void {
        const q = job.pw.q;
        if (job.cmd === 'L') { (job.stage === 3 ? job.pw.mods3 : job.pw.mods4 ??= []).unshift(job.module); return; }
        if (job.cmd === 'M') return;
        const set = job.cmd === 'A' ? (job.stage === 1 ? q.a1 : job.stage === 2 ? q.a2 : q.a3)
            : job.cmd === 'T' ? (job.stage === 1 ? q.t1 : job.stage === 2 ? q.t2 : q.t4)
                : (job.stage === 1 ? q.s1 : job.stage === 2 ? q.s2 : q.s3);
        for (const n of job.names) set.add(n);
    }

    private releaseAll(pw: Pw): void {
        for (const name of [...pw.waiters.keys()]) this.resolve(pw, name);
    }

    private idle(): void {
        this.bar.hide();
        clearTimeout(this.stopTimer);
        this.stopTimer = setTimeout(() => void this.stop(), 30_000);
        // the Mathlib stage waits for idle time
        if ((vscode.workspace.getConfiguration('gaffy').get<string>('leanMathlib') ?? 'idle') === 'idle' && this.host.sharedRoot) {
            setTimeout(() => this.kick(), 65_000);
        }
    }

    private show(text: string): void { this.bar.text = text; this.bar.show(); }

    private progress(job: Job): void {
        const pw = job.pw;
        const name = path.basename(pw.pkg.root);
        if (job.stage === 1) this.show(`$(sync~spin) gaffy Lean ${name}: graph`);
        else if (job.stage === 2) this.show(`$(sync~spin) gaffy Lean ${name}: what the graph uses`);
        else if (job.stage === 3) {
            const total = pw.fps.size;
            this.show(`$(sync~spin) gaffy Lean ${name}: package, ${total - pw.mods3.length} of ${total} modules`);
        } else this.show(`$(sync~spin) gaffy Lean: other packages (idle), ${pw.mods4 ? pw.mods4.length : '?'} modules left`);
    }

    // ---- memory ----------------------------------------------------------------------------------------------------

    private threshold(): number { return vscode.workspace.getConfiguration('gaffy').get<number>('leanMemoryGB') ?? 16; }

    /**
     * Memory (GB): `available` now (MemAvailable on Linux), `others`: what other programs would have without the
     * worker (its resident memory counted as free).
     */
    private async memory(): Promise<{ available: number; others: number }> {
        const available = await fs.readFile('/proc/meminfo', 'utf8').then((t) => Number(/MemAvailable:\s+(\d+)/.exec(t)?.[1] ?? NaN) / 1048576, () => os.freemem() / 2 ** 30);
        const pid = this.worker?.child.pid;
        const mine = pid ? await fs.readFile(`/proc/${pid}/status`, 'utf8').then((t) => Number(/VmRSS:\s+(\d+)/.exec(t)?.[1] ?? 0) / 1048576, () => 0) : 0;
        return { available, others: available + mine };
    }

    // ---- worker process ----------------------------------------------------------------------------------------

    private async ensure(pw: Pw): Promise<Worker | undefined> {
        if (this.worker && this.worker.pw === pw && this.worker.child.exitCode === null) return this.worker;
        await this.stop();
        if (!vscode.workspace.isTrusted || vscode.workspace.getConfiguration('gaffy').get<boolean>('leanKernel') === false) return undefined;
        const lake = await this.host.lake();
        const script = await this.host.script(pw.pkg.toolchain);
        if (!lake) { this.host.warn('lake', 'gaffy: lake not found (PATH, ~/.elan/bin); Lean written uses only'); return undefined; }
        if (!script) { this.host.warn(`script:${pw.pkg.toolchain}`, `gaffy: no Lean worker script for ${pw.pkg.toolchain}`); return undefined; }
        // `lake env`: the package's search path; then lean itself, so its memory and priority are this process's
        const envText = await new Promise<string>((resolve) => execFile(lake, ['env'], { cwd: pw.pkg.root, maxBuffer: 16 * 2 ** 20 }, (e, out) => resolve(e ? '' : out)));
        const env: NodeJS.ProcessEnv = { ...process.env };
        for (const line of envText.split('\n')) { const i = line.indexOf('='); if (i > 0) env[line.slice(0, i)] = line.slice(i + 1); }
        const lean = env.LEAN;
        if (!lean) { this.host.warn(`env:${pw.pkg.root}`, `gaffy: lake env in ${path.basename(pw.pkg.root)} gave no Lean binary`); return undefined; }
        const mods = [...pw.pkg.own].filter(validModule).sort();
        const child = spawn(lean, ['--run', script, ...mods], { cwd: pw.pkg.root, env, stdio: ['pipe', 'pipe', 'pipe'] });
        try { if (child.pid) os.setPriority(child.pid, 10); } catch { /* priority unchanged */ }
        const w: Worker = { pw, child, id: 0 };
        let err = '';
        child.stderr!.on('data', (b: Buffer) => { err = (err + b.toString()).slice(-2000); });
        readline.createInterface({ input: child.stdout! }).on('line', (line) => {
            let j: Record<string, unknown>;
            try { j = JSON.parse(line) as Record<string, unknown>; } catch { return; }
            if (j.t === 'done') { const d = w.done; w.done = undefined; w.lines = undefined; d?.(); } else w.lines?.(j);
        });
        child.on('error', (e) => this.host.warn(`worker:${e.message}`, `gaffy: Lean worker: ${e.message}`));
        child.on('close', (code) => {
            if (this.worker === w) this.worker = undefined;
            const d = w.done;
            w.done = undefined;
            d?.();
            if (code && code !== 143 && code !== 137 && !child.killed) {
                this.host.warn(`worker-exit:${pw.pkg.root}:${code}`, `gaffy: Lean worker of ${path.basename(pw.pkg.root)} stopped (exit ${code}): ${err.trim().split('\n').slice(-2).join(' | ').slice(0, 300)}`);
            }
        });
        this.worker = w;
        return w;
    }

    private async stop(): Promise<void> {
        const w = this.worker;
        if (!w) return;
        this.worker = undefined;
        try { w.child.stdin?.write('Q\n'); } catch { /* closed */ }
        setTimeout(() => { if (w.child.exitCode === null) w.child.kill(); }, 3000);
        const d = w.done;
        w.done = undefined;
        d?.();
    }

    /** Sends one command, folds the lines it answers into the records, resolves on `done` (or the worker's end). */
    private run(w: Worker, job: Job): Promise<void> {
        const pw = job.pw;
        return new Promise<void>((resolve) => {
            w.lines = (j) => this.fold(pw, job, j);
            w.done = () => {
                if (job.cmd === 'S' || job.cmd === 'T' || job.cmd === 'A') {
                    for (const n of job.names) {
                        (job.cmd === 'A' ? pw.askedA : pw.asked).add(n);
                        if (job.cmd !== 'A') this.resolve(pw, n);
                    }
                }
                if (job.stage <= 2) this.notify(pw.pkg.root, false);
                resolve();
            };
            const id = ++w.id;
            const args = job.cmd === 'L' ? job.module : job.cmd === 'M' ? '' : job.names.join(' ');
            if (job.cmd === 'L' && job.stage === 4) {
                // a module of another package: skipped when the shared store lists all its statements
                void (async () => {
                    const f = await this.sharedFile(pw, job.module);
                    if (!f || (f.decls && f.decls.every((n) => hasStatement(f.records.get(n))))) { w.lines = undefined; w.done = undefined; resolve(); return; }
                    w.child.stdin!.write(`L ${id} ${args}\n`);
                })();
                return;
            }
            w.child.stdin!.write(`${job.cmd} ${id} ${args}\n`);
        });
    }

    /** One answer line: records, kernel data, and the next stages' names. */
    private fold(pw: Pw, job: Job, j: Record<string, unknown>): void {
        const k = pw.pkg.kernel!;
        if (j.t === 'mods' && Array.isArray(j.n)) {
            pw.mods4 = j.n.filter((m): m is string => typeof m === 'string' && !pw.pkg.own.has(m) && validModule(m));
            return;
        }
        if (j.t === 'l' && typeof j.m === 'string' && Array.isArray(j.n)) {
            const names = j.n.filter((n): n is string => typeof n === 'string').map(userName);
            if (this.isOwn(pw, j.m)) {
                const f = this.ownFile(pw, j.m);
                f.decls = names;
                pw.dirty.add(j.m);
                for (const n of names) {
                    if (!this.ownValid(pw, j.m, n, false)) pw.q.s3.add(n);
                    if (!this.ownValid(pw, j.m, n, true)) pw.q.a3.add(n);
                }
            } else {
                const m = j.m;
                void this.sharedFile(pw, m)?.then((f) => {
                    f.decls = names;
                    this.sharedDirty.add(m + '\u0000' + this.sharedDir(pw, m));
                    for (const n of names) if (!hasStatement(f.records.get(n)) && !pw.asked.has(n)) pw.q.t4.add(n);
                    this.kick();
                });
            }
            return;
        }
        if (j.t === 'x' && typeof j.n === 'string') { pw.asked.add(j.n); this.resolve(pw, j.n); return; }
        const got = lineRecord(j);
        if (!got) return;
        const { name, rec } = got;
        const module = rec.module ?? this.moduleOf(pw, name);
        const own = this.isOwn(pw, module);
        if (own && module) {
            const f = this.ownFile(pw, module);
            const r = mergeRecord(f.records, name, rec);
            if (rec.axioms) f.status = pw.status;
            pw.dirty.add(module);
            putRecord(k, name, rec, true);
            // stage 1 statements: what they use comes next (stage 2)
            if (j.t === 's' && job.stage === 1 && r.type) {
                const u = usesOf(r, (m) => this.isOwn(pw, m), k);
                for (const n of u.own) {
                    const m = this.moduleOf(pw, n);
                    if (m && !this.ownValid(pw, m, n, false) && !pw.asked.has(n)) pw.q.s2.add(n);
                    if (m && !this.ownValid(pw, m, n, true) && !pw.askedA.has(n)) pw.q.a2.add(n);
                }
                for (const n of u.other) if (!k.tex.has(n) && !pw.asked.has(n)) pw.q.t2.add(n);
            }
        } else {
            // another package: kind, flags, axioms in the package's external file, the statement in the shared store;
            // stage 4 (every declaration of the other packages): the shared store only
            const { tex, en, named, doc, type: _t, value: _v, ...info } = rec;
            if (job.stage < 4) {
                if (Object.keys(info).length) { mergeRecord(pw.ext.records, name, info); pw.dirty.add(''); }
                putRecord(k, name, rec, false);
            }
            if (j.t === 's' && module) {
                void this.sharedFile(pw, module)?.then((f) => {
                    mergeRecord(f.records, name, { kind: rec.kind, module, flags: rec.flags, line: rec.line, tex, en, named, doc });
                    this.sharedDirty.add(module + '\u0000' + this.sharedDir(pw, module));
                });
            }
        }
        if (j.t === 's') this.resolve(pw, name);
    }

    private ownFile(pw: Pw, module: string): ModuleFile {
        let f = pw.files.get(module);
        if (!f || f.fp !== pw.fps.get(module)) {
            f = { module, fp: pw.fps.get(module) ?? '-', script: this.scriptHash.get(pw.pkg.toolchain) ?? '', status: pw.status, records: new Map() };
            pw.files.set(module, f);
        }
        return f;
    }

    // ---- notification and files --------------------------------------------------------------------------------

    /** Graph records (stages 1, 2) or callers complete (`now`): views of the package ask again; batched over 1.5 s. */
    private notify(root: string, now: boolean): void {
        this.notifyRoots.add(root);
        clearTimeout(this.notifyTimer);
        this.notifyTimer = setTimeout(() => {
            const roots = [...this.notifyRoots];
            this.notifyRoots.clear();
            for (const r of roots) this.changed.fire(r);
        }, now ? 0 : 1500);
    }

    private flushSoon(): void {
        if (this.flushTimer) return;
        this.flushTimer = setTimeout(() => { this.flushTimer = undefined; void this.flush(); }, 3000);
    }

    private async write(base: vscode.Uri | undefined, file: string, text: string): Promise<void> {
        if (base) await noLinks(base, vscode.Uri.file(file));
        await fs.mkdir(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(tmp, text);
        await fs.rename(tmp, file);
    }

    /** Writes changed record files: own modules, external constants, shared statements. */
    async flush(): Promise<void> {
        for (const p of this.work.values()) {
            const pw = await p;
            const dirty = [...pw.dirty];
            pw.dirty.clear();
            for (const m of dirty) {
                try {
                    if (m === '') await this.write(pw.pkg.folder.uri, path.join(pw.dir, 'external.json'), externalFileText(pw.ext));
                    else if (validModule(m)) await this.write(pw.pkg.folder.uri, path.join(pw.dir, `${m}.json`), moduleFileText(pw.files.get(m)!));
                } catch (e) { this.host.warn(`write:${pw.dir}`, `gaffy: Lean records: ${(e as Error).message}`); }
            }
        }
        const shared = [...this.sharedDirty];
        this.sharedDirty.clear();
        for (const key of shared) {
            const [module, dir] = key.split('\u0000');
            const f = await this.shared.get(path.join(dir, `${module}.json`));
            if (!f) continue;
            try { await this.write(undefined, path.join(dir, `${module}.json`), sharedFileText(f)); } catch (e) {
                this.host.warn(`write:${dir}`, `gaffy: Lean shared records: ${(e as Error).message}`);
            }
        }
    }
}
