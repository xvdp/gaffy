/-
gaffy: declarations of a Lake package with their kernel dependencies, as one JSON file.
Run by gaffy (src/host/leankernel.ts) in the package folder:
  lake env lean --run <gaffy>/lean/v4.35/GaffyDeps.lean <out.json> <Module>...
Reads compiled .olean files only: builds nothing, checks nothing again, writes only <out.json>.

Output (format 1):
  names:   constant and module names, referenced by index
  consts:  [name, kind, module, flags, line, axioms] per constant in the file: kind 0 theorem, 1 def, 2 axiom,
           3 opaque, 4 inductive, 5 constructor, 6 recursor, 7 quot; module -1 unknown; flags (bits): 1 instance,
           2 class, 4 class projection, 8 structure projection, 16 generated (internal name, matcher, auxiliary
           recursor, no confusion), 32 core (module under Init, Std or Lean), 64 declares a type (its type ends,
           under its binders, in `Sort u` with u not 0: structures, inductive types, type-valued definitions; not
           propositions or predicates); line: 1-based declaration line, 0 unknown; axioms: transitive axiom bits as
           in decls, 0 when not computed
  decls:   [name, statement uses, proof uses, axioms, own sorry] per declaration written in the given modules:
           uses: name indices, generated constants replaced by what they use; proof uses exclude statement uses;
           axioms: bit i set = axioms[i] in the transitive closure (statement and proof); own sorry: 1 when the
           declaration's own terms use sorryAx
  axioms:  axiom names of the bits
  docs:    [name, docstring] per declaration with a docstring, and per external constant in tex
  tex:     [name, LaTeX rows, English, names] per declaration, and per external constant (other packages, Lean core)
           that a declaration's statement uses or that defines a proposition or predicate a declaration uses: its
           statement (GaffyTex.statement: a definition by its value, a structure by its fields, else the type), rows
           separated by newlines; names: the propositions a theorem stated by name points to (GaffyTex.byName), else
           empty; GaffyTex.lean, inserted at its marker line by gaffy
-/
import Lean
open Lean Meta

namespace GaffyDeps

def kindCode : ConstantInfo → Nat
  | .thmInfo _ => 0 | .defnInfo _ => 1 | .axiomInfo _ => 2 | .opaqueInfo _ => 3
  | .inductInfo _ => 4 | .ctorInfo _ => 5 | .recInfo _ => 6 | .quotInfo _ => 7

def isCoreModule (m : Name) : Bool :=
  match m.getRoot with
  | `Init | `Std | `Lean => true
  | _ => false

def generated (env : Environment) (n : Name) : Bool :=
  n.isInternalDetail || isAuxRecursor env n || isNoConfusion env n || isMatcherCore env n

/-- Declares a type: its type ends, under its binders, in `Sort u` with `u` not `0`. -/
def declaresType (ci : ConstantInfo) : Bool :=
  match ci.type.getForallBody.consumeMData with
  | .sort l => !(l matches .zero)
  | _ => false

def flagsOf (env : Environment) (n : Name) : Nat := Id.run do
  let mut f := 0
  if let some ci := env.find? n then
    if declaresType ci then f := f ||| 64
  if isInstanceCore env n then f := f ||| 1
  if isClass env n then f := f ||| 2
  if let some p := env.getProjectionFnInfo? n then f := f ||| (if p.fromClass then 4 else 8)
  if generated env n then f := f ||| 16
  if let some i := env.getModuleIdxFor? n then
    if let some m := env.header.moduleNames[i.toNat]? then
      if isCoreModule m then f := f ||| 32
  return f

/-- Constants of `e`, with generated constants replaced by what they use (transitively, memoized). -/
partial def visible (env : Environment) (memo : IO.Ref (Std.HashMap Name NameSet)) (s : NameSet) : IO NameSet := do
  let mut out : NameSet := {}
  for c in s do
    if generated env c then
      let inner ← match (← memo.get)[c]? with
        | some v => pure v
        | none => do
          memo.modify (·.insert c {})   -- cycle guard
          let v ← match env.find? c with
            | some ci => visible env memo ci.getUsedConstantsAsSet
            | none => pure {}
          memo.modify (·.insert c v)
          pure v
      out := inner.foldl (·.insert ·) out
    else out := out.insert c
  return out

/-- Transitive axiom bits of `root`: iterative post-order over used constants; members of a cycle see the
others' bits only when those finished first. -/
def axiomBits (env : Environment) (memo : IO.Ref (Std.HashMap Name UInt64)) (axs : IO.Ref (Array Name))
    (root : Name) : IO UInt64 := do
  let mut stack : Array (Name × Bool) := #[(root, false)]
  let mut busy : NameSet := {}
  while h : stack.size > 0 do
    let (n, done) := stack[stack.size - 1]
    stack := stack.pop
    if (← memo.get).contains n then continue
    match env.find? n with
    | none => memo.modify (·.insert n 0)
    | some ci =>
      if ci matches .axiomInfo _ then
        let a ← axs.get
        let i := (a.idxOf? n).getD a.size
        if i == a.size then axs.set (a.push n)
        memo.modify (·.insert n ((1 : UInt64) <<< i.toUInt64))
      else if done then
        let seen ← memo.get
        let mut m : UInt64 := 0
        for d in ci.getUsedConstantsAsSet do m := m ||| seen.getD d 0
        memo.modify (·.insert n m)
        busy := busy.erase n
      else if !busy.contains n then
        busy := busy.insert n
        stack := stack.push (n, true)
        for d in ci.getUsedConstantsAsSet do
          if !(← memo.get).contains d && !busy.contains d then stack := stack.push (d, false)
  return (← memo.get).getD root 0

def str (s : String) : String := (Json.str s).compress

end GaffyDeps


-- gaffy: GaffyTex.lean


/-- Names a statement points to (GaffyTex.statementRefs), as a JSON array. -/
def refsJson (env : Environment) (ci : ConstantInfo) : String :=
  "[" ++ ", ".intercalate ((GaffyTex.statementRefs env ci).toList.map (GaffyDeps.str ·.toString)) ++ "]"

open GaffyDeps in
unsafe def main (args : List String) : IO UInt32 := do
  let out :: mods := args | IO.eprintln "usage: GaffyDeps.lean <out.json> <Module>..."; return 2
  let t0 ← IO.monoMsNow
  initSearchPath (← findSysroot)
  enableInitializersExecution
  let modNames := mods.map String.toName
  let env ← importModules (modNames.toArray.map ({ module := · })) {} (loadExts := true)
  let t1 ← IO.monoMsNow
  IO.eprintln s!"gaffy: imported {env.header.moduleNames.size} modules in {t1 - t0} ms"
  let own : NameSet := modNames.foldl (·.insert ·) {}
  -- declarations written in the given modules: a source range, not generated, not a recursor or constructor
  let mut decls : Array ConstantInfo := #[]
  for (n, ci) in env.constants.map₁.toList do
    let some i := env.getModuleIdxFor? n | continue
    let some m := env.header.moduleNames[i.toNat]? | continue
    if !own.contains m || generated env n then continue
    if ci matches .recInfo _ || ci matches .ctorInfo _ || ci matches .quotInfo _ then continue
    if (declRangeExt.find? env n).isNone then continue
    decls := decls.push ci
  let vmemo ← IO.mkRef ({} : Std.HashMap Name NameSet)
  let amemo ← IO.mkRef ({} : Std.HashMap Name UInt64)
  let axs ← IO.mkRef (#[] : Array Name)
  -- names: module names first (module indices), then constants; constants keep their own index map, so a
  -- constant named like a module gets its own entry
  let mut names : Array Name := env.header.moduleNames
  let mut index : Std.HashMap Name Nat := {}
  let mut rows : Array String := #[]
  let mut docs : Array String := #[]
  let mut texs : Array String := #[]
  -- external constants a statement uses, and every external constant used (definitions of propositions)
  let mut extStmt : NameSet := {}
  let mut extUsed : NameSet := {}
  for ci in decls do
    let n := ci.name
    let stmt ← visible env vmemo ci.type.getUsedConstantsAsSet
    let all ← visible env vmemo ci.getUsedConstantsAsSet
    let proof := all.foldl (fun s c => if stmt.contains c then s else s.insert c) ({} : NameSet)
    let bits ← axiomBits env amemo axs n
    let ownSorry := all.contains ``sorryAx
    let mut ids : Array Nat := #[]
    for c in #[n] ++ stmt.toArray ++ proof.toArray do
      if !index.contains c then
        index := index.insert c names.size
        names := names.push c
      ids := ids.push (index.getD c 0)
    let s := ", ".intercalate ((ids.extract 1 (1 + stmt.size)).toList.map toString)
    let p := ", ".intercalate ((ids.extract (1 + stmt.size) ids.size).toList.map toString)
    rows := rows.push s!"[{ids[0]!}, [{s}], [{p}], {bits}, {if ownSorry then 1 else 0}]"
    if let some d ← findDocString? env n then docs := docs.push s!"[{ids[0]!}, {str d}]"
    texs := texs.push s!"[{ids[0]!}, {str (GaffyTex.statement env ci)}, {str (GaffyTex.statementEnglish env ci)}, {refsJson env ci}]"
    -- a proposition or predicate defined here: its value is its statement
    let isPred := match ci with | .defnInfo d => GaffyTex.predicate d.type | _ => false
    extStmt := (if isPred then all else stmt).foldl (·.insert ·) extStmt
    extUsed := all.foldl (·.insert ·) extUsed
  -- external statements: theorems, definitions, structures a statement here uses; definitions of propositions or
  -- predicates used anywhere here (their statement is their value); not instances, projections, generated
  let mut extCount := 0
  for c in extUsed do
    let some i := env.getModuleIdxFor? c | continue
    let some m := env.header.moduleNames[i.toNat]? | continue
    if own.contains m || generated env c || isInstanceCore env c || (env.getProjectionFnInfo? c).isSome then continue
    let some ci := env.find? c | continue
    let keep := match ci with
      | .thmInfo _ | .axiomInfo _ | .opaqueInfo _ | .inductInfo _ => extStmt.contains c
      | .defnInfo d => extStmt.contains c || GaffyTex.predicate d.type
      | _ => false
    if !keep then continue
    let some id := index[c]? | continue
    if let some d ← findDocString? env c then docs := docs.push s!"[{id}, {str d}]"
    texs := texs.push s!"[{id}, {str (GaffyTex.statement env ci)}, {str (GaffyTex.statementEnglish env ci)}, {refsJson env ci}]"
    extCount := extCount + 1
  let t2 ← IO.monoMsNow
  IO.eprintln s!"gaffy: {decls.size} declarations, {names.size - env.header.moduleNames.size} constants, {extCount} external statements in {t2 - t1} ms"
  -- constant table: every name past the module names
  let mut consts : Array String := #[]
  let seen ← amemo.get
  for i in [env.header.moduleNames.size:names.size] do
    let c := names[i]!
    match env.find? c with
    | none => consts := consts.push s!"[{i}, -1, -1, 0, 0, 0]"
    | some ci =>
      let mi : Int := match env.getModuleIdxFor? c with | some i => i.toNat | none => -1
      let line := ((declRangeExt.find? env c).map (·.range.pos.line)).getD 0
      consts := consts.push s!"[{i}, {kindCode ci}, {mi}, {flagsOf env c}, {line}, {seen.getD c 0}]"
  let h ← IO.FS.Handle.mk out .write
  let list (xs : Array String) (sep : String) : IO Unit := do
    for i in [0:xs.size] do
      if i > 0 then h.putStr sep
      h.putStr xs[i]!
  h.putStr ("{\"gaffy\": \"lean-deps\", \"format\": 1, \"lean\": " ++ str Lean.versionString
    ++ ", \"modules\": " ++ toString env.header.moduleNames.size ++ ", \"names\": [")
  list (names.map (str ·.toString)) ", "
  h.putStr "], \"consts\": ["
  list consts ", "
  h.putStr "], \"decls\": ["
  list rows ",\n"
  h.putStr "], \"axioms\": ["
  list ((← axs.get).map (str ·.toString)) ", "
  h.putStr "], \"docs\": ["
  list docs ",\n"
  h.putStr "], \"tex\": ["
  list texs ",\n"
  h.putStr "]}\n"
  h.flush
  IO.eprintln s!"gaffy: wrote {out} in {(← IO.monoMsNow) - t2} ms"
  return 0
