import { describe, expect, it } from 'vitest';
import {
    emptyKernel, externalFileText, lineRecord, mergeRecord, moduleFileText, parseExternalFile, parseModuleFile, parseSharedFile, putRecord,
    sharedFileText, statusOfRecord, usesOf,
} from '../src/core/leanstore';

describe('Lean record store', () => {
    it('worker lines: statements with uses, constants, axioms; private names as written', () => {
        const s = lineRecord({ t: 's', n: '_private.Moo.Zoinks.0.Zoinks.shoo', k: 0, m: 'Moo.Zoinks', f: 0, l: 7, ty: ['Moo.doo'], va: [], tex: 'x', en: 'X.', nm: ['Moo.P'], doc: '' })!;
        expect(s.name).toBe('Zoinks.shoo');
        expect(s.rec).toMatchObject({ kind: 0, module: 'Moo.Zoinks', line: 7, type: ['Moo.doo'], value: [], tex: 'x', named: ['Moo.P'] });
        expect(lineRecord({ t: 'a', n: 'Moo.doo', x: ['propext'], so: false })).toEqual({ name: 'Moo.doo', rec: { axioms: ['propext'], sorry: false } });
        expect(lineRecord({ t: 'done', id: 3 })).toBeUndefined();
    });

    it('merges records field by field; status once the axioms are known', () => {
        const m = new Map();
        mergeRecord(m, 'Moo.doo', { kind: 0, module: 'Moo.Base', flags: 0, line: 3 });
        expect(statusOfRecord(m.get('Moo.doo'))).toBeUndefined();
        mergeRecord(m, 'Moo.doo', { axioms: ['propext', 'Classical.choice'], sorry: false });
        expect(m.get('Moo.doo')).toMatchObject({ kind: 0, module: 'Moo.Base', line: 3 });
        expect(statusOfRecord(m.get('Moo.doo'))).toBe('proved');
        mergeRecord(m, 'Moo.ax', { kind: 0, axioms: ['Moo.myAxiom'] });
        expect(statusOfRecord(m.get('Moo.ax'))).toBe('axiom');
    });

    it('kernel data filled as records arrive: constants first, axioms later; uses split by package', () => {
        const k = emptyKernel();
        putRecord(k, 'Moo.doo', { kind: 1, module: 'Moo.Base', flags: 0, line: 3 }, true);
        putRecord(k, 'Lib.magoo', { kind: 0, module: 'Lib.Core', flags: 0, line: 1 }, false);
        putRecord(k, 'Moo.shoo', { kind: 0, module: 'Moo.Base', flags: 0, line: 9, type: ['Moo.doo'], value: ['Lib.magoo'], tex: 't' }, true);
        expect(k.decls.get('Moo.shoo')!.axioms).toBe(-1);
        putRecord(k, 'Moo.shoo', { axioms: ['propext'], sorry: false }, true);
        expect(k.decls.get('Moo.shoo')!.axioms).toBe(1);
        expect(k.axioms).toEqual(['propext']);
        const r = { kind: 0, module: 'Moo.Base', flags: 0, line: 9, type: ['Moo.doo'], value: ['Lib.magoo'] };
        expect(usesOf(r, (m) => m.startsWith('Moo.'), k)).toEqual({ own: ['Moo.doo'], other: ['Lib.magoo'] });
    });

    it('files round trip: own module, external constants, shared statements', () => {
        const records = new Map([['Moo.shoo', { kind: 0, module: 'Moo.Base', flags: 0, line: 9, type: ['Moo.doo'], value: [], tex: 't', en: 'e', named: [], doc: 'd', axioms: ['propext'], sorry: false }]]);
        const own = parseModuleFile(moduleFileText({ module: 'Moo.Base', fp: '10:20', script: 'h', status: 's', decls: ['Moo.shoo'], records }))!;
        expect(own.records.get('Moo.shoo')).toEqual(records.get('Moo.shoo'));
        expect(own.decls).toEqual(['Moo.shoo']);
        const ext = parseExternalFile(externalFileText({ fp: 'f', records: new Map([['Lib.magoo', { kind: 0, module: 'Lib.Core', flags: 0, line: 1, axioms: [] }]]) }))!;
        expect(ext.records.get('Lib.magoo')!.axioms).toEqual([]);
        const sh = parseSharedFile(sharedFileText({ module: 'Lib.Core', script: 'h', records: new Map([['Lib.magoo', { kind: 0, module: 'Lib.Core', flags: 0, line: 1, tex: 'm' }]]) }))!;
        expect(sh.records.get('Lib.magoo')!.tex).toBe('m');
        expect(parseModuleFile('{"gaffy": "lean-shared", "format": 1, "module": "X"}')).toBeUndefined();
    });
});
