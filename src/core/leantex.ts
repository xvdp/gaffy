/** @xvdp
 * Lean source text => LaTeX, symbol by symbol (Lean hover, "LaTeX from source text"): the declaration as written,
 * each token mapped (`∀` => `\forall`, `ℝ` => `\mathbb{R}`, `x₁` => `x_{1}`, `x ^ (a - 1)` => `x^{(a - 1)}`);
 * names of more than one letter as `\operatorname`; source lines kept as rows. No structure beyond exponents:
 * `f x`, `(n : ℂ)` and dot notation `χ.IsPrimitive` stay as typed. The checked statement with structure comes from
 * the kernel records (lean/v<x.y>/GaffyWorker.lean, GaffyTex).
 */

const GREEK: Record<string, string> = {
    α: '\\alpha', β: '\\beta', γ: '\\gamma', δ: '\\delta', ε: '\\varepsilon', ζ: '\\zeta', η: '\\eta', θ: '\\theta',
    ι: '\\iota', κ: '\\kappa', λ: '\\lambda', μ: '\\mu', ν: '\\nu', ξ: '\\xi', π: '\\pi', ρ: '\\rho', σ: '\\sigma',
    τ: '\\tau', υ: '\\upsilon', φ: '\\varphi', χ: '\\chi', ψ: '\\psi', ω: '\\omega', Γ: '\\Gamma', Δ: '\\Delta',
    Θ: '\\Theta', Λ: '\\Lambda', Ξ: '\\Xi', Π: '\\Pi', Σ: '\\Sigma', Φ: '\\Phi', Ψ: '\\Psi', Ω: '\\Omega',
};

const NAMES: Record<string, string> = {
    'ℝ': '\\mathbb{R}', 'ℂ': '\\mathbb{C}', 'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}', 'ℚ': '\\mathbb{Q}', '𝔸': '\\mathbb{A}',
    'Real.pi': '\\pi', 'Complex.I': 'i', riemannZeta: '\\zeta', 'Real.exp': '\\exp', 'Complex.exp': '\\exp',
    'Real.log': '\\log', 'Complex.log': '\\log', 'Real.sin': '\\sin', 'Real.cos': '\\cos', 'Real.sqrt': '\\sqrt',
    True: '\\top', False: '\\bot', atTop: '\\mathrm{atTop}', in: '\\text{ in }', fun: '', λ: '',
    Prop: '\\mathrm{Prop}', Type: '\\mathrm{Type}', Set: '\\operatorname{Set}', if: '\\text{if }', then: '\\text{ then }',
    else: '\\text{ else }', let: '\\text{let }', have: '\\text{have }', show: '\\text{show }', from: '\\text{ from }',
};

const SYMS: [string, string][] = [
    [':=', '\\coloneqq '], ['⊕ᵥ', '\\oplus '], ['⊕', '\\oplus '], ['↦', '\\mapsto '], ['=>', '\\mapsto '], ['<->', '\\iff '], ['->', '\\to '], ['∀ᶠ', '\\forall^{\\mathrm{f}} '],
    ['∃ᶠ', '\\exists^{\\mathrm{f}} '], ['∃!', '\\exists! '], ['⬝ᵥ', '\\cdot '], ['*ᵥ', '\\cdot '], ['ᵥ*', '\\cdot '], ['⁻¹', '^{-1}'],
    ['≠', '\\neq '], ['≤', '\\le '], ['≥', '\\ge '], ['<=', '\\le '], ['>=', '\\ge '], ['..', '\\ldots '],
    ['→', '\\to '], ['↔', '\\iff '], ['∧', '\\land '], ['∨', '\\lor '], ['¬', '\\neg '], ['∀', '\\forall '], ['∃', '\\exists '],
    ['∈', '\\in '], ['∉', '\\notin '], ['⊆', '\\subseteq '], ['⊂', '\\subset '], ['∪', '\\cup '], ['∩', '\\cap '], ['∅', '\\emptyset '],
    ['∘', '\\circ '], ['×', '\\times '], ['•', '\\cdot '], ['*', '\\cdot '], ['∑', '\\sum '], ['∏', '\\prod '], ['∫', '\\int '],
    ['‖', '\\| '], ['∞', '\\infty '], ['⊤', '\\top '], ['⊥', '\\bot '], ['⟨', '\\langle '], ['⟩', '\\rangle '], ['↑', ''], ['⇑', ''],
    ['∂', '\\partial '], ['√', '\\sqrt '], ['≃', '\\simeq '], ['≅', '\\cong '], ['≈', '\\approx '], ['∣', '\\mid '], ['⌊', '\\lfloor '],
    ['⌋', '\\rfloor '], ['⌈', '\\lceil '], ['⌉', '\\rceil '], ['ᶜ', '^{c}'], ['ᵀ', '^{T}'], ['ᴴ', '^{H}'], ['%', '\\bmod '],
    ['{', '\\{'], ['}', '\\}'], ['#', '\\#'], ['&', '\\&'], ['$', ''], ['<|', ''], ['|>', ''], ['_', '\\_'], ['~', '\\sim '],
    [',', ',\\ '], ['·', '\\cdot '], ['⦃', '\\{'], ['⦄', '\\}'],
];

const SUB = '₀₁₂₃₄₅₆₇₈₉';
/** Text of `\\operatorname`: TeX specials escaped, Greek letters as commands, subscript digits as subscripts. */
const escName = (s: string) => [...s].map((c) => {
    if ('\\#$%&_{}^~'.includes(c)) return c === '\\' ? '\\backslash ' : c === '^' ? '\\^{}' : c === '~' ? '\\~{}' : `\\${c}`;
    if (GREEK[c]) return `${GREEK[c]}{}`;
    if (SUB.includes(c)) return `_{${SUB.indexOf(c)}}`;
    return c;
}).join('');

/** One letter (Latin or Greek) with digits, subscript digits or primes: italic with subscript; else undefined. */
function variable(s: string): string | undefined {
    const m = /^([A-Za-zͰ-Ͽ])([0-9₀-₉]*)('*)$/u.exec(s);
    if (!m) return undefined;
    const sub = [...m[2]].map((c) => (SUB.includes(c) ? String(SUB.indexOf(c)) : c)).join('');
    return (GREEK[m[1]] ? `${GREEK[m[1]]} ` : m[1]) + (sub ? `_{${sub}}` : '') + m[3];
}

function name(id: string): string {
    if (NAMES[id] !== undefined) return NAMES[id];
    // units of a ring: `ℤˣ`
    if (id.length > 1 && id.endsWith('ˣ')) return `${name(id.slice(0, -1))}^{\\times}`;
    const parts = id.split('.');
    return parts.map((p, i) => {
        if (i === 0 && NAMES[p] !== undefined) return NAMES[p];
        return variable(p) ?? `\\operatorname{${escName(p)}}`;
    }).join('.');
}

const TOKEN = /\s+|✝[⁰¹²³⁴⁵⁶⁷⁸⁹]*|[⁰¹²³⁴⁵⁶⁷⁸⁹]+|\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*"|[\p{L}_][\p{L}\p{N}_'!?₀-₉]*(?:\.[\p{L}_][\p{L}\p{N}_'!?₀-₉]*)*|./gu;

/** Comments and docstrings removed; lines kept. */
function uncomment(code: string): string {
    let out = '', depth = 0;
    for (let i = 0; i < code.length; i++) {
        const two = code.slice(i, i + 2);
        if (depth) { if (two === '/-') { depth++; i++; } else if (two === '-/') { depth--; i++; } else if (code[i] === '\n') out += '\n'; continue; }
        if (two === '/-') { depth++; i++; continue; }
        if (two === '--') { while (i < code.length && code[i] !== '\n') i++; out += '\n'; continue; }
        out += code[i];
    }
    return out;
}

/**
 * LaTeX of a declaration as written. `head`: keyword and name (`lemma Foo.bar`), shown as text; `tex`: the rest,
 * one array row per source line.
 */
export function sourceTex(code: string): { head: string; tex: string } {
    const text = uncomment(code).trim();
    const hm = /^(?:@\[[^\]]*\]\s*)*((?:(?:private|protected|noncomputable|nonrec|partial|unsafe)\s+)*(?:theorem|lemma|def|abbrev|instance|structure|class|inductive|axiom|opaque|example))\s*([^\s({[⦃:]*)/u.exec(text);
    const head = hm ? `${hm[1]} ${hm[2]}`.trim() : '';
    const rest = hm ? text.slice(hm[0].length) : text;
    const rows: string[] = [];
    for (const line of rest.split('\n')) {
        const toks = line.trim().match(TOKEN) ?? [];
        let out = '';
        for (let i = 0; i < toks.length; i++) {
            const t = toks[i];
            if (/^\s+$/.test(t)) { out += ' '; continue; }
            if (t === '^') {
                // exponent: the next group
                let j = i + 1;
                while (j < toks.length && /^\s+$/.test(toks[j])) j++;
                if (j >= toks.length) { out += '\\^{}'; continue; }
                let k = j, depth = 0, group = '';
                if (toks[j] === '(') {
                    for (; k < toks.length; k++) { if (toks[k] === '(') depth++; else if (toks[k] === ')') depth--; group += toks[k]; if (!depth) break; }
                } else group = toks[j];
                out += `^{${sourceTex(group).tex.replace(/^\\begin\{array\}\{l\}|\\end\{array\}$/g, '')}}`;
                i = k;
                continue;
            }
            if (/^\d/.test(t)) { out += t; continue; }
            // inaccessible names (`x✝³`) and superscript digits
            const sup = (s: string) => [...s].map((c) => String('⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c))).join('');
            if (t.startsWith('✝')) { out += `^{\\dagger${t.length > 1 ? ` ${sup(t.slice(1))}` : ''}}`; continue; }
            if (/^[⁰¹²³⁴⁵⁶⁷⁸⁹]+$/.test(t)) { out += `^{${sup(t)}}`; continue; }
            if (t.startsWith('"')) { out += `\\text{${escName(t)}}`; continue; }
            if (/^[\p{L}_]/u.test(t) && t !== '_') { out += name(t); continue; }
            const two = toks.slice(i, i + 2).join(''), three = toks.slice(i, i + 3).join('');
            const sym = SYMS.find(([s]) => s === three) ?? SYMS.find(([s]) => s === two) ?? SYMS.find(([s]) => s === t);
            if (sym) { out += sym[1]; i += [...sym[0].match(TOKEN) ?? []].length - 1; continue; }
            out += escName(t);
        }
        if (out.trim()) rows.push(out.trim());
    }
    return { head, tex: `\\begin{array}{l}${rows.join(' \\\\ ')}\\end{array}` };
}
