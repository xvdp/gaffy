/-
gaffy: tactic steps of one declaration, with the goals before and after each step, as JSON.
Run by gaffy (src/host/lean.ts) in the package folder:
  lake env lean --run <gaffy>/lean/v4.35/GaffySteps.lean <out.json> <file.lean> <Module> <first line> <last line> [opt:<name>=<value>]...
Checks <file.lean> again in memory with info trees on (imports from .olean files), keeps the tactic steps whose
source lies in lines [first, last] (1-based) and writes <out.json>; writes nothing else. Options: the package's
`leanOptions` (Bool, Nat or String values); `Elab.async` off so every proof records its info tree.

Output: { "gaffy": "lean-steps", "format": 1, "file", "module", "steps": [step], "messages": [text] }
  step: { "line", "col", "endLine", "endCol" (1-based lines, 0-based columns), "depth" (nesting among steps),
          "tactic" (source text), "before" [goal], "after" [goal] }
  goal: Lean's goal display (hypotheses, ⊢ target), at most 4000 characters.
-/
import Lean
open Lean Elab Meta

namespace GaffySteps

structure Step where
  line : Nat
  col : Nat
  endLine : Nat
  endCol : Nat
  tactic : String
  before : Array String
  after : Array String

def str (s : String) : String := (Json.str s).compress

/-- Syntax kinds that only group tactics: not steps. -/
def grouping : List Name := [``Lean.Parser.Tactic.tacticSeq, ``Lean.Parser.Tactic.tacticSeq1Indented,
  ``Lean.Parser.Tactic.tacticSeqBracketed, ``Lean.Parser.Term.byTactic, nullKind, ``Lean.Parser.Tactic.paren]

def goals (ci : ContextInfo) (mctx : MetavarContext) (gs : List MVarId) : IO (Array String) := do
  let mut out := #[]
  for g in gs do
    let f ← ({ ci with mctx } : ContextInfo).runMetaM {} (Meta.ppGoal g)
    let s := toString f
    out := out.push (if s.length > 4000 then (s.take 4000).toString ++ " ..." else s)
  return out

partial def walk (text : FileMap) (first last : Nat) (ctx? : Option ContextInfo) (t : InfoTree) (acc : IO.Ref (Array Step)) : IO Unit := do
  match t with
  | .context pci t' => walk text first last (pci.mergeIntoOuter? ctx?) t' acc
  | .hole _ => pure ()
  | .node info children =>
    if let (some ci, .ofTacticInfo ti) := (ctx?, info) then
      if !grouping.contains ti.stx.getKind then
        if let some r := ti.stx.getRange? (canonicalOnly := true) then
          let p := text.toPosition r.start
          let q := text.toPosition r.stop
          if first ≤ p.line && p.line ≤ last then
            let seen ← acc.get
            -- one step per source range: the outermost (macros expand to inner nodes with the same range)
            if !seen.any (fun s => s.line == p.line && s.col == p.column && s.endLine == q.line && s.endCol == q.column) then
              let src := (Substring.Raw.mk text.source r.start r.stop).toString
              let before ← goals ci ti.mctxBefore ti.goalsBefore
              let after ← goals ci ti.mctxAfter ti.goalsAfter
              acc.modify (·.push { line := p.line, col := p.column, endLine := q.line, endCol := q.column, tactic := src, before, after })
    for c in children do walk text first last ctx? c acc

/-- `name=value`: Bool, Nat or String option. -/
def setOpt (o : Options) (kv : String) : Options :=
  match kv.splitOn "=" with
  | [k, v] =>
    let n := k.toName
    if v == "true" then o.setBool n true else if v == "false" then o.setBool n false
    else match v.toNat? with | some x => o.insert n (.ofNat x) | none => o.insert n (.ofString v)
  | _ => o

end GaffySteps

open GaffySteps in
unsafe def main (args : List String) : IO UInt32 := do
  let out :: file :: modName :: firstS :: lastS :: rest := args
    | IO.eprintln "usage: GaffySteps.lean <out.json> <file.lean> <Module> <first line> <last line> [opt:<name>=<value>]..."; return 2
  let some first := firstS.toNat? | return 2
  let some last := lastS.toNat? | return 2
  let t0 ← IO.monoMsNow
  initSearchPath (← findSysroot)
  enableInitializersExecution
  let mut opts : Options := {}
  for a in rest do if a.startsWith "opt:" then opts := setOpt opts (a.drop 4).toString
  opts := opts.setBool `Elab.async false
  let input ← IO.FS.readFile file
  let inputCtx := Parser.mkInputContext input file
  let (header, parserState, messages) ← Parser.parseHeader inputCtx
  let (env, messages) ← processHeader header opts messages inputCtx (mainModule := modName.toName)
  let t1 ← IO.monoMsNow
  IO.eprintln s!"gaffy: imported in {t1 - t0} ms"
  let st := Command.mkState env messages opts
  let st := { st with infoState := { st.infoState with enabled := true } }
  let s ← IO.processCommands inputCtx parserState st
  let t2 ← IO.monoMsNow
  IO.eprintln s!"gaffy: checked {file} in {t2 - t1} ms"
  let acc ← IO.mkRef (#[] : Array Step)
  for tr in s.commandState.infoState.trees do walk inputCtx.fileMap first last none tr acc
  let steps := (← acc.get).qsort (fun a b => a.line < b.line || (a.line == b.line && a.col < b.col))
  let errs ← s.commandState.messages.toList.filterMapM fun m => do
    if m.severity == .error then return some s!"{m.pos.line}:{m.pos.column}: {(← m.data.toString).take 300}" else return none
  let rows := steps.map fun x =>
    "{" ++ s!"\"line\": {x.line}, \"col\": {x.col}, \"endLine\": {x.endLine}, \"endCol\": {x.endCol}, \"tactic\": {str x.tactic}, "
      ++ s!"\"before\": [{", ".intercalate (x.before.toList.map str)}], \"after\": [{", ".intercalate (x.after.toList.map str)}]" ++ "}"
  IO.FS.writeFile out ("{\"gaffy\": \"lean-steps\", \"format\": 1, \"file\": " ++ str file ++ ", \"module\": " ++ str modName
    ++ ", \"steps\": [" ++ ",\n".intercalate rows.toList ++ "], \"messages\": [" ++ ", ".intercalate (errs.map str) ++ "]}\n")
  IO.eprintln s!"gaffy: {steps.size} steps, {errs.length} errors"
  return 0
