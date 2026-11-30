/-
gaffy: LaTeX, English and docstrings of named constants the package export leaves out (constants used only in
proofs): gaffy runs it when a hover finds no statement (src/host/lean.ts `texMissing`) and keeps the result in the
workspace cache. gaffy inserts GaffyTex.lean at the line `-- gaffy: GaffyTex.lean` (src/host/lean.ts `assemble`).

Usage:  lake env lean --run GaffyTexNames.lean <out.json> M:<Module>... N:<Name>...
Output: {"gaffy": "lean-tex", "format": 1, "tex": [[name, LaTeX rows, English, docstring, [names]], ...]}; names: the
propositions a theorem stated by name points to (GaffyTex.byName); names not found are left out.
-/
import Lean
open Lean Meta


-- gaffy: GaffyTex.lean


unsafe def main (args : List String) : IO UInt32 := do
  let out :: rest := args | IO.eprintln "usage: GaffyTexNames.lean <out.json> M:<Module>... N:<Name>..."; return 2
  let parts := rest.map (·.splitOn ":")
  let mods := parts.filterMap fun | ["M", m] => some m.toName | _ => none
  let names := parts.filterMap fun | ["N", n] => some n.toName | _ => none
  initSearchPath (← findSysroot)
  enableInitializersExecution
  let t0 ← IO.monoMsNow
  let env ← importModules (mods.toArray.map ({ module := · })) {} (loadExts := true)
  let str (s : String) : String := (Json.str s).compress
  let mut rows : Array String := #[]
  for n in names do
    let some ci := env.find? n | continue
    let doc := (← findDocString? env n).getD ""
    let refs := "[" ++ ", ".intercalate ((GaffyTex.statementRefs env ci).toList.map (str ·.toString)) ++ "]"
    rows := rows.push s!"[{str n.toString}, {str (GaffyTex.statement env ci)}, {str (GaffyTex.statementEnglish env ci)}, {str doc}, {refs}]"
  IO.FS.writeFile out ("{\"gaffy\": \"lean-tex\", \"format\": 1, \"tex\": [" ++ ",\n".intercalate rows.toList ++ "]}\n")
  IO.eprintln s!"gaffy: {rows.size} of {names.length} statements in {(← IO.monoMsNow) - t0} ms"
  return 0
