# gaffy
## Call Hierarchy graph.

Extends VSCode `Call Hierarchy` as a persistent graph with downstream calls crossing language barriers. Exportable as UTF text `ASCII style` graphs. Monospace text grid is portable and compact. Why gaffy? because 42.

### Languages
Supports `Python`, `TypeScript`, `JavaScript`, `Java`, `Rust`, `C`,`C++`, `CUDA`, `C#`, `Go`, `Kotlin`, `Swift`, `Dart`, relying on installed language servers. `Lean 4` from Lake build output. Partial support for `Slang`.  Partial cross language support across `pybind11`, `nanobind`, `wasm-bindgen`. More info in [docs/development.md](./docs/development.md#L4). Language Providers: [src/core/langs.ts](./src/core/langs.ts#L95)

<p align="left">
  <img src="./images/gaffy_cmen.png" alt="The gaffy view it opens: Python callers reaching the CUDA function coord2Morton" width="28%" align="middle">
  <img src="./images/gaffy_call.png" alt="The gaffy view it opens: Python callers reaching the CUDA function coord2Morton" width="66%" align="middle">
</p> 

**Unpublished as vscode extension because MS appears to think that I am not human.**

*Perhaps I need an ai assisstant to pass the stupid human, check. The quip is no joke.*

## Install from Source
requires node >= 22.12, npm >=7.
Clone, then
```bash
npm install
npm run package         # typecheck, test, build .vsix
# npm run release       # alt to `package`, increments version +0.0.1
npm run install:local   # install latest == "gaffy-$(node -p 'require('./package.json').version').vsix"
# Then reload vscode: `Ctrl+Shift+P` > Developer: Reload Window
```
## Usage from VSCode context
* RMB over a `<file.ext>` in VS Code Explorer or `<function()` on VSCode editor.
```
    > `Show gaffy Tree`     # Example above. Expandible exportable call graph.

Symbols:
 >> └─▶> folded caller | call. Click to expand.
 ────▶    expanded calls. Click on arrowheads collapse.
 ·─·─▶    call across languages.
 ····▶    Class members. Pylance patch to trace call paths across instanced classes.
 Select and delete node closes calls. Shift-click extend selection. Other options in gaffy RMB.
 Code can be filtered by folders in Options > Folders.

    > `Add to gaffy Tree`   # Example below adds "seeds",  call path between seeds opens
```

<p align="left">
  <img src="./images/gaffy_amen.png" alt="Editor right click on a function: gaffy> Call Hierarchy (up)" width="33%" align="middle">
  <img src="./images/gaffy_add.png" alt="The gaffy view it opens: Python callers reaching the CUDA function coord2Morton" width="65%" align="middle">
</p> 

```
gaffy context interactions: RMB over canvas 
    > `Save (.gaffy)`       Saves json file to .baggy/gaffy/`
    > `Autosave`            Default off. Also accessible in vscode `gaffy.autoSave`.
    > `Save as Text (.txt, .md)`  Saves to file  Optionally links to git repo. eg. running example from https://github.com/Anttwo/MILo 
    ...
    Other interactions should be mostly intuitive: function grouping, edge styles, dragging etc. 
```

<pre>
╭┄ milo ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╮
┆  <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/milo/mesh_extract_sdf.py#L48"><b>&gt;&gt; mesh_extract_sdf.extract_mesh_with_sdf_refinement()</b></a>              ┆
┆  ├─&gt;&gt;                                                                ┆
┆  │   ╭┄ scene ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╮ ┆
┆  ├────&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/milo/scene/__init__.py#L21">&gt;&gt; __init__.Scene()</a> ─────────────────────────────────────┐ ┆ ┆
┆  │   ┆  ├─&gt;&gt;                                                     │ ┆ ┆
┆  │   ┆  └┈&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246` settingsef1ae54f001c70/milo/scene/__init__.py#L25">__init__.Scene.__init__()</a> ───────────────────────────┤ ┆ ┆
┆  │   ┆      └─&gt;&gt;                                                 │ ┆ ┆
┆  │   ┆      ┌────────────────────────────────────────────────────┘ ┆ ┆
┆  │   ┆      └─&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/milo/scene/gaussian_model.py#L379">gaussian_model.GaussianModel.create_from_pcd()</a> ·┐  ┆ ┆
┆  └────&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/milo/scene/gaussian_model.py#L50">gaussian_model.GaussianModel()</a> ·─·─·─·─·─·─·─·─·─·┐     │  ┆ ┆
┆      ┆  └─&gt;&gt;                                              ·     ·  ┆ ┆
┆      ┆  <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/milo/scene/gaussian_model.py#L1031">&gt;&gt; gaussian_model.GaussianModel.reinitial_pts()</a> ─·┤     │  ┆ ┆
┆      ╰┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄·┄┄┄┄┄·┄┄╯ ┆
╰┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄│┄┄┄┄┄│┄┄┄┄╯
                                        ┌·─·─·─·─·─·─·─·─·─·┴·─·─·┘
                                        │╭┄ submodules/simple-knn ┄┄┄┄┄┄┄┄┄┄┄┄╮
                                        └·&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/submodules/simple-knn/spatial.cu#L16">spatial.distCUDA2()</a>               ┆
                                         ┆  └─&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/submodules/simple-knn/simple_knn.cu#L185"><b>simple_knn.knn()</b></a>              ┆
                                         ┆      ├─&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/submodules/simple-knn/simple_knn.cu#L63">simple_knn.coord2Morton()</a> ┆
                                         ┆      │   └─&gt;&gt;                      ┆
                                         ┆      ├─&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/submodules/simple-knn/simple_knn.cu#L78">simple_knn.boxMinMax()</a>    ┆
                                         ┆      └─&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/submodules/simple-knn/simple_knn.cu#L147">simple_knn.boxMeanDist()</a>  ┆
                                         ┆          └─&gt;&gt;                      ┆
                                         ╰┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╯
</pre>



## Files Save to

```
.baggy/                        shared with other tools in my bag of hammers. .gitignore .baggy/
  gaffy/
    <symbol>_<commit>.gaffy     JSON file--if saved. Saved views open frozen.
    <symbol>_<commit>.md & .txt exports
    cache/calls.json            cached language-server answers
    trace/<view>.jsonl          gaffy.trace log
    style.json                  appearance settings
```



## Lean, a bit of fun
As GRH was proved when I was writing this, I added Lean target with modified visual syntax and defaults. Relies on compiled lake output. 

* Arrow heads replaced by `::` for statements, `:=` theorems or lemmas, and `∎` when proved without `sorryAx`. 
* mathlib toggle in toolbar. Types default is symbols suffixed to statements e.g. $\mathbb{C}$, or optionally as nodes. When a property or part of a structure or type is used, the lean partial name appears in the symbol field, e.g. `Complex.re` appears as $\text{Re}$.
* Optional $LaTeX$ and English autotranslate of the lean statement on a hover window. Includes dependency listing. Parses built lean files, so depending on the graph size it can take a few seconds to update latex. Parses in preferential order, first the gaffy tree in view, then its reference tree, lastly the project. Cached in `.baggy/` folder, while much smaller than built lean, it is only aesthetic non critical info, so it should be `.gitignore`'d. 
* Ungrouped default view. Caveat: lines tangle a bit as they stack vertically, the example below moved a few nodes.

I don't know how useful this is but it has been a fun way for me to to read lean and this proof. 
The example is from  https://github.com/lsernau/grh-lean/.  


<p align="center">
  <img src="./images/gaffy_grh.png" alt="Editor right click on a function: gaffy> Call Hierarchy (up)" width="90%" align="middle">
</p> 



<pre>
<a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/Main.lean#L8"><b>∎ riemannZeta_eq_zero_re</b></a>
├:= <a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/Main.lean#L5"><b>∎ riemannHypothesis</b></a> ───────────────────────────────────────┐
│   ├─: <a href="https://github.com/leanprover-community/mathlib4/blob/56a005855ea17e0b0958f73ec801ae140b0a1679/Mathlib/NumberTheory/LSeries/RiemannZeta.lean#L185">RiemannHypothesis ℂ ℕ Re</a>                               │
│   │   └─&gt;&gt;                                                   │
│   └:= <a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/New/Main.lean#L47">∎ New.zeta_zeros_on_line ℂ Re</a> ──┐                      │
│       └─&gt;&gt;                            │                      │
└─: <a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/Statements.lean#L3">RiemannZetaZerosOnLine ℂ ℕ Re</a> &lt;─────┘                      │
    └─&gt;&gt;                                                       │
<a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/Main.lean#L13"><b>∎ LFunction_ne_zero_of_half_lt_re</b></a> ─────────────────────────────┼────────────┐
<a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/Main.lean#L21"><b>∎ LFunction_eq_zero_re_of_isPrimitive</b></a>                          │            │
├─: <a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/Statements.lean#L14">PrimitiveDirichletLZerosOnLine ℕ DirichletCharacter ℂ Re</a> ──│────────────│─┐
│   └─&gt;&gt;                                                       │            │ │
└:= <a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/Main.lean#L17"><b>∎ LFunction_eq_zero_re</b></a>                                     │            │ │
    ├:= <a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/New/Main.lean#L28">∎ New.zeros_on_line Re</a> ────────────────────────────────│──────────┬─│─┤
    │   └─&gt;&gt;                                                   │          │ │ │
    ├:= <a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/New/Reduction/OneSidedBound.lean#L239">∎ New.grh ℝ Re ℕ Primes</a> &lt;──────────────────────────────┘          │ │ │
    │   ├─────────────────────────────────────────────────────────────────│─│─┤
    │   ├─&gt;&gt;                                                              │ │ │
    │   └─: <a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/Statements.lean#L6">DirichletLNonvanishingRightOfHalf ℕ DirichletCharacter ℂ Re</a> &lt;─│─┘ │
    │       └─────────────────────────────────────────────────────────────│───┤
    └─: <a href="https://github.com/lsernau/grh-lean/blob/72fead102f663d5c7a407964a13dc0cf9d977207/grh/src/Statements.lean#L10">DirichletLZerosOnLine ℕ DirichletCharacter ℂ Re</a> &lt;─────────────────┘   │
        └:= <a href="https://github.com/leanprover-community/mathlib4/blob/56a005855ea17e0b0958f73ec801ae140b0a1679/Mathlib/NumberTheory/LSeries/DirichletContinuation.lean#L60">DirichletCharacter.LFunction DirichletCharacter ℂ</a> &lt;───────────────┘
            └─&gt;&gt;
</pre>

## Layout debug, from Options menu

Open ended graphs tangle; instead of using spring models I relied in heuristics, but these also do. Tired of tangling with tangling I added a debug mode to allow individual heuristics rules to be turned off, and built scripts that link changes in heuristics and ordering to info docs. The real solution would be smarter optimization but that's for another day.

<p align="center">
  <img src="./images/gaffy_gaf.png" alt="Editor right click on a function: gaffy> Call Hierarchy (up)" width="90%" align="middle">
</p> 

## Scripting 
### Layout debug

```bash
npm run explain -- <view.gaffy>                        # every decision, with file:line
npm run explain -- <view.gaffy> --unit <text> --flags  # one unit's decisions, flagged only
npm run explain -- <view.gaffy> --off h20_unmoved_box_descent,h23_settle   # what moves without these rules
npm run explain -- <view.gaffy> --trace .baggy/gaffy/trace/<view>.jsonl    # replay a gaffy.trace
npm run metrics -- <view.gaffy> '{"alt":{"h25_routing_order":"longest"}}'  # crossings, bends, time per rule choice
```

### Call graphs


```python
import json, pathlib, subprocess

# Seed syntax
# path/to/file.ext#Class.method  # must be a valid code symbol
# path/to/file.ext#function
# path/to/file.ext:line_number

view = {"gaffy": 1, "name": "batch", "view": {
    "seeds": ["src/pkg/mod.py#Scoobie.do"], # one or more valid seeds
    "arrange": "auto", # | grow  # expansion mode
    "direction": "both",
    "depthUp": 2,   # layers of callers
    "depthDown": 3, # layers of called 
    "save": True}}
p = pathlib.Path(".baggy/gaffy/batch.gaffy")
p.parent.mkdir(parents=True, exist_ok=True)
p.write_text(json.dumps(view))
subprocess.run(["code", str(p)])
```

## TODO:
* npm web version
* link to commits ( currently only file on disk )
* execution trace

## Docs

I leveraged claude to write this. In the spirit of the idea of a call hierarchy tracer, features' shenanigans mostly link to their code.

- [docs/development.md](./docs/development.md): tooling, release, project parts, security measures.
- [docs/heuristics.md](./docs/heuristics.md): layout rules with code links, as pipeline graph; [docs/heuristics.gaffy](./docs/heuristics.gaffy). Generated by [scripts/heuristics.ts](./scripts/heuristics.ts).
- [docs/ordering.md](./docs/ordering.md): view order functions: triggers, interpreters, layout. Generated by [scripts/ordering.ts](./scripts/ordering.ts).
- [docs/terms.md](./docs/terms.md): glossary to ensure any gobledigook is clarifiable.
- [docs/examples.md](./docs/examples.md): visual examples of heuristics. Generated by [scripts/examples.ts](./scripts/examples.ts).
- [refs.bib](./refs.bib): bibliography built during the search for graph algorithms. Includes nonstandard fields `project`, `preprint`, `code`.


