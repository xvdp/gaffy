/-
gaffy: kernel data of a Lake package, on request, one declaration at a time (src/host/leanworker.ts).
Run by gaffy in the package folder:
  lake env lean --run <gaffy>/lean/v4.35/GaffyWorker.lean <Module>...
Imports the given modules once, then answers commands read from stdin, one per line; writes JSON lines to stdout.
Reads compiled .olean files only: builds nothing, checks nothing again, writes no file.

Commands (tokens separated by spaces; `<id>`: a request number echoed in `done`):
  S <id> <name>...   statements with uses: an `s` line per name, a `c` line per constant the uses name first
  T <id> <name>...   statements without uses (other packages): an `s` line per name
  A <id> <name>...   axioms: an `a` line per name and per constant its uses name, first time each
  L <id> <module>    declarations of a module: one `l` line
  M <id>             imported modules: one `mods` line
  Q                  exit
Every command but Q ends with {"t":"done","id":<id>}. A name not in the environment: {"t":"x","n":name}.

Lines:
  s     {"t":"s","n","k","m","f","l","ty","va","tex","en","nm","doc"}: kind (0 theorem, 1 def, 2 axiom, 3 opaque,
        4 inductive, 5 constructor, 6 recursor, 7 quot), module, flags, 1-based line (0 unknown), statement and proof
        uses (generated constants replaced by what they use; proof uses exclude statement uses; absent for T),
        statement as LaTeX rows and English (GaffyTex.statement), names a theorem stated by name points to, docstring
  c     {"t":"c","n","k","m","f","l"}: a constant named by uses
  a     {"t":"a","n","x","so"}: axioms in the transitive closure of statement and proof, own `sorry`
  l     {"t":"l","m","n"}: declarations written in the module (source range, not generated, not a recursor,
        constructor or quotient constant)
  mods  {"t":"mods","n"}: module names of the environment
Flags (bits): 1 instance, 2 class, 4 class projection, 8 structure projection, 16 generated (internal name, matcher,
auxiliary recursor, no confusion), 32 core (module under Init, Std or Lean), 64 declares a type (its type ends,
under its binders, in `Sort u` with u not 0: structures, inductive types, type-valued definitions).
-/
import Lean
open Lean Meta

namespace GaffyWorker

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

def moduleOf (env : Environment) (n : Name) : Option Name := do
  let i ← env.getModuleIdxFor? n
  env.header.moduleNames[i.toNat]?

def flagsOf (env : Environment) (n : Name) : Nat := Id.run do
  let mut f := 0
  if let some ci := env.find? n then
    if declaresType ci then f := f ||| 64
  if isInstanceCore env n then f := f ||| 1
  if isClass env n then f := f ||| 2
  if let some p := env.getProjectionFnInfo? n then f := f ||| (if p.fromClass then 4 else 8)
  if generated env n then f := f ||| 16
  if let some m := moduleOf env n then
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

/-- Transitive axioms of `root` as bits over `axs`: iterative post-order over used constants; members of a cycle see
the others' bits only when those finished first. -/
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
def strs (xs : Array String) : String := "[" ++ ",".intercalate (xs.toList.map str) ++ "]"
def names (xs : Array Name) : String := strs (xs.map (·.toString))

/-- Declarations written in a module: a source range, not generated, not a recursor, constructor or quotient. -/
def declsOf (env : Environment) (m : Name) : Array Name := Id.run do
  let some i := env.getModuleIdx? m | return #[]
  let some md := env.header.moduleData[i.toNat]? | return #[]
  let mut out : Array Name := #[]
  for n in md.constNames do
    if generated env n then continue
    let some ci := env.find? n | continue
    if ci matches .recInfo _ || ci matches .ctorInfo _ || ci matches .quotInfo _ then continue
    if (declRangeExt.find? env n).isNone then continue
    out := out.push n
  return out

structure State where
  vmemo : IO.Ref (Std.HashMap Name NameSet)
  amemo : IO.Ref (Std.HashMap Name UInt64)
  axs : IO.Ref (Array Name)
  /-- Constants already sent as `c`, and as `a`. -/
  sentC : IO.Ref NameSet
  sentA : IO.Ref NameSet
  /-- Private declarations by user name (`_private.M.0.foo` by `foo`), built at the first name not found. -/
  priv : IO.Ref (Option (Std.HashMap Name Name))

/-- A requested name: the constant, else the private declaration written with that name. -/
def resolve (env : Environment) (st : State) (n : Name) : IO (Option ConstantInfo) := do
  if let some ci := env.find? n then return some ci
  let map ← match ← st.priv.get with
    | some m => pure m
    | none => do
      let m := env.constants.map₁.fold (init := ({} : Std.HashMap Name Name)) fun acc c _ =>
        match privateToUserName? c with | some u => acc.insert u c | none => acc
      st.priv.set (some m)
      pure m
  return map[n]? >>= env.find?

end GaffyWorker


-- gaffy: GaffyTex.lean


open GaffyWorker in
unsafe def main (args : List String) : IO UInt32 := do
  let t0 ← IO.monoMsNow
  initSearchPath (← findSysroot)
  enableInitializersExecution
  let env ← importModules (args.toArray.map ({ module := ·.toName })) {} (loadExts := true)
  IO.eprintln s!"gaffy: imported {env.header.moduleNames.size} modules in {(← IO.monoMsNow) - t0} ms"
  let vmemo ← IO.mkRef ({} : Std.HashMap Name NameSet)
  let amemo ← IO.mkRef ({} : Std.HashMap Name UInt64)
  let axs ← IO.mkRef (#[] : Array Name)
  let sentC ← IO.mkRef ({} : NameSet)
  let sentA ← IO.mkRef ({} : NameSet)
  let priv ← IO.mkRef (none : Option (Std.HashMap Name Name))
  let st : GaffyWorker.State := { vmemo, amemo, axs, sentC, sentA, priv }
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  let emit (s : String) : IO Unit := stdout.putStrLn s
  -- `c` line of a constant, once
  let constLine (c : Name) : IO Unit := do
    if (← st.sentC.get).contains c then return
    st.sentC.modify (·.insert c)
    let some ci := env.find? c | return
    let m := (moduleOf env c).map (·.toString) |>.getD ""
    let line := ((declRangeExt.find? env c).map (·.range.pos.line)).getD 0
    emit s!"\{\"t\":\"c\",\"n\":{str c.toString},\"k\":{kindCode ci},\"m\":{str m},\"f\":{flagsOf env c},\"l\":{line}}"
  -- `a` line of a constant whose bits are known, once
  let axiomLine (c : Name) (bits : UInt64) : IO Unit := do
    if (← st.sentA.get).contains c then return
    st.sentA.modify (·.insert c)
    let axs ← st.axs.get
    let mut xs : Array Name := #[]
    for i in [0:axs.size] do
      if ((bits >>> i.toUInt64) &&& 1) == 1 then xs := xs.push axs[i]!
    let own := (env.find? c).any fun ci => ci.getUsedConstantsAsSet.contains ``sorryAx
    emit s!"\{\"t\":\"a\",\"n\":{str c.toString},\"x\":{names xs},\"so\":{own}}"
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    let clean := String.ofList (line.toList.filter fun c => c != '\n' && c != '\r')
    let toks := (clean.splitOn " ").filter (· ≠ "")
    match toks with
    | ["Q"] => break
    | "M" :: id :: _ =>
      emit s!"\{\"t\":\"mods\",\"n\":{names env.header.moduleNames}}"
      emit s!"\{\"t\":\"done\",\"id\":{id}}"
    | ["L", id, m] =>
      emit s!"\{\"t\":\"l\",\"m\":{str m},\"n\":{names (declsOf env m.toName)}}"
      emit s!"\{\"t\":\"done\",\"id\":{id}}"
    | cmd :: id :: ns =>
      for s in ns do
        match ← resolve env st s.toName with
        | none => emit s!"\{\"t\":\"x\",\"n\":{str s}}"
        | some ci =>
        let n := ci.name
        if cmd == "A" then
          let bits ← axiomBits env st.amemo st.axs n
          st.sentA.modify (·.erase n)
          axiomLine n bits
          -- constants its uses name: their bits are known now
          let memo ← st.amemo.get
          for c in (← visible env st.vmemo ci.getUsedConstantsAsSet) do
            if let some b := memo[c]? then axiomLine c b
        else if cmd == "S" || cmd == "T" then
          let m := (moduleOf env n).map (·.toString) |>.getD ""
          let ln := ((declRangeExt.find? env n).map (·.range.pos.line)).getD 0
          let doc := (← findDocString? env n).getD ""
          let refs := names (GaffyTex.statementRefs env ci)
          let uses ← if cmd == "S" then do
              let stmt ← visible env st.vmemo ci.type.getUsedConstantsAsSet
              let all ← visible env st.vmemo ci.getUsedConstantsAsSet
              let proof := all.foldl (fun s c => if stmt.contains c then s else s.insert c) ({} : NameSet)
              for c in all do constLine c
              pure s!",\"ty\":{names stmt.toArray},\"va\":{names proof.toArray}"
            else pure ""
          st.sentC.modify (·.insert n)
          emit (s!"\{\"t\":\"s\",\"n\":{str n.toString},\"k\":{kindCode ci},\"m\":{str m},\"f\":{flagsOf env n},\"l\":{ln}{uses}"
            ++ s!",\"tex\":{str (GaffyTex.statement env ci)},\"en\":{str (GaffyTex.statementEnglish env ci)},\"nm\":{refs},\"doc\":{str doc}}")
      emit s!"\{\"t\":\"done\",\"id\":{id}}"
    | _ => pure ()
    stdout.flush
  return 0
