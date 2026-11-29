/-
gaffy: LaTeX and English of checked statements, shared by GaffyDeps.lean and GaffySteps.lean. gaffy inserts this file
at the line `-- gaffy: GaffyTex.lean` of those scripts before running them (src/host/lean.ts `assemble`); alone it
checks as a file of definitions.

LaTeX: a structural walk over a term: binder names from the term or the local context; implicit and instance
arguments of applied constants dropped (binder info of the constant's type); templates for arithmetic, order, logic,
sets, sums, integrals, filters and common functions; coercions print their argument; other constants print as
`\operatorname{<last component>}(args)`. Parentheses plain, so a row breaks at relations and operators.
Rows: a statement's telescope split as in written mathematics: each run of variables one row, each hypothesis one row
ending in `\to`, the conclusion last; one row when short.
English: the same telescope as a sentence, "For every ..., if ..., then ...", atoms as inline math `$...$`.
-/
import Lean
open Lean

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
  lctx : LocalContext := {}

def paren (outer inner : Nat) (s : String) : String := if inner < outer then s!"({s})" else s

def fresh (ctx : Ctx) (n : Name) : String :=
  let base := n.eraseMacroScopes.toString
  let base := if base.isEmpty || base == "[anonymous]" || base.startsWith "inst" || base.contains '✝' then "x" else base
  if ctx.names.contains base then base ++ "'" else base

def coercions : List Name := [``Nat.cast, ``Int.cast, `Rat.cast, `NNRat.cast, ``Subtype.val, `Complex.ofReal, `Complex.ofReal',
  `NNReal.toReal, `ENNReal.ofNNReal, `Units.val, ``id]

/-- Constants printed by a template or dropped: not listed among the definitions a statement uses. -/
def templated : List Name := [``HAdd.hAdd, ``HSub.hSub, ``HMul.hMul, ``HSMul.hSMul, ``HDiv.hDiv, ``HPow.hPow, ``HMod.hMod,
  ``Neg.neg, ``Inv.inv, ``Eq, ``Ne, ``LT.lt, ``LE.le, ``GT.gt, ``GE.ge, ``Iff, ``And, ``Or, ``Not, ``Membership.mem,
  ``Exists, ``OfNat.ofNat, ``True, ``False, `Real, `Complex, ``Nat, ``Int, `Rat, `setOf, `Set.ofPred]

mutual
/-- LaTeX of `e` at precedence `p` (higher binds tighter): 10 iff, 25 implication, 30 or, 35 and, 50 relations,
65 additive, 70 multiplicative, 75 power and unary, 1024 atoms and applications. -/
partial def tex (ctx : Ctx) (e : Expr) (p : Nat := 0) : String :=
  match e with
  | .mdata _ b => tex ctx b p
  | .bvar i => if i < ctx.names.size then var ctx.names[ctx.names.size - 1 - i]! else "?"
  | .fvar id => match ctx.lctx.find? id with
    | some d => var (fresh { ctx with names := #[] } d.userName)
    | none => "?"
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
      let q := if binderLike b then 5 else 25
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

partial def binderLike (b : Expr) : Bool :=
  let b := b.consumeMData
  b.isForall || b.isLambda || b.isAppOf ``Exists || b.isAppOf `Filter.Eventually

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
    | `setOf | `Set.ofPred => if n ≥ 1 then
        let (x, body) := lamBody ctx args[n - 1]! 5
        return s!"\\\{{x} \\mid {body}\\}"
    | `Set.Icc => if n ≥ 4 then return s!"[{a (n - 2)}, {a (n - 1)}]"
    | `Set.Ico => if n ≥ 4 then return s!"[{a (n - 2)}, {a (n - 1)})"
    | `Set.Ioc => if n ≥ 4 then return s!"({a (n - 2)}, {a (n - 1)}]"
    | `Set.Ioo => if n ≥ 4 then return s!"({a (n - 2)}, {a (n - 1)})"
    | `abs => if n ≥ 1 then return s!"\\left|{a (n - 1)}\\right|"
    | `Norm.norm => if n ≥ 1 then return s!"\\left\\|{a (n - 1)}\\right\\|"
    | `Real.sqrt => if n ≥ 1 then return s!"\\sqrt\{{a (n - 1)}}"
    | `Real.exp | `Complex.exp => if n ≥ 1 then return s!"\\exp({a (n - 1)})"
    | `Real.log | `Complex.log => if n ≥ 1 then return s!"\\log({a (n - 1)})"
    | `Real.sin => if n ≥ 1 then return s!"\\sin({a (n - 1)})"
    | `Real.cos => if n ≥ 1 then return s!"\\cos({a (n - 1)})"
    | `Complex.re => if n ≥ 1 then return s!"\\operatorname\{Re}({a (n - 1)})"
    | `Complex.im => if n ≥ 1 then return s!"\\operatorname\{Im}({a (n - 1)})"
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
    return s!"{head}({", ".intercalate shown.toList})"
  | _ =>
    let shown := args.map (tex ctx · 0)
    return s!"{tex ctx f 1024}({", ".intercalate shown.toList})"
end

/-- A statement split into rows: variable runs, hypotheses (ending in `\to`), conclusion; one row when short. -/
partial def rows (ctx : Ctx) (e : Expr) : Array String := Id.run do
  let mut out : Array String := #[]
  let mut binders : Array String := #[]
  let mut c := ctx
  let mut t := e.consumeMData
  repeat
    match t with
    | .forallE n ty b bi =>
      if bi == .instImplicit then
        binders := binders.push s!"[{tex c ty}]"
        c := { c with names := c.names.push "x" }
        t := b.consumeMData
      else if b.hasLooseBVar 0 then
        let x := fresh c n
        binders := binders.push s!"\\forall {var x} : {tex c ty 6}"
        c := { c with names := c.names.push x }
        t := b.consumeMData
      else
        if !binders.isEmpty then out := out.push (",\\ ".intercalate binders.toList ++ ","); binders := #[]
        out := out.push s!"{tex c ty 26} \\to"
        c := { c with names := c.names.push "_" }
        t := b.consumeMData
    | _ => break
  if !binders.isEmpty then out := out.push (",\\ ".intercalate binders.toList ++ ",")
  out := out.push (tex c t)
  let total : Nat := out.foldl (fun acc r => acc + r.length) 0
  if total < 90 then return #[" ".intercalate out.toList]
  return out

/-- Noun of a common type for English: "natural number", ... -/
def noun (e : Expr) : Option String :=
  match e.consumeMData with
  | .const ``Nat _ => some "natural number" | .const ``Int _ => some "integer" | .const `Rat _ => some "rational number"
  | .const `Real _ => some "real number" | .const `Complex _ => some "complex number"
  | _ => none

def joinAnd (xs : Array String) : String :=
  match xs.size with
  | 0 => "" | 1 => xs[0]! | _ => ", ".intercalate (xs.extract 0 (xs.size - 1)).toList ++ " and " ++ xs[xs.size - 1]!

mutual
/-- English of a proposition: logic as words, atoms as inline math. -/
partial def english (ctx : Ctx) (e : Expr) : String := Id.run do
  let e := e.consumeMData
  match e with
  | .forallE .. => return clause ctx e
  | _ => pure ()
  let f := e.getAppFn
  let args := e.getAppArgs
  match f with
  | .const ``And _ => if args.size == 2 then return s!"{english ctx args[0]!} and {english ctx args[1]!}"
  | .const ``Or _ => if args.size == 2 then return s!"{english ctx args[0]!} or {english ctx args[1]!}"
  | .const ``Iff _ => if args.size == 2 then return s!"{english ctx args[0]!} if and only if {english ctx args[1]!}"
  | .const ``Not _ =>
    if args.size == 1 then
      let inner := args[0]!.consumeMData
      if inner.isAppOfArity ``Exists 2 then
        let (x, body) := lamEnglish ctx inner.appArg!
        return s!"there is no ${x}$ such that {body}"
      return s!"it is not the case that {english ctx inner}"
  | .const `NeZero _ => if args.size ≥ 1 then return s!"${tex ctx args[args.size - 1]!} \\neq 0$"
  | .const ``Exists _ => if args.size == 2 then
      let (x, body) := lamEnglish ctx args[1]!
      return s!"there is ${x}$ such that {body}"
  | .const `Filter.Eventually _ => if args.size == 3 && (args[2]!.consumeMData.getAppFn.isConstOf `Filter.atTop) then
      let (x, body) := lamEnglish ctx args[1]!
      return s!"for all sufficiently large ${x}$, {body}"
  | _ => pure ()
  return s!"${tex ctx e}$"

partial def lamEnglish (ctx : Ctx) (f : Expr) : String × String :=
  match f.consumeMData with
  | .lam n _ b _ => let x := fresh ctx n; (var x, english { ctx with names := ctx.names.push x } b)
  | g => ("x", english ctx g)

/-- A telescope as "for every ..., if ..., then ..." -/
partial def clause (ctx : Ctx) (e : Expr) : String := Id.run do
  let mut c := ctx
  let mut t := e.consumeMData
  let mut vars : Array String := #[]
  let mut hyps : Array String := #[]
  let mut out := ""
  repeat
    match t with
    | .forallE n ty b bi =>
      if bi == .instImplicit then
        -- an instance about the last variable: "natural number $N$ with $N \neq 0$"
        if h : vars.size > 0 then vars := vars.set (vars.size - 1) (vars[vars.size - 1] ++ s!" with {english c ty}")
        else hyps := hyps.push (english c ty)
        c := { c with names := c.names.push "x" }
      else if b.hasLooseBVar 0 then
        if !hyps.isEmpty then
          out := out ++ s!"if {joinAnd hyps}, then "
          hyps := #[]
        let x := fresh c n
        vars := vars.push (match noun ty with
          | some k => s!"{k} ${var x}$"
          | none => s!"${var x} : {tex c ty 6}$")
        c := { c with names := c.names.push x }
      else
        if !vars.isEmpty then
          out := out ++ s!"for every {joinAnd vars}, "
          vars := #[]
        hyps := hyps.push (english c ty)
        c := { c with names := c.names.push "_" }
      t := b.consumeMData
    | _ => break
  if !vars.isEmpty then out := out ++ s!"for every {joinAnd vars}, "
  let concl := english c t
  out := out ++ (if hyps.isEmpty then concl else s!"if {joinAnd hyps}, then {concl}")
  return out
end

/-- First letter upper case, final period. -/
def sentence (s : String) : String :=
  let s : String := match s.toList with | c :: r => String.ofList (c.toUpper :: r) | [] => s
  if s.endsWith "." then s else s ++ "."

/-- Statement of a declaration: the value of a `Prop`-typed definition, else the type. -/
def statementExpr (ci : ConstantInfo) : Expr :=
  match ci with
  | .defnInfo d => if d.type matches .sort .zero then d.value else d.type
  | _ => ci.type

/-- Statement rows as one string, rows separated by newlines. -/
def statement (env : Environment) (ci : ConstantInfo) : String := "\n".intercalate (rows { env } (statementExpr ci)).toList

def statementEnglish (env : Environment) (ci : ConstantInfo) : String := sentence (english { env } (statementExpr ci))

/-- Constants a printed term names, other than templates, coercions, instances and generated constants. -/
def shownConstants (env : Environment) (e : Expr) : Array Name :=
  e.getUsedConstants.filter fun c =>
    !templated.contains c && !coercions.contains c && !c.isInternalDetail && !(Meta.isInstanceCore env c)
      && !(env.getProjectionFnInfo? c |>.any (·.fromClass))

end GaffyTex
