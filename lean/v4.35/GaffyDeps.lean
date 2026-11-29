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
           recursor, no confusion), 32 core (module under Init, Std or Lean); line: 1-based declaration line, 0
           unknown; axioms: transitive axiom bits as in decls, 0 when not computed
  decls:   [name, statement uses, proof uses, axioms, own sorry] per declaration written in the given modules:
           uses: name indices, generated constants replaced by what they use; proof uses exclude statement uses;
           axioms: bit i set = axioms[i] in the transitive closure (statement and proof); own sorry: 1 when the
           declaration's own terms use sorryAx
  axioms:  axiom names of the bits
  docs:    [name, docstring] per declaration with a docstring
  tex:     [name, LaTeX] per declaration: its statement (the value of a `Prop`-typed definition, else the type),
           GaffyTex below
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

def flagsOf (env : Environment) (n : Name) : Nat := Id.run do
  let mut f := 0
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


/-! LaTeX of a checked statement: a structural walk over the type (theorems) or the value (definitions of type
`Prop`). Binder names from the term; implicit and instance arguments of applied constants dropped (binder info of
the constant's type); templates for arithmetic, order, logic, sets, sums, integrals and common functions;
coercions print their argument; other constants print as `\operatorname{<last component>}(args)`. -/
namespace GaffyTex

def esc (s : String) : String :=
  s.foldl (fun acc c => acc ++ match c with
    | '_' => "\\_" | '#' => "\\#" | '%' => "\\%" | '&' => "\\&" | '$' => "\\$" | '{' => "\\{" | '}' => "\\}"
    | '^' => "\\^{}" | '~' => "\\~{}" | '\\' => "\\backslash " | c => c.toString) ""

def greek : List (Char × String) := [
  ('α', "\\alpha"), ('β', "\\beta"), ('γ', "\\gamma"), ('δ', "\\delta"), ('ε', "\\varepsilon"), ('ζ', "\\zeta"),
  ('η', "\\eta"), ('θ', "\\theta"), ('ι', "\\iota"), ('κ', "\\kappa"), ('λ', "\\lambda"), ('μ', "\\mu"), ('ν', "\\nu"),
  ('ξ', "\\xi"), ('π', "\\pi"), ('ρ', "\\rho"), ('σ', "\\sigma"), ('τ', "\\tau"), ('υ', "\\upsilon"), ('φ', "\\varphi"),
  ('χ', "\\chi"), ('ψ', "\\psi"), ('ω', "\\omega"), ('Γ', "\\Gamma"), ('Δ', "\\Delta"), ('Θ', "\\Theta"), ('Λ', "\\Lambda"),
  ('Ξ', "\\Xi"), ('Π', "\\Pi"), ('Σ', "\\Sigma"), ('Φ', "\\Phi"), ('Ψ', "\\Psi"), ('Ω', "\\Omega")]

def subDigit (c : Char) : Option Char :=
  if '₀' ≤ c && c ≤ '₉' then some (Char.ofNat ('0'.toNat + (c.toNat - '₀'.toNat))) else none

/-- A variable name: one letter (Latin or Greek) with digits, subscript digits or primes => italic with subscript;
longer names => `\mathit{...}`. -/
def var (n : String) : String := Id.run do
  let cs := n.toList
  match cs with
  | [] => return "x"
  | c :: rest =>
    let head := match greek.lookup c with | some g => g ++ " " | none => if c.isAlpha then c.toString else esc c.toString
    let mut sub := ""
    let mut primes := ""
    let mut ok := true
    for d in rest do
      if let some x := subDigit d then sub := sub.push x
      else if d.isDigit then sub := sub.push d
      else if d == '\'' then primes := primes ++ "'"
      else ok := false
    if !ok then return s!"\\mathit\{{esc n}}"
    return head ++ (if sub.isEmpty then "" else s!"_\{{sub}}") ++ primes

/-- A constant's last name component: as a variable when one letter with subscripts or primes (`m`, `N₀`), else
`\operatorname`. -/
def op (n : Name) : String :=
  let last := n.eraseMacroScopes.components.getLast?.map (·.toString) |>.getD n.toString
  let v := var last
  if v.startsWith "\\mathit" then s!"\\operatorname\{{esc last}}" else v

/-- Explicit argument positions of a constant, from the binders of its type. -/
partial def explicitMask (env : Environment) (c : Name) : Array Bool := Id.run do
  let some ci := env.find? c | return #[]
  let rec go (e : Expr) (acc : Array Bool) : Array Bool :=
    match e with
    | .forallE _ _ b bi => go b (acc.push (bi == .default))
    | .mdata _ b => go b acc
    | _ => acc
  return go ci.type #[]

structure Ctx where
  env : Environment
  names : Array String := #[]

def paren (outer inner : Nat) (s : String) : String := if inner < outer then s!"\\left({s}\\right)" else s

def fresh (ctx : Ctx) (n : Name) : String :=
  let base := n.eraseMacroScopes.toString
  let base := if base.isEmpty || base == "[anonymous]" || base.startsWith "inst" || base.contains '✝' then "x" else base
  if ctx.names.contains base then base ++ "'" else base

def coercions : List Name := [``Nat.cast, ``Int.cast, `Rat.cast, `NNRat.cast, ``Subtype.val, `Complex.ofReal, `Complex.ofReal',
  `NNReal.toReal, `ENNReal.ofNNReal, `Units.val, ``id]

mutual
/-- LaTeX of `e` at precedence `p` (higher binds tighter): 10 iff, 25 implication, 30 or, 35 and, 50 relations,
65 additive, 70 multiplicative, 75 power and unary, 1024 atoms and applications. -/
partial def tex (ctx : Ctx) (e : Expr) (p : Nat := 0) : String :=
  match e with
  | .mdata _ b => tex ctx b p
  | .bvar i => if i < ctx.names.size then var ctx.names[ctx.names.size - 1 - i]! else "?"
  | .sort .zero => "\\mathrm{Prop}"
  | .sort _ => "\\mathrm{Type}"
  | .lit (.natVal n) => toString n
  | .lit (.strVal s) => s!"\\text\{``{esc s}''}"
  | .lam n _ b _ =>
    let x := fresh ctx n
    paren p 5 s!"{var x} \\mapsto {tex { ctx with names := ctx.names.push x } b 5}"
  | .forallE n t b bi =>
    if bi == .instImplicit then
      paren p 5 s!"[{tex ctx t}],\\ {tex { ctx with names := ctx.names.push "x" } b 5}"
    else if !b.hasLooseBVar 0 then
      -- a binder on the right of → extends to the end: no parentheses
      let q := if b.consumeMData.isForall || b.consumeMData.isLambda || b.consumeMData.isAppOf ``Exists || b.consumeMData.isAppOf `Filter.Eventually then 5 else 25
      paren p 25 s!"{tex ctx t 26} \\to {tex { ctx with names := ctx.names.push "_" } b q}"
    else
      let x := fresh ctx n
      paren p 5 s!"\\forall {var x} : {tex ctx t 6},\\ {tex { ctx with names := ctx.names.push x } b 5}"
  | .letE n _ v b _ =>
    let x := fresh ctx n
    paren p 5 s!"\\mathrm\{let}\\ {var x} := {tex ctx v 6};\\ {tex { ctx with names := ctx.names.push x } b 5}"
  | .proj _ i s => s!"{tex ctx s 1024}.{i + 1}"
  | .const c _ => constTex c
  | .app .. => appTex ctx e p
  | _ => "?"

partial def constTex (c : Name) : String :=
  match c with
  | `Real => "\\mathbb{R}" | `Complex => "\\mathbb{C}" | ``Nat => "\\mathbb{N}" | ``Int => "\\mathbb{Z}"
  | `Rat => "\\mathbb{Q}" | `NNReal => "\\mathbb{R}_{\\ge 0}" | ``True => "\\top" | ``False => "\\bot"
  | `Real.pi => "\\pi" | `Complex.I => "i" | `Set.univ => "\\mathrm{univ}" | `Finset.univ => "\\mathrm{univ}"
  | `riemannZeta => "\\zeta" | `Filter.atTop => "\\mathrm{atTop}"
  | _ => op c

partial def lamBody (ctx : Ctx) (f : Expr) (q : Nat := 70) : String × String :=
  match f with
  | .lam n _ b _ => let x := fresh ctx n; (var x, tex { ctx with names := ctx.names.push x } b q)
  | _ => ("x", s!"{tex ctx f 1024}(x)")

partial def appTex (ctx : Ctx) (e : Expr) (p : Nat) : String := Id.run do
  let f := e.getAppFn
  let args := e.getAppArgs
  let a (i : Nat) (q : Nat := 0) : String := if h : i < args.size then tex ctx args[i] q else "?"
  match f with
  | .const c _ =>
    let n := args.size
    let bin (sym : String) (q l r : Nat) : String := paren p q s!"{a (n - 2) l} {sym} {a (n - 1) r}"
    match c with
    | ``HAdd.hAdd => if n ≥ 6 then return bin "+" 65 65 66
    | ``HSub.hSub => if n ≥ 6 then return bin "-" 65 65 66
    | ``HMul.hMul => if n ≥ 6 then return bin "\\cdot" 70 70 71
    | ``HSMul.hSMul => if n ≥ 6 then return bin "\\cdot" 70 70 71
    | ``HDiv.hDiv => if n ≥ 6 then return s!"\\frac\{{a 4}}\{{a 5}}"
    | ``HPow.hPow => if n ≥ 6 then return paren p 75 s!"\{{a 4 76}}^\{{a 5}}"
    | ``HMod.hMod => if n ≥ 6 then return bin "\\bmod" 70 70 71
    | ``Neg.neg => if n ≥ 3 then return paren p 75 s!"-{a 2 76}"
    | ``Inv.inv => if n ≥ 3 then return paren p 75 s!"\{{a 2 76}}^\{-1}"
    | ``Eq => if n ≥ 3 then return bin "=" 50 51 51
    | ``Ne => if n ≥ 3 then return bin "\\neq" 50 51 51
    | ``LT.lt => if n ≥ 4 then return bin "<" 50 51 51
    | ``LE.le => if n ≥ 4 then return bin "\\le" 50 51 51
    | ``GT.gt => if n ≥ 4 then return bin ">" 50 51 51
    | ``GE.ge => if n ≥ 4 then return bin "\\ge" 50 51 51
    | ``Iff => if n ≥ 2 then return bin "\\iff" 10 11 11
    | ``And => if n ≥ 2 then return bin "\\land" 35 36 35
    | ``Or => if n ≥ 2 then return bin "\\lor" 30 31 30
    | ``Not => if n ≥ 1 then return paren p 75 s!"\\neg {a 0 76}"
    | ``Membership.mem => if n ≥ 5 then return paren p 50 s!"{a 4 51} \\in {a 3 51}"
    | ``Exists => if n ≥ 2 then
        let (x, body) := lamBody ctx args[1]! 5
        return paren p 5 s!"\\exists {x},\\ {body}"
    | `Filter.Eventually => if n ≥ 3 then
        let (x, body) := lamBody ctx args[1]! 5
        return paren p 5 s!"\\forall^\{\\mathrm\{f}} {x} \\text\{ in } {a 2},\\ {body}"
    | `Filter.Frequently => if n ≥ 3 then
        let (x, body) := lamBody ctx args[1]! 5
        return paren p 5 s!"\\exists^\{\\mathrm\{f}} {x} \\text\{ in } {a 2},\\ {body}"
    | `Finset.sum => if n ≥ 5 then
        let (x, body) := lamBody ctx args[4]!
        return paren p 65 s!"\\sum_\{{x} \\in {a 3}} {body}"
    | `Finset.prod => if n ≥ 5 then
        let (x, body) := lamBody ctx args[4]!
        return paren p 70 s!"\\prod_\{{x} \\in {a 3}} {body}"
    | `tsum => if n ≥ 5 then
        let (x, body) := lamBody ctx args[n - 1]!
        return paren p 65 s!"\\sum_\{{x}} {body}"
    | `MeasureTheory.integral => if n ≥ 2 then
        let (x, body) := lamBody ctx args[n - 1]!
        return paren p 65 s!"\\int {body} \\, d{a (n - 2)}({x})"
    | `intervalIntegral => if n ≥ 4 then
        let (x, body) := lamBody ctx args[n - 4]!
        return paren p 65 s!"\\int_\{{a (n - 3)}}^\{{a (n - 2)}} {body} \\, d{x}"
    | `Set.Icc => if n ≥ 4 then return s!"[{a (n - 2)}, {a (n - 1)}]"
    | `Set.Ico => if n ≥ 4 then return s!"[{a (n - 2)}, {a (n - 1)})"
    | `Set.Ioc => if n ≥ 4 then return s!"({a (n - 2)}, {a (n - 1)}]"
    | `Set.Ioo => if n ≥ 4 then return s!"({a (n - 2)}, {a (n - 1)})"
    | `abs => if n ≥ 1 then return s!"\\left|{a (n - 1)}\\right|"
    | `Norm.norm => if n ≥ 1 then return s!"\\left\\|{a (n - 1)}\\right\\|"
    | `Real.sqrt => if n ≥ 1 then return s!"\\sqrt\{{a (n - 1)}}"
    | `Real.exp | `Complex.exp => if n ≥ 1 then return s!"\\exp\\left({a (n - 1)}\\right)"
    | `Real.log | `Complex.log => if n ≥ 1 then return s!"\\log\\left({a (n - 1)}\\right)"
    | `Real.sin => if n ≥ 1 then return s!"\\sin\\left({a (n - 1)}\\right)"
    | `Real.cos => if n ≥ 1 then return s!"\\cos\\left({a (n - 1)}\\right)"
    | `Complex.re => if n ≥ 1 then return s!"\\operatorname\{Re}\\left({a (n - 1)}\\right)"
    | `Complex.im => if n ≥ 1 then return s!"\\operatorname\{Im}\\left({a (n - 1)}\\right)"
    | `Nat.factorial => if n ≥ 1 then return s!"{a (n - 1) 1024}!"
    | `Finset.card => if n ≥ 2 then return s!"\\#{a (n - 1) 1024}"
    | ``OfNat.ofNat => if n ≥ 2 then return a 1
    | _ => pure ()
    if coercions.contains c && n ≥ 1 then return a (n - 1) p
    -- other constants: explicit arguments in parentheses
    let mask := explicitMask ctx.env c
    let mut shown : Array String := #[]
    for i in [0:n] do
      if mask.getD i true then shown := shown.push (a i)
    let head := constTex c
    if shown.isEmpty then return head
    return s!"{head}\\left({", ".intercalate shown.toList}\\right)"
  | _ =>
    let shown := args.map (tex ctx · 0)
    return s!"{tex ctx f 1024}\\left({", ".intercalate shown.toList}\\right)"
end

/-- Statement of a declaration as LaTeX: the value of a `Prop`-typed definition, else the type. -/
def statement (env : Environment) (ci : ConstantInfo) : String :=
  let ctx : Ctx := { env }
  match ci with
  | .defnInfo d => if d.type matches .sort .zero then tex ctx d.value else tex ctx d.type
  | _ => tex ctx ci.type

end GaffyTex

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
    texs := texs.push s!"[{ids[0]!}, {str (GaffyTex.statement env ci)}]"
  let t2 ← IO.monoMsNow
  IO.eprintln s!"gaffy: {decls.size} declarations, {names.size - env.header.moduleNames.size} constants in {t2 - t1} ms"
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
