/** @xvdp
 * Webview renderer: host view text, style, exclude globs => core pipeline (quotient, boxes, placement, routing)
 * => D3 grid.
 *   glyph mode:  one box-drawing <text> per edge or frame cell
 *   vector mode: frame rectangles; call paths, orthogonal from the grid masks or curved along each call
 *                polyline (`edges.curve`)
 * Local edits (moves, locks, collapse, hide, order, modes) commit new document text to the host.
 */
import { drag } from 'd3-drag';
import { select } from 'd3-selection';
import { curveBasis, line } from 'd3-shape';
import { zoom, zoomIdentity } from 'd3-zoom';
import katex from 'katex';
import { cellId, cellRC, charRows, EdgePath, Grid, LabelSpan } from '../core/grid';
import { ancestors, GNode, isContainer, NodeKey, visible } from '../core/model';
import type { BoxNode } from '../core/boxes';
import { Debug, Decision, decisionLine, decisionsOf, SWITCHES, TITLES } from '../core/explain';
import { mergeRules, parseRules, RuleConfig, Rules } from '../core/rules';
import { DebugPanel } from './dbgpanel';
import { buildScene, filterPaths, isStub, lockCell, rulesOf, Scene, siblingsOf, unfilterPaths, unitAnchor, unitMembers } from '../core/scene';
import { Curve, E, glyphSet, N, S, Style, W } from '../core/style';
import { splitTop } from '../core/langs';
import { collapsedUnit, Depth, dropMovesWithin, excludedBy, globMatcher, isStandard, OpenSide, parseDoc, PathTest, ROOTS, serializeDoc, ViewDoc } from '../core/viewdoc';
import { opens, seedSide, within } from '../core/reveal';

interface VsApi { postMessage(m: unknown): void; getState(): any; setState(s: unknown): void }
declare function acquireVsCodeApi(): VsApi;
const api = acquireVsCodeApi();

let text = '';
let dragging = false;          // drag in progress: moved units do not settle
let name = 'view';
let doc: ViewDoc | undefined;
let style: Style | undefined;
let styleText = '';
let excludeGlobs: string[] = [];
let excludes: PathTest[] = [];        // `gaffy.exclude` path tests for buildScene
// VS Code settings (`trace`: gaffy.trace); `held`: the view is frozen (editor.ts, freeze on open)
let settings = { includeExternal: false, includeStandardLibrary: false, autoSave: false, untitled: false, unsaved: false, trace: false, held: false, debugLayout: false, exportWebLinks: false };
// layout debugging (gaffy.debugLayout, explain.ts): decisions of the drawn picture, flagged units, switched-off rules
let decisions: Decision[] = [];
let flagged = new Set<string>();
/** Rule context of the drawn view (rules.ts): webview rules h30, h31, h33, h34, h35, h37 read it. */
let rulesMemo: { doc?: ViewDoc; style?: Style; R: Rules } = { R: new Rules() };
const R = (): Rules => {
    if (rulesMemo.doc !== doc || rulesMemo.style !== style) rulesMemo = { doc, style, R: style && doc ? rulesOf(style, doc.view) : new Rules() };
    return rulesMemo.R;
};
/** Rule configuration of the view (Rules panel, saved with the graph). */
const rulesNow = (): RuleConfig => mergeRules(doc?.view.rules);
/** Switched-off rules in effect. */
const rulesOff = () => new Set(rulesNow().off ?? []);
/** buildScene debug argument: decision log while gaffy.debugLayout is on. */
const debugOf = (log?: Decision[]): Debug | undefined => (settings.debugLayout && log ? { log: (d) => log.push(d) } : undefined);
/** External code drawn (scene.ts `Outside`): the view's values, else the settings. */
const outside = () => ({ external: doc?.view.external ?? settings.includeExternal, standard: doc?.view.stdlib ?? settings.includeStandardLibrary });
let scene: Scene | undefined;
let focusKey: NodeKey | undefined = api.getState()?.focus;
let selected = new Set<NodeKey>();
const callKey = (p: { from: NodeKey; to: NodeKey }) => `${p.from}\u0000${p.to}`;
let selCalls = new Set<string>();     // selected calls (callKey, drawn direction)
/** Select Callers, Select Called: the right-clicked function, outside the selection; dragging it drags the selection. */
let selAnchor: { key: NodeKey; of: Set<NodeKey> } | undefined;
let optsOpen = false;                 // Options pulldown open
let anchor: { key: NodeKey; at?: [number, number] } | undefined;   // vertex pinned on screen across layouts
let busy = false;
let note = '';                         // host status note: language server not ready, unresolved answers
let phase = '';                        // host progress text while busy (status line, with growing dots)
let dots = 0;
let dotTimer: ReturnType<typeof setInterval> | undefined;
let flashText = '';                    // refused action, in the status line for 6 s
let flashTimer: ReturnType<typeof setTimeout> | undefined;

/** Status-line message for 6 s (an action that did nothing, and why). */
function flash(text: string) {
    flashText = text;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { flashText = ''; status(); }, 6000);
    status();
}

/** Dots growing in the status line while the host asks the language server. */
function busyDots() {
    if (busy && !dotTimer) dotTimer = setInterval(() => { dots = (dots % 8) + 1; status(); }, 400);
    if (!busy && dotTimer) { clearInterval(dotTimer); dotTimer = undefined; dots = 0; phase = ''; }
}
let cw = 8;
let ch = 16;
let placed = false;

const svg = select<SVGSVGElement, unknown>('#graph');
const root = svg.append('g').attr('class', 'root');
const zoomer = zoom<SVGSVGElement, unknown>()
    .scaleExtent([0.08, 8])
    // zoom: wheel; pan: background drag (labels and headers drag units; Shift+drag selects)
    .filter((ev: Event) => ev.type === 'wheel' || (!(ev as MouseEvent).button && !(ev as MouseEvent).shiftKey
        && !(ev.target as Element).closest?.('.labels g, .heads g')))
    .on('zoom', (ev) => {
        root.attr('transform', ev.transform.toString());
        saveState({ t: [ev.transform.x, ev.transform.y, ev.transform.k] });
    });
svg.call(zoomer).on('dblclick.zoom', null);

// ---- selection window: Shift+drag on the background selects every function whose label it touches ----
let band: { x0: number; y0: number; x1: number; y1: number } | undefined;
let bandEnded = false;
const rootPoint = (ev: MouseEvent): [number, number] => {
    const t = (root.node() as SVGGElement).getScreenCTM();
    if (!t) return [0, 0];
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(t.inverse());
    return [p.x, p.y];
};
svg.on('mousedown.band', (ev: MouseEvent) => {
    if (!ev.shiftKey || ev.button || (ev.target as Element).closest?.('.labels g, .heads g, .markers, .arrowhits')) return;
    ev.preventDefault();
    const [x, y] = rootPoint(ev);
    band = { x0: x, y0: y, x1: x, y1: y };
});
window.addEventListener('mousemove', (ev) => {
    if (!band) return;
    [band.x1, band.y1] = rootPoint(ev);
    const o = root.select('.drag');
    o.selectAll('*').remove();
    o.append('rect').attr('class', 'band').attr('x', Math.min(band.x0, band.x1)).attr('y', Math.min(band.y0, band.y1))
        .attr('width', Math.abs(band.x1 - band.x0)).attr('height', Math.abs(band.y1 - band.y0));
});
window.addEventListener('mouseup', () => {
    if (!band || !scene) { band = undefined; return; }
    const b = band;
    band = undefined;
    root.select('.drag').selectAll('*').remove();
    const [xa, xb] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)], [ya, yb] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
    if (xb - xa < 3 && yb - ya < 3) return;
    bandEnded = true;
    for (const l of scene.grid.labels) {
        if (l.kind !== 'node' || isStub(l.key)) continue;
        const x0 = l.col * cw, x1 = (l.col + l.text.length) * cw, y0 = l.row * ch, y1 = y0 + ch;
        if (x1 >= xa && x0 <= xb && y1 >= ya && y0 <= yb) selected.add(l.key);
    }
    selCalls.clear();
    setFocus(focusKey);
    toolbar();
    status();
});

function saveState(patch: Record<string, unknown>) {
    api.setState({ ...(api.getState() ?? {}), ...patch });
}

// ---- host messages ------------------------------------------------------------------------------
window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'state') {
        busy = !!m.busy;
        busyDots();
        // setting or gaffy.exclude change: redraw the current document
        const was = JSON.stringify([settings, excludeGlobs]);
        excludeGlobs = m.exclude ?? excludeGlobs;
        excludes = excludeGlobs.map(globMatcher);
        settings = m.settings ?? settings;
        pageContext();
        if (JSON.stringify([settings, excludeGlobs]) !== was && doc) { render(); }
        const st = JSON.stringify(m.style);
        if (m.text === text && st === styleText && doc) { status(); toolbar(); return; }
        text = m.text;
        name = m.name ?? name;
        styleText = st;
        style = m.style;
        const before = dbg.open ? cells(scene) : undefined;
        try {
            doc = parseDoc(text, name);
        } catch (e) {
            showError(`invalid .gaffy JSON: ${(e as Error).message}`);
            return;
        }
        render();
        if (before) dbg.record({ event: 'document change', fn: 'undo, redo, host command or language server' }, movedCells(before, cells(scene)));
    } else if (m.type === 'busy') {
        busy = !!m.busy;
        busyDots();
        banner(busy ? 'building' : undefined);
        status();
    } else if (m.type === 'progress') {
        phase = typeof m.text === 'string' ? m.text.slice(0, 300) : '';
        banner(m.text);
        status();
    } else if (m.type === 'hoverText') {
        if (typeof m.key === 'string') {
            hoverText.set(m.key, typeof m.code === 'string' && m.code ? String(m.code).slice(0, 3000) : null);
            // Lean: source text as written, keyword as written, constants used per group (lean.ts LeanDeps)
            const names = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string').slice(0, 200) : []);
            const text = (x: unknown, n: number) => (typeof x === 'string' && x ? x.slice(0, n) : undefined);
            const deps = Array.isArray(m.deps) ? m.deps.filter((g: any) => g && typeof g.group === 'string').slice(0, 40).map((g: any) => ({
                group: String(g.group).slice(0, 80), own: g.own === true, type: names(g.type), value: names(g.value), more: Number(g.more) || 0 })) : undefined;
            if (m.lang === 'lean') hoverLean.set(m.key, { keyword: text(m.keyword, 20), tex: text(m.tex, 20000), en: text(m.en, 20000), doc: text(m.doc, 4000),
                named: names(m.named).slice(0, 20), deps, pending: m.pending === true });
        }
        if (card && card.key === m.key) cardRender();
    } else if (m.type === 'leanProgress') {
        leanBar(m.view, m.pkg, typeof m.paused === 'string' ? m.paused : undefined);
    } else if (m.type === 'note') {
        note = m.text ?? '';
        status();
    } else if (m.type === 'cmd') {
        // context menu entry: cell from the opening right click
        cause = { event: `menu ${m.cmd}`, target: m.key ?? cause.target, cell: cause.event === 'contextmenu' ? cause.cell : undefined };
        runCmd(m.cmd, m.key, m.unit, m.to);
    }
});

function commit(mut: (d: ViewDoc) => void) {
    if (!doc) return;
    const d = structuredClone(doc);
    mut(d);
    doc = d;
    text = serializeDoc(d);
    const before = settings.trace || dbg.open ? cells(scene) : undefined;
    render();
    const moved = before ? movedCells(before, cells(scene)) : undefined;
    if (moved && dbg.open) dbg.record(cause, moved);
    api.postMessage({ type: 'edit', text, ...(moved && settings.trace ? { cause, moved } : {}) });
}

// ---- layout debugging panel (dbgpanel.ts): rules, running action log, edge log --------------------------
const dbg = new DebugPanel({
    doc: () => doc, style: () => style, scene: () => scene, decisions: () => decisions, boxChain: (u) => boxChain(u),
    setRules: (mut, what) => {
        why('setRules', { what });
        // the picture stays where it is on screen: the focused function, else the first seed drawn, keeps its spot
        const still = [focusKey, ...(doc?.view.seeds ?? [])].find((x) => x && scene?.placement.pos.has(x));
        if (still) anchorAt(still);
        commit((x) => {
            const r: RuleConfig = structuredClone(x.view.rules ?? {});
            mut(r);
            const checked = parseRules(r);
            if (checked) x.view.rules = checked; else delete x.view.rules;
        });
    },
    post: (msg) => api.postMessage(msg),
    selectCall: (from, to) => { selCalls = new Set([callKey({ from, to })]); render(); },
});

// ---- trace (setting gaffy.trace): why each edit happened, and what moved; the host appends it to .gaffy/trace/ ----
/** Edit cause: user event, target key or text, grid cell [row, column], acting functions. */
interface Cause { event?: string; target?: string; cell?: [number, number]; fn?: string; args?: unknown }
let cause: Cause = {};
/** Adds `fn` to the current cause; nested calls chain (`runCmd:remove › runCmd:hideSelection`). */
function why(fn: string, args?: unknown) {
    cause = { ...cause, fn: cause.fn ? `${cause.fn} › ${fn}` : fn, ...(args !== undefined ? { args } : {}) };
}
// new cause per user event (capture phase, before handlers)
for (const type of ['click', 'dblclick', 'mousedown', 'contextmenu', 'keydown'] as const) {
    document.addEventListener(type, (ev) => {
        const el = (ev.target as Element | null)?.closest?.('.labels g, .heads g, .markers text, .arrowhits rect, .hits path, button, tspan, .row') ?? undefined;
        const d = (el as { __data__?: { key?: string; from?: string; to?: string } } | undefined)?.__data__;
        const target = d?.key ?? (d?.from && d?.to ? `${d.from} → ${d.to}` : el?.textContent?.trim().slice(0, 60) || undefined);
        let cell: [number, number] | undefined;
        if (ev instanceof MouseEvent && ch && cw) { const [x, y] = rootPoint(ev); cell = [Math.floor(y / ch), Math.floor(x / cw)]; }
        cause = { event: ev instanceof KeyboardEvent ? `key ${ev.altKey ? 'Alt+' : ''}${ev.key}` : type, target, cell };
    }, true);
}
/** [row, column] of labels (vertex keys) and frames (box units). */
function cells(sc: Scene | undefined): Map<string, [number, number]> {
    const m = new Map<string, [number, number]>();
    if (!sc) return m;
    for (const [k, p] of sc.placement.pos) if (!isStub(k)) m.set(k, [p.row, p.col]);
    for (const f of sc.placement.frames) m.set(f.unit, [f.r0, f.c0]);
    return m;
}
/** Cell changes of labels and frames: [key, before, after], null where absent. */
function movedCells(a: Map<string, [number, number]>, b: Map<string, [number, number]>) {
    const out: [string, [number, number] | null, [number, number] | null][] = [];
    for (const [k, p] of a) { const q = b.get(k); if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push([k, p, q ?? null]); }
    for (const [k, q] of b) if (!a.has(k)) out.push([k, null, q]);
    return out.slice(0, 2000);
}

// ---- geometry -----------------------------------------------------------------------------------
function measure(st: Style) {
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = `${st.font.size}px ${st.font.family}`;
    cw = ctx.measureText('M'.repeat(64)).width / 64 || st.font.size * 0.6;
    ch = Math.round(st.font.size * st.font.lineHeight);
}

function applyColors(st: Style) {
    const s = document.documentElement.style;
    for (const [k, v] of Object.entries(st.colors)) s.setProperty(`--g-${k}`, v);
    s.setProperty('--g-ew', String(st.edges.width));
}

const X = (x: number) => x * cw;
const Y = (y: number) => y * ch;

const DIRS = [[-1, 0, N], [1, 0, S], [0, 1, E], [0, -1, W]] as const;   // dr, dc, bit
const OPPOSITE: Record<number, number> = { [N]: S, [S]: N, [E]: W, [W]: E };

/** Hop radius (orthogonal and rounded edges). */
const hopRadius = () => Math.min(cw, ch) * R().p('h37_hops', 'radius');

/** Crossing cell: one net N|S, another E|W, none turning or joining. */
function crossing(nets: Map<string, number>): boolean {
    let hasV = false, hasH = false;
    for (const om of nets.values()) {
        if (om === (N | S)) hasV = true;
        else if (om === (E | W)) hasH = true;
        else return false;
    }
    return hasV && hasH;
}

/**
 * Orthogonal vector paths per net from the grid masks, minus `Grid.kinds` cells (implicit or cross-language
 * calls only), which `curvePath` draws whole: dashes restart per subpath, so per-cell pieces would draw solid.
 * crossing: the horizontal line hops the vertical one (half circle).
 * junction (≥ 3 directions in one net): branches bend towards the root with a quarter curve, along the flow
 * (call nets: to the called; tree stems: from the caller); the straight branch stays straight.
 */
function maskPaths(g: Grid): Map<string, string> {
    const byNet = new Map<string, Map<number, number>>();
    for (const [id, nets] of g.cells) for (const [net, m] of nets) {
        let c = byNet.get(net);
        if (!c) byNet.set(net, (c = new Map()));
        c.set(id, m);
    }
    const out = new Map<string, string>();
    const hop = hopRadius();
    const hopsOn = R().on('h37_hops');
    for (const [net, cells] of byNet) {
        // distance from the root along connected masks
        const dist = new Map<number, number>();
        const root = g.roots.get(net);
        if (root !== undefined && cells.has(root)) {
            dist.set(root, 0);
            const q = [root];
            while (q.length) {
                const id = q.shift()!;
                const [r, c] = cellRC(id);
                const m = cells.get(id)!;
                for (const [dr, dc, bit] of DIRS) {
                    if (!(m & bit)) continue;
                    const nid = cellId(r + dr, c + dc);
                    const nm = cells.get(nid);
                    if (nm === undefined || !(nm & OPPOSITE[bit]) || dist.has(nid)) continue;
                    dist.set(nid, dist.get(id)! + 1);
                    q.push(nid);
                }
            }
        }
        const segs: string[] = [];
        for (const [id, m] of cells) {
            if (g.kinds.has(id)) continue;
            const [r, c] = cellRC(id);
            const x = (c + 0.5) * cw, y = (r + 0.5) * ch;
            const edge = (bit: number): [number, number] =>
                bit === N ? [x, r * ch] : bit === S ? [x, (r + 1) * ch] : bit === E ? [(c + 1) * cw, y] : [c * cw, y];
            if (m === (E | W) && hopsOn && crossing(g.cells.get(id)!)) {
                segs.push(`M${c * cw},${y}H${x - hop}A${hop},${hop} 0 0 1 ${x + hop},${y}H${(c + 1) * cw}`);
                continue;
            }
            if (popcount(m) >= 3 && dist.has(id)) {
                const d0 = dist.get(id)!;
                let rootSide = 0;
                for (const [dr, dc, bit] of DIRS) {
                    const nd = dist.get(cellId(r + dr, c + dc));
                    if ((m & bit) && nd !== undefined && nd < d0) rootSide = bit;
                }
                if (rootSide) {
                    const [rx, ry] = edge(rootSide);
                    for (const [, , bit] of DIRS) {
                        if (!(m & bit) || bit === rootSide) continue;
                        const [ex, ey] = edge(bit);
                        segs.push(bit === OPPOSITE[rootSide] ? `M${ex},${ey}L${rx},${ry}` : `M${ex},${ey}Q${x},${y} ${rx},${ry}`);
                    }
                    continue;
                }
            }
            for (const [, , bit] of DIRS) if (m & bit) { const [ex, ey] = edge(bit); segs.push(`M${x},${y}L${ex},${ey}`); }
        }
        out.set(net, segs.join(''));
    }
    return out;
}

/** SVG path of one call: rounded polyline with hops (orthogonal: square corners), sigmoid, or B-spline. */
function curvePath(p: EdgePath, curve: Curve): string {
    const pts = p.pts.map(([x, y]) => [X(x), Y(y)] as [number, number]);
    if (curve === 'spline') return line().curve(curveBasis)(pts) ?? '';
    if (curve === 'sigmoid') {
        // `edges.lead` cells straight out, cubic S, straight in; `edges.tension`: control-point reach (0 sharp, 1 wide)
        const [x0, y0] = pts[0], [x1, y1] = pts[pts.length - 1];
        const L = style!.edges.lead, t = style!.edges.tension;
        const vertical = p.start !== 'E';
        const sy = p.start === 'N' ? -1 : 1;
        const a: [number, number] = vertical ? [x0, y0 + sy * L * ch * 0.5] : [x0 + L * cw, y0];
        const b: [number, number] = p.arrive === 'E' ? [x1 - L * cw, y1] : [x1 + L * cw, y1];
        const kx = Math.max(cw, t * Math.abs(b[0] - a[0]));
        const ky = Math.max(ch * 0.5, t * Math.abs(b[1] - a[1]));
        const c1 = vertical ? [a[0], a[1] + sy * ky] : [a[0] + kx, a[1]];
        const c2 = p.arrive === 'E' ? [b[0] - kx, b[1]] : [b[0] + kx, b[1]];
        return `M${x0},${y0}L${a[0]},${a[1]}C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${b[0]},${b[1]}L${x1},${y1}`;
    }
    // rounded corners (orthogonal: square); horizontal runs hop crossed vertical lines (`crossing`)
    const r = curve === 'orthogonal' ? 0 : Math.min(cw, ch) * 0.9;
    const hop = hopRadius();
    const g = R().on('h37_hops') ? scene?.grid : undefined;
    const hops = !g ? [] : p.cells.filter((id) => g.cells.get(id)?.get(p.net) === (E | W) && crossing(g.cells.get(id)!))
        .map((id) => { const [hr, hc] = cellRC(id); return [(hc + 0.5) * cw, (hr + 0.5) * ch]; });
    let d = `M${pts[0][0]},${pts[0][1]}`;
    let cur = pts[0];
    const to = (x: number, y: number) => {
        const dir = Math.sign(x - cur[0]);
        if (dir && Math.abs(y - cur[1]) < 1e-6) {
            for (const [hx] of hops.filter(([hx, hy]) => Math.abs(hy - y) < 1e-6 && (hx - cur[0]) * dir > hop && (x - hx) * dir > hop)
                .sort((a, b) => (a[0] - b[0]) * dir)) {
                d += `L${hx - dir * hop},${y}A${hop},${hop} 0 0 ${dir > 0 ? 1 : 0} ${hx + dir * hop},${y}`;
            }
        }
        d += `L${x},${y}`;
        cur = [x, y];
    };
    for (let i = 1; i < pts.length - 1; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i], [cx, cy] = pts[i + 1];
        const l1 = Math.hypot(bx - ax, by - ay), l2 = Math.hypot(cx - bx, cy - by);
        const k = Math.min(r, l1 / 2, l2 / 2);
        const p1 = [bx - ((bx - ax) / (l1 || 1)) * k, by - ((by - ay) / (l1 || 1)) * k];
        const p2 = [bx + ((cx - bx) / (l2 || 1)) * k, by + ((cy - by) / (l2 || 1)) * k];
        to(p1[0], p1[1]);
        d += `Q${bx},${by} ${p2[0]},${p2[1]}`;
        cur = [p2[0], p2[1]];
    }
    const last = pts[pts.length - 1];
    to(last[0], last[1]);
    return d;
}

function hue(key: string): number {
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
    return h % 360;
}

// ---- render -------------------------------------------------------------------------------------
/** Canvas menu `when` keys: `unsaved`: Save; `tight`, `boxes`: checkmarks; `selected`: Re-arrange selected. */
function pageContext() {
    const tight = doc?.view.tight ?? style?.boxes.tight ?? true;
    const boxes = doc?.view.boxes ?? style?.boxes.enabled ?? true;
    document.body.setAttribute('data-vscode-context', JSON.stringify({ webviewSection: 'canvas', preventDefaultContextMenuItems: true,
        unsaved: settings.untitled, tight, boxes, selected: selected.size > 0, lean: isLeanView() }));
}

let sceneMemo: { key: string; scene: Scene; decisions: Decision[] } | undefined;
function render() {
    pageContext();
    if (!doc || !style) return;
    measure(style);
    applyColors(style);
    try {
        // S2: a redraw without a change of document, style, filters or debugging reuses the scene (selection,
        // hover, toolbar state)
        const key = JSON.stringify([text, styleText, excludeGlobs, outside(), settings.debugLayout]);
        if (sceneMemo?.key === key) { scene = sceneMemo.scene; decisions = sceneMemo.decisions; }
        else {
            const log: Decision[] = [];
            scene = buildScene(doc, style, excludes, outside(), debugOf(log));
            decisions = log;
            sceneMemo = { key, scene, decisions };
        }
        flagged = new Set(decisions.filter((d) => d.flag).map((d) => d.unit));
    } catch (e) {
        showError(`layout failed: ${(e as Error).message}`);
        return;
    }
    const sc = scene;
    const g = sc.grid;
    const grows = doc.view.arrange === 'grow';
    // pan by the anchor name's move (name cell: a `>> ` prefix shifts only the label start)
    if (anchor && placed && R().on('h30_action_anchor')) {
        const at = nameCell(sc, anchor.key);
        if (at) {
            if (anchor.at && (at[0] !== anchor.at[0] || at[1] !== anchor.at[1])) {
                svg.call(zoomer.translateBy, -(at[0] - anchor.at[0]) * cw, -(at[1] - anchor.at[1]) * ch);
            }
            anchor.at = at;
        }
    }
    const mode = doc.view.edges ?? style.edges.mode;
    const curve = doc.view.curve ?? style.edges.curve;
    const gs = glyphSet(style);
    for (const k of [...selected]) if (!sc.vg.nodes.has(k)) selected.delete(k);

    root.selectAll('*').remove();
    root.attr('class', `root mode-${mode}`).style('font-family', style.font.family).style('font-size', `${style.font.size}px`);

    if (!g.labels.length) {
        root.append('text').attr('class', 'empty').attr('x', 0).attr('y', ch)
            .text(busy ? 'building...' : doc.view.seeds.length
                ? 'nothing on screen: the seeds are hidden, in an excluded folder, or not resolved yet (Show all, Options > Folders, Refresh)'
                : 'empty view: right click a function > gaffy > New View...');
    }

    // frames: hue fill (optional), vector rectangles
    const gf = root.append('g').attr('class', 'frames');
    for (const f of g.frames) {
        const x = X(f.c0 + 0.5), y = Y(f.r0 + 0.5), w = X(f.c1 - f.c0), h = Y(f.r1 - f.r0);
        if (style.boxes.fill === 'hue') {
            gf.append('rect').attr('class', 'fill').attr('x', x).attr('y', y).attr('width', w).attr('height', h).attr('rx', 4)
                .style('fill', `hsl(${hue(f.box.key)}, 55%, 50%)`).style('fill-opacity', style.boxes.alpha);
        }
        if (mode === 'vector') {
            const line = style.boxes.line;
            const dash = line === 'dashed' ? '6 4' : line === 'dotted' ? '1.5 3' : null;
            const rx = line === 'solid' || line === 'double' ? 2 : 6;
            gf.append('rect').attr('class', 'frame').attr('x', x).attr('y', y).attr('width', w).attr('height', h).attr('rx', rx).attr('stroke-dasharray', dash);
            if (line === 'double') gf.append('rect').attr('class', 'frame').attr('x', x + 3).attr('y', y + 3).attr('width', w - 6).attr('height', h - 6).attr('rx', rx);
        }
    }

    const ge = root.append('g').attr('class', 'edges');
    if (mode === 'glyph') {
        const sy = Math.max(1, style.font.lineHeight / 1.15);
        const cells: { r: number; c: number; t: string }[] = [];
        charRows(g, gs, true, false).forEach((row, r) => row.forEach((t, c) => { if (t !== ' ') cells.push({ r, c, t }); }));
        ge.selectAll('text').data(cells).join('text')
            .attr('class', (d) => (g.kinds?.get(cellId(d.r, d.c)) === 'sorry' ? 'sorry' : null))
            .attr('transform', (d) => `translate(${d.c * cw},${(d.r + 0.5) * ch})${VERTICAL.has(d.t) ? ` scale(1,${sy})` : ''}`)
            .text((d) => d.t);
    } else if (curve === 'orthogonal') {
        for (const [net, d] of maskPaths(g)) ge.append('path').attr('class', 'net').attr('data-net', net).attr('d', d);
        // implicit (dotted), cross-language (dash-dot) and Lean sorry calls: whole paths; maskPaths skips their cells
        for (const p of g.paths) if (!p.fallback && (implicitOf(p) || viaOf(p) || sorryOf(p))) ge.append('path').attr('class', edgeClass(p)).attr('d', curvePath(p, 'orthogonal'));
        for (const m of g.marks) {
            if (m.role === 'part' || ((m.role === 'arrowE' || m.role === 'arrowW') && m.ch !== '>' && m.ch !== '<')) partMark(ge, m.col, m.row, m.ch);
            else arrowhead(ge, m.col + 0.5, m.row + 0.5, m.role === 'arrowE' ? 1 : m.role === 'arrowW' ? -1 : 0);
        }
    } else {
        for (const p of g.paths) {
            if (p.fallback) continue;
            ge.append('path').attr('class', edgeClass(p)).attr('data-from', p.from).attr('data-to', p.to).attr('d', curvePath(p, curve));
            if (style.edges.arrow) {
                const [x, y] = p.pts[p.pts.length - 1];
                const part = partOf(p);
                if (part && p.arrive === 'E') partMark(ge, x - (part === 'type' ? 1 : 2), y - 0.5, part === 'type' ? ':' : ':=');
                else arrowhead(ge, x - (p.arrive === 'E' ? 0.5 : -0.5), y, p.arrive === 'E' ? 1 : -1);
            }
        }
    }
    // unrouted calls: dashed, on top, with arrowhead
    for (const p of g.paths.filter((q) => q.fallback)) {
        ge.append('path').attr('class', 'net fallback').attr('d', `M${p.pts.map(([x, y]) => `${X(x)},${Y(y)}`).join('L')}`);
        const [x, y] = p.pts[p.pts.length - 1];
        arrowhead(ge, x - (p.arrive === 'E' ? 0.5 : -0.5), y, p.arrive === 'E' ? 1 : -1);
    }
    root.append('g').attr('class', 'overlay');

    // call hit paths (wide, transparent): click selects all calls through the cell (forks, merges), Shift
    // toggles; double click isolates
    root.append('g').attr('class', 'hits').selectAll('path').data(g.paths).join('path')
        .attr('d', (p) => callD(p))
        .attr('data-vscode-context', (p) => JSON.stringify(isStub(p.to)
            ? { webviewSection: 'canvas', preventDefaultContextMenuItems: true }
            : { webviewSection: 'edge', key: p.from, to: p.to, preventDefaultContextMenuItems: true }))
        .on('mousemove', (ev: MouseEvent, p) => highlightCalls(callsAt(ev, p)))
        .on('mouseleave', () => highlight(focusKey))
        .on('click', (ev: MouseEvent, p) => {
            ev.stopPropagation();
            // marker-row elbow opens its side, as `>` does; lines only select; arrowheads close (below)
            if (isStub(p.to)) { markerClick(p.from, 'down'); return; }
            const hit = callsAt(ev, p).map(callKey);
            if (ev.shiftKey) {
                const all = hit.every((x) => selCalls.has(x));
                for (const x of hit) all ? selCalls.delete(x) : selCalls.add(x);
            } else selCalls = new Set(hit);
            highlight(focusKey);
            toolbar();
            status();
        })
        .on('dblclick', (ev: MouseEvent, p) => {
            ev.stopPropagation();
            if (isStub(p.to)) return;
            const hit = callsAt(ev, p);
            const sel = hit.some((c) => selCalls.has(callKey(c))) ? [...selCalls].map(unkey) : hit;
            isolateCalls(sel);
        })
        .append('title').text((p) => (isStub(p.to) ? markerTitle(p.from, 'down') : callTitle(p)));

    // arrowhead hits (one layer at a time): arrowhead cell + blank before the name; closes the target level
    if (grows) {
        const heads = [...g.arrowTo].map(([id, to]) => {
            const [r, c] = cellRC(id);
            const p = sc.placement.pos.get(to);
            const into = !!p && c < p.col;                    // `─> name` (from the left) or `name <─` (at its end)
            return { r, c0: into ? c : c - 1, to, cell: id, act: closingOf(sc, to, id) };
        }).filter((h) => h.act && !isStub(h.to));
        root.append('g').attr('class', 'arrowhits').selectAll('rect').data(heads).join('rect')
            .attr('x', (h) => h.c0 * cw).attr('y', (h) => h.r * ch).attr('width', 2 * cw).attr('height', ch).attr('rx', 2)
            .on('mouseenter', (_ev, h) => highlightCalls(sc.grid.paths.filter((q) => q.to === h.to && q.cells.includes(h.cell))))
            .on('mouseleave', () => highlight(focusKey))
            .on('click', (ev: MouseEvent, h) => { ev.stopPropagation(); h.act!.run(); })
            .append('title').text((h) => h.act!.title);
    }

    // labels
    const gl = root.append('g').attr('class', 'labels');
    const nodes = gl.selectAll<SVGGElement, LabelSpan>('g').data(g.labels.filter((l) => l.kind === 'node' && !isStub(l.key))).join('g')
        .attr('class', (d) => labelClass(d))
        .attr('transform', (d) => `translate(${d.col * cw},${d.row * ch})`)
        .attr('data-vscode-context', (d) => JSON.stringify({
            webviewSection: sc.vg.nodes.get(d.key)?.collapsed ? 'collapsed' : 'node',
            key: d.key, unit: vertexUnit(d.key), oneLayer: grows, lean: d.key.startsWith('lean:'), preventDefaultContextMenuItems: true,
        }));
    nodes.append('rect').attr('class', 'hit').attr('x', -2).attr('y', 0).attr('width', (d) => d.text.length * cw + 4).attr('height', ch).attr('rx', 2);
    nodes.append('text').attr('y', ch / 2).each(function (d) {
        const dec = sc.decor.get(d.key) ?? { pre: '', post: '' };
        const base = d.text.slice(dec.pre.length, d.text.length - dec.post.length);
        const t = select(this);
        if (dec.pre) {
            t.append('tspan').attr('class', `${markerLive(d.key, 'up') ? 'twisty' : 'twisty off'}${markerUnknown(d.key, 'up') ? ' unknown' : ''}`).text(dec.pre)
                .on('click', (ev: MouseEvent) => { ev.stopPropagation(); markerClick(d.key, 'up'); })
                .append('title').text(markerTitle(d.key, 'up'));
        }
        t.append('tspan').text(base);
        // Lean type symbols after the name (scene typeSymbols): a click opens the type's declaration
        const syms = dec.types ?? [];
        const symText = syms.map((x) => ` ${x.text}`).join('');
        const tag = syms.length && dec.post.endsWith(symText) ? dec.post.slice(0, dec.post.length - symText.length) : dec.post;
        if (tag) t.append('tspan').text(tag);
        if (tag !== dec.post) for (const x of syms) {
            t.append('tspan').text(' ');
            const sp = t.append('tspan').attr('class', x.key ? 'tysym' : 'tysym more').text(x.text);
            const q = x.key ? sc.graph.nodes[x.key]?.qual ?? x.text : '';
            sp.append('title').text(x.key ? `${q}: a ${sc.graph.nodes[x.key]?.leanField ? 'field' : 'type'} it uses; click: its declaration` : 'more types and fields');
            if (x.key) sp.on('mousedown', (ev: MouseEvent) => ev.stopPropagation())
                .on('click', (ev: MouseEvent) => { ev.stopPropagation(); api.postMessage({ type: 'openAt', key: x.key }); });
        }
    });
    // hover card in place of a native title: language-server signature, parameters stacked, then tooltip lines
    nodes
        .on('mouseenter.card mousemove.card', (ev: MouseEvent, d) => { if (!dragging) (onName(ev, d) ? cardShow(ev, d) : cardHide()); })
        .on('mouseleave.card', () => cardHideSoon());
    nodes
        .on('click', (ev: MouseEvent, d) => {
            ev.stopPropagation();
            if (ev.shiftKey) { selected.has(d.key) ? selected.delete(d.key) : selected.add(d.key); }
            else { selected = new Set([d.key]); selCalls.clear(); api.postMessage({ type: 'open', key: d.key }); }
            setFocus(d.key);
            toolbar();
            status();
        })
        .on('dblclick', (ev: MouseEvent, d) => {
            ev.stopPropagation();
            if (sc.vg.nodes.get(d.key)?.collapsed) { why('expand', { key: d.key }); anchorAt(d.key); commit((x) => { x.view.collapsed = x.view.collapsed.filter((c) => c !== d.key); }); }
            else if (grows) toggleSides(d.key);
        })
        .on('mouseenter', (_ev, d) => highlight(d.key))
        .on('mouseleave', () => highlight(focusKey));
    nodes.call(dragUnit((d) => vertexUnit(d.key)) as any);

    // `└─>>` marker rows: the second `>` (elbow: path above); opens or restores the side below
    root.append('g').attr('class', 'markers').selectAll('text').data(g.markers).join('text')
        .attr('class', 'marker')
        .attr('x', (m) => m.col * cw).attr('y', (m) => (m.row + 0.5) * ch)
        .text((m) => m.text)
        .attr('class', (m) => `${markerLive(m.key, m.side) ? 'marker' : 'marker off'}${markerUnknown(m.key, m.side) ? ' unknown' : ''}`)
        .on('click', (ev: MouseEvent, m) => { ev.stopPropagation(); markerClick(m.key, m.side); })
        .append('title').text((m) => markerTitle(m.key, m.side));

    // frame headers
    const gh = root.append('g').attr('class', 'heads');
    const heads = gh.selectAll<SVGGElement, LabelSpan>('g').data(g.labels.filter((l) => l.kind === 'box')).join('g')
        .attr('class', (d) => `head${doc!.view.lock[d.key] ? ' locked' : ''}${flagged.has(d.key) || flagged.has(`block:${d.key.slice(4)}`) ? ' flagged' : ''}`)
        .attr('transform', (d) => `translate(${d.col * cw},${d.row * ch})`)
        .attr('data-vscode-context', (d) => JSON.stringify({
            webviewSection: 'box', key: d.key.slice(4), unit: d.key, preventDefaultContextMenuItems: true,
        }));
    heads.append('rect').attr('class', 'hit').attr('x', -cw).attr('y', 0).attr('width', (d) => (d.text.length + 2) * cw).attr('height', ch);
    heads.append('text').attr('y', ch / 2).text((d) => d.text);
    heads.append('title').text((d) => `${d.text}\nclick select its functions (Delete removes them) · drag to move · double click to collapse${doc!.view.lock[d.key] ? ' · locked' : ''}`);
    // header click: select the box's functions
    heads.on('click', (ev: MouseEvent, d) => {
        ev.stopPropagation();
        const members = unitMembers(sc, d.key).filter((k) => !isStub(k) && sc.vg.nodes.has(k));
        if (ev.shiftKey) for (const k of members) selected.add(k);
        else { selected = new Set(members); selCalls.clear(); }
        setFocus(focusKey);
        toolbar();
        status();
    });
    heads.on('dblclick', (ev: MouseEvent, d) => {
        ev.stopPropagation();
        why('collapse', { key: d.key.slice(4) });
        commit((x) => { if (!x.view.collapsed.includes(d.key.slice(4))) x.view.collapsed.push(d.key.slice(4)); });
    });
    heads.call(dragUnit((d) => d.key) as any);

    root.append('g').attr('class', 'drag');
    // background click: clear selection (not Shift+click, not a selection window's end)
    svg.on('click', (ev: MouseEvent) => {
        if (bandEnded || ev.shiftKey) { bandEnded = false; return; }
        selected.clear(); selCalls.clear(); optsOpen = false; toolbar(); setFocus(undefined);
    });
    if (!placed) placeView();
    highlight(focusKey);
    toolbar();
    if (dbg.open && !settings.debugLayout) dbg.open = false;
    if (dbg.open) dbg.render(); else select('#dbg').classed('on', false);
    status();
    setTimeout(afterRender, 0);
}

/**
 * Commits after a render:
 * 1. adopt: the new tree parent of a moved function whose callers just opened takes its offset (`prev()`
 *    lands right above `└─> fun()`).
 * 2. settle: saves the drawn offsets (`Scene.offsets`) once per document text, ≤ 3 times in a row; other
 *    changes reset the count.
 * Frozen view (`settings.held`): neither; the drawn picture still settles.
 */
let settledFor = '';
let settleStreak = 0;
let adopt: { key: NodeKey; renders: number } | undefined;
function afterRender() {
    // frozen, or rules switched off (layout debugging): nothing written
    if (!doc || !scene || !style || dragging || settings.held) return;
    const sc = scene;
    if (adopt) {
        const k = adopt.key;
        const p = sc.placement.blockOf.get(k)?.L.parent.get(k);
        const off = doc.view.offset[k];
        if (p && off && !doc.view.offset[p] && !doc.view.lock[p] && !doc.view.lock[k] && sc.rev.opener.get(p)?.by === k) {
            adopt = undefined;
            cause = { event: 'auto', fn: 'afterRender:adopt', args: { from: k, to: p } };
            commit((x) => { x.view.offset[p] = off; delete x.view.offset[k]; });
            return;
        }
        if (++adopt.renders > 6) adopt = undefined;      // no caller became its parent: handover dropped
    }
    if (text === settledFor || settleStreak >= R().p('h35_save_what_is_drawn', 'saves')) return;
    settledFor = text;
    if (sc.offsets === doc.view.offset) { settleStreak = 0; return; }
    settleStreak++;
    const settled = structuredClone(sc.offsets);
    cause = { event: 'auto', fn: 'afterRender:settle', args: { round: settleStreak } };
    commit((x) => { x.view.offset = settled; });
}

const VERTICAL = new Set('│├┤┌┐└┘┬┴┼|+`┊:');

/** Path data of one call in the current edge style. */
function callD(p: EdgePath): string {
    const curve = doc!.view.curve ?? style!.edges.curve;
    const vector = (doc!.view.edges ?? style!.edges.mode) === 'vector';
    return vector && curve !== 'orthogonal' ? curvePath(p, curve) : `M${p.pts.map(([x, y]) => `${X(x)},${Y(y)}`).join('L')}`;
}

/** Caller and called of a drawn call (paths run in call direction). */
function asCall(p: { from: NodeKey; to: NodeKey }): { caller: NodeKey; called: NodeKey } {
    return { caller: p.from, called: p.to };
}

/** Binding layer of a cross-language call (`pybind11: src/ext.cpp:42`), from the stored edge. */
function viaOf(p: { from: NodeKey; to: NodeKey }): string | undefined {
    return doc?.graph.edges.find((e) => e.from === p.from && e.to === p.to)?.via;
}

/** Implicit-call kind (construction, instance call), from the stored edge. */
function implicitOf(p: { from: NodeKey; to: NodeKey }): string | undefined {
    return doc?.graph.edges.find((e) => e.from === p.from && e.to === p.to)?.implicit;
}

/** Lean uses (Options > Lean uses, toolbar): what each choice draws. */
const LEAN_USES = {
    source: 'Source references: constants named in each declaration\'s source text, from the .ilean files of lake build. A reference before the declaration\'s := counts as statement, after it as proof.',
    kernel: 'Kernel terms: constants in each declaration\'s checked statement and proof term, from the .olean files of lake build (Lean worker, setting gaffy.leanKernel), including lemmas chosen by tactics. Excludes instances, class projections, generated constants and Lean core.',
};

const isLeanView = () => !!doc && Object.keys(doc.graph.nodes).some((k) => k.startsWith('lean:'));

/** Lean: part of the user's declaration a use sits in. */
function partOf(p: { from: NodeKey; to: NodeKey }): 'type' | 'value' | undefined {
    const part = doc?.graph.edges.find((e) => e.from === p.from && e.to === p.to)?.part;
    return part === 'type' || part === 'value' ? part : undefined;
}

/** Lean: use of a declaration with sorry at or below it. */
function sorryOf(p: { from: NodeKey; to: NodeKey }): boolean {
    const s = doc?.graph.nodes[p.to]?.proof;
    return s === 'sorry' || s === 'depends';
}

/** Path class: cross-language dash-dot, implicit dotted, Lean sorry in the sorry color. */
const edgeClass = (p: { from: NodeKey; to: NodeKey }) => (viaOf(p) ? 'net bridge' : implicitOf(p) ? 'net implicit' : sorryOf(p) ? 'net sorry' : 'net');

/** Tooltip line of an implicit call. */
function implicitTitle(kind: string | undefined, called: NodeKey): string {
    if (kind === 'construction') return '\nimplicit: runs when the class is constructed';
    if (kind === 'instance call') {
        return scene!.graph.nodes[called]?.name === 'forward'
            ? '\nimplicit: an instance called, nn.Module.__call__ runs forward'
            : '\nimplicit: an instance called runs __call__';
    }
    return '';
}

/** Tooltip lines of a Lean use: part, sorry below. */
function leanTitle(p: { from: NodeKey; to: NodeKey }): string {
    const part = partOf(p);
    const s = scene!.graph.nodes[p.to]?.proof;
    return (part === 'type' ? '\n`:` used in the statement (type)' : part === 'value' ? '\n`:=` used in the proof (value)' : '')
        + (s === 'sorry' ? '\nsorry in its proof' : s === 'depends' ? '\nsorry below it' : '');
}

function callTitle(p: EdgePath): string {
    const { caller, called } = asCall(p);
    const lean = caller.startsWith('lean:');
    const name = (k: NodeKey) => visible(lean ? scene!.graph.nodes[k]?.qual ?? k : scene!.graph.nodes[k]?.name ?? k);
    if (lean) return `${name(caller)} uses ${name(called)}${leanTitle({ from: caller, to: called })}\nclick select · double click: show only what lies below · right click: more`;
    const via = viaOf(p);
    return `${name(caller)}() → ${name(called)}()${via ? `\nacross languages, via ${via}` : ''}${implicitTitle(implicitOf(p), called)}\nclick select · double click: show only what lies below · right click: more`;
}

/** Open side of a vertex: its `open` entry, else a seed's traversal side. */
function sideOf(k: NodeKey): OpenSide | undefined {
    return doc!.view.open?.[k] ?? (doc!.view.seeds.includes(k) ? seedSide(doc!.view.direction) : undefined);
}

/** Drawn open sides: `sideOf` within the allowed sides (seeds: both; others: reveal side). */
function effSide(k: NodeKey): OpenSide {
    return within(sideOf(k), scene?.rev.allowed.get(k) ?? 'both');
}

/** [col, row] of a vertex name's first character: label start + `>> ` prefix. */
function nameCell(sc: Scene, k: NodeKey): [number, number] | undefined {
    const p = sc.placement.pos.get(k);
    return p ? [p.col + (sc.decor.get(k)?.pre.length ?? 0), p.row] : undefined;
}

/** Pins `k`'s name to its screen position through the next layouts. */
function anchorAt(k: NodeKey) {
    anchor = { key: k, at: scene ? nameCell(scene, k) : undefined };
}

/** Double click (one layer at a time): close both sides, else open those with more. */
function toggleSides(k: NodeKey) {
    why('toggleSides', { key: k });
    if (effSide(k) !== 'none') { anchorAt(k); commit((x) => { x.view.open = { ...(x.view.open ?? {}), [k]: 'none' }; }); }
    else for (const s0 of ['down', 'up'] as const) if (scene!.hasMore(k, s0)) setSide(k, s0, true);
}

/**
 * Opens or closes a vertex side; missing data: language server query.
 * `restore`: also unhides that side's neighbors and cut calls.
 */
function setSide(k: NodeKey, side: 'up' | 'down', on: boolean, restore = false) {
    if (!doc || !scene || doc.view.arrange !== 'grow') return;   // full layout: call depths determine sides
    why('setSide', { key: k, side, on, restore });
    anchorAt(k);
    // moved function opening its callers: new tree parent takes its offset (afterRender adopt)
    if (on && side === 'up' && doc.view.offset[k] && R().on('h34_offset_handover')) adopt = { key: k, renders: 0 };
    settleStreak = 0;
    const cur = effSide(k);
    const up = side === 'up' ? on : opens(cur, 'up');
    const down = side === 'down' ? on : opens(cur, 'down');
    const next: OpenSide = up && down ? 'both' : up ? 'up' : down ? 'down' : 'none';
    const nb = new Set(doc.graph.edges.filter((e) => (side === 'down' ? e.from === k : e.to === k)).map((e) => (side === 'down' ? e.to : e.from)));
    commit((x) => {
        x.view.open = { ...(x.view.open ?? {}), [k]: next };
        if (!restore) return;
        x.view.hidden = x.view.hidden.filter((h) => !nb.has(h));
        const cut = (x.view.cut ?? []).filter(([a, b]) => !(side === 'down' ? a === k : b === k));
        if (cut.length) x.view.cut = cut; else delete x.view.cut;
    });
    const ex = doc.explored?.[k];
    const dir = side === 'down' ? 'out' : 'in';
    if (on && ex !== dir && ex !== 'both') api.postMessage({ type: 'expand', key: k, dir });
}

/** `side` of `k` opens: one layer at a time, direction rule permitting. */
const opensHere = (k: NodeKey, side: 'up' | 'down') => doc?.view.arrange === 'grow' && opens(scene?.rev.allowed.get(k), side);
/** Marker active: opens its side (one layer at a time) or restores hidden neighbors (both layouts). */
const markerLive = (k: NodeKey, side: 'up' | 'down') => opensHere(k, side) || !!scene?.hiddenOn(k, side).length;
/** Marker of a side not fetched yet only (no known neighbor off screen): drawn dim; a click fetches and opens it. */
const markerUnknown = (k: NodeKey, side: 'up' | 'down') => !!scene?.unknown(k, side) && !scene.hasMore(k, side) && !scene.hiddenOn(k, side).length;

/**
 * Marker (`>> `, `└─>>` row) click: opens an allowed side with its removed content (one layer at a time),
 * else restores the side's hidden neighbors and removed calls.
 */
function markerClick(k: NodeKey, side: 'up' | 'down') {
    why('markerClick', { key: k, side });
    if (opensHere(k, side)) { setSide(k, side, true, true); return; }
    restoreHidden(k, side);
}

/**
 * Unhides `k`'s hidden neighbors on one side, the hidden functions on their seed paths (else unreachable),
 * and the removed calls between; `k` stays anchored; farther hidden functions keep their marker.
 */
function restoreHidden(k: NodeKey, side: 'up' | 'down') {
    if (!scene || !doc) return;
    why('restoreHidden', { key: k, side });
    const back = scene.hiddenOn(k, side);
    if (!back.length) return;
    const show = new Set([...back, ...back.flatMap((b) => scene!.hiddenPath(b))]);
    anchorAt(k);
    commit((x) => {
        x.view.hidden = x.view.hidden.filter((h) => !show.has(h));
        const cut = (x.view.cut ?? []).filter(([a, b]) => !(side === 'down' ? a === k && show.has(b) : b === k && show.has(a)));
        if (cut.length) x.view.cut = cut; else delete x.view.cut;
    });
}

function markerTitle(k: NodeKey, side: 'up' | 'down'): string {
    const who = side === 'up' ? 'callers' : 'calls';
    const n = scene?.hiddenOn(k, side).length ?? 0;
    if (markerUnknown(k, side)) return `${who} not fetched yet: click to fetch and show them`;
    if (opensHere(k, side)) return `show ${who} hidden calls`;
    if (n) return `${n} hidden or removed ${who}: show`;
    return 'more beyond call depth';
}

/**
 * Level an arrowhead into `to` closes: `to`'s callers side when it revealed the caller (`to` stays), else the
 * calls side of the caller that revealed `to` (that caller stays); otherwise `to`'s callers side when open.
 */
function closingOf(sc: Scene, to: NodeKey, cell: number): { run: () => void; title: string } | undefined {
    const callers = [...new Set(sc.grid.paths.filter((q) => q.to === to && q.cells.includes(cell)).map((q) => q.from))];
    const op = (k: NodeKey) => sc.rev.opener.get(k);
    const name = (k: NodeKey) => visible(sc.graph.nodes[k]?.name ?? k);
    const up = () => ({ run: () => setSide(to, 'up', false), title: `close the callers of ${name(to)}()` });
    if (opens(effSide(to), 'up') && callers.some((c) => op(c)?.by === to && op(c)?.side === 'up')) return up();
    const by = op(to);
    if (by?.side === 'down' && callers.includes(by.by) && opens(effSide(by.by), 'down')) {
        return { run: () => setSide(by.by, 'down', false), title: `close the calls of ${name(by.by)}()` };
    }
    if (opens(effSide(to), 'up')) return up();
    const c = callers.find((x) => opens(effSide(x), 'down'));
    return c ? { run: () => setSide(c, 'down', false), title: `close the calls of ${name(c)}()` } : undefined;
}

const unkey = (k: string) => { const [from, to] = k.split('\u0000'); return { from, to }; };

/** Calls through the grid cell under the pointer, else the hit path alone (curved styles). */
function callsAt(ev: MouseEvent, p: EdgePath): EdgePath[] {
    const t = (root.node() as SVGGElement).getScreenCTM();
    if (!t) return [p];
    const pt = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(t.inverse());
    const id = cellId(Math.floor(pt.y / ch), Math.floor(pt.x / cw));
    const at = scene!.grid.paths.filter((q) => !isStub(q.to) && q.cells.includes(id));
    return at.length ? at : [p];
}

function highlightCalls(ps: { from: NodeKey; to: NodeKey }[]) {
    const ov = root.select('.overlay');
    ov.selectAll('path.hl').remove();
    const want = new Set(ps.map(callKey));
    for (const q of scene!.grid.paths) if (want.has(callKey(q))) ov.append('path').attr('class', 'hl').attr('d', callD(q));
}

/** Keeps each call's caller and the drawn graph below its called; hides the rest. */
function isolateCalls(calls: { from: NodeKey; to: NodeKey }[]) {
    if (!calls.length) return;
    why('isolateCalls', { calls: calls.length });
    const keep = new Set<NodeKey>();
    for (const c of calls) { keep.add(c.from); for (const k of reachDrawn(c.to, 'down')) keep.add(k); }
    selCalls.clear();
    isolate(keep, calls[0].from);
}

/** Vertices reachable in the drawn graph below (`down`) or above (`up`) `start`. */
function reachDrawn(start: NodeKey, dir: 'up' | 'down'): Set<NodeKey> {
    const sc = scene!;
    const out = new Set([start]);
    const q = [start];
    while (q.length) {
        const k = q.pop()!;
        const next = dir === 'down' ? (sc.drawn.out.get(k) ?? []).map((e) => e.to) : (sc.drawn.inc.get(k) ?? []).map((e) => e.from);
        for (const n of next) if (!out.has(n)) { out.add(n); q.push(n); }
    }
    return out;
}

/** Hides all but `keep` and its seed paths; anchors `pin`, else the focus, else a kept function. */
function isolate(keep: Set<NodeKey>, pin?: NodeKey) {
    why('isolate', { keep: keep.size, pin });
    const all = withPath(keep);
    const at = [pin, focusKey, ...keep].find((k) => k && keep.has(k) && scene!.placement.pos.has(k));
    if (at) anchorAt(at);
    hide([...scene!.vg.nodes.keys()].filter((x) => !all.has(x)));
}

/**
 * Hides functions except seeds and the vertices standing for them (a collapsed container holding a seed), the roots
 * of every reveal; right click > Remove Seed drops a seed.
 */
function hide(keys: NodeKey[]) {
    why('hide', { keys: keys.length });
    const seeds = new Set([...doc!.view.seeds, ...(scene?.seeds ?? [])]);
    const drop = keys.filter((k) => !seeds.has(k));
    if (drop.length) commit((x) => { for (const s of drop) if (!x.view.hidden.includes(s)) x.view.hidden.push(s); });
}

/** One layer at a time: `keep` plus its opener chains from the seeds, so it stays reachable. */
function withPath(keep: Set<NodeKey>): Set<NodeKey> {
    const out = new Set(keep);
    if (doc!.view.arrange !== 'grow') return out;
    for (const k of keep) for (let o = scene!.rev.opener.get(k); o && !out.has(o.by); o = scene!.rev.opener.get(o.by)) out.add(o.by);
    return out;
}

function popcount(m: number) { let n = 0; while (m) { n += m & 1; m >>= 1; } return n; }

/** Lean part mark (`:`, `=`, `:=`) at a cell: text over a background rectangle hiding the line below. */
function partMark(gr: { append: (name: string) => any }, col: number, row: number, text: string) {
    gr.append('rect').attr('class', 'partbg').attr('x', col * cw).attr('y', row * ch + ch * 0.15).attr('width', text.length * cw).attr('height', ch * 0.7);
    gr.append('text').attr('class', 'part').attr('transform', `translate(${col * cw},${(row + 0.5) * ch})`).text(text);
}

function arrowhead(gr: { append: (name: string) => any }, cx: number, cy: number, dir: number) {
    if (!dir) return;
    const x = cx * cw, y = cy * ch, a = ch * 0.22;
    gr.append('path').attr('class', 'arrow')
        .attr('d', dir > 0 ? `M${x - a},${y - a}L${x + a},${y}L${x - a},${y + a}Z` : `M${x + a},${y - a}L${x - a},${y}L${x + a},${y + a}Z`);
}

function labelClass(d: LabelSpan): string {
    const sc = scene!;
    const v = sc.vg.nodes.get(d.key);
    const cls = ['label'];
    if (sc.seeds.has(d.key)) cls.push('seed');
    else if (sc.paths.has(d.key)) cls.push('between');
    if (v?.collapsed) cls.push('collapsed');
    if (v?.node?.external) cls.push('external');
    if (v?.node?.proof === 'sorry' || v?.node?.proof === 'depends') cls.push('sorry');
    if (doc!.view.lock[vertexUnit(d.key)]) cls.push('locked');
    if (flagged.has(vertexUnit(d.key))) cls.push('flagged');
    if (selected.has(d.key)) cls.push('sel');
    if (d.key === focusKey) cls.push('focus');
    return cls.join(' ');
}

// ---- hover card ----------------------------------------------------------------------------------
/** Language-server hover code per vertex (null: none), asked once per session (host `hover`). */
const hoverText = new Map<NodeKey, string | null>();
/** Lean hover extras per vertex: external constants used, hidden from the view (type, value). */
/** Lean hover data: keyword as written, statement LaTeX and reading, docstring, constants used per group. */
interface LeanHover {
    keyword?: string; tex?: string; en?: string; doc?: string;
    /** Statement being computed on demand (lean.ts `texOf`): the card comes again when it is done. */
    pending?: boolean;
    /** A theorem stated by name (GaffyTex.byName): the propositions it points to; the card shows the source. */
    named?: string[];
    deps?: { group: string; own: boolean; type: string[]; value: string[]; more: number }[];
}
const hoverLean = new Map<NodeKey, LeanHover>();
/** Names per dependency line on the card. */
const DEPS_SHOWN = 24;
let card: { key: NodeKey; d: LabelSpan; x: number; y: number; top: number } | undefined;
let cardTimer: ReturnType<typeof setTimeout> | undefined;
let cardNext: { d: LabelSpan; x: number; y: number; top: number } | undefined;   // card waiting for CARD_DELAY
// preview pages (scripts/preview.mjs) show the card at once, so a screenshot taken on load holds it
const CARD_DELAY = (window as unknown as { gaffyPreview?: boolean }).gaffyPreview ? 0 : 350;

/** Pointer on the function name, past the `>> ` of callers off screen (that marker has its own title). */
/** Pointer on the name: past the `>>` marker, before the tag and type symbols. */
function onName(ev: MouseEvent, d: LabelSpan): boolean {
    const dec = scene?.decor.get(d.key);
    const c = rootPoint(ev)[0] / cw - d.col;
    return c >= (dec?.pre.length ?? 0) && c < d.text.length - (dec?.post.length ?? 0);
}

function cardShow(ev: MouseEvent, d: LabelSpan) {
    // the label's rectangle on screen: the card opens below it (above when no room), not over the graph at the pointer
    const r = ((ev.target as Element | null)?.closest?.('.labels g') as Element | null)?.getBoundingClientRect();
    cardOpen(d, r ? { x: r.left, y: r.bottom, top: r.top } : { x: ev.clientX, y: ev.clientY, top: ev.clientY });
}

/** Card of the label drawn for `key`, at its current place (after a drag: the label where it dropped). */
function cardAgain(key: NodeKey) {
    const g = root.select('.labels').selectAll<SVGGElement, LabelSpan>('g').filter((x) => x.key === key);
    const r = g.node()?.getBoundingClientRect();
    if (r) cardOpen(g.datum(), { x: r.left, y: r.bottom, top: r.top });
}

function cardOpen(d: LabelSpan, at: { x: number; y: number; top: number }) {
    if (card?.key === d.key) return;
    if (cardNext?.d.key === d.key) return;
    cardHide();
    cardNext = { d, ...at };
    const open = () => {
        const n = cardNext;
        cardTimer = undefined;
        cardNext = undefined;
        if (!n) return;
        card = { key: n.d.key, d: n.d, x: n.x, y: n.y, top: n.top };
        if (!hoverText.has(n.d.key)) { hoverText.set(n.d.key, ''); api.postMessage({ type: 'hover', key: n.d.key }); }
        cardRender();
    };
    if (CARD_DELAY) cardTimer = setTimeout(open, CARD_DELAY); else open();
}
/** Hides the card unless the pointer moves onto it within 250 ms (its copy buttons). */
let cardHideTimer: ReturnType<typeof setTimeout> | undefined;
function cardHideSoon() {
    clearTimeout(cardHideTimer);
    cardHideTimer = setTimeout(() => { if (!select<HTMLDivElement, unknown>('#hovercard').node()?.matches(':hover')) cardHide(); }, 250);
}
function cardHide() {
    clearTimeout(cardHideTimer);
    clearTimeout(cardTimer);
    cardTimer = undefined;
    cardNext = undefined;
    card = undefined;
    select('#hovercard').style('display', 'none');
}

type Run = { t: string; c?: 'kw' | 'fn' | 'param' | 'type' };
const KEYWORDS = new Set(['def', 'async', 'function', 'class', 'method', 'property', 'variable', 'static', 'const', 'inline', 'virtual', 'constexpr',
    'export', 'public', 'private', 'protected', 'fn', 'pub', 'func', 'fun', 'void', '__global__', '__device__', '__host__', 'constructor']);

/** Words of a signature head or tail: keywords and `(kind)` tags as keywords, other words as types. */
function words(text: string): Run[] {
    return text.split(/(\s+|[()<>[\],:*&|=]|->)/).filter(Boolean).map((w) => (KEYWORDS.has(w) ? { t: w, c: 'kw' } : /^\w[\w.:@]*$/.test(w) ? { t: w, c: 'type' } : { t: w }));
}

/** One parameter: `name: Type = default`, else C-like `Type name`; `self`, `*args` as names. */
function paramRuns(p: string): Run[] {
    const s = p.trim();
    const eq = s.search(/(?<![=!<>])=(?!=)/);
    const head = eq >= 0 ? s.slice(0, eq).trim() : s, dflt = eq >= 0 ? ` ${s.slice(eq)}` : '';
    const colon = /(^|[^:]):(?!:)/.exec(head);
    if (colon) {
        const name = head.slice(0, colon.index + colon[1].length).trim(), type = head.slice(colon.index + colon[0].length).trim();
        return [{ t: name, c: 'param' }, { t: ': ' }, ...words(type), ...(dflt ? [{ t: dflt }] : [])];
    }
    const m = /^(.*?)\s*([*&]*)\s*\b([A-Za-z_]\w*)$/.exec(head);
    if (m && m[1]) return [...words(m[1]), { t: m[2] ? ` ${m[2]}` : ' ' }, { t: m[3], c: 'param' }, ...(dflt ? [{ t: dflt }] : [])];
    return [{ t: head, c: /^\*{0,2}\w+$/.test(head) ? 'param' : 'type' }, ...(dflt ? [{ t: dflt }] : [])];
}

/**
 * Signature lines from the language server's hover code: head, name, one parameter per line, closing parenthesis
 * with the return part (`-> T`, `: T`); whitespace of the server's text collapsed first. Without `name(`: the text
 * as it is, one run per line.
 */
function signatureLines(code: string, name: string): Run[][] {
    const flat = code.replace(/\s+/g, ' ').trim();
    const at = flat.search(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`));
    if (at < 0) return code.split('\n').slice(0, 12).map((l) => [{ t: l }]);
    const open = flat.indexOf('(', at);
    let depth = 0, close = -1;
    for (let i = open; i < flat.length; i++) {
        if (flat[i] === '(') depth++;
        else if (flat[i] === ')' && --depth === 0) { close = i; break; }
    }
    if (close < 0) return [[{ t: flat }]];
    const head = [...words(flat.slice(0, at)), { t: name, c: 'fn' } as Run];
    const inner = flat.slice(open + 1, close).trim();
    const tail = words(flat.slice(close + 1));
    if (!inner) return [[...head, { t: '()' }, ...tail]];
    const ps = splitTop(inner);
    return [[...head, { t: '(' }], ...ps.map((p, i) => [{ t: '    ' }, ...paramRuns(p), ...(i < ps.length - 1 ? [{ t: ',' }] : [])]), [{ t: ')' }, ...tail]];
}

function cardRender() {
    if (!card || !scene) return;
    let el = select<HTMLDivElement, unknown>('#hovercard');
    if (el.empty()) {
        el = select('body').append('div').attr('id', 'hovercard');
        el.on('mouseleave', () => cardHide());
    }
    el.selectAll('*').remove();
    const code = hoverText.get(card.key);
    const name = scene.graph.nodes[card.key]?.name ?? '';
    const lean = hoverLean.get(card.key);
    el.classed('wide', card.key.startsWith('lean:'));
    // card text for the copy icon, in card order: docstring, statement (LaTeX in `$$`, else source), reading, details
    const copy: string[] = [];
    // copy, as VS Code and Lean hovers: two overlapping rectangles at the top right while the pointer is on the card
    if (code) {
        const b = el.append('div').attr('class', 'copyicon').attr('title', 'Copy').attr('role', 'button');
        b.html('<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="5.5" y="1.5" width="9" height="9" rx="1.5"/><rect x="1.5" y="5.5" width="9" height="9" rx="1.5" class="front"/></svg>');
        b.on('mousedown', (ev: MouseEvent) => { ev.preventDefault(); ev.stopPropagation(); })
            .on('click', (ev: MouseEvent) => {
                ev.stopPropagation();
                api.postMessage({ type: 'copy', text: copy.join('\n\n').slice(0, 20000) });
                b.classed('done', true).attr('title', 'Copied');
                setTimeout(() => b.classed('done', false).attr('title', 'Copy'), 1200);
            });
    }
    if (code === '') el.append('div').attr('class', 'sig').text('...');
    else if (code && lean) {
        const math = doc?.view.leanMath !== 'lean';
        if (lean.doc) { docBlock(el, lean.doc); copy.push(lean.doc); }
        if (math && lean.named?.length) {
            // stated by name: the source reads better than \operatorname{Name}; the names open their definitions
            const note = el.append('div').attr('class', 'mathnote byname').text('statement by name: ');
            lean.named.forEach((q, i) => {
                if (i) note.append('span').text(', ');
                const g = scene!.graph;
                const target = g.edges.find((e) => e.from === card!.key && g.nodes[e.to]?.qual === q)?.to
                    ?? Object.values(g.nodes).find((x) => x.qual === q && x.kind !== 'module')?.key;
                const a = note.append('span').attr('class', target ? 'ref' : null).text(q);
                if (target) a.attr('title', `${q}: its definition`).on('click', (ev: MouseEvent) => { ev.stopPropagation(); api.postMessage({ type: 'openAt', key: target }); });
            });
            const sig = el.append('div').attr('class', 'sig lean');
            for (const line of code.split('\n').slice(0, 40)) sig.append('div').text(visible(line) || ' ');
            copy.push(`\`\`\`lean\n${code}\n\`\`\``);
        } else if (math && lean.tex) {
            mathBlock(el, lean.tex, lean.en);
            const rows = lean.tex.split('\n').filter((r) => r.trim());
            copy.push(rows.length > 1 ? `$$\n\\begin{array}{l}\n${rows.join(' \\\\\n')}\n\\end{array}\n$$` : `$$ ${rows[0] ?? ''} $$`);
            if (lean.en) copy.push(lean.en);
        } else {
            if (math) el.append('div').attr('class', 'mathnote').text(lean.pending ? 'mathematics: computing (Lean, about 10 s); as written:'
                : 'mathematics: not read yet (Lean worker, status bar; setting gaffy.leanKernel); as written:');
            // Lean: lines as written, no signature layout
            const sig = el.append('div').attr('class', 'sig lean');
            for (const line of code.split('\n').slice(0, 40)) sig.append('div').text(visible(line) || ' ');
            copy.push(`\`\`\`lean\n${code}\n\`\`\``);
        }
    } else if (code) {
        const sig = el.append('div').attr('class', 'sig');
        for (const line of signatureLines(code, name)) {
            const row = sig.append('div');
            for (const r of line) row.append('span').attr('class', r.c ?? null).text(visible(r.t));
        }
        copy.push(code);
    }
    const meta = tooltip(card.d, lean);
    el.append('div').attr('class', 'meta').text(meta);
    copy.push(meta);
    if (lean?.deps?.length) {
        // constants used: own package, Lake dependencies, Lean core; statement or proof (type or value for definitions)
        const n = scene.graph.nodes[card.key];
        const theorem = n?.decl === 'theorem' || lean.keyword === 'theorem' || lean.keyword === 'lemma';
        const list = (xs: string[], more: number) => {
            const rest = xs.length - DEPS_SHOWN + more;
            return xs.slice(0, DEPS_SHOWN).join(', ') + (rest > 0 ? `, ... +${rest} more` : '');
        };
        const lines = ['Depends on'];
        for (const g of lean.deps) {
            lines.push(g.group);
            if (g.type.length) lines.push(`  ${theorem ? 'statement' : 'type'}: ${list(g.type, 0)}`);
            if (g.value.length) lines.push(`  ${theorem ? 'proof' : 'value'}: ${list(g.value, g.more)}`);
        }
        const h = el.append('div').attr('class', 'meta deps');
        for (const l of lines) h.append('div').attr('class', l.startsWith('  ') ? 'part' : l === 'Depends on' ? 'head' : 'group').text(visible(l.trim()));
        copy.push(lines.join('\n'));
    }
    el.style('display', 'block');
    cardPlace();
}

/** KaTeX into `el` (no `\\href`, `\\url`, `\\html...`: trust off); the source text on failure. */
function texInto(el: HTMLElement, src: string, display = false) {
    try { katex.render(src, el, { throwOnError: false, displayMode: display, output: 'html', strict: 'ignore', trust: false, maxSize: 20, maxExpand: 1000 }); }
    catch { el.textContent = visible(src); }
}

/**
 * Docstring (Markdown) as text: paragraphs at blank lines, a line break before list items, other line breaks as
 * spaces; `code` spans; `$...$` and `$$...$$` typeset.
 */
function docBlock(el: any, text: string) {
    const box = el.append('div').attr('class', 'leandoc');
    for (const para of text.trim().split(/\n[ \t]*\n/)) {
        const p = box.append('p');
        para.split('\n').forEach((line, i) => {
            if (i) { if (/^\s*([-*+]|\d+[.)])\s/.test(line)) p.append('br'); else p.append('span').text(' '); }
            line.trim().split(/(`[^`]*`|\$\$[^$]+\$\$|\$[^$]+\$)/).forEach((part) => {
                if (part.length > 1 && part.startsWith('`') && part.endsWith('`')) p.append('code').text(visible(part.slice(1, -1)));
                else if (part.length > 4 && part.startsWith('$$') && part.endsWith('$$')) texInto(p.append('span').node(), part.slice(2, -2), true);
                else if (part.length > 1 && part.startsWith('$') && part.endsWith('$')) texInto(p.append('span').node(), part.slice(1, -1));
                else if (part) p.append('span').text(visible(part));
            });
        });
    }
}

/**
 * Lean statement as typeset mathematics: KaTeX (no `\\href`, `\\url`, `\\html...`: trust off), one inline formula
 * per row of the checked statement (rows break further at relations and operators), errors in place; a row still wider
 * than the card shrinks to 75% at most; the English reading below.
 */
function mathBlock(el: any, tex: string, en?: string) {
    const box = el.append('div').attr('class', 'sig math');
    const rows = tex.split('\n').filter((r) => r.trim());
    rows.forEach((r, i) => {
        const m = box.append('div').attr('class', i ? 'formula cont' : 'formula');
        texInto(m.node(), r);
    });
    if (en) {
        const p = box.append('div').attr('class', 'reading');
        // inline math of the reading: `$...$` spans typeset, words as text
        en.split(/(\$[^$]*\$)/).forEach((part) => {
            if (part.startsWith('$') && part.endsWith('$') && part.length > 1) {
                texInto(p.append('span').node(), part.slice(1, -1));
            } else if (part) p.append('span').text(visible(part));
        });
    }
    // fit: shrink rows wider than the card, at most to 75%
    requestAnimationFrame(() => box.selectAll('.formula').each(function (this: HTMLElement) {
        for (let s = 0.95; s >= 0.75 && this.scrollWidth > this.clientWidth + 1; s -= 0.05) this.style.fontSize = `${s}em`;
    }));
}

/** Card below and right of the pointer, kept inside the window. */
function cardPlace() {
    const el = select<HTMLDivElement, unknown>('#hovercard');
    const node = el.node();
    if (!card || !node) return;
    const w = node.offsetWidth, h = node.offsetHeight;
    const below = window.innerHeight - card.y - 6, above = card.top - 6;
    const x = Math.min(card.x, window.innerWidth - w - 8);
    const y = h <= below || below >= above ? card.y : card.top - h;
    el.style('left', `${Math.max(4, x)}px`).style('top', `${Math.max(4, y)}px`);
}

/**
 * Card details: name (Lean: keyword as written and status on one line), path:line, then view facts. Lean: the
 * status line names the axioms; the docstring shows at the top of the card, not here.
 */
function tooltip(d: LabelSpan, leanHover?: LeanHover): string {
    const n = scene!.graph.nodes[d.key];
    if (!n) return d.key;
    const v = scene!.vg.nodes.get(d.key);
    const lean = d.key.startsWith('lean:');
    const lines: string[] = [];
    if (lean) {
        const says: Record<string, string> = { proved: '∎ proved: standard axioms only (propext, Classical.choice, Quot.sound)', sorry: 'sorry in its own proof',
            depends: 'sorry below it (in what it uses)', axiom: `axioms beyond the standard three: ${(n.axioms ?? []).filter((a) => !['propext', 'Classical.choice', 'Quot.sound'].includes(a)).join(', ')}` };
        const status = says[n.proof ?? ''];
        const keyword = leanHover?.keyword ?? n.decl;
        lines.push(`${keyword ? `${keyword} ` : ''}${n.qual || n.module}${status ? `  ${status}` : ''}`);
        if (n.path) lines.push(`${n.path}${n.line !== undefined ? `:${n.line + 1}` : ''}`);
        if (!n.decl || (n.decl === 'theorem' && !status)) lines.push('status: not read yet (Lean worker, status bar; setting gaffy.leanKernel, trusted workspace)');
        if (n.detail && !leanHover?.doc) lines.push(n.detail);
    } else {
        lines.push(n.qual ? `${n.module}.${n.qual}` : n.module);
        if (n.path) lines.push(`${n.path}${n.line !== undefined ? `:${n.line + 1}` : ''}`);
        if (n.detail) lines.push(n.detail);
    }
    if (v?.collapsed) lines.push(`${v.members} definitions, ${v.internal} internal calls`);
    const hid = scene!.hiddenOf.get(d.key);
    if (hid) lines.push(`hidden: ${hid.map((k) => scene!.graph.nodes[k]?.name ?? k).join(', ')}`);
    if (doc!.view.lock[vertexUnit(d.key)]) lines.push('locked');
    return lines.map(visible).join('\n');
}

// ---- dragging units ------------------------------------------------------------------------------
/** Move and lock unit of a vertex: its key, or `collapsed:<key>` when collapsed (viewdoc `collapsedUnit`). */
function vertexUnit(k: NodeKey): string {
    return scene?.vg.nodes.get(k)?.collapsed ? collapsedUnit(k) : k;
}

/** Multi-selection drag units: each selected function with its tree, skipping those inside another selected tree. */
function topUnits(sc: Scene, keys: Set<NodeKey>): string[] {
    const up = (k: NodeKey) => sc.placement.blockOf.get(k)?.L.parent.get(k) ?? null;
    return [...keys].filter((k) => {
        if (!sc.placement.pos.has(k)) return false;
        for (let p = up(k); p; p = up(p)) if (keys.has(p)) return false;
        return true;
    }).map(vertexUnit);
}

function dragUnit(unitOf: (d: LabelSpan) => string) {
    let box: { x: number; y: number; w: number; h: number } | undefined;
    let units: string[] = [];
    // hover card hidden while the pointer moves a unit, opened again on the drop
    let hidCard: NodeKey | undefined;
    return drag<SVGGElement, LabelSpan>()
        // subject: pointer position (the default datum has no x, y)
        .subject((ev) => ({ x: ev.x, y: ev.y }))
        .clickDistance(4)
        .on('start', (_ev, d) => {
            dragging = true;
            const sc = scene!;
            const unit = unitOf(d);
            // a selected function, or the anchor of Select Callers / Select Called: the selection moves
            const keys = selAnchor?.key === d.key && selAnchor.of === selected ? new Set([...selected, d.key]) : selected;
            units = !unit.startsWith('box:') && keys.has(d.key) && keys.size > 1 ? topUnits(sc, keys) : [unit];
            let c0 = Infinity, r0 = Infinity, c1 = -Infinity, r1 = -Infinity;
            for (const u of units) {
                const f = u.startsWith('box:') ? sc.placement.frames.find((x) => x.unit === u) : undefined;
                if (f) { c0 = Math.min(c0, f.c0); r0 = Math.min(r0, f.r0); c1 = Math.max(c1, f.c1 + 1); r1 = Math.max(r1, f.r1); continue; }
                for (const k of unitMembers(sc, u)) {
                    const p = sc.placement.pos.get(k);
                    if (!p) continue;
                    c0 = Math.min(c0, p.col); r0 = Math.min(r0, p.row);
                    c1 = Math.max(c1, sc.placement.end.get(k)!); r1 = Math.max(r1, p.row);
                }
            }
            box = { x: X(c0), y: Y(r0), w: X(c1 - c0), h: Y(r1 - r0 + 1) };
        })
        .on('drag', (ev) => {
            if (card || cardNext) { hidCard = card?.key ?? cardNext?.d.key; cardHide(); }
            if (!box) return;
            const o = root.select('.drag');
            o.selectAll('*').remove();
            o.append('rect').attr('x', box.x + ev.x - ev.subject.x).attr('y', box.y + ev.y - ev.subject.y)
                .attr('width', box.w).attr('height', box.h).attr('rx', 3);
        })
        .on('end', (ev) => {
            dragging = false;
            settleStreak = 0;
            root.select('.drag').selectAll('*').remove();
            const dc = Math.round((ev.x - ev.subject.x) / cw), dr = Math.round((ev.y - ev.subject.y) / ch);
            box = undefined;
            const again = hidCard;
            hidCard = undefined;
            if (!dc && !dr) { if (again) cardAgain(again); return; }
            const sc = scene!;
            // anchor: an unmoved function; cancels origin shifts from units moved above or left of all
            const moved = new Set(units.flatMap((u) => unitMembers(sc, u)));
            const still = [...doc!.view.seeds, ...sc.placement.pos.keys()].find((k) => !moved.has(k) && !isStub(k) && sc.placement.pos.has(k));
            if (still && R().on('h31_still_anchor')) anchorAt(still); else anchor = undefined;
            const [a, b] = settleDrop(units, dc, dr);
            const us = units;
            why('dragUnit', { units: us, drag: [dc, dr], drop: [a, b] });
            commit((x) => { for (const u of us) moveUnit(x, u, a, b); });
            if (!still) svg.call(zoomer.translateBy, a * cw, b * ch);   // everything moved: the same as a pan
            if (again) cardAgain(again);
        });
}

/** Moves a unit by (dc, dr): its lock when locked, else its offset. */
function moveUnit(x: ViewDoc, unit: string, dc: number, dr: number) {
    const lock = x.view.lock[unit];
    if (lock) x.view.lock[unit] = [lock[0] + dc, lock[1] + dr];
    else {
        const o = x.view.offset[unit] ?? [0, 0];
        x.view.offset[unit] = [o[0] + dc, o[1] + dr];
    }
}

/**
 * Collision count of `keys` labels: a label or its 2 leading cells (arrowhead, blank) on a box border; two
 * labels on one row < 4 cells apart (`name() ─> next()`: blank, line, arrowhead, blank). Frames of `units`
 * and boxes inside: another label on the border or inside.
 */
function collisions(sc: Scene, keys: Set<NodeKey>, units: readonly string[] = []): number {
    const border = new Set<number>();
    for (const f of sc.placement.frames) {
        for (let c = f.c0; c <= f.c1; c++) { border.add(cellId(f.r0, c)); border.add(cellId(f.r1, c)); }
        for (let r = f.r0; r <= f.r1; r++) { border.add(cellId(r, f.c0)); border.add(cellId(r, f.c1)); }
    }
    const labels = sc.grid.labels.filter((l) => l.kind === 'node' && !isStub(l.key));
    const byRow = new Map<number, LabelSpan[]>();
    for (const l of labels) { if (!byRow.has(l.row)) byRow.set(l.row, []); byRow.get(l.row)!.push(l); }
    let n = 0;
    for (const l of labels) {
        if (!keys.has(l.key)) continue;
        for (let c = l.col - 2; c < l.col + l.text.length; c++) if (border.has(cellId(l.row, c))) { n++; break; }
        for (const o of byRow.get(l.row)!) {
            if (o === l) continue;
            const [a, b] = o.col < l.col ? [o, l] : [l, o];
            if (b.col - (a.col + a.text.length) < 4) n++;
        }
    }
    // frames moving with the unit: its own box, boxes holding only its labels
    const own = sc.placement.frames.filter((f) => units.includes(f.unit)
        || labels.some((l) => keys.has(l.key) && l.row > f.r0 && l.row < f.r1 && l.col > f.c0 && l.col < f.c1)
            && labels.every((l) => !(l.row > f.r0 && l.row < f.r1 && l.col > f.c0 && l.col < f.c1) || keys.has(l.key)));
    for (const l of labels) {
        if (keys.has(l.key)) continue;
        if (own.some((f) => l.row >= f.r0 && l.row <= f.r1 && l.col + l.text.length > f.c0 && l.col - 2 <= f.c1)) n++;
    }
    return n;
}

/**
 * Drop repulsion: on colliding labels (`collisions`) or a lost route, tries cells along the drag, then
 * sideways, up to 12 cells or 1.5 s; returns the first clean spot, else the drop.
 */
function settleDrop(units: string[], dc: number, dr: number): [number, number] {
    if (!doc || !scene || !style || !R().on('h33_drop_repulsion')) return [dc, dr];
    const cells = R().p('h33_drop_repulsion', 'cells'), ms = R().p('h33_drop_repulsion', 'ms');
    const keys = new Set(units.flatMap((u) => unitMembers(scene!, u)));
    const unrouted = scene.grid.unrouted;
    const t0 = performance.now();
    const clean = (a: number, b: number) => {
        const probe = structuredClone(doc!);
        for (const u of units) moveUnit(probe, u, a, b);
        try {
            const sc = buildScene(probe, style!, excludes, outside(), debugOf());
            return sc.grid.unrouted <= unrouted && collisions(sc, keys, units) === 0;
        } catch { return false; }
    };
    if (clean(dc, dr)) return [dc, dr];
    const sx = Math.sign(dc) || 1, sy = Math.sign(dr) || 1;
    for (let k = 1; k <= cells && performance.now() - t0 < ms; k++) {
        for (const [a, b] of [[dc + sx * k, dr], [dc, dr + sy * k], [dc, dr - sy * k], [dc - sx * k, dr]] as const) {
            if (clean(a, b)) return [a, b];
        }
    }
    return [dc, dr];
}

function lockUnit(unit: string) {
    if (!scene || !doc) return;
    why('lockUnit', { unit });
    const at = lockCell(scene, unit);
    if (!at) return;
    commit((x) => { x.view.lock[unit] = at; delete x.view.offset[unit]; });
}

function unlockUnit(unit: string) {
    if (!scene || !doc || !doc.view.lock[unit]) return;
    why('unlockUnit', { unit });
    const here = lockCell(scene, unit)!;
    // unit stays put: offset = distance from its computed place (both in lock coordinates: margins added back)
    const probe = structuredClone(doc);
    delete probe.view.lock[unit];
    delete probe.view.offset[unit];
    const auto = lockCell(buildScene(probe, style!, excludes, outside(), debugOf()), unit);
    commit((x) => {
        delete x.view.lock[unit];
        if (auto && (here[0] !== auto[0] || here[1] !== auto[1])) x.view.offset[unit] = [here[0] - auto[0], here[1] - auto[1]];
    });
}

// ---- selection and paths ------------------------------------------------------------------------
function reach(start: NodeKey, dir: 'up' | 'down'): Set<NodeKey> {
    const sc = scene!;
    const out = new Set([start]);
    const q = [start];
    while (q.length) {
        const k = q.pop()!;
        const next = dir === 'down' ? (sc.vg.out.get(k) ?? []).map((e) => e.to) : (sc.vg.inc.get(k) ?? []).map((e) => e.from);
        for (const n of next) if (!out.has(n)) { out.add(n); q.push(n); }
    }
    return out;
}

/** Host warning (VS Code notification) naming what a command lacked. */
function warn(text: string) { api.postMessage({ type: 'warn', text }); }

/** `ok`, or a warning naming what is missing. */
function need(ok: unknown, missing: string): boolean {
    if (!ok) warn(missing);
    return !!ok;
}

function runCmd(cmd: string, key?: NodeKey, unit?: string, to?: NodeKey) {
    if (!scene || !doc) return;
    why(`runCmd:${cmd}`, { key, unit, to });
    const k = key ?? focusKey;
    const call = key && to ? { from: key, to } : selCalls.size ? unkey([...selCalls][0]) : undefined;
    const NO_CALL = `${cmd}: no call: click a line, or right click one`;
    const NO_FN = `${cmd}: no function: click one, or right click it`;
    const NO_SEL = `${cmd}: nothing selected: click functions (Shift adds) or a line`;
    const grows = doc.view.arrange === 'grow';
    switch (cmd) {
        case 'callSubtree': {
            if (!need(call || selCalls.size, NO_CALL)) return;
            // clicked call, or the selection holding it
            const calls = call && !selCalls.has(callKey(call)) ? [call] : [...selCalls].map(unkey);
            isolateCalls(calls.length ? calls : call ? [call] : []);
            return;
        }
        case 'callPath': if (need(call, NO_CALL)) isolate(new Set([...reachDrawn(call!.from, 'up'), ...reachDrawn(call!.to, 'down')])); return;
        case 'isolateSelection': {
            // selected calls, else selected functions, else the right-clicked or focused function
            if (!need(selCalls.size || selected.size || k, NO_SEL)) return;
            if (selCalls.size) isolateCalls([...selCalls].map(unkey));
            else isolate(new Set(selected.size ? selected : [k!]));
            return;
        }
        case 'resetView':
            commit((x) => {
                Object.assign(x.view, { hidden: [], collapsed: [], offset: {}, lock: {}, sibling: {}, group: [], ungroup: [], straight: [] });
                delete x.view.cut;
                delete x.view.pinned;
                if (x.view.arrange === 'grow') x.view.open = {};
                else {
                    x.view.depthUp = x.view.direction !== 'out' ? x.view.depth : 0;
                    x.view.depthDown = x.view.direction !== 'in' ? x.view.depth : 0;
                }
            });
            anchor = undefined;
            fit();
            return;
        case 'callSite': {
            if (!need(call, NO_CALL)) return;
            const { caller, called } = asCall(call!);
            const e = scene.vg.edges.find((x) => x.from === caller && x.to === called);
            api.postMessage({ type: 'openAt', key: caller, line: e && e.line < Number.MAX_SAFE_INTEGER ? e.line : undefined });
            return;
        }
        case 'called': if (need(call, NO_CALL)) api.postMessage({ type: 'open', key: asCall(call!).called }); return;
        case 'resetLayout': commit((x) => { x.view.offset = {}; x.view.lock = {}; x.view.sibling = {}; x.view.straight = []; }); anchor = undefined; fit(); return;
        case 'showAll': commit((x) => { x.view.hidden = []; delete x.view.cut; x.view.collapsed = []; }); return;
        case 'lock': if (need(unit ?? k, NO_FN)) lockUnit(unit ?? k!); return;
        case 'why': if (need(unit ?? k, NO_FN)) showWhy(unit ?? vertexUnit(k!)); return;
        case 'openUp': case 'openDown': case 'closeUp': case 'closeDown':
            if (!need(k, NO_FN) || !need(grows, `${cmd}: one layer at a time only; the full layout shows the call depths of the toolbar`)) return;
            setSide(k!, cmd.endsWith('Up') ? 'up' : 'down', cmd.startsWith('open'));
            return;
        case 'straighten': {
            if (!need(call || selCalls.size, NO_CALL)) return;
            // routes this call (or the selection) first
            const calls = call ? [callKey(call)] : [...selCalls];
            commit((x) => { x.view.straight = [...new Set([...calls, ...(x.view.straight ?? [])])]; });
            return;
        }
        case 'remove': {
            // selected calls cut (branch drops unless reached through another call), else selected functions
            // hidden; caller or opener anchored
            if (doc.view.arrange === 'grow' && selCalls.size) {
                const calls = [...selCalls].map(unkey).filter((c) => !isStub(c.to)).map(asCall);
                if (!calls.length) return;
                anchorAt(calls[0].caller);
                selCalls.clear();
                commit((x) => {
                    const have = new Set((x.view.cut ?? []).map(([a, b]) => callKey({ from: a, to: b })));
                    x.view.cut = [...(x.view.cut ?? []), ...calls.filter((c) => !have.has(callKey({ from: c.caller, to: c.called })))
                        .map((c) => [c.caller, c.called] as [NodeKey, NodeKey])];
                });
                return;
            }
            const first = selected.size ? [...selected][0] : k;
            const by = first ? scene.rev.opener.get(first)?.by : undefined;
            if (by) anchorAt(by);
            runCmd('hideSelection');
            return;
        }
        case 'unlock':
            if (need(unit ?? k, NO_FN) && need(doc.view.lock[unit ?? k!], `unlock: ${(unit ?? k)!.split('#').pop()} is not locked`)) unlockUnit(unit ?? k!);
            return;
        // callers or  only, without the function itself
        case 'upstream': if (need(k, NO_FN)) { selected = reach(k!, 'up'); selected.delete(k!); selAnchor = { key: k!, of: selected }; } break;
        case 'downstream': if (need(k, NO_FN)) { selected = reach(k!, 'down'); selected.delete(k!); selAnchor = { key: k!, of: selected }; } break;
        case 'through': if (need(k, NO_FN)) selected = new Set([...reach(k!, 'up'), ...reach(k!, 'down')]); break;
        case 'between': {
            // functions on any call path between two selected functions, either direction
            const sel = [...selected];
            if (!need(sel.length >= 2, `between: select two or more functions (Shift+click); ${sel.length} selected`)) return;
            const down = new Map(sel.map((a) => [a, reach(a, 'down')] as const));
            const up = new Map(sel.map((a) => [a, reach(a, 'up')] as const));
            const out = new Set(sel);
            for (const a of sel) for (const b of sel) if (a !== b) for (const x of down.get(a)!) if (up.get(b)!.has(x)) out.add(x);
            if (out.size === sel.length) warn(`between: no call path between the ${sel.length} selected functions`);
            selected = out;
            break;
        }
        case 'hideSelection': {
            const sel = selected.size ? [...selected] : k ? [k] : [];
            if (!need(sel.length, NO_SEL)) return;
            selected.clear();
            hide(sel);
            return;
        }
        case 'clearSelection': selected.clear(); selCalls.clear(); break;
        case 'showHidden': {
            const hid = k ? scene.hiddenOf.get(k) : undefined;
            if (need(k, NO_FN) && need(hid, `showHidden: ${k!.split('#').pop()} has no hidden neighbors`)) api.postMessage({ type: 'hiddenNeighbors', key: k, keys: hid });
            return;
        }
        case 'makeSeed':
            // joined seed (scene.ts revealView): closed until a side opens, drawn with its call paths to the other
            // seeds; the host asks around the seeds until they connect, within the view's depth (Session.pathData)
            if (need(k, NO_FN) && need(!doc.view.seeds.includes(k!), `makeSeed: ${k!.split('#').pop()} is a seed already`)) {
                anchorAt(k!);
                // a frozen view unfreezes with the new seed: one edit on the host (Session.addSeed)
                if (settings.held) api.postMessage({ type: 'seed', key: k });
                else commit((x) => { x.view.seeds.push(k!); x.view.joins = [...(x.view.joins ?? []), k!]; });
            }
            return;
        case 'removeSeed':
            // last seed stays: a view without seeds is empty
            if (need(k, NO_FN) && need(doc.view.seeds.includes(k!), `removeSeed: ${k!.split('#').pop()} is not a seed`)
                && need(doc.view.seeds.length > 1, 'removeSeed: the last seed stays (a view without seeds shows nothing)')) {
                anchorAt(k!);
                commit((x) => {
                    x.view.seeds = x.view.seeds.filter((s0) => s0 !== k);
                    if (x.view.joins) { x.view.joins = x.view.joins.filter((s0) => s0 !== k); if (!x.view.joins.length) delete x.view.joins; }
                });
            }
            return;
        case 'rearrangeSelection': {
            // selected (else right-clicked) functions to their computed place, moves and locks dropped; rest anchored
            const keys = new Set(selected.size ? selected : k ? [k] : []);
            if (!need(keys.size, NO_SEL)) return;
            const still = [...doc.view.seeds, ...scene.placement.pos.keys()].find((x) => !keys.has(x) && !isStub(x) && scene!.placement.pos.has(x));
            if (still && R().on('h31_still_anchor')) anchorAt(still);
            commit((x) => { for (const s0 of keys) for (const u of [s0, collapsedUnit(s0)]) { delete x.view.offset[u]; delete x.view.lock[u]; } });
            return;
        }
        case 'rearrange': commit((x) => { x.view.offset = {}; }); return;   // every unlocked move; selection: 'rearrangeSelection'
        case 'unlockAll': commit((x) => { x.view.lock = {}; }); return;
        case 'expandAll': if (need(doc.view.collapsed.length, `${cmd}: nothing is collapsed`)) commit((x) => { x.view.collapsed = []; }); return;
    }
    render();
}

// ---- view placement ------------------------------------------------------------------------------
function placeView() {
    const t = api.getState()?.t as [number, number, number] | undefined;
    if (t) svg.call(zoomer.transform, zoomIdentity.translate(t[0], t[1]).scale(t[2]));
    else fit();
    placed = true;
}

function fit() {
    if (!scene) return;
    const el = svg.node()!;
    const w = el.clientWidth || 800, h = el.clientHeight || 600;
    const gw = Math.max(1, scene.grid.width * cw), gh = Math.max(1, scene.grid.height * ch);
    const k = Math.max(0.1, Math.min(1.25, (w - 24) / gw, (h - 24) / gh));
    svg.call(zoomer.transform, zoomIdentity.translate(12, 12).scale(k));
}

function setFocus(key: NodeKey | undefined) {
    focusKey = key;
    saveState({ focus: key });
    root.selectAll<SVGGElement, LabelSpan>('.labels g')
        .classed('focus', (d) => d.key === key)
        .classed('sel', (d) => selected.has(d.key));
    highlight(key);
}

function highlight(key: NodeKey | undefined) {
    const ov = root.select('.overlay');
    ov.selectAll('*').remove();
    root.selectAll('.labels g').classed('hl-in', false).classed('hl-out', false);
    if (!scene) return;
    const curve = doc!.view.curve ?? style!.edges.curve;
    const draw = (p: EdgePath, cls: string) => ov.append('path').attr('class', cls)
        .attr('d', curve === 'orthogonal' || (doc!.view.edges ?? style!.edges.mode) === 'glyph'
            ? `M${p.pts.map(([x, y]) => `${X(x)},${Y(y)}`).join('L')}` : curvePath(p, curve));
    // selection: calls with both ends selected, and selected calls
    if (selected.size > 1) for (const p of scene.grid.paths) if (selected.has(p.from) && selected.has(p.to)) draw(p, 'sel');
    for (const p of scene.grid.paths) if (selCalls.has(callKey(p))) draw(p, 'call');
    if (!key) return;
    for (const p of scene.grid.paths) if (p.from === key || p.to === key) draw(p, 'hl');
    const callers = new Set((scene.vg.inc.get(key) ?? []).map((e) => e.from));
    const called = new Set((scene.vg.out.get(key) ?? []).map((e) => e.to));
    root.selectAll<SVGGElement, LabelSpan>('.labels g')
        .classed('hl-in', (d) => callers.has(d.key))
        .classed('hl-out', (d) => called.has(d.key));
}

// ---- keyboard -----------------------------------------------------------------------------------
function moveFocus(delta: number) {
    if (!scene) return;
    const nodes = scene.grid.labels.filter((l) => l.kind === 'node').sort((a, b) => a.row - b.row || a.col - b.col);
    if (!nodes.length) return;
    const i = nodes.findIndex((l) => l.key === focusKey);
    const j = i < 0 ? 0 : Math.max(0, Math.min(nodes.length - 1, i + delta));
    selected = new Set([nodes[j].key]);
    setFocus(nodes[j].key);
}

function moveSibling(delta: -1 | 1) {
    if (!scene || !focusKey) return;
    why('moveSibling', { key: focusKey, delta });
    const { slot, list } = siblingsOf(scene, focusKey);
    const i = list.indexOf(focusKey);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return;
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    commit((d) => { d.view.sibling[slot ?? ROOTS] = next; });
}

function collapseInnermost(key: NodeKey) {
    if (!doc) return;
    why('collapseInnermost', { key });
    const nodes = doc.graph.nodes;
    const c = ancestors(nodes, key).find((a) => isContainer(nodes[a]) && !doc!.view.collapsed.includes(a));
    if (c) commit((d) => { d.view.collapsed.push(c); });
}

svg.on('keydown', (ev: KeyboardEvent) => {
    if (!doc || !style) return;
    const k = focusKey;
    const key = ev.key;
    if (ev.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) { moveSibling(key === 'ArrowUp' ? -1 : 1); ev.preventDefault(); return; }
    switch (key) {
        case 'ArrowDown': moveFocus(1); break;
        case 'ArrowUp': moveFocus(-1); break;
        case 'Enter':
            if (selCalls.size || selected.size > 1) runCmd('isolateSelection');
            else if (k) api.postMessage({ type: 'open', key: k });
            break;
        case 'e': case ' ': if (k && doc.view.arrange === 'grow') for (const s0 of ['down', 'up'] as const) if (scene?.hasMore(k, s0)) setSide(k, s0, true); break;
        case 'ArrowLeft': case 'c': if (k) collapseInnermost(k); break;
        case 'ArrowRight': if (k && scene?.vg.nodes.get(k)?.collapsed) { why('expand', { key: k }); anchorAt(k); commit((d) => { d.view.collapsed = d.view.collapsed.filter((x) => x !== k); }); } break;
        case 'Delete': case 'Backspace': runCmd('remove'); break;
        case 'h': runCmd('hideSelection'); break;
        case 'a': runCmd(selected.size ? 'rearrangeSelection' : 'rearrange'); break;
        case 'i': runCmd('isolateSelection'); break;
        case 'Escape':
            // layout decisions panel, then selection, else everything hidden or removed
            if (select('#why').classed('on')) hideWhy();
            else if (selected.size || selCalls.size) runCmd('clearSelection');
            else if (doc.view.hidden.length || doc.view.cut?.length || doc.view.collapsed.length) runCmd('showAll');
            break;
        case 'k': if (k) runCmd(doc.view.lock[vertexUnit(k)] ? 'unlock' : 'lock', k, vertexUnit(k)); break;
        case 'u': commit((d) => { d.view.hidden = []; }); break;
        case 'g': commit((d) => { d.view.edges = (d.view.edges ?? style!.edges.mode) === 'glyph' ? 'vector' : 'glyph'; }); break;
        case 'b': commit((d) => { d.view.boxes = !(d.view.boxes ?? style!.boxes.enabled); }); break;
        case 'r': api.postMessage({ type: 'refresh' }); break;
        case '0': fit(); break;
        case 'x': api.postMessage({ type: 'export' }); break;
        default: return;
    }
    ev.preventDefault();
});

// ---- toolbar and options pulldown ----------------------------------------------------------------
// d3-selection HTML: bar buttons, pulldown panel of checkable items.
// `check`: a checkbox in a radio section; `sub`: indented under the entry above
type Btn = { label: string; title: string; on?: boolean; act: () => void; disabled?: boolean; text?: boolean; check?: boolean; sub?: boolean };
type Section = { caption: string; items: Btn[]; radio?: boolean };

/** Library roots of external paths (langs.ts `externalPath`); their folders hold external code. */
const LIB_ROOT = /^(site-packages|dist-packages|stdlib|python\d+(\.\d+)?|include|library|node_modules)$/;

/**
 * Folders one level below the common prefix of the view's functions, plus excluded and included ones;
 * external and standard library folders only when their setting includes them (scene.ts `excludedKeys`).
 */
function folders(): { path: string; label: string; excluded: boolean }[] {
    if (!doc) return [];
    const ex = excludedBy(doc.view, excludes);
    const o = outside();
    const shown = (n: GNode) => !n.external || (o.external && (o.standard || !isStandard(n.path)));
    const all = Object.values(doc.graph.nodes).filter((n) => n.path && !isContainer(n));
    const extTop = new Set(all.filter((n) => n.external).map((n) => n.path!.split('/')[0]));
    const hiddenDir = (p: string) => {
        const top = p.split('/')[0];
        if (!extTop.has(top) && !LIB_ROOT.test(top)) return false;
        return !o.external || (!o.standard && isStandard(`${p}/x`));
    };
    const dirs = all.filter(shown).map((n) => n.path!.split('/').slice(0, -1));
    if (!dirs.length && !doc.view.exclude.length && !doc.view.include.length) return [];
    let prefix = dirs[0] ?? [];
    for (const d of dirs) { let i = 0; while (i < prefix.length && i < d.length && prefix[i] === d[i]) i++; prefix = prefix.slice(0, i); }
    const set = new Set<string>();
    for (const d of dirs) if (d.length > prefix.length) set.add([...prefix, d[prefix.length]].join('/'));
    for (const p of [...doc.view.exclude, ...doc.view.include]) set.add(p);
    return [...set].filter((p) => !hiddenDir(p)).sort().map((p) => ({ path: p, label: p.split('/').pop()!, excluded: ex(`${p}/x`) }));
}

/** Deepest caller (`up`) or called (`down`) level on screen. */
function levelOf(side: 'up' | 'down'): number {
    let m = 0;
    for (const [k, l] of scene?.rev.level ?? []) if (scene!.rev.allowed.get(k) === side) m = Math.max(m, l);
    return m;
}

/**
 * Switches one layer at a time ⇄ full, keeping what is on screen: full takes the deepest shown caller and
 * called levels as call depths; one layer at a time opens each shown vertex's sides whose next level lies
 * within them.
 */
function setArrange(to: 'grow' | 'auto') {
    if (!doc || !scene || doc.view.arrange === to) return;
    why('setArrange', { to });
    const rev = scene.rev;
    if (to === 'auto') {
        const up = levelOf('up'), down = levelOf('down');
        commit((x) => { x.view.arrange = 'auto'; x.view.depthUp = up; x.view.depthDown = down; });
        return;
    }
    const v = doc.view;
    const within = (l: number, d: Depth) => d === 'all' || l < d;
    const open: Record<NodeKey, OpenSide> = {};
    for (const k of rev.visible) {
        const a = rev.allowed.get(k), l = rev.level.get(k) ?? 0;
        const up = (a === 'both' || a === 'up') && within(l, v.depthUp);
        const down = (a === 'both' || a === 'down') && within(l, v.depthDown);
        open[k] = up && down ? 'both' : up ? 'up' : down ? 'down' : 'none';
    }
    commit((x) => { x.view.arrange = 'grow'; x.view.open = { ...(x.view.open ?? {}), ...open }; });
}

// ---- layout debugging (gaffy.debugLayout) -------------------------------------------------------------
/** Boxes holding a unit, innermost first: a function's boxes, or a box and the boxes around it. */
function boxChain(unit: string): string[] {
    if (!scene) return [];
    const box = unit.startsWith('box:') ? unit.slice(4) : undefined;
    const key = unit.startsWith('collapsed:') ? unit.slice('collapsed:'.length) : unit;
    const out: string[] = [];
    const walk = (b: BoxNode, path: string[]): boolean => {
        const here = [...path, b.key];
        if (box !== undefined ? b.key === box : b.members.includes(key)) { out.push(...here); return true; }
        return b.children.some((c) => walk(c, here));
    };
    walk(scene.tree, []);
    return out.reverse();
}

/** Panel: the placement and settle decisions that put `unit` where it is drawn (explain.ts). */
function showWhy(unit: string) {
    if (!settings.debugLayout) return;
    let el = select<HTMLDivElement, unknown>('#why');
    if (el.empty()) el = select('body').append('div').attr('id', 'why');
    const chain = boxChain(unit);
    const mine = decisionsOf(decisions, unit, chain);
    const name = unit.startsWith('box:') ? `group ${unit.slice(4)}` : scene?.graph.nodes[unit.replace(/^collapsed:/, '')]?.name ?? unit;
    el.selectAll('*').remove();
    el.classed('on', true);
    const head = el.append('div').attr('class', 'whyhead');
    const off = rulesOff();
    head.append('span').text(`Layout: explain position: ${name} · ${mine.length} decisions${off.size ? ` · rules off: ${[...off].map((r) => r.slice(0, 3)).join(' ')}` : ''}`);
    head.append('button').text('actions').attr('title', 'running log of changes with the rules that moved each function and group (panel under the graph)').on('click', () => dbg.toggle('actions'));
    head.append('button').text('×').attr('title', 'close (Esc)').on('click', hideWhy);
    el.append('div').attr('class', 'whynote').text('in placement order: outer groups first, then the block, settle moves last. Offline, with code lines: npm run explain -- <view> --unit <text>');
    el.selectAll('div.why').data(mine).join('div')
        .attr('class', (d) => `why${d.flag ? ' flag' : ''}`)
        .text((d) => decisionLine(d))
        .attr('title', (d) => `${d.rule}: ${TITLES[d.rule] ?? ''}${SWITCHES[d.rule] ? ` (switch off: ${SWITCHES[d.rule]})` : ''}`);
}

function hideWhy() { select('#why').classed('on', false).selectAll('*').remove(); }



/**
 * Filter paths: between seeds. Turned on, one active pass (core/scene.ts `filterPaths`: open sides closed, or call
 * depths 0; the seeds and their connecting paths remain), then a passive filter (the paths stay drawn, seeds added
 * bring their paths only, >> and the call depths open as usual); turned off, the paths on screen stay (`unfilterPaths`).
 */
function toggleBetween() {
    if (!doc || !scene) return;
    why('toggleBetween', { on: !doc.view.between });
    // the focused function, else the first seed drawn, keeps its spot on screen
    const still = [focusKey, ...doc.view.seeds].find((x) => x && scene!.placement.pos.has(x));
    if (still) anchorAt(still);
    commit((x) => {
        if (!x.view.between) filterPaths(x);
        else unfilterPaths(x, excludes, outside());
    });
}

/** Full: one side's call depth; `all` keeps every level the data holds. */
function setDepth(side: 'up' | 'down', d: Depth | ((n: number) => number)) {
    why('setDepth', { side, depth: typeof d === 'function' ? 'step' : d });
    commit((x) => {
        const cur = side === 'up' ? x.view.depthUp : x.view.depthDown;
        const next = typeof d === 'function' ? Math.max(0, d(cur === 'all' ? levelOf(side) : cur)) : d;
        if (side === 'up') x.view.depthUp = next; else x.view.depthDown = next;
    });
}

function toolbar() {
    if (!doc || !style) return;
    pageContext();
    const v = doc.view;
    const mode = v.edges ?? style.edges.mode;
    const curve = v.curve ?? style.edges.curve;
    const rule = v.parentRule ?? style.grid.parentRule;
    const boxes = v.boxes ?? style.boxes.enabled;
    const removed = v.hidden.length + (v.cut?.length ?? 0) + v.collapsed.length;
    const isolated = removed > 0;
    const canIsolate = selCalls.size > 0 || selected.size > 0;

    // full: `all` `+` `−` callers  call depth   `−` `+` `all`
    const depthBtns = (side: 'up' | 'down'): Btn[] => {
        const d = side === 'up' ? v.depthUp : v.depthDown;
        const who = side === 'up' ? 'caller' : 'called';
        const all: Btn = { label: 'all', title: `every ${who} level`, on: d === 'all', act: () => setDepth(side, 'all') };
        const plus: Btn = { label: '+', title: `one ${who} level more`, disabled: d === 'all', act: () => setDepth(side, (n) => n + 1) };
        const minus: Btn = { label: '−', title: `one ${who} level less`, disabled: d === 0, act: () => setDepth(side, (n) => n - 1) };
        const num: Btn = { label: d === 'all' ? `${levelOf(side)}` : `${d}`, title: `${who} levels shown`, text: true, act: () => {} };
        return side === 'up' ? [all, plus, minus, num] : [num, minus, plus, all];
    };
    const bar: Btn[] = [
        ...(settings.held ? [{ label: 'Unfreeze', on: true, title: `opened frozen: no language-server updates, settled moves not written${doc.updated ? `; built ${new Date(doc.updated).toLocaleString()}${doc.commit ? ` at commit ${doc.commit}` : ''}` : ''}. Click to unfreeze (Ctrl+Z freezes again)`,
            act: () => api.postMessage({ type: 'hold', on: false }) }] : []),
        isolated
            ? { label: `Show all (${removed})`, title: 'show every hidden function, removed call and collapsed container (Esc)', on: true, act: () => runCmd('showAll') }
            : { label: 'Isolate', title: 'show only the selected calls or functions (Enter)', disabled: !canIsolate, act: () => runCmd('isolateSelection') },
        ...(v.arrange === 'grow' ? [] : [
            ...depthBtns('up'),
            { label: 'call depth', title: 'caller levels (left), called levels (right)', text: true, act: () => {} },
            ...depthBtns('down'),
        ]),
        // Lean views: uses drawn (Options > Lean uses), Lake dependencies (Options > Folders > external code)
        ...(isLeanView() ? [
            v.lean === 'checked'
                ? { label: 'Using kernel terms', title: `${LEAN_USES.kernel}\nClick: source references`, act: () => commit((x) => { delete x.view.lean; }) }
                : { label: 'Using source references', title: `${LEAN_USES.source}\nClick: kernel terms`, act: () => commit((x) => { x.view.lean = 'checked'; }) },
            outside().external
                ? { label: 'Hide Mathlib', title: 'hide Lake dependencies: Mathlib, Batteries, Aesop, ... (.lake/packages)', act: () => commit((x) => { x.view.external = false; }) }
                : { label: 'Show Mathlib', title: 'show Lake dependencies: Mathlib, Batteries, Aesop, ... (.lake/packages)', act: () => commit((x) => { x.view.external = true; }) },
        ] : []),
        { label: 'zoom fit', title: 'fit to window (0)', act: fit },
        // the expansion mode a click switches to (Options > Call Expansion)
        v.arrange === 'grow'
            ? { label: 'Switch expand mode to -+', title: 'switch to Global Toolbar: caller and called levels from the toolbar (+ - call depth - +)', act: () => setArrange('auto') }
            : { label: 'Switch expand mode to >>', title: 'switch to Individual On Graph: >> and └─>> open one side, one layer at a time', act: () => setArrange('grow') },
    ];
    const fl = folders();
    const sections: Section[] = [
        { caption: 'Call Expansion', radio: true, items: [
            { label: 'Individual On Graph: >>', title: '>> and └─>> open a side; an arrowhead closes the level it points into; Delete removes the selection; the function acted on stays in place on screen', on: v.arrange === 'grow',
                act: () => setArrange('grow') },
            { label: 'Global Toolbar: + - call depth - +', title: 'caller and called levels from the toolbar; the same picture, no opening or closing of single functions', on: v.arrange !== 'grow',
                act: () => setArrange('auto') },
            { label: 'Filter paths: between seeds', check: true, title: v.arrange === 'grow'
                ? 'on: the call paths between seeds are drawn, any number of calls; turning it on clears every function off those paths once; while on, a seed added brings only its paths to the other seeds, >> opens as usual. Off: the paths stay'
                : 'on: the call paths between seeds are drawn; turning it on sets the call depths to 0 once; while on, a seed added brings only its paths to the other seeds, the toolbar depths open as usual. Off: the paths stay',
            on: !!v.between, act: toggleBetween },
        ] },
        // Lean views: which uses the lines draw (host/lean.ts); how the hover shows a statement
        ...(isLeanView() ? [{ caption: 'Lean uses', radio: true, items: [
            { label: 'Source references', title: LEAN_USES.source, on: v.lean !== 'checked', act: () => commit((x) => { delete x.view.lean; }) },
            { label: 'Kernel terms', title: LEAN_USES.kernel, on: v.lean === 'checked', act: () => commit((x) => { x.view.lean = 'checked'; }) },
        ] } as Section, { caption: 'Lean hover', radio: true, items: [
            { label: 'Mathematics (LaTeX)', title: 'the statement the kernel checked, printed as mathematics (fractions, sums, integrals; implicit arguments left out), with an English reading; Lean worker',
                on: v.leanMath !== 'lean', act: () => commit((x) => { delete x.view.leanMath; }) },
            { label: 'Lean (as written)', title: 'the statement as written in the source', on: v.leanMath === 'lean', act: () => commit((x) => { x.view.leanMath = 'lean'; }) },
        ] } as Section, { caption: 'Lean types', radio: true, items: [
            { label: 'Symbols after names (ℂ, ℕ, Re)', title: 'types (structures, inductive types, type-valued definitions) and data fields of structures (Re, Im, .d) leave the graph; each declaration lists those it uses after its name; click a symbol: its declaration',
                on: v.leanTypes !== 'nodes', act: () => commit((x) => { delete x.view.leanTypes; }) },
            { label: 'Nodes', title: 'types and fields drawn as vertices, with the lines of the declarations that use them', on: v.leanTypes === 'nodes', act: () => commit((x) => { x.view.leanTypes = 'nodes'; }) },
        ] } as Section] : []),
        ...(v.arrange !== 'grow' ? [{ caption: 'Call depth by', radio: true, items: (['shortest', 'longest'] as const).map((r) => ({
            label: r === 'shortest' ? 'Shortest call path' : 'Longest call path',
            title: r === 'shortest' ? 'a function sits at the fewest calls from the seeds' : 'a function sits at the most calls from the seeds (loops not counted)',
            on: v.depthRule === r, act: () => commit((x) => { x.view.depthRule = r; }) })) } as Section] : []),
        { caption: 'Grouping', items: [
            { label: 'by Namespace', title: 'groups per package and folder (b); right click a group or function to group or ungroup one', on: boxes,
                act: () => commit((x) => { x.view.boxes = !boxes; }) },
            { label: 'Tight', title: 'namespace frames hug their content: functions moved right or down pull the frame edges along', on: v.tight ?? style!.boxes.tight,
                act: () => commit((x) => { x.view.tight = !(v.tight ?? style!.boxes.tight); }) },
            ...(v.group.length || v.ungroup.length ? [{ label: `Reset grouping (${v.group.length + v.ungroup.length})`, title: 'drop per-group group and ungroup choices',
                act: () => commit((x) => { for (const c of [...x.view.group, ...x.view.ungroup]) dropMovesWithin(x, c); x.view.group = []; x.view.ungroup = []; }) }] : []),
        ] },
        { caption: 'Parenting', radio: true, items: (['dfs', 'nearest', 'joint'] as const).map((m) => ({
            label: m === 'dfs' ? 'First caller found' : m === 'nearest' ? 'Nearest caller above' : 'Left merge incoming calls',
            title: m === 'joint' ? 'no caller privileged: a caller right above shares the branch (├───┴─>), several callers join one trunk entering from the left (┌──┘ └─>)'
                : 'which caller a shared function hangs under', on: rule === m,
            act: () => commit((x) => { x.view.parentRule = m; }) })) },
        { caption: 'Edge Style', radio: true, items: (['glyph', 'vector'] as const).map((m) => ({
            label: m === 'glyph' ? 'ASCII (UTF)' : 'D3 Vector', title: 'edge drawing (g)', on: mode === m, act: () => commit((x) => { x.view.edges = m; }),
        })) },
        ...(mode === 'vector' ? [{ caption: 'Vector Style', radio: true, items: (['orthogonal', 'rounded', 'sigmoid', 'spline'] as Curve[]).map((c) => ({
            label: c, title: 'curve style of vector edges', on: curve === c, act: () => commit((x) => { x.view.curve = c; }),
        })) } as Section] : []),
        // mirrors the canvas context menu: entries, names, order (package.json, group 3_arrange); then layout debugging
        { caption: 'Arrange', items: [
            { label: 'Reset Layout', title: 'drop every move, lock, sibling order and straightened call; what the graph shows stays', act: () => runCmd('resetLayout') },
            { label: selected.size ? `Re-arrange selected (${selected.size})` : `Re-arrange (${Object.keys(v.offset).length})`,
                title: 'the selected functions back to their computed place (moves and locks dropped), or every unlocked move (a)',
                act: () => runCmd(selected.size ? 'rearrangeSelection' : 'rearrange') },
            { label: `Unlock all (${Object.keys(v.lock).length})`, title: 'unlock every locked function and group', act: () => runCmd('unlockAll') },
            { label: `Expand collapsed (${v.collapsed.length})`, title: 'expand every collapsed container', act: () => runCmd('expandAll') },
            { label: 'Layout debug', on: settings.debugLayout,
                title: 'gaffy.debugLayout: right click a function or group > Layout: explain position lists the decisions that placed it; flagged decisions underlined; the panel below the graph holds the rules and the logs',
                act: () => api.postMessage({ type: 'setting', key: 'debugLayout', value: !settings.debugLayout }) },
            ...(settings.debugLayout ? [
                { label: `Rules... (${rulesOff().size} off)`, sub: true, on: dbg.open && dbg.tab === 'rules',
                    title: 'every layout rule: switch, alternative, parameters, explanation and code; saved with the graph', act: () => dbg.toggle('rules') },
                { label: `Actions log (${decisions.filter((d) => d.flag).length} flagged)`, sub: true, on: dbg.open && dbg.tab === 'actions',
                    title: 'running log: each change, what moved where, the rules that placed it, code links', act: () => dbg.toggle('actions') },
                { label: `Calls log (${scene?.grid.routes.filter((r) => r.received).length ?? 0} crossed)`, sub: true, on: dbg.open && dbg.tab === 'calls',
                    title: 'each call: how its line is drawn (branch, trunk, path search), search order, arrival, cost, crossings paid and received, search-again rounds', act: () => dbg.toggle('calls') },
            ] : []),
        ] },
        { caption: 'Folders', items: [
            { label: 'Include external code', title: 'this view: installed packages, system headers, build output (new views: gaffy.includeExternal); turning it on asks the language server again',
                on: outside().external, act: () => commit((x) => { x.view.external = !outside().external; }) },
            { label: 'Include standard library', title: 'this view: with external code, also the builtins and standard library of each language (Python builtins, Rust std, C++ std, TypeScript lib; new views: gaffy.includeStandardLibrary); drawn without the language server',
                on: outside().standard, act: () => commit((x) => { x.view.stdlib = !outside().standard; }) },
            ...fl.map((f) => ({
            label: f.label, title: `${f.path}: ${f.excluded ? 'excluded, click to include' : 'included, click to exclude'}`, on: !f.excluded,
            act: () => commit((x) => {
                if (f.excluded) {
                    if (x.view.exclude.includes(f.path)) x.view.exclude = x.view.exclude.filter((p) => p !== f.path);
                    else x.view.include.push(f.path);
                } else {
                    x.view.include = x.view.include.filter((p) => p !== f.path);
                    x.view.exclude.push(f.path);
                }
            }) })),
        ] },
        // first four mirror the canvas context menu (package.json, group 1_file)
        { caption: 'File', items: [
            ...(settings.autoSave ? [] : [{ label: 'Save (.gaffy)', title: 'save this graph (.baggy/gaffy/)', act: () => api.postMessage({ type: 'save' }) }]),
            { label: 'Frozen', on: settings.held, title: settings.held
                ? 'opened frozen: no language-server updates, settled moves not written; click to unfreeze (Ctrl+Z freezes again)'
                : 'freeze: no language-server updates, settled moves not written (Ctrl+Z unfreezes)',
            act: () => api.postMessage({ type: 'hold', on: !settings.held }) },
            { label: 'Autosave Graphs', title: 'gaffy.autoSave (workspace setting, same as the canvas menu entry): new graphs are written to .baggy/gaffy/ and every graph is saved after each change; off: a new graph opens unsaved, Save (.gaffy) keeps it',
                on: settings.autoSave, act: () => api.postMessage({ type: 'setting', key: 'autoSave', value: !settings.autoSave }) },
            { label: 'Save as Text (.txt, .md)', title: '.baggy/gaffy/<symbol>_<commit>.md and .txt, then _2, _3 (x)', act: () => api.postMessage({ type: 'export' }) },
            { label: 'Export links: git web', on: settings.exportWebLinks, sub: true,
                title: 'gaffy.exportWebLinks (workspace): .md export links to the git remote (origin) at the current commit, valid once pushed; off: links relative to .baggy/gaffy/',
                act: () => api.postMessage({ type: 'setting', key: 'exportWebLinks', value: !settings.exportWebLinks }) },
            { label: 'Refresh Language Server', disabled: settings.held, title: settings.held ? 'frozen: unfreeze first' : v.arrange === 'grow'
                ? 'calls of the functions on screen from the language server; the others when a side opens onto them. Unanswered functions keep their calls (r)'
                : 'calls of the functions on screen from the language server, then the levels within the call depths. Unanswered functions keep their calls (r)',
            act: () => api.postMessage({ type: 'refresh' }) },
            { label: 'Edit style.json', title: '.baggy/gaffy/style.json: defaults for new views (edge style, curve, grouping), colors, font, spacing', act: () => api.postMessage({ type: 'editStyle' }) },
            { label: 'Settings', title: 'VS Code Settings, filtered to gaffy', act: () => api.postMessage({ type: 'openSettings' }) },
        ] },
    ];

    const tb = select('#toolbar');
    tb.selectAll('*').remove();
    for (const b of bar) {
        if (b.text) { tb.append('span').attr('class', 'depth').attr('title', b.title).text(b.label); continue; }
        tb.append('button').attr('class', b.on ? 'on' : null).attr('title', b.title).property('disabled', !!b.disabled).text(b.label)
            .on('click', (ev: MouseEvent) => { ev.stopPropagation(); b.act(); });
    }
    const wrap = tb.append('span').attr('class', 'opts');
    wrap.append('button').attr('class', optsOpen ? 'on' : null).text('☰ Options ▾').attr('title', 'layout, namespaces, edges, tree parent, arrange, folders, file')
        .on('click', (ev: MouseEvent) => { ev.stopPropagation(); optsOpen = !optsOpen; toolbar(); });
    if (optsOpen) {
        const panel = wrap.append('div').attr('class', 'panel').on('click', (ev: MouseEvent) => ev.stopPropagation());
        for (const sec of sections) {
            panel.append('div').attr('class', 'caption').text(sec.caption);
            for (const it of sec.items) {
                const radio = sec.radio && !it.check;
                const row = panel.append('div').attr('class', it.sub ? 'item sub' : 'item').attr('title', it.title).on('click', () => it.act());
                row.append('span').attr('class', 'check').text(it.on === undefined ? '' : it.on ? (radio ? '●' : '✓') : (radio ? '○' : ''));
                row.append('span').text(it.label);
            }
        }
    }
}

document.addEventListener('click', () => { if (optsOpen) { optsOpen = false; toolbar(); } });

/**
 * Status line: language-server work, a refused action, counts, selection, the expansion mode, layout debugging,
 * then states that change behavior (frozen, unsaved, truncated, unrouted calls) and the last build.
 */
function status() {
    const el = select('#status');
    const working = busy ? `⟳ language server: ${phase || 'working'} ${'.'.repeat(dots)}` : '';
    el.classed('busy', busy).classed('flash', !!flashText);
    if (!scene || !doc) { el.text(working); return; }
    const v = doc.view;
    const parts = [...(flashText ? [`⚠ ${flashText}`] : []), ...(working ? [working] : []), `${scene.vg.nodes.size} nodes`, `${scene.vg.edges.length} calls`];
    if (selected.size) parts.push(`${selected.size} selected`);
    if (selCalls.size === 1) {
        const { caller, called } = asCall(unkey([...selCalls][0]));
        parts.push(`call ${scene.graph.nodes[caller]?.name ?? caller}() → ${scene.graph.nodes[called]?.name ?? called}()`);
    } else if (selCalls.size) parts.push(`${selCalls.size} calls selected`);
    parts.push(v.arrange === 'grow' ? '>> Individual' : '+ - Full layer');
    if (v.between) parts.push('Filter: paths between seeds');
    if (settings.debugLayout) {
        const n = decisions.filter((d) => d.flag).length;
        const off = rulesOff();
        parts.push(`Layout Debug: ${decisions.length} decisions, ${n} flagged${off.size ? `, ${off.size} rules off` : ''}`);
    }
    if (v.static) parts.push('Static');
    else if (settings.held) parts.push('Frozen');
    if (settings.unsaved) parts.push('Unsaved');
    if (doc.truncated) parts.push('truncated at gaffy.maxNodes');
    if (scene.grid.unrouted) parts.push(`${scene.grid.unrouted} calls unrouted`);
    if (note) parts.push(note);
    if (!busy && doc.updated) parts.push(`built ${new Date(doc.updated).toLocaleString()}${doc.commit ? ` at ${doc.commit}` : ''}`);
    el.text(parts.join(' · '));
}

const pair = (x: unknown): [number, number] | undefined =>
    (Array.isArray(x) && x.length === 2 && x.every((n) => Number.isInteger(n) && n >= 0) ? [x[0], x[1]] : undefined);

/**
 * Lean progress bar at the foot (host/lean.ts `progress`): files of this view read (statement and status of each of its
 * declarations), then files of the package; hidden when both are complete or the view holds no Lean declaration.
 */
function leanBar(viewIn: unknown, pkgIn: unknown, paused?: string) {
    const bar = select('#leanbar');
    const view = pair(viewIn), pkg = pair(pkgIn);
    const viewOpen = !!view && view[0] < view[1], pkgOpen = !!pkg && pkg[0] < pkg[1];
    if (!viewOpen && !pkgOpen) { bar.classed('on', false); return; }
    const [d, t] = viewOpen ? view! : pkg!;
    bar.classed('on', true).classed('paused', !!paused);
    bar.select('.fill').style('width', `${t ? Math.round((100 * d) / t) : 0}%`);
    const parts = [view ? `this view ${view[0]}/${view[1]} files` : '', pkg ? `package ${pkg[0]}/${pkg[1]} files` : '', paused ?? ''].filter(Boolean);
    bar.select('.text').text(`Lean records: ${parts.join(' · ')}`);
    bar.attr('title', 'gaffy\'s Lean worker reads statements and status: the declarations of this view first, then the rest of the package');
}

/** Progress line over the graph while a build runs. */
function banner(text: string | undefined) {
    const b = select('#banner');
    b.classed('on', !!text && busy).text(text ? `⟳ ${text}` : '');
}

function showError(msg: string) {
    root.selectAll('*').remove();
    root.append('text').attr('class', 'empty').attr('x', 0).attr('y', 16).text(msg);
}

// last statement: all module bindings exist before the host replies
api.postMessage({ type: 'ready' });
