/** @xvdp
 * Commands: graph creation (editor, explorer), view, node (webview context menu). `webview/context` commands
 * receive the clicked element's merged `data-vscode-context`: `{ webviewSection, key, webview }`.
 */
import { knownMarkdown } from '../core/leanknown';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { langOf, noHierarchyHint } from '../core/langs';
import { toHtmlPre, toText } from '../core/grid';
import { ancestors, GNode, NodeKey, plain, visible } from '../core/model';
import { buildScene, siblingsOf } from '../core/scene';
import { DEFAULT_STYLE, glyphSet, userDefaults } from '../core/style';
import { Direction, dropMovesWithin, emptyDoc, globMatcher, ROOTS, serializeDoc, ViewDoc, ViewSpec } from '../core/viewdoc';
import { GaffyEditor, localOptions, Session } from './editor';
import { gitShort, gitWeb } from './git';
import { noLinks } from './safefs';
import { readable } from './scope';
import { warnNoProvider } from './servers';
import { openRuleSite } from './sources';
import { blobLink } from '../core/weblinks';
import { autoSaveOf, setAutoSave } from './settings';
import { folderOf, gaffyDir } from './style';

interface NodeArg { key?: NodeKey; unit?: string; to?: NodeKey; webviewSection?: string }

const cfg = () => vscode.workspace.getConfiguration('gaffy');
/** Writes a boolean gaffy setting to the workspace, or to the user settings without a workspace folder. */
const setFlag = (key: string, value: boolean) => cfg().update(key, value,
    vscode.workspace.workspaceFolders?.length ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);

/** Error whose message a warning already showed. */
class Shown extends Error {}

function nodeOf(doc: ViewDoc, key: NodeKey): GNode | undefined {
    return doc.graph.nodes[key];
}

/** Unused name in `dir`: no file, no open document (unsaved views hold a path without a file). */
async function uniqueUri(dir: vscode.Uri, stem: string, ext: string): Promise<vscode.Uri> {
    const safe = stem.replace(/[^\w.-]+/g, '_').slice(0, 80) || 'view';
    const open = new Set(vscode.workspace.textDocuments.map((d) => d.uri.path));
    for (let i = 1; ; i++) {
        const u = vscode.Uri.joinPath(dir, `${safe}${i > 1 ? `-${i}` : ''}${ext}`);
        if (open.has(u.path)) continue;
        try { await vscode.workspace.fs.stat(u); } catch { return u; }
    }
}

/**
 * Short HEAD hash in `cwd`; undefined outside git. Trusted workspaces only: a cloned or downloaded folder's
 * `.git/config` can make git run programs.
 */
const dateSlug = (d = new Date()) =>
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;

/** Column for definitions: left of the graph, else beside it. */
function besideGraph(s: Session): vscode.ViewColumn {
    const c = s.panel.viewColumn;
    return c && c > 1 ? c - 1 : vscode.ViewColumn.Beside;
}

/**
 * Location of a node: its URI; else its workspace-relative path, tried against the view's folder and each parent up
 * to the workspace folder (views written without URIs, e.g. docs/heuristics.gaffy, path relative to the repository).
 */
async function nodeUri(n: GNode | undefined, s: Session): Promise<vscode.Uri | undefined> {
    if (n?.uri) return vscode.Uri.parse(n.uri);
    if (!n?.path || n.external) return undefined;
    const view = s.document.uri.scheme === 'untitled' ? vscode.Uri.file(s.document.uri.path) : s.document.uri;
    const top = s.folder.path;
    for (let dir = vscode.Uri.joinPath(view, '..'); dir.path.startsWith(top); dir = vscode.Uri.joinPath(dir, '..')) {
        const u = vscode.Uri.joinPath(dir, n.path);
        if (u.path.startsWith(`${dir.path}/`)) { try { await vscode.workspace.fs.stat(u); return u; } catch { /* next folder up */ } }
        if (dir.path === top) break;
    }
    return undefined;
}

async function openNode(n: GNode | undefined, s: Session, focus: boolean, column: vscode.ViewColumn): Promise<vscode.TextEditor | undefined> {
    const uri = await nodeUri(n, s);
    if (!n || !uri) return undefined;
    /*security tooling: reject arbitrary URI schemes.*/
    if (!readable(uri)) return undefined;
    if (n.kind === 'package' || n.kind === 'folder') {
        await vscode.commands.executeCommand('revealInExplorer', uri);
        return undefined;
    }
    const pos = new vscode.Position(n.line ?? 0, n.character ?? 0);
    return vscode.window.showTextDocument(uri, {
        viewColumn: column,
        selection: new vscode.Range(pos, pos),
        preserveFocus: !focus,
        preview: true,
    });
}

/** Innermost container of `key`, or `key`, with kind in `kinds`. */
function containerOfKind(doc: ViewDoc, key: NodeKey, kinds: string[]): NodeKey | undefined {
    const nodes = doc.graph.nodes;
    for (const k of [key, ...ancestors(nodes, key)]) if (kinds.includes(nodes[k]?.kind)) return k;
    return undefined;
}

export function registerCommands(ctx: vscode.ExtensionContext, editor: GaffyEditor): void {
    const provider = editor.provider;
    const reg = (id: string, fn: (...a: any[]) => unknown) =>
        ctx.subscriptions.push(vscode.commands.registerCommand(id, async (...a: any[]) => {
            editor.trace.ran(id);
            try { await fn(...a); } catch (e) { if (!(e instanceof Shown)) void vscode.window.showErrorMessage(plain(`gaffy: ${(e as Error).message}`)); } finally { editor.trace.ran(undefined); }
        }));
    /**
     * A file's provider answered nothing: rust-analyzer listing functions without call hierarchy names its `#[cfg]`
     * cause; otherwise a warning with the provider's state and actions (servers.ts). Ends the command.
     */
    const noProvider = async (uri: vscode.Uri, what: string): Promise<never> => {
        if (langOf(uri.path) === 'rs' && (await provider.symbolsOf(uri)).length) throw new Error(`${what}: ${noHierarchyHint(uri.path)}`);
        void warnNoProvider(uri, what);
        throw new Shown(what);
    };

    const active = (): Session => {
        if (!editor.active) throw new Error('no active gaffy view');
        return editor.active;
    };

    // ---- view creation ------------------------------------------------------------------------------
    const seedAtCursor = async () => {
        const ed = vscode.window.activeTextEditor;
        if (!ed) throw new Error('no active editor');
        const items = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'gaffy: asking the language server about the symbol at the cursor...' },
            () => provider.prepare(ed.document.uri, ed.selection.active));
        if (!items.length) await noProvider(ed.document.uri, 'no call hierarchy at the cursor');
        const acc: Record<NodeKey, GNode> = {};
        const key = await provider.describe(items[0], acc);
        if (!key) throw new Error('symbol outside the workspace (gaffy.includeExternal is off)');
        return { key, acc, uri: ed.document.uri, node: acc[key] };
    };

    /**
     * New view in `<workspace folder>/.baggy/gaffy/`: style.json `view` settings, then `over`. Without `gaffy.autoSave`: untitled,
     * bound to that path (Save writes, close discards). `fromEditor` + `gaffy.openDefinitions`: opens beside the editor.
     */
    const createView = async (base: vscode.Uri, stem: string, doc: ViewDoc, over: Partial<Pick<ViewSpec, 'depthUp' | 'depthDown'>> = {},
        fromEditor = false) => {
        const folder = folderOf(base);
        const views = gaffyDir(folder);
        await noLinks(folder, views);
        await vscode.workspace.fs.createDirectory(views);
        // <symbol>_<short commit hash, or date>.gaffy
        const uri = await uniqueUri(views, `${stem}_${(await gitShort(folder.fsPath)) ?? dateSlug()}`, '.gaffy');
        await noLinks(folder, uri);   // also the later save path (untitled)
        // initial settings: style.json `view`
        const start = (await editor.styles.get(folder)).view;
        doc.view.depth = cfg().get<number>('depth') ?? 3;
        // one layer at a time, the only mode: each seed opens its traversal side
        doc.view.arrange = 'grow';
        if (start.traverse === 'both') doc.view.direction = 'both';
        doc.view.depthUp = doc.view.direction !== 'out' ? doc.view.depth : 0;
        doc.view.depthDown = doc.view.direction !== 'in' ? doc.view.depth : 0;
        Object.assign(doc.view, over);
        // Options values belong to the view from here on: style.json and settings are defaults for new views only
        localOptions(doc, await editor.styles.get(folder), vscode.workspace.getConfiguration('gaffy', folder));
        doc.view.open = {};
        doc.name = path.basename(uri.path, '.gaffy');
        let target = uri;
        if (!autoSaveOf(folder)) {
            target = uri.with({ scheme: 'untitled' });
            const untitled = await vscode.workspace.openTextDocument(target);
            // whole text replaced: else a document bound to this path holds two views
            const edit = new vscode.WorkspaceEdit();
            edit.replace(target, new vscode.Range(new vscode.Position(0, 0), untitled.lineAt(Math.max(0, untitled.lineCount - 1)).range.end), serializeDoc(doc));
            await vscode.workspace.applyEdit(edit);
        } else await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(serializeDoc(doc)));
        const beside = fromEditor && (cfg().get<boolean>('openDefinitions') ?? true);
        await vscode.commands.executeCommand('vscode.openWith', target, GaffyEditor.viewType,
            { viewColumn: beside ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active });
    };

    /**
     * VS Code call hierarchy at the cursor, References view (`gaffy.openCallHierarchy`). No `getCommands` check:
     * it omits inactive extensions' commands; running the command activates the extension.
     */
    const showCallHierarchy = async (direction: Direction) => {
        if (!cfg().get<boolean>('openCallHierarchy')) return;
        try {
            await vscode.commands.executeCommand('references-view.showCallHierarchy');
            await vscode.commands.executeCommand(direction === 'out' ? 'references-view.showOutgoingCalls' : 'references-view.showIncomingCalls');
        } catch { /* the view is optional */ }
    };

    /**
     * New view seeded at the cursor. `both` (Show gaffy Tree): one level up and one down; `in`, `out` (scripting:
     * callers only, called only): that side to `gaffy.depth`.
     */
    const graphAtCursor = async (direction: Direction) => {
        const s = await seedAtCursor();
        await showCallHierarchy(direction);
        const doc = emptyDoc(s.node.name, { seeds: [s.key], direction, depth: cfg().get<number>('depth') ?? 4 });
        doc.graph.nodes = s.acc;
        // Filter paths: between seeds on: seeds added later bring their paths only (core/scene.ts `filterPaths`)
        doc.view.between = true;
        await createView(s.uri, s.node.name, doc, direction === 'both' ? { depthUp: 1, depthDown: 1 } : {}, true);
    };

    reg('gaffy.showTree', () => graphAtCursor('both'));
    reg('gaffy.graphCallers', () => graphAtCursor('in'));
    reg('gaffy.graphCalled', () => graphAtCursor('out'));

    // joined seed, one level up and one down, unfrozen view (Session.addSeed)
    reg('gaffy.addToView', async () => {
        const sess = active();
        const s = await seedAtCursor();
        await showCallHierarchy('both');
        await sess.addSeed(s.key, s.acc, true);
    });

    /** Functions and methods of files (explorer selection), at most 60 per file, as seeds. */
    const fileSeeds = async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
        const files = uris?.length ? uris : uri ? [uri] : vscode.window.activeTextEditor ? [vscode.window.activeTextEditor.document.uri] : [];
        if (!files.length) throw new Error('no file');
        const fnKinds = new Set([vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Constructor]);
        const acc: Record<NodeKey, GNode> = {};
        const seeds: NodeKey[] = [];
        let symbols = 0;
        for (const f of files) {
            const syms = await provider.symbolsOf(f);
            symbols += syms.length;
            const targets: vscode.DocumentSymbol[] = [];
            const walk = (ss: vscode.DocumentSymbol[]) => ss.forEach((x) => {
                if (fnKinds.has(x.kind)) targets.push(x);
                else if (x.kind === vscode.SymbolKind.Class) walk(x.children);
            });
            walk(syms);
            for (const t of targets.slice(0, 60)) {
                const it = (await provider.prepare(f, t.selectionRange.start))[0];
                const key = it && (await provider.describe(it, acc));
                if (key && !seeds.includes(key)) seeds.push(key);
            }
        }
        if (!seeds.length) await noProvider(files[0], symbols ? 'no function in this file has call hierarchy' : 'no functions found in this file');
        return { files, acc, seeds };
    };

    // Show gaffy Tree (explorer): file functions as seeds, each open one level up and one down
    reg('gaffy.graphFile', async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
        const { files, acc, seeds } = await fileSeeds(uri, uris);
        const doc = emptyDoc('', { seeds, direction: 'both', depth: 1 });
        doc.graph.nodes = acc;
        await createView(files[0], path.basename(files[0].path).replace(/\.[^.]+$/, ''), doc, { depthUp: 1, depthDown: 1 });
    });

    // Add to gaffy Tree (explorer): file functions joined to the active view, one level up and one down
    reg('gaffy.addFile', async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
        const sess = active();
        const { acc, seeds } = await fileSeeds(uri, uris);
        await sess.addSeed(seeds, acc, true);
    });

    // ---- view commands ------------------------------------------------------------------------------
    reg('gaffy.refresh', () => active().refresh(undefined, 'revalidate'));
    reg('gaffy.clearCache', () => { for (const c of editor.allCaches()) c.clear(); void vscode.window.showInformationMessage('gaffy: call cache cleared'); });
    reg('gaffy.toggleEdges', async () => {
        const s = active();
        const st = await editor.styles.get(s.folder);
        await s.update((d) => { d.view.edges = (d.view.edges ?? st.edges.mode) === 'glyph' ? 'vector' : 'glyph'; });
    });
    reg('gaffy.unhideAll', () => active().update((d) => { d.view.hidden = []; }));
    // namespace frames hug their content (view.tight)
    const tightBoxes = async () => {
        const s = active();
        const st = await editor.styles.get(s.folder);
        await s.update((d) => { d.view.tight = !(d.view.tight ?? st.boxes.tight); });
    };
    reg('gaffy.tightBoxes', tightBoxes);
    reg('gaffy.tightBoxes.checked', tightBoxes);
    const toggleBoxes = async () => {
        const s = active();
        const st = await editor.styles.get(s.folder);
        await s.update((d) => { d.view.boxes = !(d.view.boxes ?? st.boxes.enabled); });
    };
    reg('gaffy.toggleBoxes', toggleBoxes);
    reg('gaffy.toggleBoxes.checked', toggleBoxes);

    // commands needing layout or selection run in the webview
    const forward = (cmd: string) => (arg?: NodeArg) => {
        const s = active();
        void s.panel.webview.postMessage({ type: 'cmd', cmd, key: arg?.key, unit: arg?.unit, to: arg?.to });
    };
    reg('gaffy.node.openCallers', forward('openUp'));
    reg('gaffy.node.openCalls', forward('openDown'));
    reg('gaffy.node.closeCallers', forward('closeUp'));
    reg('gaffy.node.closeCalls', forward('closeDown'));
    reg('gaffy.edge.straighten', forward('straighten'));
    reg('gaffy.edge.subtree', forward('callSubtree'));
    reg('gaffy.edge.path', forward('callPath'));
    reg('gaffy.edge.callSite', forward('callSite'));
    reg('gaffy.edge.called', forward('called'));
    reg('gaffy.resetLayout', forward('resetLayout'));
    reg('gaffy.rearrange', forward('rearrange'));
    reg('gaffy.unlockAll', forward('unlockAll'));
    reg('gaffy.expandAll', forward('expandAll'));
    reg('gaffy.showAll', forward('showAll'));
    reg('gaffy.resetView', forward('resetView'));
    reg('gaffy.isolateSelection', forward('isolateSelection'));
    reg('gaffy.node.lock', forward('lock'));
    reg('gaffy.node.unlock', forward('unlock'));
    reg('gaffy.node.why', forward('why'));
    reg('gaffy.node.showHidden', forward('showHidden'));
    reg('gaffy.sel.upstream', forward('upstream'));
    reg('gaffy.sel.downstream', forward('downstream'));
    reg('gaffy.sel.through', forward('through'));
    reg('gaffy.sel.between', forward('between'));
    reg('gaffy.sel.hide', forward('hideSelection'));
    reg('gaffy.sel.rearrange', forward('rearrangeSelection'));
    reg('gaffy.sel.clear', forward('clearSelection'));

    const excludes = (s: Session) => (vscode.workspace.getConfiguration('gaffy', s.document.uri).get<string[]>('exclude') ?? []).map(globMatcher);
    const external = (s: Session) => s.outside();

    const exportView = async (s: Session) => {
        const doc = s.doc();
        const style = await editor.styles.get(s.folder);
        const sc = buildScene(doc, style, excludes(s), external(s));
        const gs = glyphSet(style);
        const outDir = gaffyDir(s.home);
        await noLinks(s.home, outDir);
        await vscode.workspace.fs.createDirectory(outDir);
        // gaffy.exportWebLinks: links to each file's git remote (origin) at its repository's current commit, valid once
        // pushed; the repository found per folder, so files of a submodule link to the submodule; else relative
        const webOf = new Map<string, Awaited<ReturnType<typeof gitWeb>>>();
        if (cfg().get<boolean>('exportWebLinks')) {
            const dirs = new Set(Object.values(doc.graph.nodes).filter((n) => n.uri && vscode.Uri.parse(n.uri).scheme === 'file')
                .map((n) => path.posix.dirname(vscode.Uri.parse(n.uri!).path)));
            for (const d of dirs) webOf.set(d, await gitWeb(vscode.Uri.file(d).fsPath));
            if (![...webOf.values()].some(Boolean)) void vscode.window.showWarningMessage('gaffy: export web links: no git remote `origin` (or untrusted workspace); links are relative');
        }
        const href = (key: NodeKey) => {
            const n = nodeOf(doc, key);
            if (!n?.uri) return undefined;
            const file = vscode.Uri.parse(n.uri).path;
            const line = n.line !== undefined && n.kind !== 'package' && n.kind !== 'folder' ? n.line + 1 : undefined;
            const web = webOf.get(n.kind === 'folder' || n.kind === 'package' ? file : path.posix.dirname(file));
            const inRepo = web ? path.posix.relative(web.root, file) : '..';
            if (web && !inRepo.startsWith('..') && !path.posix.isAbsolute(inRepo)) return blobLink(web.base, web.commit, inRepo, line);
            /* secure tooling: links start with ./ or ../, so no path reads as a command */
            const p = path.posix.relative(outDir.path, file);
            const rel = p.startsWith('.') ? p : `./${p}`;
            return line !== undefined ? `${rel}#L${line}` : rel;
        };
        const md = `# ${doc.name}\n\n<pre>\n${toHtmlPre(sc.grid, gs, href, (k) => doc.view.seeds.includes(k))}\n</pre>\n`;
        const seed = doc.view.seeds[0];
        const sym = ((seed && nodeOf(doc, seed)?.name) || s.name).replace(/[^\w.-]+/g, '_');
        // <project>/.baggy/gaffy/<symbol>_<short commit hash, or date>.md, .txt; repeats per symbol and commit: _2, _3, ...
        const base = `${sym}_${(await gitShort(s.home.fsPath)) ?? dateSlug()}`;
        let n = 0;
        try {
            for (const [f] of await vscode.workspace.fs.readDirectory(outDir)) {
                if (f === `${base}.md`) n = Math.max(n, 1);
                const m = f.startsWith(`${base}_`) ? /^(\d+)\.md$/.exec(f.slice(base.length + 1)) : null;
                if (m) n = Math.max(n, Number(m[1]));
            }
        } catch { /* new folder */ }
        const stem = n ? `${base}_${n + 1}` : base;
        const mdUri = vscode.Uri.joinPath(outDir, `${stem}.md`);
        const txtUri = vscode.Uri.joinPath(outDir, `${stem}.txt`);
        await noLinks(s.home, mdUri);
        await noLinks(s.home, txtUri);
        await vscode.workspace.fs.writeFile(mdUri, new TextEncoder().encode(md.replace(`# ${doc.name}`, `# ${stem}`)));
        await vscode.workspace.fs.writeFile(txtUri, new TextEncoder().encode(toText(sc.grid, gs) + '\n'));
        await vscode.commands.executeCommand('markdown.showPreviewToSide', mdUri);
        void vscode.window.showInformationMessage(plain(`gaffy: exported .baggy/gaffy/${stem}.md and .txt`), 'Reveal in Explorer')
            .then((pick) => pick && vscode.commands.executeCommand('revealInExplorer', txtUri));
    };
    reg('gaffy.export', () => exportView(active()));

    // unsaved view: saved to its bound .baggy/gaffy/ path
    reg('gaffy.view.freeze', () => { const s = active(); return s.hold(!s.held); });
    /**
     * Save (.gaffy). Untitled view: text written to its path (`.baggy/gaffy/<name>.gaffy`), untitled tab closed, file
     * opened in its column and kept live; VS Code's own save asks for a path for an untitled view restored at a reload.
     */
    reg('gaffy.view.save', async () => {
        const s = active();
        const doc = s.document;
        if (doc.uri.scheme !== 'untitled') {
            if (!(await vscode.workspace.save(doc.uri))) throw new Error(`${s.name} was not saved`);
            return;
        }
        const target = vscode.Uri.file(doc.uri.path);
        await noLinks(folderOf(doc.uri), target);
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(target, '..'));
        await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(doc.getText()));
        const column = s.panel.viewColumn;
        // untitled tab active, then closed without a prompt (its text is on disk)
        s.panel.reveal(column, false);
        const isUntitled = () => { const t = vscode.window.tabGroups.activeTabGroup.activeTab; return t?.input instanceof vscode.TabInputCustom && t.input.uri.toString() === doc.uri.toString(); };
        for (let i = 0; i < 10 && !isUntitled(); i++) await new Promise((r) => setTimeout(r, 50));
        if (isUntitled()) await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
        editor.keepLive(target);
        await vscode.commands.executeCommand('vscode.openWith', target, GaffyEditor.viewType, { viewColumn: column });
    });
    // one command for the canvas menu (two entries, `✓ ...` when on: webview menus show no checkmark for `toggled`)
    // and Options > File > Autosave Graphs (`value`); VS Code Settings edit the same key
    const toggleAutoSave = async (value?: unknown) => {
        const folder = editor.active?.folder;
        const next = typeof value === 'boolean' ? value : !autoSaveOf(folder);
        await setAutoSave(next, folder);
    };
    reg('gaffy.toggleAutoSave', toggleAutoSave);
    reg('gaffy.toggleAutoSave.checked', toggleAutoSave);
    // canvas menu, two entries as Autosave Graphs; Options > File > Export links: git web writes the same key (`setting`)
    const toggleWebLinks = () => setFlag('exportWebLinks', !(cfg().get<boolean>('exportWebLinks') ?? false));
    reg('gaffy.toggleExportWebLinks', toggleWebLinks);
    reg('gaffy.toggleExportWebLinks.checked', toggleWebLinks);

    reg('gaffy.editStyle', async () => {
        const folder = editor.active?.folder ?? vscode.workspace.workspaceFolders?.[0]?.uri;
        if (!folder) throw new Error('no workspace folder');
        const uri = vscode.Uri.joinPath(gaffyDir(folder), 'style.json');
        await noLinks(folder, uri);
        try { await vscode.workspace.fs.stat(uri); } catch {
            await vscode.workspace.fs.createDirectory(gaffyDir(folder));
            await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(userDefaults(), null, 2) + '\n'));
        }
        await vscode.window.showTextDocument(uri);
    });

    // ---- node commands (webview context menu) -------------------------------------------------------
    const node = (fn: (s: Session, doc: ViewDoc, key: NodeKey) => unknown) => async (arg?: NodeArg) => {
        const s = active();
        if (!arg?.key) throw new Error('no node under the pointer');
        await fn(s, s.doc(), arg.key);
    };

    reg('gaffy.node.open', node((s, d, k) => openNode(nodeOf(d, k), s, true, besideGraph(s))));
    reg('gaffy.node.editorMenu', node(async (s, d, k) => {
        if (await openNode(nodeOf(d, k), s, true, besideGraph(s))) await vscode.commands.executeCommand('editor.action.showContextMenu');
    }));
    reg('gaffy.node.references', node(async (s, d, k) => {
        if (await openNode(nodeOf(d, k), s, true, besideGraph(s))) await vscode.commands.executeCommand('editor.action.referenceSearch.trigger');
    }));
    // Lean: known-results report of the view's or the package's theorems (core/leanknown.ts), Markdown in .baggy/gaffy/
    reg('gaffy.leanKnown', async () => {
        const s = active();
        const nodes = Object.values(s.doc().graph.nodes);
        const view = await provider.lean.knownPlan(nodes, false);
        if (!view) throw new Error('no Lean declarations in this view');
        const all = await provider.lean.knownPlan(nodes, true);
        const est = (n: number) => (n ? `, about ${Math.max(1, Math.round(n * 4 / 60))} min of search` : '');
        const choice = await vscode.window.showQuickPick([
            { label: `Theorems in this view (${view.theorems.length})`, description: `${view.candidates.size} searched${est(view.candidates.size)}`, all: false },
            { label: `All theorems of the package (${all!.theorems.length})`, description: `${all!.candidates.size} searched${est(all!.candidates.size)}`, all: true },
        ], { title: 'gaffy: Lean known-results report', placeHolder: 'library search runs on statements that name only dependency constants' });
        if (!choice) return;
        const plan = choice.all ? all! : view;
        const hb = 100000;
        const r = await provider.lean.known(plan, hb);
        const pkgName = path.basename(plan.pkg.root);
        const md = knownMarkdown(pkgName, choice.all ? 'Package' : `View ${s.name}`, r.rows, hb / 1000, r.seconds);
        const outDir = gaffyDir(s.home);
        const uri = vscode.Uri.joinPath(outDir, `${pkgName.replace(/[^A-Za-z0-9_.-]+/g, '_')}${choice.all ? '' : `_${s.name.replace(/[^A-Za-z0-9_.-]+/g, '_')}`}.known.md`);
        await noLinks(s.home, uri);
        await vscode.workspace.fs.createDirectory(outDir);
        await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(md));
        await vscode.commands.executeCommand('markdown.showPreviewToSide', uri).then(undefined, () => vscode.window.showTextDocument(uri));
    });
    reg('gaffy.node.callHierarchy', node(async (s, d, k) => {
        if (await openNode(nodeOf(d, k), s, true, besideGraph(s))) await vscode.commands.executeCommand('references-view.showCallHierarchy');
    }));


    const collapse = (kinds: string[], label: string) => node((s, d, k) => {
        const c = containerOfKind(d, k, kinds);
        if (!c) throw new Error(`no enclosing ${label}`);
        return s.update((doc) => { if (!doc.view.collapsed.includes(c)) doc.view.collapsed.push(c); });
    });
    reg('gaffy.node.collapseClass', collapse(['class'], 'class'));
    reg('gaffy.node.collapseFile', collapse(['module', 'file'], 'file or module'));
    reg('gaffy.node.collapsePackage', collapse(['package', 'folder'], 'package or folder'));
    // namespace grouping: box a module, dissolve a box, box every module inside a box
    reg('gaffy.node.groupModule', node((s, d, k) => {
        const m = containerOfKind(d, k, ['module', 'file']);
        if (!m) throw new Error('no enclosing module');
        return s.update((doc) => { doc.view.ungroup = doc.view.ungroup.filter((x) => x !== m); if (!doc.view.group.includes(m)) doc.view.group.push(m); dropMovesWithin(doc, m); });
    }));
    reg('gaffy.node.ungroup', node((s, _d, k) =>
        s.update((doc) => { doc.view.group = doc.view.group.filter((x) => x !== k); if (!doc.view.ungroup.includes(k)) doc.view.ungroup.push(k); dropMovesWithin(doc, k); })));
    reg('gaffy.node.groupInside', node((s, d, k) => {
        const nodes = d.graph.nodes;
        const mods = Object.values(nodes).filter((n) => (n.kind === 'module' || n.kind === 'file') && ancestors(nodes, n.key).includes(k)).map((n) => n.key);
        return s.update((doc) => {
            doc.view.ungroup = doc.view.ungroup.filter((x) => !mods.includes(x));
            for (const m of mods) { if (!doc.view.group.includes(m)) doc.view.group.push(m); dropMovesWithin(doc, m); }
        });
    }));
    reg('gaffy.node.expandContainer', node((s, _d, k) =>
        s.update((doc) => { doc.view.collapsed = doc.view.collapsed.filter((c) => c !== k); })));
    // seeds change in the webview (function keeps its place); the edit asks for missing calls
    reg('gaffy.node.makeSeed', forward('makeSeed'));
    reg('gaffy.node.removeSeed', forward('removeSeed'));
    reg('gaffy.node.tag', node(async (s, d, k) => {
        const v = await vscode.window.showInputBox({ prompt: 'tag (empty removes)', value: d.view.tags[k] ?? '' });
        if (v === undefined) return;
        await s.update((doc) => { if (v) doc.view.tags[k] = v; else delete doc.view.tags[k]; });
    }));

    const move = (delta: -1 | 1) => node(async (s, d, k) => {
        const sc = buildScene(d, await editor.styles.get(s.folder), excludes(s), external(s));
        const { slot, list } = siblingsOf(sc, k);
        const i = list.indexOf(k);
        const j = i + delta;
        if (i < 0 || j < 0 || j >= list.length) return;
        const next = [...list];
        [next[i], next[j]] = [next[j], next[i]];
        await s.update((doc) => { doc.view.sibling[slot ?? ROOTS] = next; });
    });
    reg('gaffy.node.moveUp', move(-1));
    reg('gaffy.node.moveDown', move(1));

    reg('gaffy.node.revealInExplorer', node(async (s, d, k) => {
        const u = await nodeUri(nodeOf(d, k), s);
        if (u && readable(u)) await vscode.commands.executeCommand('revealInExplorer', u);
    }));
    reg('gaffy.node.copyPath', node(async (_s, d, k) => {
        const n = nodeOf(d, k);
        if (n?.path) await vscode.env.clipboard.writeText(n.line !== undefined ? `${n.path}:${n.line + 1}` : n.path);
    }));
    reg('gaffy.node.copyQualname', node(async (_s, d, k) => {
        const n = nodeOf(d, k);
        if (n) await vscode.env.clipboard.writeText(n.qual ? `${n.module}.${n.qual}` : n.module);
    }));

    // ---- webview messages that need the host ----------------------------------------------------------
    editor.onMessage = async (s, m) => {
        const key = typeof m.key === 'string' ? m.key as NodeKey : undefined;
        switch (m.type) {
            // function click: definition beside the graph (gaffy.openDefinitions)
            case 'open': if (cfg().get<boolean>('openDefinitions') ?? true) await openNode(key ? nodeOf(s.doc(), key) : undefined, s, false, besideGraph(s)); break;
            case 'openAt': {
                const n = key ? nodeOf(s.doc(), key) : undefined;
                const line = Number.isInteger(m.line) && (m.line as number) >= 0 ? m.line as number : undefined;
                await openNode(n && line !== undefined ? { ...n, line, character: 0 } : n, s, false, besideGraph(s));
                break;
            }
            case 'expand': if (key && Object.hasOwn(s.doc().graph.nodes, key)) await s.expand(key, m.dir === 'in' ? 'in' : 'out'); break;
            case 'refresh': await s.refresh(undefined, 'revalidate'); break;
            case 'export': await exportView(s); break;
            case 'save': await vscode.commands.executeCommand('gaffy.view.save'); break;
            case 'hover': {
                // Lean: the statement as written, from the source (no language server: opening the file elaborates it)
                if (key?.startsWith('lean:')) {
                    const v = s.doc().view;
                    const ask = () => provider.lean.hover(key, nodeOf(s.doc(), key), v.lean === 'checked' ? 'checked' : 'written')
                        .catch(() => ({} as Awaited<ReturnType<typeof provider.lean.hover>>));
                    const post = (h: Awaited<ReturnType<typeof ask>>) => void s.panel.webview.postMessage({ type: 'hoverText', key, code: h.code ?? '', lang: 'lean',
                        keyword: h.keyword, tex: h.tex, en: h.en, doc: h.doc, named: h.named, deps: h.deps, pending: !!h.pending });
                    const h = await ask();
                    post(h);
                    // statement computed on demand (constant outside the export): the card again when the run ends
                    if (h.pending) void h.pending.then(async () => post({ ...(await ask()), pending: undefined }));
                    break;
                }
                // the language server's hover at a definition (signature, inferred return type): first code block
                const n = key ? nodeOf(s.doc(), key) : undefined;
                const uri = await nodeUri(n, s);
                if (!n || !uri || !readable(uri) || n.line === undefined) break;
                const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', uri,
                    new vscode.Position(n.line, n.character ?? 0)).then((h) => h ?? [], () => [] as vscode.Hover[]);
                const texts = hovers.flatMap((h) => h.contents).map((c) => (typeof c === 'string' ? c : 'value' in c ? c.value : ''));
                const fence = texts.map((t) => /```(\w*)\n([\s\S]*?)```/.exec(t)).find(Boolean);
                const code = (fence ? fence[2] : texts.join('\n').replace(/[`*_#>]/g, '')).trim().slice(0, 2000);
                void s.panel.webview.postMessage({ type: 'hoverText', key, code, lang: fence?.[1] ?? '' });
                break;
            }
            case 'hold': await s.hold(m.on === true); break;
            // Make Seed in a frozen view: added and unfrozen on the host, in one edit
            case 'seed': if (key && Object.hasOwn(s.doc().graph.nodes, key)) await s.addSeed(key); break;
            // Options > Layout debugging > Decision log: text in an untitled editor beside the view
            // hover card copy buttons
            case 'copy': if (typeof m.text === 'string') { await vscode.env.clipboard.writeText(m.text.slice(0, 20000)); vscode.window.setStatusBarMessage('gaffy: copied', 2000); } break;
            case 'openText': {
                const doc = await vscode.workspace.openTextDocument({ content: String(m.text ?? '').slice(0, 2_000_000), language: 'plaintext' });
                await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
                break;
            }
            // layout debugging panel: a rule's explanation or code site (sources.ts: local clone, else GitHub)
            case 'openRule': await openRuleSite(ctx, m.id, m.site); break;
            // webview command missing its operand (selection, call, function): warning
            case 'warn': void vscode.window.showWarningMessage(plain(`gaffy: ${String(m.text ?? '').slice(0, 300)}`)); break;
            case 'editStyle': await vscode.commands.executeCommand('gaffy.editStyle'); break;
            case 'openSettings': await vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${ctx.extension.id}`); break;
            case 'setting': {
                // Options > File > Autosave Graphs: the canvas menu's command; Options > Arrange > Layout debug and
                // Options > File > Export links: git web: setFlag; listed keys, boolean only
                const key = m.key as string;
                if (typeof m.value !== 'boolean') break;
                if (key === 'autoSave') { await vscode.commands.executeCommand('gaffy.toggleAutoSave', m.value); break; }
                if (key === 'debugLayout' || key === 'exportWebLinks') await setFlag(key, m.value);
                break;
            }
            case 'hiddenNeighbors': {
                const doc = s.doc();
                const keys = Array.isArray(m.keys) ? m.keys.filter((k): k is NodeKey => typeof k === 'string').slice(0, 1000) : [];
                const items = keys.map((k) => {
                    const n = nodeOf(doc, k);
                    return { label: visible(n ? (n.qual ? `${n.module}.${n.qual}` : n.module) : k), description: n?.path && visible(n.path), key: k, picked: true };
                });
                const pick = await vscode.window.showQuickPick(items, { canPickMany: true, title: 'Unhide neighbors', placeHolder: 'selected entries become visible' });
                if (!pick?.length) break;
                // a neighbor hides directly or through a hidden container
                const unhide = new Set<NodeKey>();
                for (const p of pick) { unhide.add(p.key); for (const a of ancestors(doc.graph.nodes, p.key)) unhide.add(a); }
                await s.update((d) => { d.view.hidden = d.view.hidden.filter((h) => !unhide.has(h)); });
                break;
            }
        }
    };
}
