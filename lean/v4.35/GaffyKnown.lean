/-
gaffy: which project theorems a dependency already proves directly, as JSON.
Run by gaffy (src/host/lean.ts) in the package folder:
  lake env lean --run <gaffy>/lean/v4.35/GaffyKnown.lean <in.json> <out.json>
in.json: { "imports": [Module], "heartbeats": n, "items": [{ "olean": path, "name": declaration }] }
Imports only `imports` (the dependencies, e.g. Mathlib: no project module, so the search cannot find the project's
own theorem), reads each item's statement from its module's .olean (statements that use dependency constants only),
introduces its hypotheses and runs Lean's library search (the search of `exact?`) within `heartbeats` (thousands, as
the `maxHeartbeats` option). Writes only out.json.

Output: { "gaffy": "lean-known", "format": 1, "results": [{ "name", "result": "found" | "not found" | "timeout" |
  "error", "by": [constant], "ms", "error"? }] }; "by": head lemma of the proof found first, then the other theorems
  it uses (at most 8).
-/
import Lean
open Lean Meta

namespace GaffyKnown

def str (s : String) : String := (Json.str s).compress

/-- Head constant of a proof after its binders. -/
partial def headOf (e : Expr) : Option Name :=
  match e with
  | .lam _ _ b _ => headOf b
  | .mdata _ b => headOf b
  | _ => e.getAppFn.constName?

end GaffyKnown

open GaffyKnown in
unsafe def main (args : List String) : IO UInt32 := do
  let [inp, out] := args | IO.eprintln "usage: GaffyKnown.lean <in.json> <out.json>"; return 2
  let j ← IO.ofExcept (Json.parse (← IO.FS.readFile inp))
  let imports := ((j.getObjValD "imports").getArr?.toOption.getD #[]).filterMap (·.getStr?.toOption)
  let hb := ((j.getObjValD "heartbeats").getNat?.toOption.getD 200000)
  let items := ((j.getObjValD "items").getArr?.toOption.getD #[]).filterMap fun x =>
    match (x.getObjValD "olean").getStr?, (x.getObjValD "name").getStr? with
    | .ok o, .ok n => some (o, n)
    | _, _ => none
  let t0 ← IO.monoMsNow
  initSearchPath (← findSysroot)
  enableInitializersExecution
  let env ← importModules (imports.map fun m => { module := m.toName }) {} (loadExts := true)
  IO.eprintln s!"gaffy: imported {env.header.moduleNames.size} modules in {(← IO.monoMsNow) - t0} ms; {items.size} statements"
  -- statements from the project's .olean files, without importing them
  let mut types : Std.HashMap String Expr := {}
  for o in (items.map (·.1)).toList.eraseDups do
    let (md, _) ← readModuleData o
    for c in md.constants do
      -- any kind: an .olean of the module system stores exported theorems without their proofs
      types := types.insert c.name.toString c.type
  let mut rows : Array String := #[]
  let mut i := 0
  for (_, name) in items do
    i := i + 1
    let some ty := types[name]? | rows := rows.push s!"\{\"name\": {str name}, \"result\": \"error\", \"by\": [], \"ms\": 0, \"error\": \"statement not found\"}"; continue
    let t1 ← IO.monoMsNow
    let ctx : Core.Context := { fileName := "<gaffy>", fileMap := default, maxHeartbeats := hb * 1000, options := {} }
    let st : Core.State := { env }
    let act : MetaM (Option (Array Name)) := do
      let g ← mkFreshExprMVar ty
      let (_, goal) ← g.mvarId!.intros
      match ← goal.withContext (LibrarySearch.librarySearch goal) with
      | none =>
        let pf ← instantiateMVars g
        let head := (headOf pf).toList
        let uses := pf.getUsedConstants.filter fun c => (env.find? c).any (· matches .thmInfo _)
        return some ((head ++ uses.toList.filter (!head.contains ·)).take 8).toArray
      | some _ => return none
    let r ← (act.run' {} {}).toIO ctx st |>.toBaseIO
    let ms := (← IO.monoMsNow) - t1
    let row := match r with
      | .ok (some by_, _) => s!"\{\"name\": {str name}, \"result\": \"found\", \"by\": [{", ".intercalate (by_.toList.map (str ·.toString))}], \"ms\": {ms}}"
      | .ok (none, _) => s!"\{\"name\": {str name}, \"result\": \"not found\", \"by\": [], \"ms\": {ms}}"
      | .error e =>
        let msg := toString e
        let kind := if (msg.splitOn "heartbeats").length > 1 || (msg.splitOn "deterministic").length > 1 then "timeout" else "error"
        s!"\{\"name\": {str name}, \"result\": \"{kind}\", \"by\": [], \"ms\": {ms}, \"error\": {str ((msg.take 300).toString)}}"
    rows := rows.push row
    if i % 10 == 0 then IO.eprintln s!"gaffy: {i}/{items.size} statements searched"
  IO.FS.writeFile out ("{\"gaffy\": \"lean-known\", \"format\": 1, \"results\": [" ++ ",\n".intercalate rows.toList ++ "]}\n")
  IO.eprintln s!"gaffy: {items.size} statements in {(← IO.monoMsNow) - t0} ms"
  return 0
