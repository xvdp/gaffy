import { describe, expect, it } from 'vitest';
import { buildScene } from '../src/core/scene';
import { DEFAULT_STYLE } from '../src/core/style';
import { fixtureDoc, k } from './fixtures';

// shoo => Complex (a type that is also the namespace of its members), shoo => Complex.re (a data field),
// shoo => Complex.exp (a member function), shoo => magoo, magoo => Nat
const E: [string, string][] = [
    ['foo.ghoul:shoo', 'aloo.patata:Complex'],
    ['foo.ghoul:shoo', 'aloo.patata:Complex.re'],
    ['foo.ghoul:shoo', 'aloo.patata:Complex.exp'],
    ['foo.ghoul:shoo', 'foo.ghoul:magoo'],
    ['foo.ghoul:magoo', 'scoobie:Nat'],
];
const names = (keys: Iterable<string>) => [...keys].map((x) => x.slice(x.indexOf('#') + 1)).sort();

describe('Lean types and data fields as symbols (view.leanTypes)', () => {
    const style = { ...DEFAULT_STYLE, boxes: { ...DEFAULT_STYLE.boxes, enabled: false } };
    const shoo = k('foo.ghoul:shoo'), magoo = k('foo.ghoul:magoo'), complex = k('aloo.patata:Complex'), nat = k('scoobie:Nat');
    const re = k('aloo.patata:Complex.re');
    const doc = (leanTypes?: 'nodes') => {
        const d = fixtureDoc(E, { arrange: 'auto', seeds: [shoo], depthUp: 0, depthDown: 2, ...(leanTypes ? { leanTypes } : {}) });
        d.graph.nodes[complex].leanType = true;
        d.graph.nodes[nat].leanType = true;
        d.graph.nodes[re].leanField = true;
        return d;
    };

    it('default: types and data fields leave the graph, other members stay, users list them as symbols with their keys', () => {
        const sc = buildScene(doc(), style);
        expect(names(sc.vg.nodes.keys())).toEqual(['Complex.exp', 'magoo', 'shoo']);
        expect(sc.decor.get(shoo)?.types).toEqual([{ key: complex, text: 'ℂ' }, { key: re, text: 'Re' }]);
        expect(sc.decor.get(shoo)?.post).toBe(' ℂ Re');
        expect(sc.decor.get(magoo)?.types).toEqual([{ key: nat, text: 'ℕ' }]);
    });

    it('nodes: types drawn as vertices, no symbols', () => {
        const sc = buildScene(doc('nodes'), style);
        expect(names(sc.vg.nodes.keys())).toEqual(['Complex', 'Complex.exp', 'Complex.re', 'Nat', 'magoo', 'shoo']);
        expect(sc.decor.get(shoo)?.types).toBeUndefined();
    });

    it('a type as seed stays a vertex', () => {
        const d = doc();
        d.view.seeds = [shoo, complex];
        expect(names(buildScene(d, style).vg.nodes.keys())).toContain('Complex');
    });
});
