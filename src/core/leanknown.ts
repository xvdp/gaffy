/** @xvdp
 * Known-results report of a Lean package's theorems: per theorem, whether a dependency (Mathlib) proves its
 * statement directly (library search of lean/v<x.y>/GaffyKnown.lean, run without the project's modules), whether
 * its statement names project definitions (then no dependency states it as written), and citations: its docstring
 * (theorem numbers, author and year, arXiv, DOI) and the project's REFERENCES.md (a table whose cells name modules as
 * `Dir/Module` paths). Classes, in order: dependency proves it; cited; states project definitions; neither.
 * The graph gives no novelty: "neither" means not found and not cited, for a literature check.
 */

export type Search = 'found' | 'not found' | 'timeout' | 'error' | 'skipped';
export interface KnownRow {
    name: string;
    module: string;
    /** Statement names a constant of the package itself. */
    projectStatement: boolean;
    search: Search;
    by: string[];
    docCites: string[];
    moduleCites: string[];
}

/** Citation-like phrases of a docstring: theorem numbers, author and year, arXiv identifiers, DOIs. */
export function docCitations(doc: string | undefined): string[] {
    if (!doc) return [];
    const out = new Set<string>();
    const pats = [
        /\b(?:Theorem|Thm\.?|Lemma|Proposition|Prop\.|Corollary|Cor\.|Section|Sec\.|Chapter|Ch\.|Definition|Def\.|Remark|Eq\.|Equation)\s*\(?\d+(?:\.\d+)*[a-z]?\)?/g,
        /§\s*\d+(?:\.\d+)*/g,
        /\b[A-Z][a-zà-ÿ'’]+(?:\s*(?:[-–—]|and|&)\s*[A-Z][a-zà-ÿ'’]+)*,?\s*\(?(?:1[89]|20)\d\d[a-z]?\)?/g,
        /\barXiv:\s*\d{4}\.\d{4,5}(?:v\d+)?/gi,
        /\bdoi:\s*10\.\d{4,9}\/\S+/gi,
        /\[[A-Z][A-Za-z]+(?:\d{2,4}|[A-Z]{1,3}\d{0,4})\]/g,
    ];
    for (const re of pats) for (const m of doc.matchAll(re)) out.add(m[0].trim().replace(/[.,;:]$/, ''));
    return [...out].slice(0, 12);
}

/**
 * Citations per module from REFERENCES.md: Markdown table rows whose first cell is the citation and whose other
 * cells name modules in backticks (`Lib/Adelic/Basic`, `New.Main`).
 */
export function referencesByModule(md: string): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const line of md.split('\n')) {
        if (!/^\s*\|/.test(line) || /^\s*\|\s*[-:]/.test(line)) continue;
        const cells = line.split('|').slice(1, -1).map((c) => c.trim());
        if (cells.length < 2) continue;
        const mods = [...cells.slice(1).join(' ').matchAll(/`([A-Za-z0-9_'.\/]+)`/g)].map((m) => m[1].replace(/\//g, '.'));
        for (const m of mods) {
            const l = out.get(m) ?? [];
            if (!l.includes(cells[0]) && l.length < 20) l.push(cells[0]);
            out.set(m, l);
        }
    }
    return out;
}

export type KnownClass = 'dependency' | 'cited' | 'project' | 'neither';
export function classOf(r: KnownRow): KnownClass {
    if (r.search === 'found') return 'dependency';
    if (r.docCites.length || r.moduleCites.length) return 'cited';
    if (r.projectStatement) return 'project';
    return 'neither';
}

const CLASS_TEXT: Record<KnownClass, string> = {
    dependency: 'A dependency proves the statement directly (library search found a lemma)',
    cited: 'Cited: docstring or REFERENCES.md names a source',
    project: 'Statement names project definitions; not cited',
    neither: 'Statement in dependency terms; not found by the search, not cited',
};

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** Markdown report. `scope`: what was examined; `heartbeats`: search limit (thousands). */
export function knownMarkdown(pkg: string, scope: string, rows: KnownRow[], heartbeats: number, seconds: number): string {
    const by = new Map<KnownClass, KnownRow[]>();
    for (const r of rows) { const c = classOf(r); by.set(c, [...(by.get(c) ?? []), r]); }
    const out = [`# Known results: ${pkg}`, '',
        `${scope}: ${rows.length} theorems. Library search (\`exact?\`) on statements that name only dependency constants, run with the dependencies imported and none of the project's modules, ${heartbeats} thousand heartbeats each; ${Math.round(seconds)} s. Citations from docstrings and REFERENCES.md.`, '',
        'Novelty is a claim about the literature, which the graph does not hold: a theorem that is not found and not cited still needs a literature check.', '',
        '| class | theorems |', '|---|---|'];
    for (const c of ['dependency', 'cited', 'project', 'neither'] as KnownClass[]) out.push(`| ${CLASS_TEXT[c]} | ${by.get(c)?.length ?? 0} |`);
    const searched = rows.filter((r) => r.search !== 'skipped');
    out.push('', `Searched: ${searched.length}; found ${searched.filter((r) => r.search === 'found').length}, not found ${searched.filter((r) => r.search === 'not found').length}, time limit ${searched.filter((r) => r.search === 'timeout').length}, errors ${searched.filter((r) => r.search === 'error').length}.`, '');
    for (const c of ['dependency', 'cited', 'project', 'neither'] as KnownClass[]) {
        const rs = by.get(c);
        if (!rs?.length) continue;
        out.push(`## ${CLASS_TEXT[c]} (${rs.length})`, '', '| theorem | module | search | citations |', '|---|---|---|---|');
        for (const r of rs.sort((a, b) => a.module.localeCompare(b.module) || a.name.localeCompare(b.name))) {
            const search = r.search === 'found' ? `found: ${r.by.map((x) => `\`${x}\``).join(', ')}` : r.search;
            const cites = [...r.docCites.map((x) => `doc: ${x}`), ...r.moduleCites.slice(0, 4).map((x) => `module: ${x}`)].join('; ');
            out.push(`| \`${esc(r.name)}\` | \`${esc(r.module)}\` | ${esc(search)} | ${esc(cites)} |`);
        }
        out.push('');
    }
    return out.join('\n');
}
