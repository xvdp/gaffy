/** @xvdp
 * Lean 4 graphs from a Lake package's build output: seeds, uses and users of declarations in `.lean` files, with no
 * language server. Written uses from `.ilean` files; checked uses, proof status, kinds and docstrings from gaffy's
 * kernel export (lean/v<major.minor>/GaffyDeps.lean, core/lean.ts), run as `lake env lean --run` in trusted
 * workspaces (setting gaffy.leanKernel), cached in `.baggy/gaffy/cache/lean/` until the package's `.olean` files or
 * the script change. Without the export (running, untrusted, off): written uses, no status.
 *
 * Package: nearest folder above a file holding `lean-toolchain` and `lakefile.toml` or `lakefile.lean`, inside a
 * workspace folder. Own modules: `.lake/build/lib/lean/**.ilean` of the package. Module sources: the owning package's
 * source folders (`.`, `src`, lakefile `srcDir` values) for `.lake/packages/*`, Lean core under the elan toolchain.
 * Keys: `lean:<workspace-relative source path>#<declaration name>`; namespaces of the name become containers.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
    checkedUses, declAt, FLAG, HIDDEN, isDataField, spanAt, spansOf, IleanDecl, IleanModule, kindLabel, KernelData, moduleOfPath, parseIlean, parseKernel,
    Part, partAt, scriptFor, statusOf, axiomNames, toolchainDir, userName, validModule, valueStart,
} from '../core/lean';
import { externalPath } from '../core/langs';
import { parseSteps, StepsData } from '../core/leansteps';
import { docCitations, KnownRow, referencesByModule, Search } from '../core/leanknown';
import { bodyHash, GEdge, GNode, NodeKey, plain } from '../core/model';
import { viewScope } from './context';
import { noLinks } from './safefs';
import { SeedSpec } from './seedspec';
import { gaffyDir } from './style';

/** Users kept per answer, as language-server answers (lsp.ts MAX_CALLS). */
const MAX_USERS = 5000;
const CORE_ROOTS = ['Init', 'Std', 'Lean', 'Lake'];

interface Pkg {
    root: string;
    folder: vscode.WorkspaceFolder;
    toolchain: string;
    build: string;
    own: Set<string>;
    /** Module root component => package folder (own package first). */
    roots: Map<string, string>;
    ilean: Map<string, Promise<IleanModule | undefined>>;
    users?: Promise<Map<string, { from: string; module: string; line: number; col: number }[]>>;
    kernel?: KernelData;
    kernelUsers?: Map<string, { from: string; part: Part }[]>;
    kernelRun?: Promise<void>;
    /** Cache checked against the build output since the last change (`invalidate`). */
    kernelCheck?: Promise<void>;
    /** Export run started since the last change: a failed run waits for the next build. */
    kernelTried?: boolean;
    /**
     * Statements computed on demand (GaffyTexNames.lean) for constants the export leaves out (used only in proofs):
     * name => LaTeX, English, docstring; kept in `<cache>.tex.json` while toolchain, lake-manifest.json and script match.
     */
    texExtra?: Promise<Map<string, TexEntry>>;
    /** Names waiting for the next on-demand run (name => module, run end), names asked since load. */
    texWaiting?: Map<string, { module: string; done: Promise<void>; resolve: () => void }>;
    texAsked?: Set<string>;
    texTimer?: ReturnType<typeof setTimeout>;
    texRunning?: Promise<void>;
}

interface TexEntry { tex: string; en: string; doc: string; named: string[] }

interface Located { pkg: Pkg; module: string; name: string }

/** Constants a declaration uses, one group: own package, a Lake dependency (module root), or Lean core. */
export interface LeanDeps { group: string; own: boolean; type: string[]; value: string[]; more: number }
/** Names per part sent to the hover; the card shows fewer. */
const DEPS_MAX = 200;
/** Declaration keyword as written, after attributes and modifiers. */
const DECL_KEYWORD = /^\s*(?:set_option\s+\S+\s+\S+\s+in\s+)*(?:@\[[^\]]*\]\s*)*(?:(?:private|protected|noncomputable|nonrec|partial|unsafe)\s+)*(theorem|lemma|def|abbrev|instance|structure|class|inductive|axiom|opaque|example)\b/;

const exists = (p: string) => fs.stat(p).then(() => true, () => false);

export class LeanProvider {
    private pkgs = new Map<string, Promise<Pkg | undefined>>();
    private items = new WeakMap<vscode.CallHierarchyItem, Located>();
    private located = new Map<NodeKey, Located>();
    private sources = new Map<string, Promise<string | undefined>>();
    private lines = new Map<string, Promise<string[] | undefined>>();
    private srcDirs = new Map<string, Promise<string[]>>();
    private warned = new Set<string>();
    private changed = new vscode.EventEmitter<string>();
    /** Fires with a package folder when its kernel export becomes available. */
    readonly onDidChange = this.changed.event;

    constructor(private extensionPath: string | undefined, private includeExternal: () => boolean) {}

    static isLean(uri: vscode.Uri): boolean { return uri.path.toLowerCase().endsWith('.lean'); }
    static isKey(key: NodeKey): boolean { return key.startsWith('lean:'); }

    // ---- packages and modules ----------------------------------------------------------------------------------

    /** Package of a file, its build output listed; undefined outside a Lake package in a workspace folder. */
    pkgOf(uri: vscode.Uri): Promise<Pkg | undefined> {
        const folder = vscode.workspace.getWorkspaceFolder(uri);
        if (!folder || uri.scheme !== 'file') return Promise.resolve(undefined);
        return (async () => {
            let dir = path.dirname(uri.fsPath);
            const top = folder.uri.fsPath;
            for (;;) {
                if ((await exists(path.join(dir, 'lean-toolchain'))) && ((await exists(path.join(dir, 'lakefile.toml'))) || (await exists(path.join(dir, 'lakefile.lean'))))) {
                    let p = this.pkgs.get(dir);
                    if (!p) { p = this.load(dir, folder); this.pkgs.set(dir, p); }
                    return p;
                }
                const up = path.dirname(dir);
                if (dir === top || up === dir || !up.startsWith(top)) return undefined;
                dir = up;
            }
        })();
    }

    private async load(root: string, folder: vscode.WorkspaceFolder): Promise<Pkg | undefined> {
        const toolchain = (await fs.readFile(path.join(root, 'lean-toolchain'), 'utf8').catch(() => '')).trim();
        const build = path.join(root, '.lake', 'build', 'lib', 'lean');
        const own = new Set<string>();
        const walk = async (dir: string, rel: string) => {
            for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
                if (e.isDirectory()) await walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name);
                else if (e.name.endsWith('.ilean')) own.add(moduleOfPath(rel ? `${rel}/${e.name}` : e.name));
            }
        };
        await walk(build, '');
        const roots = new Map<string, string>();
        const addRoots = async (pkgDir: string) => {
            for (const e of await fs.readdir(path.join(pkgDir, '.lake', 'build', 'lib', 'lean')).catch(() => [] as string[])) {
                const r = e.replace(/\.(ilean|olean|trace|hash|ir|c|setup\.json)(\.hash)?$/, '');
                if (r && !r.startsWith('.') && !roots.has(r)) roots.set(r, pkgDir);
            }
        };
        await addRoots(root);
        for (const e of await fs.readdir(path.join(root, '.lake', 'packages')).catch(() => [] as string[])) await addRoots(path.join(root, '.lake', 'packages', e));
        const tc = this.toolchainRoot(toolchain);
        for (const r of CORE_ROOTS) if (!roots.has(r)) roots.set(r, tc);
        return { root, folder, toolchain, build, own, roots, ilean: new Map() };
    }

    private toolchainRoot(toolchain: string): string {
        const elan = process.env.ELAN_HOME || path.join(os.homedir(), '.elan');
        return path.join(elan, 'toolchains', toolchainDir(toolchain));
    }

    /** Folder of the package owning a module: the module's root component. */
    private ownerOf(pkg: Pkg, module: string): string | undefined {
        return pkg.roots.get(module.split('.')[0]);
    }

    private ileanPath(pkg: Pkg, module: string): string | undefined {
        const owner = this.ownerOf(pkg, module);
        if (!owner) return undefined;
        const rel = module.split('.').join(path.sep) + '.ilean';
        return CORE_ROOTS.includes(module.split('.')[0]) && owner === this.toolchainRoot(pkg.toolchain)
            ? path.join(owner, 'lib', 'lean', rel) : path.join(owner, '.lake', 'build', 'lib', 'lean', rel);
    }

    /** Parsed `.ilean` of a module; undefined without one (not built, unknown package). */
    ilean(pkg: Pkg, module: string): Promise<IleanModule | undefined> {
        let p = pkg.ilean.get(module);
        if (!p) {
            const f = this.ileanPath(pkg, module);
            p = f ? fs.readFile(f, 'utf8').then(parseIlean, (e: NodeJS.ErrnoException) => {
                if (e.code !== 'ENOENT') void this.warnOnce(`ilean:${f}`, `gaffy: ${path.basename(f)}: ${e.message}`);
                return undefined;
            }) : Promise.resolve(undefined);
            pkg.ilean.set(module, p);
        }
        return p;
    }

    private dirsOf(pkgDir: string, isCore: boolean): Promise<string[]> {
        let p = this.srcDirs.get(pkgDir);
        if (!p) {
            p = (async () => {
                if (isCore) return [path.join(pkgDir, 'src', 'lean')];
                const text = (await fs.readFile(path.join(pkgDir, 'lakefile.toml'), 'utf8').catch(() => ''))
                    + (await fs.readFile(path.join(pkgDir, 'lakefile.lean'), 'utf8').catch(() => ''));
                const vals = [...text.matchAll(/srcDir\s*(?:=|:=)\s*"([^"\\]*)"/g)].map((m) => m[1]);
                const top = /^\s*srcDir\s*=\s*"([^"\\]*)"/m.exec(text.split(/^\s*\[\[/m)[0])?.[1];
                const out = ['.', 'src', ...(top ? [top] : []), ...vals, ...vals.map((v) => path.join(top ?? '.', v))];
                return [...new Set(out.map((d) => path.resolve(pkgDir, d)))].filter((d) => d === pkgDir || d.startsWith(pkgDir + path.sep));
            })();
            this.srcDirs.set(pkgDir, p);
        }
        return p;
    }

    /** Source file of a module; undefined when none is found. */
    private sourceOf(pkg: Pkg, module: string): Promise<string | undefined> {
        const id = `${pkg.root}\u0000${module}`;
        let p = this.sources.get(id);
        if (!p) {
            p = (async () => {
                const owner = this.ownerOf(pkg, module);
                if (!owner) return undefined;
                const rel = module.split('.').join(path.sep) + '.lean';
                const core = owner === this.toolchainRoot(pkg.toolchain);
                for (const d of await this.dirsOf(owner, core)) {
                    const f = path.join(d, rel);
                    if (await exists(f)) return f;
                }
                return undefined;
            })();
            this.sources.set(id, p);
        }
        return p;
    }

    /**
     * Module of a source file of the package (own or dependency): the source folder giving a built module, else the
     * innermost source folder holding the file (a file not built yet). Undefined outside every source folder.
     */
    private async moduleOf(pkg: Pkg, file: string): Promise<string | undefined> {
        const owners = [pkg.root, ...[...new Set(pkg.roots.values())].filter((d) => d !== pkg.root)];
        let fallback: { len: number; m: string } | undefined;
        for (const owner of owners) {
            if (!file.startsWith(owner + path.sep)) continue;
            for (const d of await this.dirsOf(owner, owner === this.toolchainRoot(pkg.toolchain))) {
                if (!file.startsWith(d + path.sep)) continue;
                const m = path.relative(d, file).replace(/\.lean$/, '').split(path.sep).join('.');
                if (owner === pkg.root ? pkg.own.has(m) : this.ownerOf(pkg, m) === owner) return m;
                if (!fallback || d.length > fallback.len) fallback = { len: d.length, m };
            }
            if (fallback) return fallback.m;
        }
        return fallback?.m;
    }

    private fileLines(file: string): Promise<string[] | undefined> {
        let p = this.lines.get(file);
        if (!p) {
            p = fs.readFile(file, 'utf8').then((t) => t.split(/\r?\n/), () => undefined);
            this.lines.set(file, p);
        }
        return p;
    }

    private warnOnce(id: string, text: string): void {
        if (this.warned.has(id)) return;
        this.warned.add(id);
        void vscode.window.showWarningMessage(plain(text));
    }

    /** Warns once per file built before its last edit. */
    private async stale(pkg: Pkg, module: string, file: string): Promise<void> {
        const f = this.ileanPath(pkg, module);
        if (!f || this.warned.has(`stale:${file}`)) return;
        const [s, b] = await Promise.all([fs.stat(file).catch(() => undefined), fs.stat(f).catch(() => undefined)]);
        if (s && b && s.mtimeMs > b.mtimeMs + 1000) {
            this.warnOnce(`stale:${file}`, `gaffy: ${path.basename(file)} changed after its last build; the graph shows that build (lake build updates it)`);
        }
    }

    // ---- nodes ---------------------------------------------------------------------------------------------------

    private rel(pkg: Pkg, file: string): { rel: string; root: vscode.Uri } {
        const top = pkg.folder.uri.fsPath;
        if (file.startsWith(top + path.sep)) return { rel: path.relative(top, file).split(path.sep).join('/'), root: pkg.folder.uri };
        const lib = externalPath(vscode.Uri.file(file).path);
        return { rel: lib.rel, root: vscode.Uri.file(lib.root) };
    }

    /**
     * Adds a declaration and its containers (folders, file, namespaces) to `acc`; returns its key. Undefined: no
     * source found, or external code the view leaves out.
     */
    async node(pkg: Pkg, module: string, name: string, acc: Record<NodeKey, GNode>, seed = false): Promise<NodeKey | undefined> {
        const external = !pkg.own.has(module);
        const kc = pkg.kernel?.consts.get(pkg.kernel.byName.get(name) ?? -1);
        const isType = kc ? !!(kc.flags & FLAG.type) : undefined;
        const isField = kc ? isDataField(kc) : undefined;
        // a seed from external code (a Mathlib constant): kept, its users in the package are the question; a type or
        // data field: kept for the symbols after its users' names (scene typeSymbols), drawn only while external code shows
        if (external && !seed && !isType && !isField && !(viewScope.getStore()?.external ?? this.includeExternal())) return undefined;
        const file = await this.sourceOf(pkg, module);
        if (!file) return undefined;
        const { rel, root } = this.rel(pkg, file);
        const fileKey = `lean:${rel}`;
        const key = `${fileKey}#${name}`;
        this.located.set(key, { pkg, module, name });
        // recorded: kept, unless the kernel export arrived after the record was made (status, kind, type flag)
        if (acc[key] && acc[key].kind !== 'class' && (acc[key].decl !== undefined || !pkg.kernel)
            && (isType === undefined || (!!acc[key].leanType === isType && !!acc[key].leanField === isField))) return key;
        // folders
        let parent: NodeKey | null = null;
        const dirs = path.posix.dirname(rel);
        if (dirs && dirs !== '.') {
            const parts = dirs.split('/');
            for (let i = 0; i < parts.length; i++) {
                const d = parts.slice(0, i + 1).join('/');
                const k = `dir:${d}`;
                if (!acc[k]) acc[k] = { key: k, kind: 'folder', name: parts[i], qual: '', module: d, parent, uri: vscode.Uri.joinPath(root, d).toString(), path: d, external };
                parent = k;
            }
        }
        const uri = vscode.Uri.file(file).toString();
        if (!acc[fileKey]) acc[fileKey] = { key: fileKey, kind: 'module', name: module.split('.').pop() ?? module, qual: '', module, parent, uri, path: rel, line: 0, external };
        parent = fileKey;
        // namespaces
        const segs = name.split('.');
        for (let i = 0; i < segs.length - 1; i++) {
            const q = segs.slice(0, i + 1).join('.');
            const k = `${fileKey}#${q}`;
            // a declaration that is also a namespace (structure `Foo`, lemmas `Foo.bar`): one class vertex
            if (!acc[k]) acc[k] = { key: k, kind: 'class', name: segs[i], qual: q, module, parent, uri, path: rel, external };
            else if (acc[k].kind === 'function') acc[k] = { ...acc[k], kind: 'class' };
            parent = k;
        }
        const m = await this.ilean(pkg, module);
        const d = m?.decls.find((x) => x.name === name);
        let hash: string | undefined;
        if (d) {
            const ls = await this.fileLines(file);
            if (ls) hash = bodyHash(ls.slice(d.range[0], d.range[2] + 1).join('\n'));
        }
        const k = pkg.kernel;
        const ci = k ? k.consts.get(k.byName.get(name) ?? -1) : undefined;
        const kd = k?.decls.get(name);
        const proof = k && ci ? statusOf(k, ci.kind, kd ? kd.axioms : ci.axioms, kd?.ownSorry ?? false) : undefined;
        const all = k && ci ? axiomNames(k, kd ? kd.axioms : ci.axioms) : [];
        const doc = k?.docs.get(name);
        acc[key] = {
            key, kind: acc[key]?.kind === 'class' ? 'class' : 'function', name: segs[segs.length - 1], qual: name, module, parent, uri, path: rel,
            line: d ? d.sel[0] : ci?.line ? ci.line - 1 : undefined, character: d ? d.sel[1] : undefined,
            hash, detail: doc ? doc.split('\n').find((l) => l.trim())?.trim().slice(0, 200) : undefined, external,
            decl: kindLabel(ci), proof, axioms: all.length ? all : undefined, leanType: ci && ci.flags & FLAG.type ? true : undefined,
            leanField: ci && isDataField(ci) ? true : undefined,
        };
        return key;
    }

    /** Package, module and name of a key: recorded, else from its path and qualified name. */
    private async locate(key: NodeKey, n: GNode | undefined): Promise<Located | undefined> {
        const hit = this.located.get(key);
        if (hit) return hit;
        if (!n?.uri || !n.qual) return undefined;
        const uri = vscode.Uri.parse(n.uri);
        const pkg = await this.projectOf(uri);
        const module = pkg && (n.module || (await this.moduleOf(pkg, uri.fsPath)));
        if (!pkg || !module) return undefined;
        const at = { pkg, module, name: n.qual };
        this.located.set(key, at);
        return at;
    }

    // ---- provider interface (lsp.ts delegates `.lean` files and `lean:` keys) --------------------------------------

    private async at(uri: vscode.Uri): Promise<{ pkg: Pkg; module: string; m: IleanModule }> {
        const pkg = await this.projectOf(uri);
        if (!pkg) throw new Error(`${path.basename(uri.fsPath)} is not inside a Lake package (lean-toolchain and lakefile) of a workspace folder`);
        const module = await this.moduleOf(pkg, uri.fsPath);
        const m = module ? await this.ilean(pkg, module) : undefined;
        if (!module || !m) throw new Error(`${path.basename(uri.fsPath)} has no build output (.ilean); lake build in ${path.basename(pkg.root)} writes it`);
        void this.stale(pkg, module, uri.fsPath);
        void this.kernelFor(pkg, true);
        return { pkg, module, m };
    }

    private item(pkg: Pkg, module: string, d: IleanDecl, uri: vscode.Uri): vscode.CallHierarchyItem {
        const r = (x: number[]) => new vscode.Range(x[0], x[1], x[2], x[3]);
        const it = new vscode.CallHierarchyItem(vscode.SymbolKind.Function, d.name, module, uri, r(d.range), r(d.sel));
        this.items.set(it, { pkg, module, name: d.name });
        return it;
    }

    owns(it: vscode.CallHierarchyItem): boolean { return this.items.has(it); }

    /**
     * Constant named at the cursor (a use, or a declaration's own name), as VS Code's call hierarchy; else the
     * declaration holding the cursor.
     */
    async prepare(uri: vscode.Uri, pos: vscode.Position): Promise<vscode.CallHierarchyItem[]> {
        const { pkg, module, m } = await this.at(uri);
        const f = this.ileanPath(pkg, module);
        const spans = f ? await fs.readFile(f, 'utf8').then(spansOf, () => []) : [];
        const s = spanAt(spans, pos.line, pos.character);
        if (s) {
            const tm = s.module === module ? m : await this.ilean(pkg, s.module);
            const file = await this.sourceOf(pkg, s.module);
            const d = tm?.decls.find((x) => x.name === s.target)
                ?? { name: s.target, range: [s.line, s.col, s.endLine, s.endCol] as [number, number, number, number], sel: [s.line, s.col, s.endLine, s.endCol] as [number, number, number, number] };
            if (file) return [this.item(pkg, s.module, d, vscode.Uri.file(file))];
        }
        const d = declAt(m, pos.line, pos.character);
        if (!d) throw new Error('no Lean declaration at the cursor');
        return [this.item(pkg, module, d, uri)];
    }

    async describe(it: vscode.CallHierarchyItem, acc: Record<NodeKey, GNode>): Promise<NodeKey | undefined> {
        const at = this.items.get(it);
        if (!at) return undefined;
        await this.kernelFor(at.pkg, false);
        return this.node(at.pkg, at.module, at.name, acc, true);
    }

    /** Declarations of a file as document symbols (explorer: callers of every declaration). */
    async symbols(uri: vscode.Uri): Promise<vscode.DocumentSymbol[]> {
        const { m } = await this.at(uri);
        const r = (x: number[]) => new vscode.Range(x[0], x[1], x[2], x[3]);
        return m.decls.map((d) => new vscode.DocumentSymbol(d.name, '', vscode.SymbolKind.Function, r(d.range), r(d.sel)));
    }

    async seedAt(uri: vscode.Uri, spec: SeedSpec, acc: Record<NodeKey, GNode>): Promise<NodeKey | undefined> {
        const { pkg, module, m } = await this.at(uri);
        let d: IleanDecl | undefined;
        if (spec.qual) d = m.decls.find((x) => x.name === spec.qual) ?? m.decls.find((x) => x.name.endsWith(`.${spec.qual}`));
        else if (spec.line) d = declAt(m, spec.line - 1, 0) ?? m.decls.find((x) => x.range[0] <= spec.line! - 1 && spec.line! - 1 <= x.range[2]);
        if (!d) return undefined;
        await this.kernelFor(pkg, false);
        return this.node(pkg, module, d.name, acc, true);
    }

    /**
     * Hover text of a declaration as written: a theorem's statement (start to its value, `:=`), any other
     * declaration whole (a `def P : Prop := ...` holds its proposition in the value); docstring left out; at most 40
     * lines. `keyword`: declaration keyword as written (`lemma` expands to `theorem`). `deps`: constants it uses by
     * part (`mode`: as the view's uses), grouped: own package, each Lake dependency by module root, Lean core.
     */
    async hover(key: NodeKey, n: GNode | undefined, mode: 'checked' | 'written'):
        Promise<{ code?: string; keyword?: string; tex?: string; en?: string; doc?: string; named?: string[]; deps?: LeanDeps[]; pending?: Promise<void> }> {
        const at = await this.locate(key, n);
        if (!at) return {};
        const m = await this.ilean(at.pkg, at.module);
        const d = m?.decls.find((x) => x.name === at.name);
        const file = await this.sourceOf(at.pkg, at.module);
        const ls = file ? await this.fileLines(file) : undefined;
        let code: string | undefined;
        let keyword: string | undefined;
        if (d && ls) {
            // first line after the docstring
            let first = d.range[0];
            if (ls[first]?.trimStart().startsWith('/--')) { while (first < d.range[2] && !ls[first].includes('-/')) first++; first++; }
            const head = ls.slice(first, Math.min(d.range[2], first + 39) + 1);
            keyword = DECL_KEYWORD.exec(head.join('\n'))?.[1];
            const theorem = n?.decl ? n.decl === 'theorem' : keyword === 'theorem' || keyword === 'lemma';
            const end = theorem ? valueStart(ls, d) : undefined;
            const text = end && end.line >= first && end.line < first + 40 ? ls.slice(first, end.line + 1) : head;
            if (end && text !== head) text[text.length - 1] = text[text.length - 1].slice(0, end.col);
            code = text.join('\n').trimEnd().slice(0, 3000) || undefined;
        }
        const { tex, en, doc, named, pending } = await this.texOf(at);
        const groups = new Map<string, { type: Set<string>; value: Set<string> }>();
        const k = at.pkg.kernel;
        const kd = k?.decls.get(at.name);
        const project = path.basename(at.pkg.root);
        const groupOf = (module: string) => (at.pkg.own.has(module) ? project : /^(Init|Std|Lean|Lake)(\.|$)/.test(module) ? 'Core' : module.split('.')[0]);
        const add = (name: string, module: string | undefined, part: Part) => {
            if (!module || name === at.name) return;
            const g = groupOf(module);
            if (!groups.has(g)) groups.set(g, { type: new Set(), value: new Set() });
            groups.get(g)![part].add(name);
        };
        if (mode === 'checked' && k && kd) {
            for (const u of checkedUses(k, kd, FLAG.instance | FLAG.classProjection | FLAG.generated)) add(u.name, k.consts.get(k.byName.get(u.name) ?? -1)?.module, u.part);
        } else if (m && d && ls) {
            const start = valueStart(ls, d);
            for (const u of m.uses.get(at.name) ?? []) {
                const c = k ? k.consts.get(k.byName.get(u.target) ?? -1) : undefined;
                if (c && c.flags & (FLAG.generated | FLAG.instance)) continue;
                add(u.target, u.module, partAt(start, u.line, u.col));
            }
        }
        // own package first, Lean core last, Lake dependencies between (Mathlib first)
        const rank = (g: string) => (g === project ? 0 : g === 'Core' ? 3 : g === 'Mathlib' ? 1 : 2);
        const deps = [...groups].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)).map(([group, u]) => ({
            group, own: group === project, type: [...u.type].slice(0, DEPS_MAX), value: [...u.value].slice(0, DEPS_MAX),
            more: Math.max(0, u.type.size - DEPS_MAX) + Math.max(0, u.value.size - DEPS_MAX),
        }));
        return { code, keyword, tex, en, doc, named, deps: deps.length ? deps : undefined, pending };
    }

    // ---- statements of constants outside the package export ------------------------------------------------------

    /**
     * Package of a file as the workspace project sees it: a dependency's file (`.lake/packages/<name>/...`) through
     * the project holding it (its export: status, statements; dependencies get no export of their own).
     */
    private async projectOf(uri: vscode.Uri): Promise<Pkg | undefined> {
        const pkg = await this.pkgOf(uri);
        return pkg && this.hostOf(pkg);
    }

    /** Package whose `.lake/packages` holds `pkg` (the workspace project of a dependency), else `pkg`. */
    private async hostOf(pkg: Pkg): Promise<Pkg> {
        const i = pkg.root.lastIndexOf(`${path.sep}.lake${path.sep}packages${path.sep}`);
        if (i < 0) return pkg;
        const root = pkg.root.slice(0, i);
        let p = this.pkgs.get(root);
        if (!p) { p = this.load(root, pkg.folder); this.pkgs.set(root, p); }
        return (await p) ?? pkg;
    }

    /**
     * Statement of a constant: the export of its package, else of the workspace project holding it (external
     * constants its statements use), else computed on demand: `pending` ends when that run does (theorems,
     * definitions, structures; not instances, projections or generated constants; once per name).
     */
    private async texOf(at: Located): Promise<{ tex?: string; en?: string; doc?: string; named?: string[]; pending?: Promise<void> }> {
        const of = (k: KernelData) => ({ tex: k.tex.get(at.name), en: k.en.get(at.name), doc: k.docs.get(at.name), named: k.named.get(at.name) });
        const own = at.pkg.kernel;
        if (own?.tex.has(at.name)) return of(own);
        const host = await this.hostOf(at.pkg);
        const k = host === at.pkg ? own : await this.kernelFor(host, false);
        if (k?.tex.has(at.name)) return of(k);
        const extra = (await this.texExtra(host)).get(at.name);
        const doc = k?.docs.get(at.name) ?? own?.docs.get(at.name);
        if (extra) return { tex: extra.tex || undefined, en: extra.en || undefined, doc: extra.doc || doc, named: extra.named.length ? extra.named : undefined };
        // on demand: a constant of the export's table, with a statement of its own
        const ci = k?.consts.get(k.byName.get(at.name) ?? -1);
        const skip = FLAG.instance | FLAG.generated | FLAG.classProjection | FLAG.projection;
        if (!ci || ci.kind > 4 || ci.flags & skip || host.texAsked?.has(at.name)) return { doc };
        const module = ci.module ?? at.module;
        return { doc, pending: this.texRequest(host, at.name, module) };
    }

    private texUri(host: Pkg): vscode.Uri {
        const c = this.cacheUri(host);
        return vscode.Uri.joinPath(c, '..', path.basename(c.fsPath).replace(/\.json$/, '.tex.json'));
    }

    private async texScript(host: Pkg): Promise<string | undefined> {
        const dir = this.scriptsDir();
        const pick = dir ? scriptFor(host.toolchain, await fs.readdir(dir).catch(() => [] as string[])) : undefined;
        const script = dir && pick ? path.join(dir, pick.dir, 'GaffyTexNames.lean') : undefined;
        return script && (await exists(script)) ? this.assemble(script) : undefined;
    }

    /** Statements on demand stay valid while toolchain, dependency versions (lake-manifest.json) and script match. */
    private async texFingerprint(host: Pkg, runnable: string): Promise<string> {
        const h = createHash('sha256').update(host.toolchain).update('\u0000');
        h.update(await fs.readFile(path.join(host.root, 'lake-manifest.json')).catch(() => Buffer.alloc(0))).update('\u0000');
        h.update(await fs.readFile(runnable).catch(() => Buffer.alloc(0)));
        return h.digest('hex');
    }

    private texExtra(host: Pkg): Promise<Map<string, TexEntry>> {
        host.texExtra ??= (async () => {
            const out = new Map<string, TexEntry>();
            const runnable = await this.texScript(host);
            if (!runnable) return out;
            const j = await fs.readFile(this.texUri(host).fsPath, 'utf8').then((t) => JSON.parse(t) as Record<string, unknown>, () => undefined);
            if (!j || j.gaffy !== 'lean-tex' || j.fingerprint !== (await this.texFingerprint(host, runnable)) || typeof j.tex !== 'object' || !j.tex) return out;
            for (const [name, v] of Object.entries(j.tex as Record<string, unknown>)) {
                if (!Array.isArray(v) || !v.slice(0, 3).every((x) => typeof x === 'string')) continue;
                const named = Array.isArray(v[3]) ? v[3].filter((x: unknown): x is string => typeof x === 'string').slice(0, 20) : [];
                out.set(name, { tex: v[0].slice(0, 20000), en: (v[1] ?? '').slice(0, 20000), doc: (v[2] ?? '').slice(0, 4000), named });
            }
            return out;
        })();
        return host.texExtra;
    }

    /** Queues a name for the next on-demand run of `host` (batched over 300 ms); resolves when that run ends. */
    private texRequest(host: Pkg, name: string, module: string): Promise<void> {
        host.texAsked ??= new Set();
        host.texWaiting ??= new Map();
        const w = host.texWaiting.get(name);
        if (w) return w.done;
        if (!vscode.workspace.isTrusted || vscode.workspace.getConfiguration('gaffy').get<boolean>('leanKernel') === false
            || name.includes(':') || !validModule(module)) return Promise.resolve();
        let resolve = () => {};
        const done = new Promise<void>((r) => { resolve = r; });
        host.texWaiting.set(name, { module, done, resolve });
        clearTimeout(host.texTimer);
        host.texTimer = setTimeout(() => { host.texRunning = (host.texRunning ?? Promise.resolve()).then(() => this.texRun(host)); }, 300);
        return done;
    }

    /** One on-demand run: the waiting names, their modules imported; results kept in memory and in `<cache>.tex.json`. */
    private async texRun(host: Pkg): Promise<void> {
        const batch = [...(host.texWaiting ?? new Map())];
        host.texWaiting?.clear();
        if (!batch.length) return;
        for (const [name] of batch) host.texAsked?.add(name);
        const finish = () => { for (const [, w] of batch) w.resolve(); };
        const lake = await this.lake();
        const runnable = await this.texScript(host);
        if (!lake || !runnable) { finish(); return; }
        const tmp = path.join(os.tmpdir(), `gaffy-tex-${process.pid}-${Date.now()}.json`);
        const mods = [...new Set(batch.map(([, w]) => w.module))];
        const args = ['env', 'lean', '--run', runnable, tmp, ...mods.map((m) => `M:${m}`), ...batch.map(([n]) => `N:${n}`)];
        const run = new Promise<void>((resolve) => {
            const child = spawn(lake, args, { cwd: host.root, stdio: ['ignore', 'ignore', 'pipe'] });
            let err = '';
            child.stderr.on('data', (b: Buffer) => { err = (err + b.toString()).slice(-2000); });
            child.on('error', (e) => { this.warnOnce(`tex:${e.message}`, `gaffy: lake: ${e.message}`); resolve(); });
            child.on('close', (code) => void (async () => {
                try {
                    if (code !== 0) { this.warnOnce(`tex:${code}`, `gaffy: Lean statements on demand failed (exit ${code}): ${err.trim().split('\n').slice(-2).join(' | ').slice(0, 300)}`); return; }
                    const j = JSON.parse(await fs.readFile(tmp, 'utf8')) as { gaffy?: string; tex?: unknown };
                    if (j.gaffy !== 'lean-tex' || !Array.isArray(j.tex)) return;
                    const extra = await this.texExtra(host);
                    for (const r of j.tex) {
                        if (!Array.isArray(r) || !r.slice(0, 4).every((x) => typeof x === 'string')) continue;
                        const named = Array.isArray(r[4]) ? r[4].filter((x: unknown): x is string => typeof x === 'string').slice(0, 20).map(userName) : [];
                        extra.set(userName(r[0]), { tex: r[1].slice(0, 20000), en: r[2].slice(0, 20000), doc: r[3].slice(0, 4000), named });
                    }
                    const out = this.texUri(host);
                    await noLinks(host.folder.uri, out);
                    await fs.mkdir(path.dirname(out.fsPath), { recursive: true });
                    await fs.writeFile(out.fsPath, JSON.stringify({ gaffy: 'lean-tex', format: 1, fingerprint: await this.texFingerprint(host, runnable),
                        tex: Object.fromEntries([...extra].map(([n, e]) => [n, [e.tex, e.en, e.doc, e.named]])) }) + '\n');
                } catch (e) {
                    this.warnOnce(`tex:${(e as Error).message}`, `gaffy: Lean statements on demand: ${(e as Error).message}`);
                } finally {
                    await fs.rm(tmp, { force: true }).catch(() => undefined);
                    resolve();
                }
            })());
        });
        vscode.window.setStatusBarMessage(`gaffy: LaTeX of ${batch.length} Lean statement${batch.length > 1 ? 's' : ''} (Lean, about 10 s)`, run);
        await run;
        finish();
    }

    /** Uses of a declaration: checked (kernel export) when the view asks and the export is ready, else written. */
    async outgoing(key: NodeKey, acc: Record<NodeKey, GNode>): Promise<GEdge[] | undefined> {
        const at = await this.locate(key, acc[key]);
        if (!at) return undefined;
        const { pkg, module, name } = at;
        const k = await this.kernelFor(pkg, true);
        await this.node(pkg, module, name, acc, true);
        const m = await this.ilean(pkg, module);
        const written = m?.uses.get(name) ?? [];
        const firstLine = new Map(written.map((u) => [u.target, u.line]));
        const out: GEdge[] = [];
        const seen = new Set<NodeKey>();
        const push = async (target: string, tmod: string | undefined, part: Part, line: number | undefined) => {
            if (!tmod) return;
            const to = await this.node(pkg, tmod, target, acc);
            if (!to || to === key || seen.has(to)) return;
            seen.add(to);
            out.push({ from: key, to, line, part });
        };
        const kd = k?.decls.get(name);
        if (viewScope.getStore()?.lean === 'checked' && k && kd) {
            // Lean core left out, except its types and data fields (ℕ, ℤ, .fst: symbols after the name)
            for (const u of checkedUses(k, kd, HIDDEN & ~FLAG.core)) {
                const c = k.consts.get(k.byName.get(u.name) ?? -1);
                if (c && c.flags & FLAG.core && !(c.flags & FLAG.type) && !isDataField(c)) continue;
                await push(u.name, c?.module, u.part, firstLine.get(u.name));
            }
            return out;
        }
        if (!m) return undefined;
        const d = m.decls.find((x) => x.name === name);
        const file = await this.sourceOf(pkg, module);
        const ls = file ? await this.fileLines(file) : undefined;
        const start = d && ls ? valueStart(ls, d) : undefined;
        for (const u of written) {
            // checked export at hand: generated, instance and core constants left out as in checked uses
            const c = k ? k.consts.get(k.byName.get(u.target) ?? -1) : undefined;
            if (c && c.flags & (FLAG.generated | FLAG.instance)) continue;
            await push(u.target, u.module, partAt(start, u.line, u.col), u.line);
        }
        return out;
    }

    /** Users of a declaration inside the package's own modules. */
    async incoming(key: NodeKey, acc: Record<NodeKey, GNode>): Promise<GEdge[] | undefined> {
        const at = await this.locate(key, acc[key]);
        if (!at) return undefined;
        const { pkg, module, name } = at;
        const k = await this.kernelFor(pkg, true);
        await this.node(pkg, module, name, acc, true);
        const out: GEdge[] = [];
        const seen = new Set<NodeKey>();
        if (viewScope.getStore()?.lean === 'checked' && k) {
            for (const u of this.kernelUsersOf(pkg, k).get(name) ?? []) {
                if (out.length >= MAX_USERS) break;
                const c = k.consts.get(k.byName.get(u.from) ?? -1);
                if (!c?.module) continue;
                const from = await this.node(pkg, c.module, u.from, acc);
                if (!from || from === key || seen.has(from)) continue;
                seen.add(from);
                out.push({ from, to: key, part: u.part });
            }
            return out;
        }
        for (const u of (await this.writtenUsers(pkg)).get(name) ?? []) {
            if (out.length >= MAX_USERS) break;
            const from = await this.node(pkg, u.module, u.from, acc);
            if (!from || from === key || seen.has(from)) continue;
            seen.add(from);
            const m = await this.ilean(pkg, u.module);
            const d = m?.decls.find((x) => x.name === u.from);
            const file = await this.sourceOf(pkg, u.module);
            const ls = file ? await this.fileLines(file) : undefined;
            out.push({ from, to: key, line: u.line, part: partAt(d && ls ? valueStart(ls, d) : undefined, u.line, u.col) });
        }
        return out;
    }

    private writtenUsers(pkg: Pkg) {
        if (!pkg.users) {
            pkg.users = (async () => {
                const by = new Map<string, { from: string; module: string; line: number; col: number }[]>();
                for (const module of pkg.own) {
                    const m = await this.ilean(pkg, module);
                    if (!m) continue;
                    for (const [from, uses] of m.uses) {
                        for (const u of uses) {
                            let l = by.get(u.target);
                            if (!l) by.set(u.target, l = []);
                            l.push({ from, module, line: u.line, col: u.col });
                        }
                    }
                }
                return by;
            })();
        }
        return pkg.users;
    }

    private kernelUsersOf(pkg: Pkg, k: KernelData): Map<string, { from: string; part: Part }[]> {
        if (!pkg.kernelUsers) {
            const by = new Map<string, { from: string; part: Part }[]>();
            for (const d of k.decls.values()) {
                for (const u of checkedUses(k, d)) {
                    let l = by.get(u.name);
                    if (!l) by.set(u.name, l = []);
                    l.push({ from: d.name, part: u.part });
                }
            }
            pkg.kernelUsers = by;
        }
        return pkg.kernelUsers;
    }

    /** Build output changed (`.ilean`, `.olean` under a package): parsed data dropped, export checked again. */
    invalidate(uri: vscode.Uri): void {
        const f = uri.fsPath;
        if (!/[\\/]\.lake[\\/]build[\\/]lib[\\/]lean[\\/]/.test(f)) return;
        for (const p of this.pkgs.values()) {
            void p.then((pkg) => {
                if (!pkg || !f.startsWith(pkg.root + path.sep)) return;
                const rel = path.relative(pkg.build, f);
                if (!rel.startsWith('..')) {
                    const mod = moduleOfPath(rel.replace(/\.(ilean|olean)(\.hash)?$/, '.ilean'));
                    pkg.ilean.delete(mod);
                    if (f.endsWith('.ilean')) pkg.own.add(mod);
                }
                pkg.users = undefined;
                pkg.kernelCheck = undefined;
                pkg.kernelTried = false;
            });
        }
    }

    // ---- kernel export -------------------------------------------------------------------------------------------

    private scriptsDir(): string | undefined { return this.extensionPath && path.join(this.extensionPath, 'lean'); }

    /**
     * Script ready to run: its line `-- gaffy: GaffyTex.lean` replaced by that file of the same folder (imports
     * dropped), written once per content to the system temporary folder; path of the result.
     */
    private async assemble(script: string): Promise<string> {
        const text = await fs.readFile(script, 'utf8');
        const marker = /^-- gaffy: GaffyTex\.lean[ \t]*$/m;
        if (!marker.test(text)) return script;
        const tex = (await fs.readFile(path.join(path.dirname(script), 'GaffyTex.lean'), 'utf8')).replace(/^import .*$/gm, '');
        const full = text.replace(marker, () => tex);
        const out = path.join(os.tmpdir(), `gaffy-${path.basename(script, '.lean')}-${createHash('sha256').update(full).digest('hex').slice(0, 16)}.lean`);
        if (!(await exists(out))) await fs.writeFile(out, full);
        return out;
    }

    private async fingerprint(pkg: Pkg, script: string): Promise<string> {
        const h = createHash('sha256');
        h.update(pkg.toolchain).update('\u0000').update(await fs.readFile(await this.assemble(script).catch(() => script)).catch(() => Buffer.alloc(0)));
        for (const m of [...pkg.own].sort()) {
            const f = path.join(pkg.build, m.split('.').join(path.sep) + '.olean');
            const s = await fs.stat(f).catch(() => undefined);
            h.update(`\u0000${m}\u0000${s ? `${s.size}:${Math.floor(s.mtimeMs)}` : '-'}`);
        }
        return h.digest('hex');
    }

    private cacheUri(pkg: Pkg): vscode.Uri {
        const slug = (path.relative(pkg.folder.uri.fsPath, pkg.root) || path.basename(pkg.root)).replace(/[^A-Za-z0-9_.-]+/g, '_');
        return vscode.Uri.joinPath(gaffyDir(pkg.folder.uri), 'cache', 'lean', `${slug}.json`);
    }

    /**
     * Kernel export of a package: loaded from the cache when its fingerprint matches the build output (once per
     * change of the build output); `start`: else run in the background (trusted workspace, gaffy.leanKernel),
     * `onDidChange` when done. Undefined until available.
     */
    async kernelFor(pkg: Pkg, start: boolean): Promise<KernelData | undefined> {
        const dir = this.scriptsDir();
        if (!dir) return pkg.kernel;
        const avail = await fs.readdir(dir).catch(() => [] as string[]);
        const pick = scriptFor(pkg.toolchain, avail);
        if (!pick) { this.warnOnce(`script:${pkg.toolchain}`, `gaffy: no Lean export script for ${pkg.toolchain} (scripts: ${avail.join(', ') || 'none'}); written uses only`); return undefined; }
        const script = path.join(dir, pick.dir, 'GaffyDeps.lean');
        const cache = this.cacheUri(pkg);
        const meta = vscode.Uri.joinPath(cache, '..', path.basename(cache.fsPath).replace(/\.json$/, '.meta.json'));
        let fp = '';
        if (!pkg.kernelCheck) {
            pkg.kernelCheck = (async () => {
                fp = await this.fingerprint(pkg, script);
                const old = await fs.readFile(meta.fsPath, 'utf8').then((t) => JSON.parse(t) as { fingerprint?: string }, () => undefined);
                if (old?.fingerprint !== fp) { pkg.kernel = undefined; pkg.kernelUsers = undefined; return; }
                try {
                    pkg.kernel = parseKernel(await fs.readFile(cache.fsPath, 'utf8'));
                    pkg.kernelUsers = undefined;
                } catch (e) {
                    pkg.kernel = undefined;
                    this.warnOnce(`cache:${cache.fsPath}`, `gaffy: Lean export cache unreadable (${(e as Error).message}); it is written again`);
                }
            })();
        }
        await pkg.kernelCheck;
        if (pkg.kernel || !start || pkg.kernelRun || pkg.kernelTried) return pkg.kernel;
        // a dependency (Mathlib under .lake/packages): its constants come with the project's export
        if (pkg.root.includes(`${path.sep}.lake${path.sep}packages${path.sep}`)) return pkg.kernel;
        if (!vscode.workspace.isTrusted) { this.warnOnce(`trust:${pkg.root}`, 'gaffy: Lean kernel dependencies need a trusted workspace (lake runs the package configuration); written uses only'); return pkg.kernel; }
        if (vscode.workspace.getConfiguration('gaffy').get<boolean>('leanKernel') === false) return pkg.kernel;
        pkg.kernelTried = true;
        if (!pick.exact) this.warnOnce(`inexact:${pkg.toolchain}`, `gaffy: Lean ${pkg.toolchain}: export script ${pick.dir} (not tested with this version)`);
        if (!fp) fp = await this.fingerprint(pkg, script);
        pkg.kernelRun = this.run(pkg, script, cache, meta, fp).finally(() => { pkg.kernelRun = undefined; });
        return pkg.kernel;
    }

    /** Package options for checking a file: `leanOptions` of the lakefile, `-D` and `--tstack` of `moreLeanArgs`. */
    private async leanOptions(pkg: Pkg): Promise<{ opts: string[]; args: string[] }> {
        const toml = await fs.readFile(path.join(pkg.root, 'lakefile.toml'), 'utf8').catch(() => '');
        const lean = await fs.readFile(path.join(pkg.root, 'lakefile.lean'), 'utf8').catch(() => '');
        const opts: string[] = [], args: string[] = [];
        const ok = (k: string, v: string) => /^[A-Za-z_][\w.]*$/.test(k) && /^[\w.-]+$/.test(v);
        const sec = /^\s*\[leanOptions\]\s*$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/m.exec(toml)?.[1] ?? '';
        for (const m of sec.matchAll(/^\s*([\w.]+)\s*=\s*"?([^"\n#]*?)"?\s*$/gm)) if (ok(m[1], m[2])) opts.push(`opt:${m[1]}=${m[2]}`);
        for (const m of lean.matchAll(/⟨`([\w.]+),\s*([\w.-]+)⟩/g)) if (ok(m[1], m[2])) opts.push(`opt:${m[1]}=${m[2]}`);
        const more = /moreLeanArgs\s*(?:=|:=)\s*#?\[([^\]]*)\]/.exec(toml + lean)?.[1] ?? '';
        for (const m of more.matchAll(/"([^"]*)"/g)) {
            if (/^--tstack=\d+$/.test(m[1])) args.push(m[1]);
            const d = /^-D([\w.]+)=([\w.-]+)$/.exec(m[1]);
            if (d) opts.push(`opt:${d[1]}=${d[2]}`);
        }
        return { opts, args };
    }

    /**
     * Tactic steps of a declaration: its file checked again in memory by lean/v<x.y>/GaffySteps.lean (trusted
     * workspace), goals before and after each step. Seconds to minutes: the imports load, the whole file is checked.
     */
    async steps(key: NodeKey, n: GNode | undefined): Promise<{ data: StepsData; at: { name: string; module: string; path: string; file: string; line?: number; doc?: string } }> {
        const at = await this.locate(key, n);
        if (!at) throw new Error('not a Lean declaration of a package');
        if (!vscode.workspace.isTrusted) throw new Error('proof steps need a trusted workspace (lake runs the package configuration)');
        const m = await this.ilean(at.pkg, at.module);
        const d = m?.decls.find((x) => x.name === at.name);
        const file = await this.sourceOf(at.pkg, at.module);
        if (!d || !file) throw new Error(`${at.name}: no build output or source`);
        const dir = this.scriptsDir();
        const pick = dir ? scriptFor(at.pkg.toolchain, await fs.readdir(dir).catch(() => [] as string[])) : undefined;
        if (!dir || !pick) throw new Error(`no Lean step script for ${at.pkg.toolchain}`);
        const lake = await this.lake();
        if (!lake) throw new Error('lake not found (PATH, ~/.elan/bin)');
        if (!validModule(at.module)) throw new Error(`module name ${at.module}`);
        const { opts, args } = await this.leanOptions(at.pkg);
        const tmp = path.join(os.tmpdir(), `gaffy-steps-${process.pid}-${Date.now()}.json`);
        const script = await this.assemble(path.join(dir, pick.dir, 'GaffySteps.lean'));
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true,
            title: `gaffy: proof steps of ${at.name}` }, (progress, token) => new Promise<void>((resolve, reject) => {
            const child = spawn(lake, ['env', 'lean', ...args, '--run', script, tmp, file, at.module, at.name, String(d.range[0] + 1), String(d.range[2] + 1), ...opts],
                { cwd: at.pkg.root, stdio: ['ignore', 'ignore', 'pipe'] });
            let err = '';
            child.stderr.on('data', (b: Buffer) => {
                err = (err + b.toString()).slice(-4000);
                const line = err.trim().split('\n').pop() ?? '';
                if (line.startsWith('gaffy: ')) progress.report({ message: line.slice(7).slice(0, 120) });
            });
            token.onCancellationRequested(() => child.kill());
            child.on('error', reject);
            child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(token.isCancellationRequested ? 'cancelled'
                : `step export failed (exit ${code}): ${err.trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`))));
        }));
        try {
            return { data: parseSteps(await fs.readFile(tmp, 'utf8')),
                at: { name: at.name, module: at.module, path: this.rel(at.pkg, file).rel, file, line: d.sel[0], doc: at.pkg.kernel?.docs.get(at.name) } };
        } finally { await fs.rm(tmp, { force: true }).catch(() => undefined); }
    }

    /** Theorems of a known-results report: those of the view, or all of the package; candidates for the search. */
    async knownPlan(nodes: GNode[], all: boolean): Promise<{ pkg: Pkg; theorems: string[]; candidates: Set<string> } | undefined> {
        const first = nodes.find((n) => LeanProvider.isKey(n.key) && !!n.qual && n.kind !== 'module' && !n.external);
        const at = first && (await this.locate(first.key, first));
        if (!at) return undefined;
        const k = await this.kernelFor(at.pkg, true);
        if (!k) throw new Error('the known-results report needs the kernel export (running, untrusted workspace, or gaffy.leanKernel off)');
        const own = (m?: string) => !!m && at.pkg.own.has(m);
        const names = all ? [...k.decls.keys()] : nodes.filter((n) => LeanProvider.isKey(n.key) && !n.external).map((n) => n.qual);
        const theorems: string[] = [];
        const candidates = new Set<string>();
        for (const name of new Set(names)) {
            const d = k.decls.get(name);
            const c = k.consts.get(k.byName.get(name) ?? -1);
            if (!d || !c || c.kind !== 0 || !own(c.module)) continue;
            theorems.push(name);
            if (!name.startsWith('_private') && ![...d.type].some((i) => own(k.consts.get(i)?.module))) candidates.add(name);
        }
        return { pkg: at.pkg, theorems, candidates };
    }

    /**
     * Known-results rows (core/leanknown.ts): library search of the candidates by lean/v<x.y>/GaffyKnown.lean with the
     * dependencies imported and no project module (trusted workspace), citations from docstrings and REFERENCES.md.
     */
    async known(plan: { pkg: Pkg; theorems: string[]; candidates: Set<string> }, heartbeats: number): Promise<{ rows: KnownRow[]; seconds: number }> {
        const { pkg } = plan;
        const k = pkg.kernel!;
        if (!vscode.workspace.isTrusted) throw new Error('the library search needs a trusted workspace');
        const dir = this.scriptsDir();
        const pick = dir ? scriptFor(pkg.toolchain, await fs.readdir(dir).catch(() => [] as string[])) : undefined;
        const lake = await this.lake();
        if (!dir || !pick || !lake) throw new Error('no Lean search script for this toolchain, or lake not found');
        const refs = referencesByModule(await fs.readFile(path.join(pkg.root, 'REFERENCES.md'), 'utf8').catch(() => ''));
        const tc = this.toolchainRoot(pkg.toolchain);
        const imports: string[] = [];
        for (const [r, d] of pkg.roots) if (d !== pkg.root && d !== tc && validModule(r) && (await exists(path.join(d, '.lake', 'build', 'lib', 'lean', `${r}.olean`)))) imports.push(r);
        const moduleOf = (n: string) => k.consts.get(k.byName.get(n) ?? -1)?.module ?? '';
        const items = [...plan.candidates].map((name) => ({ olean: path.join(pkg.build, moduleOf(name).split('.').join(path.sep) + '.olean'), name }));
        const results = new Map<string, { result: Search; by: string[] }>();
        const t0 = Date.now();
        if (items.length) {
            const tmpIn = path.join(os.tmpdir(), `gaffy-known-${process.pid}-${Date.now()}.in.json`);
            const tmpOut = tmpIn.replace(/\.in\.json$/, '.out.json');
            await fs.writeFile(tmpIn, JSON.stringify({ imports, heartbeats, items }));
            const script = path.join(dir, pick.dir, 'GaffyKnown.lean');
            try {
                await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true,
                    title: `gaffy: library search of ${items.length} statements (${path.basename(pkg.root)})` }, (progress, token) => new Promise<void>((resolve, reject) => {
                    const child = spawn(lake, ['env', 'lean', '--run', script, tmpIn, tmpOut], { cwd: pkg.root, stdio: ['ignore', 'ignore', 'pipe'] });
                    let err = '';
                    child.stderr.on('data', (b: Buffer) => {
                        err = (err + b.toString()).slice(-4000);
                        const line = err.trim().split('\n').pop() ?? '';
                        if (line.startsWith('gaffy: ')) progress.report({ message: line.slice(7).slice(0, 120) });
                    });
                    token.onCancellationRequested(() => child.kill());
                    child.on('error', reject);
                    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(token.isCancellationRequested ? 'cancelled'
                        : `library search failed (exit ${code}): ${err.trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`))));
                }));
                const j = JSON.parse(await fs.readFile(tmpOut, 'utf8')) as { results?: { name?: unknown; result?: unknown; by?: unknown }[] };
                for (const r of j.results ?? []) {
                    if (typeof r.name !== 'string') continue;
                    const res = (['found', 'not found', 'timeout', 'error'] as Search[]).includes(r.result as Search) ? r.result as Search : 'error';
                    results.set(r.name, { result: res, by: Array.isArray(r.by) ? r.by.filter((x): x is string => typeof x === 'string').slice(0, 8) : [] });
                }
            } finally {
                await fs.rm(tmpIn, { force: true }).catch(() => undefined);
                await fs.rm(tmpOut, { force: true }).catch(() => undefined);
            }
        }
        const rows = plan.theorems.map((name) => {
            const r = results.get(name);
            return { name, module: moduleOf(name), projectStatement: !plan.candidates.has(name), search: r?.result ?? 'skipped',
                by: r?.by ?? [], docCites: docCitations(k.docs.get(name)), moduleCites: refs.get(moduleOf(name)) ?? [] } as KnownRow;
        });
        return { rows, seconds: (Date.now() - t0) / 1000 };
    }

    /**
     * Link targets of a key's package: a constant's source file (own modules) or documentation module (dependencies,
     * core); undefined outside a package.
     */
    async linkInfo(key: NodeKey, n: GNode | undefined): Promise<{ own: (module: string) => boolean; source: (module: string) => Promise<string | undefined>; moduleOf: (name: string) => string | undefined } | undefined> {
        const at = await this.locate(key, n);
        if (!at) return undefined;
        const k = at.pkg.kernel;
        return {
            own: (m) => at.pkg.own.has(m),
            source: (m) => this.sourceOf(at.pkg, m),
            moduleOf: (name) => (k ? k.consts.get(k.byName.get(name) ?? -1)?.module : undefined),
        };
    }

    private async lake(): Promise<string | undefined> {
        for (const d of (process.env.PATH ?? '').split(path.delimiter)) {
            if (!d || !path.isAbsolute(d)) continue;
            const f = path.join(d, process.platform === 'win32' ? 'lake.exe' : 'lake');
            if (await exists(f)) return f;
        }
        const f = path.join(process.env.ELAN_HOME || path.join(os.homedir(), '.elan'), 'bin', process.platform === 'win32' ? 'lake.exe' : 'lake');
        return (await exists(f)) ? f : undefined;
    }

    private async run(pkg: Pkg, script: string, cache: vscode.Uri, meta: vscode.Uri, fp: string): Promise<void> {
        const lake = await this.lake();
        if (!lake) { this.warnOnce('lake', 'gaffy: lake not found (PATH, ~/.elan/bin); Lean written uses only'); return; }
        const mods = [...pkg.own].filter(validModule).sort();
        await noLinks(pkg.folder.uri, cache);
        await fs.mkdir(path.dirname(cache.fsPath), { recursive: true });
        const tmp = `${cache.fsPath}.${process.pid}.tmp`;
        const name = path.basename(pkg.root);
        const runnable = await this.assemble(script);
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true,
            title: `gaffy: Lean kernel dependencies of ${name} (${mods.length} modules)` }, (progress, token) => new Promise<void>((resolve) => {
            const t0 = Date.now();
            const child = spawn(lake, ['env', 'lean', '--run', runnable, tmp, ...mods], { cwd: pkg.root, stdio: ['ignore', 'ignore', 'pipe'] });
            let err = '';
            child.stderr.on('data', (b: Buffer) => {
                err = (err + b.toString()).slice(-4000);
                const line = err.trim().split('\n').pop() ?? '';
                if (line.startsWith('gaffy: ')) progress.report({ message: line.slice(7).slice(0, 120) });
            });
            token.onCancellationRequested(() => child.kill());
            child.on('error', (e) => { this.warnOnce(`run:${e.message}`, `gaffy: lake: ${e.message}`); resolve(); });
            child.on('close', (code) => void (async () => {
                if (code === 0) {
                    try {
                        await fs.rename(tmp, cache.fsPath);
                        await fs.writeFile(meta.fsPath, JSON.stringify({ fingerprint: fp, toolchain: pkg.toolchain, script: path.relative(this.extensionPath ?? '', script),
                            modules: mods.length, seconds: Math.round((Date.now() - t0) / 1000), written: new Date().toISOString() }, null, 1) + '\n');
                        pkg.kernel = parseKernel(await fs.readFile(cache.fsPath, 'utf8'));
                        pkg.kernelUsers = undefined;
                        pkg.kernelCheck = Promise.resolve();
                        this.changed.fire(pkg.root);
                    } catch (e) { this.warnOnce(`save:${cache.fsPath}`, `gaffy: Lean export: ${(e as Error).message}`); }
                } else if (!token.isCancellationRequested) {
                    void vscode.window.showWarningMessage(plain(`gaffy: Lean kernel export of ${name} failed (exit ${code}): ${err.trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`));
                }
                await fs.rm(tmp, { force: true }).catch(() => undefined);
                resolve();
            })());
        }));
    }
}
