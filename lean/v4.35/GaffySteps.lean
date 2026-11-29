/-
gaffy: tactic steps of one declaration, with the goals before and after each step, as JSON.
Run by gaffy (src/host/lean.ts) in the package folder:
  lake env lean --run <gaffy>/lean/v4.35/GaffySteps.lean <out.json> <file.lean> <Module> <first line> <last line> [opt:<name>=<value>]...
Checks <file.lean> again in memory with info trees on (imports from .olean files), keeps the tactic steps whose
source lies in lines [first, last] (1-based) and writes <out.json>; writes nothing else. Options: the package's
`leanOptions` (Bool, Nat or String values); `Elab.async` off so every proof records its info tree.

Output: { "gaffy": "lean-steps", "format": 2, "file", "module", "statement": { "tex", "en" } | null, "steps": [step],
          "consts": [const], "messages": [text] }
  step:  { "line", "col", "endLine", "endCol" (1-based lines, 0-based columns), "tactic" (source text), "before" [goal],
           "after" [goal] }
  goal:  { "text" (Lean's display, at most 4000 characters), "hyps" [LaTeX "x : T"], "target" (LaTeX rows) }
  const: constants the LaTeX names: { "name", "kind", "module", "line", "doc", "tex" (statement rows), "en" }
  LaTeX and English: GaffyTex.lean, inserted by gaffy at its marker line.
-/
import Lean
open Lean Elab Meta

-- gaffy: GaffyTex.lean

namespace GaffySteps

/-- A goal: Lean's display, and as LaTeX (hypotheses without instances, target rows). -/
structure Goal where
  text : String
  hyps : Array String
  target : String

structure Step where
  line : Nat
  col : Nat
  endLine : Nat
  endCol : Nat
  tactic : String
  before : Array Goal
  after : Array Goal

def str (s : String) : String := (Json.str s).compress

/-- Syntax kinds that only group tactics: not steps. -/
def grouping : List Name := [``Lean.Parser.Tactic.tacticSeq, ``Lean.Parser.Tactic.tacticSeq1Indented,
  ``Lean.Parser.Tactic.tacticSeqBracketed, ``Lean.Parser.Term.byTactic, nullKind, ``Lean.Parser.Tactic.paren]

/-- Goals: Lean's display (at most 4000 characters), hypotheses and target as LaTeX; constants the LaTeX names. -/
def goals (ci : ContextInfo) (mctx : MetavarContext) (gs : List MVarId) (seen : IO.Ref NameSet) : IO (Array Goal) := do
  let mut out := #[]
  for g in gs do
    let (text, hyps, target, cs) ← ({ ci with mctx } : ContextInfo).runMetaM {} do
      let s := toString (← Meta.ppGoal g)
      let some d := (← getMCtx).findDecl? g | return (s, #[], "?", #[])
      let env ← getEnv
      let ctx : GaffyTex.Ctx := { env, lctx := d.lctx }
      let mut hyps : Array String := #[]
      let mut cs : Array Name := #[]
      for ld in d.lctx do
        if ld.isImplementationDetail || ld.binderInfo.isInstImplicit || ld.userName.toString.startsWith "inst" then continue
        let ty ← instantiateMVars ld.type
        hyps := hyps.push s!"{GaffyTex.var (GaffyTex.fresh { ctx with names := #[] } ld.userName)} : {GaffyTex.tex ctx ty}"
        cs := cs ++ GaffyTex.shownConstants env ty
      let tgt ← instantiateMVars d.type
      return (s, hyps, "\n".intercalate (GaffyTex.rows ctx tgt).toList, cs ++ GaffyTex.shownConstants env tgt)
    seen.modify fun ns => cs.foldl (·.insert ·) ns
    out := out.push { text := if text.length > 4000 then (text.take 4000).toString ++ " ..." else text, hyps, target }
  return out

def goalJson (g : Goal) : String :=
  "{" ++ s!"\"text\": {str g.text}, \"hyps\": [{", ".intercalate (g.hyps.toList.map str)}], \"target\": {str g.target}" ++ "}"

partial def walk (text : FileMap) (first last : Nat) (ctx? : Option ContextInfo) (t : InfoTree) (acc : IO.Ref (Array Step)) (seen : IO.Ref NameSet) : IO Unit := do
  match t with
  | .context pci t' => walk text first last (pci.mergeIntoOuter? ctx?) t' acc seen
  | .hole _ => pure ()
  | .node info children =>
    if let (some ci, .ofTacticInfo ti) := (ctx?, info) then
      if !grouping.contains ti.stx.getKind then
        if let some r := ti.stx.getRange? (canonicalOnly := true) then
          let p := text.toPosition r.start
          let q := text.toPosition r.stop
          if first ≤ p.line && p.line ≤ last then
            let done ← acc.get
            -- one step per source range: the outermost (macros expand to inner nodes with the same range)
            if !done.any (fun s => s.line == p.line && s.col == p.column && s.endLine == q.line && s.endCol == q.column) then
              let src := (Substring.Raw.mk text.source r.start r.stop).toString
              let before ← goals ci ti.mctxBefore ti.goalsBefore seen
              let after ← goals ci ti.mctxAfter ti.goalsAfter seen
              acc.modify (·.push { line := p.line, col := p.column, endLine := q.line, endCol := q.column, tactic := src, before, after })
    for c in children do walk text first last ctx? c acc seen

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
  let out :: file :: modName :: declName :: firstS :: lastS :: rest := args
    | IO.eprintln "usage: GaffySteps.lean <out.json> <file.lean> <Module> <declaration> <first line> <last line> [opt:<name>=<value>]..."; return 2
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
  let seen ← IO.mkRef ({} : NameSet)
  for tr in s.commandState.infoState.trees do walk inputCtx.fileMap first last none tr acc seen
  let env := s.commandState.env
  -- the statement, and the constants named by the statement and the goals: kind, module, line, docstring, LaTeX, English
  let declN := (env.constants.toList.find? (fun (n, _) => (privateToUserName? n |>.getD n) == declName.toName)).map (·.1)
  let stmt ← match declN.bind env.find? with
    | some ci =>
      seen.modify fun ns => (GaffyTex.shownConstants env (GaffyTex.statementExpr ci)).foldl (·.insert ·) ns
      pure ("{" ++ s!"\"tex\": {str (GaffyTex.statement env ci)}, \"en\": {str (GaffyTex.statementEnglish env ci)}" ++ "}")
    | none => pure "null"
  let kinds (ci : ConstantInfo) : String := match ci with
    | .thmInfo _ => "theorem" | .defnInfo _ => "def" | .axiomInfo _ => "axiom" | .opaqueInfo _ => "opaque"
    | .inductInfo _ => "inductive" | .ctorInfo _ => "constructor" | .recInfo _ => "recursor" | .quotInfo _ => "quot"
  let mut consts : Array String := #[]
  for c in (← seen.get).toList do
    let some ci := env.find? c | continue
    let mod := (env.getModuleIdxFor? c).bind (env.header.moduleNames[·.toNat]?) |>.map toString |>.getD modName
    let line := ((declRangeExt.find? env c).map (·.range.pos.line)).getD 0
    let doc := (← findDocString? env c).getD ""
    consts := consts.push ("{" ++ s!"\"name\": {str c.toString}, \"kind\": {str (if Meta.isInstanceCore env c then "instance" else if isClass env c then "class" else kinds ci)}, "
      ++ s!"\"module\": {str mod}, \"line\": {line}, \"doc\": {str ((doc.take 600).toString)}, \"tex\": {str (GaffyTex.statement env ci)}, \"en\": {str (GaffyTex.statementEnglish env ci)}" ++ "}")
  let steps := (← acc.get).qsort (fun a b => a.line < b.line || (a.line == b.line && a.col < b.col))
  let errs ← s.commandState.messages.toList.filterMapM fun m => do
    if m.severity == .error then return some s!"{m.pos.line}:{m.pos.column}: {(← m.data.toString).take 300}" else return none
  let rows := steps.map fun x =>
    "{" ++ s!"\"line\": {x.line}, \"col\": {x.col}, \"endLine\": {x.endLine}, \"endCol\": {x.endCol}, \"tactic\": {str x.tactic}, "
      ++ s!"\"before\": [{", ".intercalate (x.before.toList.map goalJson)}], \"after\": [{", ".intercalate (x.after.toList.map goalJson)}]" ++ "}"
  IO.FS.writeFile out ("{\"gaffy\": \"lean-steps\", \"format\": 2, \"file\": " ++ str file ++ ", \"module\": " ++ str modName
    ++ ", \"statement\": " ++ stmt ++ ", \"steps\": [" ++ ",\n".intercalate rows.toList ++ "], \"consts\": [" ++ ",\n".intercalate consts.toList
    ++ "], \"messages\": [" ++ ", ".intercalate (errs.map str) ++ "]}\n")
  IO.eprintln s!"gaffy: {steps.size} steps, {errs.length} errors"
  return 0
