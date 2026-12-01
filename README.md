# gaffy
## Call Hierarchy graph.

Extends vscode `Call Hierarchy`. Up and downstream call hierarchies as graphs that cross language barriers. Generates persistent editable vector graphs extending D3 interactions, exportable as text in 'ASCII graph' style, UTF really but I always called them ASCII graphs.

Why D3. Because i like the look or because im a neophyte.

Why ASCII style. Monospace text grid is the most portable format. It is compact and has high information content ratio.

Why gaffy? because 42.

### Languages
Supports `Python`, `TypeScript`, `JavaScript`, `Java`, `Rust`, `C`,`C++`, `CUDA`, `C#`, `Go`, `Kotlin`, `Swift`, `Dart`, relying on installed language servers. `Lean 4` from Lake build output. Partial support for `Slang`.  Partial cross language support across `pybind11`, `nanobind`, `wasm-bindgen`. More info in [docs/development.md](./docs/development.md#L4). Language Providers: [src/core/langs.ts](./src/core/langs.ts#L95)

### Files
Generates JSON graph interpreted by gaffy viewer. Default unsaved, `gaffy.autoSave`. 

```
.baggy/                        shared with other tools in my bag of hammers. .gitignore .baggy/
  gaffy/
    <symbol>_<commit>.gaffy    JSON file if saved   # saved views are open frozen
    <symbol>_<commit>.md       saved on export markdown
    <symbol>_<commit>.txt      saved on exported text
    cache/calls.json           cached language-server answers
    trace/<view>.jsonl         gaffy.trace log
    style.json                 appearance: font, colors, labels, frames, call lines. Other style settings in Options.
```

## TODO:
* **Not published yet as vscode extension because...**
MS appears to think that I am not human. Perhaps I need an ai assisstant to pass the stupid human check. The quip is no joke.stupid human check
* npm web version
* link to commits ( currently only file on disk )
* execution trace

## Install from Source
<details>
<summary>requires node >= 22.12, npm >=7. If missing, install: </summary>
<pre>
```
# node -v # >= 22.12 
# npm -v # >= 7
# node: Mac `brew install node@22` or Win `winget install OpenJS.NodeJS.LTS` or linux https://github.com/nvm-sh/nvm#installing-and-updating
# npm
nvm install 22
nvm use 22
```
</pre>
</details>

Clone repo build and install
```bash
npm install
npm run package         # typecheck, test, build .vsix
# npm run release       # alternative to `package`, increments version +0.0.1 in pakcage
npm run install:local   # install latest "gaffy-$(node -p 'require('./package.json').version').vsix"
# code --install-extension gaffy-<version>.vsix     #  install <version>

# reenter vscode or reload
`Ctrl+Shift+P` > Developer: Reload Window
```
## Use Interaction menus

VSCode context
- RMB over a function in a VSCode tab.
- RMB over a function in gaffy graph: inspect code functions, grouping, seeding, etc.

gaffy context
- RMB on the gaffy canvas. General functions for the graph, Save, Export, clear. etc.
- RMB over a file in the VS Code explorer. Show gaffy Tree, Add to gaffy Tree: all functions in the file, one level up and one down.
- Top toolbar, Options. 

Example interactions.


## VS Code tab > RMB over a function >  menu > 

```
`Show gaffy Tree`     # creates a call graph expanded one layer to calls and called of function.
    same cmd in RMB over file in VSCode explorer creates a graph for every function in the file as seed.

Symbols:
 >> └─▶> folded caller | call. Click to expand.
 ────▶    expanded calls. Click on arrowheads collapse.
 ·─·─▶    call across languages.
 ····▶    Class members. Pylance patch to trace call paths across instanced classes.
Click select and delete a closes callers. Shift-click extend selection. Other select options in RMB menu.
Code can be filtered by folders in Options > Folders.
```

  &nbsp;<b> VS Code function RMB context --> gaffy window with D3 Vectors </b>&nbsp;
<p align="left">
  <img src="./images/gaffy_cmenu.png" alt="Editor right click on a function: gaffy> Call Hierarchy (up)" width="44%" align="middle">
  <img src="./images/gaffy_call.png" alt="The gaffy view it opens: Python callers reaching the CUDA function coord2Morton" width="55%" align="middle">
</p> 

<small>Example parses thru https://github.com/Anttwo/MILo </small>
```
`Add to gaffy Tree`  
```
Adding a new `seed` to the tree expands and colours nodes on paths between seeds.

<p align="left">
  <img src="./images/gaffy_amenu.png" alt="Editor right click on a function: gaffy> Call Hierarchy (up)" width="47%" align="middle">
  <img src="./images/gaffy_add.png" alt="The gaffy view it opens: Python callers reaching the CUDA function coord2Morton" width="52%" align="middle">
</p> 

### RMB over canvas e.g. Export as text (.txt and .md).
Optionally links to git repo.

<pre>
╭┄ milo ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╮
┆  <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/milo/mesh_extract_sdf.py#L48"><b>&gt;&gt; mesh_extract_sdf.extract_mesh_with_sdf_refinement()</b></a>              ┆
┆  ├─&gt;&gt;                                                                ┆
┆  │   ╭┄ scene ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╮ ┆
┆  ├────&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/milo/scene/__init__.py#L21">&gt;&gt; __init__.Scene()</a> ─────────────────────────────────────┐ ┆ ┆
┆  │   ┆  ├─&gt;&gt;                                                     │ ┆ ┆
┆  │   ┆  └┈&gt; <a href="https://github.com/Anttwo/MILo/blob/0c38aa65f8b768513964f13246ef1ae54f001c70/milo/scene/__init__.py#L25">__init__.Scene.__init__()</a> ───────────────────────────┤ ┆ ┆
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

Other interactions should be mostly intuitive: function grouping, edge styles etc. Select a node and Delete, hides it. Shift+Click adds nodes to selection.

## Lean
As GRH was proved when I was writing this, I added Lean target with modified the visual syntax and default. Relies on the compiled lake output. 

* Arrow heads replaced by `::` for statements, `:=` theorems or lemmas, and `∎` when proved without `sorryAx`. 
* mathlib toggle in toolbar. Types default is symbols suffixed to statements e.g. $\mathbb{C}$, or optionally as nodes. When a property or part of a structure or type is used, the lean partial name appears in the symbol field, e.g. `Complex.re` appears as $\text{Re}$.
* Optional $LaTeX$ and English autotranslate of the lean statement on a hover window. Includes dependency listing. Parses built lean files, so depending on the graph size it can take a few seconds to update latex. Parses in preferential order, first the gaffy tree in view, then its reference tree, lastly the project. Cached in `.baggy/` folder, while much smaller than built lean, it is only aesthetic non critical info, so it should be `.gitignore`'d. 
* Ungrouped default view. Caveat: lines tangle a bit as they stack vertically, the example below moved a few nodes.

I don't know how useful this is but it has been a fun way for me to to read this proof. 
The example is from the `ghr-compact/` version of  https://github.com/lsernau/grh-lean/.  

<p align="left">
  <img src="./images/gaffyzer0.png" alt="Editor right click on a function: gaffy> Call Hierarchy (up)" width="99%" align="middle">
</p> 

## Layout debug, from Options menu

Open ended graphs are always tangled, instead of using spring models I relied in heuristics, but those also tangle.
To manage that there's a debug mode which allows individual heuristic rules to be turned off.
The real solution would be a bit smarter optimization but that's for another day.

- **Rules**: layout rule with switch, choice and parameters, saved with graph. Includes links to [docs/heuristics.md](./docs/heuristics.md) and code. Terms: [docs/terms.md](./docs/terms.md).
- **Actions**: objects moved, results and rules.
- **Calls**: drawing logic. Branch, trunk, path search, search order, crossings, cost.

<p align="left">
  <img src="./images/gaffy_gaffy.png" alt="Editor right click on a function: gaffy> Call Hierarchy (up)" width="100%" align="middle">
</p> 

### Layout debug: from script.

```bash
npm run explain -- <view.gaffy>                        # every decision, with file:line
npm run explain -- <view.gaffy> --unit <text> --flags  # one unit's decisions, flagged only
npm run explain -- <view.gaffy> --off h20_unmoved_box_descent,h23_settle   # what moves without these rules
npm run explain -- <view.gaffy> --trace .baggy/gaffy/trace/<view>.jsonl    # replay a gaffy.trace
npm run metrics -- <view.gaffy> '{"alt":{"h25_routing_order":"longest"}}'  # crossings, bends, time per rule choice
```


## Scripting call graphs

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

## Docs

Leveraged claude. In the spirit of the idea of a call hierarchy tracer, features' shenanigans mostly link to their code.

- [docs/development.md](./docs/development.md): tooling, release, project parts, security measures.
- [docs/heuristics.md](./docs/heuristics.md): layout rules with code links, as pipeline graph; [docs/heuristics.gaffy](./docs/heuristics.gaffy).
- [docs/ordering.md](./docs/ordering.md): view order functions: triggers, interpreters, layout/
- [docs/terms.md](./docs/terms.md): glossary to ensure any gobledigook is clarifiable.
- [docs/examples.md](./docs/examples.md): visual examples of heuristics.
- [refs.bib](./refs.bib): bibliography built during the search for graph algorithms. Includes nonstandard fields `project`, `preprint`, `code`.


