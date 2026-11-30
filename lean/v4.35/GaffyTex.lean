/-
gaffy: LaTeX and English of checked statements, shared by GaffyWorker.lean and GaffySteps.lean. gaffy inserts this file
at the line `-- gaffy: GaffyTex.lean` of those scripts before running them (src/host/lean.ts `assemble`); alone it
checks as a file of definitions.

LaTeX: a structural walk over a term: binder names from the term or the local context; implicit and instance
arguments of applied constants dropped (binder info of the constant's type); templates for arithmetic, order, logic,
sets, sums, integrals, filters, asymptotics and common functions of analysis and number theory; coercions print their
argument; binders over number sets as `\in` (`\forall n \in \mathbb{N}`); other constants print as
`\operatorname{<last component>}(args)`. Parentheses plain, so a row breaks at relations and operators.
Rows: a statement's telescope split as in written mathematics: each run of variables one row, each hypothesis one row
ending in `\to`, the conclusion last, a conjunction one row per conjunct; one row when short.
Definitions: variables, then `name(args) :=` (`:\iff` for propositions and predicates), then the value; the type when
the value uses generated helpers (matchers, auxiliary recursors) or the definition is an instance.
English: the same telescope as a sentence, "For every ..., if ..., then ...", atoms as inline math `$...$`;
definitions "for ..., $name(args)$ means: ..." or "... is the real number $...$".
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
  if !v.startsWith "\\mathit" then v else
  -- trailing subscript digits (`LFunctionTrivChar₁`): a LaTeX subscript
  let cs := last.toList
  let sub := (cs.reverse.takeWhile (subDigit · |>.isSome)).reverse
  let base := String.ofList (cs.take (cs.length - sub.length))
  if sub.isEmpty || base.isEmpty then s!"\\operatorname\{{esc last}}"
  else s!"\\operatorname\{{esc base}}_\{{String.ofList (sub.filterMap subDigit)}}"

/-- Explicit argument positions of a constant, from the binders of its type. -/
partial def explicitMask (env : Environment) (c : Name) : Array Bool := Id.run do
  let some ci := env.find? c | return #[]
  let rec go (e : Expr) (acc : Array Bool) : Array Bool :=
    match e with
    | .forallE _ _ b bi => go b (acc.push (bi == .default))
    | .mdata _ b => go b acc
    | _ => acc
  return go ci.type #[]

/-- Explicit arguments of an application of a constant (binder info of its type), in order. -/
def explicitArgs (env : Environment) (e : Expr) : Array Expr := Id.run do
  let args := e.getAppArgs
  let .const c _ := e.getAppFn | return args
  let mask := explicitMask env c
  let mut out : Array Expr := #[]
  for i in [0:args.size] do
    if mask.getD i true then out := out.push args[i]!
  return out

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

/-- Number sets: binders over them print with `\in` (`\forall n \in \mathbb{N}`), other domains with `:`. -/
def numberSet (t : Expr) : Bool :=
  match t.consumeMData with
  | .const c _ => [``Nat, ``Int, `Rat, `Real, `Complex, `NNReal, `ENNReal].contains c
  | _ => false

def rel (t : Expr) : String := if numberSet t then "\\in" else ":"

/-- Constants printed by a template or dropped: not listed among the definitions a statement uses. -/
def templated : List Name := [``HAdd.hAdd, ``HSub.hSub, ``HMul.hMul, ``HSMul.hSMul, ``HDiv.hDiv, ``HPow.hPow, ``HMod.hMod,
  ``Neg.neg, ``Inv.inv, ``Eq, ``Ne, ``LT.lt, ``LE.le, ``GT.gt, ``GE.ge, ``Iff, ``And, ``Or, ``Not, ``Membership.mem,
  ``Exists, ``OfNat.ofNat, ``True, ``False, `Real, `Complex, ``Nat, ``Int, `Rat, `setOf, `Set.ofPred, `Fact, `NeZero,
  ``Dvd.dvd, `Max.max, `Min.min, `Inter.inter, `Union.union, `SDiff.sdiff, `HasSubset.Subset, `HasCompl.compl,
  `Compl.compl, ``Singleton.singleton, `DFunLike.coe]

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
      paren p 5 s!"[{tex ctx t}],\\ {tex { ctx with names := ctx.names.push "_" } b 5}"
    else if !b.hasLooseBVar 0 then
      -- a binder on the right of → extends to the end: no parentheses
      let q := if binderLike b then 5 else 25
      paren p 25 s!"{tex ctx t 26} \\to {tex { ctx with names := ctx.names.push "_" } b q}"
    else
      let x := fresh ctx n
      paren p 5 s!"\\forall {var x} {rel t} {tex ctx t 6},\\ {tex { ctx with names := ctx.names.push x } b 5}"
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
  | `riemannZeta => "\\zeta" | `Filter.atTop => "\\mathrm{atTop}" | `ENNReal => "[0, \\infty]"
  | `MeasureTheory.MeasureSpace.volume => "\\mathrm{vol}"
  | _ => op c

partial def lamBody (ctx : Ctx) (f : Expr) (q : Nat := 70) : String × String :=
  match f with
  | .lam n _ b _ => let x := fresh ctx n; (var x, tex { ctx with names := ctx.names.push x } b q)
  | _ => ("x", s!"{tex ctx f 1024}(x)")

/-- Index range of a big operator: `_{x=a}^{b}` (Icc), `_{x=0}^{n-1}` (range), `_{x}` (univ), else `_{x \\in s}`. -/
partial def bigRange (ctx : Ctx) (x : String) (s : Expr) : String :=
  let s := s.consumeMData
  let ex := explicitArgs ctx.env s
  if s.isAppOf `Finset.Icc && ex.size == 2 then s!"_\{{x}={tex ctx ex[0]! 0}}^\{{tex ctx ex[1]! 0}}"
  else if s.isAppOf `Finset.range && ex.size == 1 then s!"_\{{x}=0}^\{{tex ctx ex[0]! 66} - 1}"
  else if s.isAppOf `Finset.univ then s!"_\{{x}}"
  else s!"_\{{x} \\in {tex ctx s 0}}"

partial def appTex (ctx : Ctx) (e : Expr) (p : Nat) : String := Id.run do
  let f := e.getAppFn
  let args := e.getAppArgs
  let a (i : Nat) (q : Nat := 0) : String := if h : i < args.size then tex ctx args[i] q else "?"
  match f with
  | .const c _ =>
    let n := args.size
    let bin (sym : String) (q l r : Nat) : String := paren p q s!"{a (n - 2) l} {sym} {a (n - 1) r}"
    -- explicit arguments: templates below the arithmetic ones apply to full applications only (m = their count)
    let ex := explicitArgs ctx.env e
    let m := ex.size
    let x (i : Nat) (q : Nat := 0) : String := if h : i < ex.size then tex ctx ex[i] q else "?"
    let bx (sym : String) (q l r : Nat) : String := paren p q s!"{x 0 l} {sym} {x 1 r}"
    match c with
    | ``HAdd.hAdd => if n ≥ 6 then return bin "+" 65 65 66
    | ``HSub.hSub => if n ≥ 6 then return bin "-" 65 65 66
    | ``HMul.hMul => if n ≥ 6 then return bin "\\cdot" 70 70 71
    | ``HSMul.hSMul => if n ≥ 6 then return bin "\\cdot" 70 70 71
    | ``HDiv.hDiv => if n ≥ 6 then return s!"\\frac\{{a 4}}\{{a 5}}"
    | ``HPow.hPow => if n ≥ 6 then return paren p 75 s!"\{{a 4 76}}^\{{a 5}}"
    | ``HMod.hMod => if n ≥ 6 then return bin "\\bmod" 70 70 71
    | ``Neg.neg => if n ≥ 3 then return paren p 75 s!"-{a 2 76}"
    | ``Inv.inv => if n ≥ 3 then
        let v := a 2 0
        if !v.isEmpty && v.all Char.isDigit then return s!"\\frac\{1}\{{v}}"
        return paren p 75 s!"\{{a 2 76}}^\{-1}"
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
        return paren p 5 s!"\\exists {x} {rel args[0]!} {a 0 6},\\ {body}"
    | `Filter.Eventually => if n ≥ 3 then
        let (x, body) := lamBody ctx args[1]! 5
        return paren p 5 s!"\\forall^\{\\mathrm\{f}} {x} \\text\{ in } {a 2},\\ {body}"
    | `Filter.Frequently => if n ≥ 3 then
        let (x, body) := lamBody ctx args[1]! 5
        return paren p 5 s!"\\exists^\{\\mathrm\{f}} {x} \\text\{ in } {a 2},\\ {body}"
    | `Finset.sum => if n ≥ 5 then
        let (x, body) := lamBody ctx args[4]!
        return paren p 65 s!"\\sum{bigRange ctx x args[3]!} {body}"
    | `Finset.prod => if n ≥ 5 then
        let (x, body) := lamBody ctx args[4]!
        return paren p 70 s!"\\prod{bigRange ctx x args[3]!} {body}"
    | `tsum => if n ≥ 5 then
        let (x, body) := lamBody ctx args[n - 1]!
        return paren p 65 s!"\\sum_\{{x}} {body}"
    | `MeasureTheory.integral => if n ≥ 2 then
        let (x, body) := lamBody ctx args[n - 1]!
        -- `∫ x in s, f x ∂μ`: μ.restrict s; Lebesgue measure (`volume`): dx
        let μ := args[n - 2]!.consumeMData
        let (dom, ν) := if μ.isAppOf `MeasureTheory.Measure.restrict && μ.getAppNumArgs ≥ 2
          then (s!"_\{{tex ctx μ.appArg! 0}}", μ.appFn!.appArg!.consumeMData) else ("", μ)
        let d := if ν.isAppOf `MeasureTheory.MeasureSpace.volume then s!"d{x}" else s!"d{tex ctx ν 1024}({x})"
        return paren p 65 s!"\\int{dom} {body} \\, {d}"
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
    -- number theory and analysis
    | `DirichletCharacter.LFunction | `ZMod.LFunction =>
        if m == 2 then return s!"L({x 1}, {x 0})"
        if m == 1 then return s!"L(\\cdot, {x 0})"
    | `LSeries => if m == 2 then return s!"L({x 0}, {x 1})"
    | `Nat.totient => if m == 1 then return s!"\\varphi({x 0})"
    | ``Nat.Coprime => if m == 2 then return paren p 50 s!"\\gcd({x 0}, {x 1}) = 1"
    | ``Nat.gcd => if m == 2 then return s!"\\gcd({x 0}, {x 1})"
    | ``Nat.lcm => if m == 2 then return s!"\\operatorname\{lcm}({x 0}, {x 1})"
    | ``Dvd.dvd => if m == 2 then return bx "\\mid" 50 51 51
    | `Nat.ModEq | `Int.ModEq => if m == 3 then
        return paren p 50 s!"{x 1 51} \\equiv {x 2 51} \\pmod\{{x 0}}"
    | `Fact => if m == 1 then return x 0 p
    | `NeZero => if m == 1 then return paren p 50 s!"{x 0 51} \\neq 0"
    | `analyticOrderAt | `analyticOrderNatAt => if m == 2 then return s!"\\operatorname\{ord}_\{{x 1}}({x 0})"
    | `Complex.Gamma | `Real.Gamma => if m == 1 then return s!"\\Gamma({x 0})"
    | `Complex.Gammaℝ => if m == 1 then return s!"\\Gamma_\{\\mathbb\{R}}({x 0})"
    | `Complex.Gammaℂ => if m == 1 then return s!"\\Gamma_\{\\mathbb\{C}}({x 0})"
    | `completedRiemannZeta => if m == 1 then return s!"\\Lambda({x 0})"
    | `completedRiemannZeta₀ => if m == 1 then return s!"\\Lambda_0({x 0})"
    | `Real.logb => if m == 2 then return s!"\\log_\{{x 0}}({x 1})"
    | `Nat.floor | `Int.floor => if m == 1 then return s!"\\lfloor {x 0} \\rfloor"
    | `Nat.ceil | `Int.ceil => if m == 1 then return s!"\\lceil {x 0} \\rceil"
    | `Max.max => if m == 2 then return s!"\\max({x 0}, {x 1})"
    | `Min.min => if m == 2 then return s!"\\min({x 0}, {x 1})"
    | ``ite => if n ≥ 5 then
        return s!"\\begin\{cases} {a 3} & \\text\{if } {a 1} \\\\ {a 4} & \\text\{otherwise} \\end\{cases}"
    | ``dite => if n ≥ 5 then
        let (_, t) := lamBody ctx args[3]! 0
        let (_, f) := lamBody ctx args[4]! 0
        return s!"\\begin\{cases} {t} & \\text\{if } {a 1} \\\\ {f} & \\text\{otherwise} \\end\{cases}"
    -- sets and maps
    | `ZMod => if m == 1 then return s!"\\mathbb\{Z}/{x 0 1024}\\mathbb\{Z}"
    | `Units => if m == 1 then return s!"\{{x 0 1024}}^\{\\times}"
    | `MonoidHom => if m == 2 then return paren p 25 s!"{x 0 26} \\to^\{*} {x 1 26}"
    | `DFunLike.coe => if m ≥ 1 then
        if m == 1 then return x 0 p
        return s!"{x 0 1024}({", ".intercalate ((ex.extract 1 m).map (tex ctx · 0)).toList})"
    | `Inter.inter => if m == 2 then return bx "\\cap" 70 70 71
    | `Union.union => if m == 2 then return bx "\\cup" 65 65 66
    | `SDiff.sdiff => if m == 2 then return bx "\\setminus" 70 70 71
    | `HasSubset.Subset => if m == 2 then return bx "\\subseteq" 50 51 51
    | `HasCompl.compl | `Compl.compl => if m == 1 then return s!"\{{x 0 1024}}^\{c}"
    | ``Singleton.singleton => if m == 1 then return s!"\\\{{x 0}\\}"
    | `Set.Ioi => if m == 1 then return s!"({x 0}, \\infty)"
    | `Set.Ici => if m == 1 then return s!"[{x 0}, \\infty)"
    | `Set.Iio => if m == 1 then return s!"(-\\infty, {x 0})"
    | `Set.Iic => if m == 1 then return s!"(-\\infty, {x 0}]"
    | `Finset.Icc => if m == 2 then return s!"\\\{{x 0}, \\ldots, {x 1}\\}"
    | `Finset.range => if m == 1 then return s!"\\\{0, \\ldots, {x 0 66} - 1\\}"
    -- filters and asymptotics
    | `nhds => if m == 1 then return s!"\\mathcal\{N}({x 0})"
    | `nhdsWithin => if m == 2 then
        -- `𝓝[≠] x`: within the complement of {x}
        let t := ex[1]!.consumeMData
        let pt := t.appArg!.consumeMData
        if (t.isAppOf `Compl.compl || t.isAppOf `HasCompl.compl) && pt.isAppOf ``Singleton.singleton && pt.appArg! == ex[0]! then
          return s!"\\mathcal\{N}_\{\\neq}({x 0})"
        return s!"\\mathcal\{N}_\{{x 1}}({x 0})"
    | `Filter.Tendsto => if m == 3 then return paren p 50 s!"{x 0 51} \\xrightarrow\{{x 1}} {x 2 51}"
    | `Asymptotics.IsBigO => if m == 3 then return paren p 50 s!"{x 1 51} = O_\{{x 0}}({x 2})"
    | `Asymptotics.IsLittleO => if m == 3 then return paren p 50 s!"{x 1 51} = o_\{{x 0}}({x 2})"
    | `Asymptotics.IsTheta => if m == 3 then return paren p 50 s!"{x 1 51} = \\Theta_\{{x 0}}({x 2})"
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

/-- Conjuncts of a conjunction chain, left to right. -/
partial def conjuncts (e : Expr) : Array Expr :=
  let e := e.consumeMData
  if e.isAppOfArity ``And 2 then conjuncts e.appFn!.appArg! ++ conjuncts e.appArg! else #[e]

/-- Rows of a proposition, indented by `ind`: a conjunction one block per conjunct (`\\land` closing all but the
last), a chain of `\\exists` one row with the body below, one level deeper; else one row. -/
partial def block (c : Ctx) (t : Expr) (ind : String) : Array String := Id.run do
  let t := t.consumeMData
  let cs := conjuncts t
  if cs.size > 1 then
    let mut out : Array String := #[]
    for i in [0:cs.size] do
      let b := block c cs[i]! ind
      let last := i + 1 == cs.size
      out := out ++ (if last || b.isEmpty then b else b.set! (b.size - 1) (b[b.size - 1]! ++ " \\land"))
    return out
  -- ∃ x ∈ X, ∃ y : Y, body: binders one row, body indented
  let mut c := c
  let mut u := t
  let mut ex : Array String := #[]
  repeat
    if u.isAppOfArity ``Exists 2 then
      match u.appArg!.consumeMData with
      | .lam n ty b _ =>
        let x := fresh c n
        ex := ex.push s!"\\exists {var x} {rel ty} {tex c ty 6}"
        c := { c with names := c.names.push x }
        u := b.consumeMData
      | _ => break
    else break
  if !ex.isEmpty && (conjuncts u).size > 1 then
    return #[ind ++ ",\\ ".intercalate ex.toList ++ ","] ++ block c u (ind ++ "\\quad ")
  return #[ind ++ tex c t (if ind.isEmpty then 0 else 36)]

/-- A statement split into rows: variable runs, hypotheses (ending in `\to`), conclusion (`block`); one row when
short. -/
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
        c := { c with names := c.names.push "_" }
        t := b.consumeMData
      else if b.hasLooseBVar 0 then
        let x := fresh c n
        binders := binders.push s!"\\forall {var x} {rel ty} {tex c ty 6}"
        c := { c with names := c.names.push x }
        t := b.consumeMData
      else
        if !binders.isEmpty then out := out.push (",\\ ".intercalate binders.toList ++ ","); binders := #[]
        out := out.push s!"{tex c ty 26} \\to"
        c := { c with names := c.names.push "_" }
        t := b.consumeMData
    | _ => break
  if !binders.isEmpty then out := out.push (",\\ ".intercalate binders.toList ++ ",")
  out := out ++ block c t ""
  let total : Nat := out.foldl (fun acc r => acc + r.length) 0
  if total < 90 then return #[" ".intercalate out.toList]
  return out

/-- Noun of a common type for English: "natural number", ... -/
def noun (e : Expr) : Option String :=
  match e.consumeMData with
  | .const ``Nat _ => some "natural number" | .const ``Int _ => some "integer" | .const `Rat _ => some "rational number"
  | .const `Real _ => some "real number" | .const `Complex _ => some "complex number"
  | _ => none

/-- A variable with its type in words: "natural number $n$", "Dirichlet character $\\chi$ modulo $N$", else
"$x : T$". -/
def varPhrase (ctx : Ctx) (x : String) (ty : Expr) : String :=
  match noun ty with
  | some k => s!"{k} ${var x}$"
  | none =>
    let t := ty.consumeMData
    if t.isAppOf `DirichletCharacter && t.getAppNumArgs ≥ 2 then
      s!"Dirichlet character ${var x}$ modulo ${tex ctx t.appArg! 0}$"
    else s!"${var x} {rel ty} {tex ctx ty 6}$"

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
        return s!"there is no {someOf ctx x inner.appFn!.appArg!} such that {body}"
      return s!"it is not the case that {english ctx inner}"
  | .const `NeZero _ => if args.size ≥ 1 then return s!"${tex ctx args[args.size - 1]!} \\neq 0$"
  | .const ``Exists _ => if args.size == 2 then
      let (x, body) := lamEnglish ctx args[1]!
      let w := someOf ctx x args[0]!
      return s!"there is {if (noun args[0]!).isSome then (if w.startsWith "integer" then "an " else "a ") else ""}{w} such that {body}"
  | .const `Filter.Eventually _ => if args.size == 3 && (args[2]!.consumeMData.getAppFn.isConstOf `Filter.atTop) then
      let (x, body) := lamEnglish ctx args[1]!
      return s!"for all sufficiently large ${x}$, {body}"
  | _ => pure ()
  return s!"${tex ctx e}$"

/-- A witness in words, `x` already typeset: "natural number $n$" without article (after "no"), else "$x : T$". -/
partial def someOf (ctx : Ctx) (x : String) (ty : Expr) : String :=
  match noun ty with
  | some k => s!"{k} ${x}$"
  | none => s!"${x} {rel ty} {tex ctx ty 6}$"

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
        c := { c with names := c.names.push "_" }
      else if b.hasLooseBVar 0 then
        if !hyps.isEmpty then
          out := out ++ s!"if {joinAnd hyps}, then "
          hyps := #[]
        let x := fresh c n
        vars := vars.push (varPhrase c x ty)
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

/-- A type whose result under its binders is `Prop`: the definition is a proposition or a predicate. -/
def predicate (t : Expr) : Bool := t.getForallBody.consumeMData matches .sort .zero

/-- Value lambdas of a definition: binders (name, type, info) and the body under them. -/
partial def lambdas (e : Expr) (acc : Array (Name × Expr × BinderInfo) := #[]) : Array (Name × Expr × BinderInfo) × Expr :=
  match e with
  | .lam n t b bi => lambdas b (acc.push (n, t, bi))
  | .mdata _ b => lambdas b acc
  | _ => (acc, e)

/-- Forall binders of a type: (name, type, info) and the result under them. -/
partial def foralls (e : Expr) (acc : Array (Name × Expr × BinderInfo) := #[]) : Array (Name × Expr × BinderInfo) × Expr :=
  match e with
  | .forallE n t b bi => foralls b (acc.push (n, t, bi))
  | .mdata _ b => foralls b acc
  | _ => (acc, e)

/-- A value printed as written mathematics: no matchers, auxiliary recursors or well-founded recursion (auxiliary
proofs `_proof_i` print nowhere: proofs are not shown). -/
def readable (env : Environment) (e : Expr) : Bool :=
  !(e.getUsedConstants.any fun c => isAuxRecursor env c || Meta.isMatcherCore env c || c == ``WellFounded.fix)

/-- Binders as variables: context with them, LaTeX entries, English phrases (an instance joins the previous variable:
"natural number $N$ with $N \\neq 0$"), head `name(explicit binders)`. -/
def binderParts (env : Environment) (c : Name) (bs : Array (Name × Expr × BinderInfo)) : Ctx × Array String × Array String × String := Id.run do
  let mut ctx : Ctx := { env }
  let mut binders : Array String := #[]
  let mut words : Array String := #[]
  let mut shown : Array String := #[]
  for (n, t, bi) in bs do
    if bi == .instImplicit then
      binders := binders.push s!"[{tex ctx t}]"
      let w := english ctx t
      if h : words.size > 0 then words := words.set (words.size - 1) (words[words.size - 1] ++ s!" with {w}") else words := words.push w
      ctx := { ctx with names := ctx.names.push "_" }
    else
      let x := fresh ctx n
      binders := binders.push s!"{var x} {rel t} {tex ctx t 6}"
      words := words.push (varPhrase ctx x t)
      if bi == .default then shown := shown.push (var x)
      ctx := { ctx with names := ctx.names.push x }
  let head := if shown.isEmpty then constTex c else s!"{constTex c}({", ".intercalate shown.toList})"
  return (ctx, binders, words, head)

/-- Definition parts: context with its binders, variable entries (LaTeX, English), head, body. -/
def defnParts (env : Environment) (c : Name) (value : Expr) : Option (Ctx × Array String × Array String × String × Expr) := do
  let (bs, body) := lambdas value
  if !readable env body then none
  let (ctx, binders, words, head) := binderParts env c bs
  return (ctx, binders, words, head, body)

/-- A proposition, by its head: a constant whose type ends in `Prop` (relations, predicates, connectives), or an
implication or `\\forall` over one. -/
partial def isProp (env : Environment) (t : Expr) : Bool :=
  match t.consumeMData with
  | .forallE _ _ b _ => isProp env b
  | u => match u.getAppFn with
    | .const c _ => (env.find? c).any fun ci => predicate ci.type
    | _ => false

/-- A theorem stated by name: every proposition of its statement (hypotheses, conclusion; instances skipped) is a
named proposition or predicate definition applied to variables only (`riemannHypothesis : RiemannHypothesis`,
`zeros_on_line : P → Q`); returns those names, else none (a formula of its own). -/
partial def byName (env : Environment) (t : Expr) : Option (Array Name) := Id.run do
  let mut t := t.consumeMData
  let mut props : Array Expr := #[]
  repeat
    match t with
    | .forallE _ ty b bi =>
      if bi != .instImplicit && isProp env ty then props := props.push ty
      t := b.consumeMData
    | _ => break
  props := props.push t
  let mut names : Array Name := #[]
  for p in props do
    let p := p.consumeMData
    let .const c _ := p.getAppFn | return none
    let some (.defnInfo d) := env.find? c | return none
    if !predicate d.type || !(p.getAppArgs.all fun a => a.consumeMData.isBVar || a.consumeMData.isFVar) then return none
    if !names.contains c then names := names.push c
  return some names

/-- Names a theorem's statement points to when stated by name (`byName`), else none. -/
def statementRefs (env : Environment) (ci : ConstantInfo) : Array Name :=
  match ci with
  | .thmInfo _ => (byName env ci.type).getD #[]
  | _ => #[]

/-- Fields of a structure (one constructor) under its parameters: context, parameter entries (LaTeX, English), head,
data fields (`name \\in type`), propositions (their statements). -/
def structParts (env : Environment) (c : Name) (iv : InductiveVal) : Option (Ctx × Array String × Array String × String × Array String × Array String) := do
  let [k] := iv.ctors | none
  let .ctorInfo cv ← env.find? k | none
  let (bs, _) := foralls cv.type
  -- parameters: names and types of the constructor, binder infos of the type (explicit where the type takes them)
  let (tbs, _) := foralls iv.type
  let params := (bs.extract 0 cv.numParams).mapIdx fun i (n, t, bi) => (n, t, (tbs[i]?.map (·.2.2)).getD bi)
  let (ctx0, binders, words, head) := binderParts env c params
  let mut ctx := ctx0
  let mut data : Array String := #[]
  let mut props : Array String := #[]
  for (n, t, _) in bs.extract cv.numParams bs.size do
    let x := fresh ctx n
    if isProp env t then props := props.push (tex ctx t 36) else data := data.push s!"{var x} {rel t} {tex ctx t 6}"
    ctx := { ctx with names := ctx.names.push x }
  return (ctx, binders, words, head, data, props)

/-- Definition rows: variables, `name(args) :=` (`:\iff` for a predicate), value rows; one row when short. -/
def defnRows (env : Environment) (c : Name) (value type : Expr) : Option (Array String) := do
  let (ctx, binders, _, head, body) ← defnParts env c value
  let mut out : Array String := #[]
  if !binders.isEmpty then out := out.push (",\\ ".intercalate binders.toList ++ ",")
  out := out.push s!"{head} {if predicate type then ":\\iff" else ":="}"
  out := out ++ rows ctx body
  let total : Nat := out.foldl (fun acc r => acc + r.length) 0
  if total < 90 then return #[" ".intercalate out.toList]
  return out

/-- Definition in words: "for ..., $name(args)$ means: ..." (predicate), else "... is the real number $...$". -/
def defnEnglish (env : Environment) (c : Name) (value type : Expr) : Option String := do
  let (ctx, _, words, head, body) ← defnParts env c value
  let lead := if words.isEmpty then "" else s!"for {joinAnd words}, "
  if predicate type then return lead ++ s!"${head}$ means: {english ctx body}"
  let what := match noun type.getForallBody with | some k => s!"the {k} " | none => ""
  return lead ++ s!"${head}$ is {what}${tex ctx body}$"

/-- Structure rows: parameters, `name(params) :\\iff` and its field statements joined by `\\land` (a proposition), or
`name(params) :=` and `\\{field \\in type, ...\\}` (data); one row when short. -/
def structRows (env : Environment) (c : Name) (iv : InductiveVal) : Option (Array String) := do
  let (_, binders, _, head, data, props) ← structParts env c iv
  if data.isEmpty && props.isEmpty then none
  let mut out : Array String := #[]
  if !binders.isEmpty then out := out.push (",\\ ".intercalate binders.toList ++ ",")
  if data.isEmpty then
    -- a proposition: its fields joined by ∧
    out := out.push s!"{head} :\\iff"
    for i in [0:props.size] do out := out.push (props[i]! ++ (if i + 1 < props.size then " \\land" else ""))
  else
    -- data: `{x ∈ X, y ∈ Y : p, q}`
    out := out.push s!"{head} :="
    if props.isEmpty then out := out.push s!"\\\{{",\\ ".intercalate data.toList}\\}"
    else
      out := out.push s!"\\\{{",\\ ".intercalate data.toList} \\;:\\;"
      for i in [0:props.size] do out := out.push (props[i]! ++ (if i + 1 < props.size then "," else "\\}"))
  let total : Nat := out.foldl (fun acc r => acc + r.length) 0
  if total < 90 then return #[" ".intercalate out.toList]
  return out

/-- Structure in words: "for ..., $name(params)$ means: $...$ and $...$", or "... is the structure of $...$ and $...$". -/
def structEnglish (env : Environment) (c : Name) (iv : InductiveVal) : Option String := do
  let (_, _, words, head, data, props) ← structParts env c iv
  if data.isEmpty && props.isEmpty then none
  let lead := if words.isEmpty then "" else s!"for {joinAnd words}, "
  let ps := joinAnd (props.map (s!"${·}$"))
  if data.isEmpty then return lead ++ s!"${head}$ means: {ps}"
  let ds := joinAnd (data.map (s!"${·}$"))
  return lead ++ s!"${head}$ is the structure of {ds}" ++ (if props.isEmpty then "" else s!" such that {ps}")

/-- Definition shown by its value: not an instance, value readable. -/
def byValue (env : Environment) (ci : ConstantInfo) : Option (Expr × Expr) :=
  match ci with
  | .defnInfo d => if Meta.isInstanceCore env ci.name then none else some (d.value, d.type)
  | _ => none

/-- Statement rows as one string, rows separated by newlines: a definition by its value, a structure by its fields,
else the type. -/
def statement (env : Environment) (ci : ConstantInfo) : String :=
  let rs := match ci, byValue env ci with
    | _, some (v, t) => (defnRows env ci.name v t).getD (rows { env } ci.type)
    | .inductInfo iv, none => (structRows env ci.name iv).getD (rows { env } ci.type)
    | _, none => rows { env } ci.type
  "\n".intercalate rs.toList

def statementEnglish (env : Environment) (ci : ConstantInfo) : String :=
  sentence <| match ci, byValue env ci with
    | _, some (v, t) => (defnEnglish env ci.name v t).getD (english { env } ci.type)
    | .inductInfo iv, none => (structEnglish env ci.name iv).getD (english { env } ci.type)
    | _, none => english { env } ci.type

/-- Constants a printed term names, other than templates, coercions, instances and generated constants. -/
def shownConstants (env : Environment) (e : Expr) : Array Name :=
  e.getUsedConstants.filter fun c =>
    !templated.contains c && !coercions.contains c && !c.isInternalDetail && !(Meta.isInstanceCore env c)
      && !(env.getProjectionFnInfo? c |>.any (·.fromClass))

end GaffyTex
