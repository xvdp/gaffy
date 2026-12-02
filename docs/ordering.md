# gaffy node order: triggers, interpreters, layout

Taxonomy of graph layout ordering functions. Drawing decision tree per call.

1. **Triggers**: user actions in the webview (mouse, keys, toolbar, Options), the context menu, and events outside the view.
2. **Interpreters**: functions that turn a trigger into a change of the view document (`ViewDoc.view`) and commit it; each commit is one undo step.
3. **Layout**: functions that compute positions from a view document, on every redraw; the same document gives the same picture.

Terms: [terms.md](terms.md).


## 1. Triggers

Canvas (mouse):

| trigger | code | calls |
|---|---|---|
| double click a label (one layer at a time) | [main.ts:652](../src/webview/main.ts#L652) | `toggleSides`; on a collapsed container: expand (`collapsed` filter, `anchorAt`) |
| drag a label | [main.ts:659](../src/webview/main.ts#L659) | `dragUnit` (unit: the function, `collapsed:<key>` for a collapsed one, or the selection) |
| click `>> ` before a label | [main.ts:621](../src/webview/main.ts#L621) | `markerClick(key, 'up')` |
| click `>` of a `└─>>` row | [main.ts:667](../src/webview/main.ts#L667) | `markerClick(key, side)` |
| click the branch of a `└─>>` row | [main.ts:567](../src/webview/main.ts#L567) | `markerClick(caller, 'down')` |
| click an arrowhead | [main.ts:601](../src/webview/main.ts#L601) | `closingOf(...).run` → `setSide(..., false)`: closes the level it points into |
| double click a call | [main.ts:580](../src/webview/main.ts#L580) | `isolateCalls` (the selection holding the call, else the calls through the cell) |
| double click a group header | [main.ts:691](../src/webview/main.ts#L691) | collapse the group (`collapsed` push) |
| drag a group header | [main.ts:696](../src/webview/main.ts#L696) | `dragUnit` (unit `box:<key>`) |
| wheel, drag the background | [main.ts:102](../src/webview/main.ts#L102) | zoom and pan only: no view change |

Keys (focused function `k`):

| key | code | calls |
|---|---|---|
| Alt+↑, Alt+↓ | [main.ts:1780](../src/webview/main.ts#L1780) | `moveSibling(±1)` |
| e, Space | [main.ts:1788](../src/webview/main.ts#L1788) | `setSide(k, side, true)` for each side with more |
| ←, c | [main.ts:1789](../src/webview/main.ts#L1789) | `collapseInnermost` |
| → | [main.ts:1790](../src/webview/main.ts#L1790) | expand the focused collapsed container |
| Delete, Backspace | [main.ts:1791](../src/webview/main.ts#L1791) | `runCmd('remove')` |
| h | [main.ts:1792](../src/webview/main.ts#L1792) | `runCmd('hideSelection')` |
| a | [main.ts:1793](../src/webview/main.ts#L1793) | `runCmd('rearrangeSelection')` with a selection, else `runCmd('rearrange')` |
| i | [main.ts:1794](../src/webview/main.ts#L1794) | `runCmd('isolateSelection')` |
| Escape | [main.ts:1795](../src/webview/main.ts#L1795) | clear the selection, else `runCmd('showAll')` |
| k | [main.ts:1801](../src/webview/main.ts#L1801) | `runCmd('lock' | 'unlock')` on the focused unit |
| u | [main.ts:1802](../src/webview/main.ts#L1802) | `hidden = []` |
| b | [main.ts:1804](../src/webview/main.ts#L1804) | `boxes` toggled |
| r | [main.ts:1805](../src/webview/main.ts#L1805) | host `refresh`: new data from the language server |

Toolbar and Options:

| entry | code | calls |
|---|---|---|
| **Show all (n)** | [main.ts:1944](../src/webview/main.ts#L1944) | `runCmd('showAll')` |
| **Isolate** | [main.ts:1945](../src/webview/main.ts#L1945) | `runCmd('isolateSelection')` |
| Options > Paths > Filter paths: between seeds | [main.ts:1960](../src/webview/main.ts#L1960) | `between` (on in views from Show gaffy Tree): the seed-to-seed paths drawn as pins, sides and call depths open as usual, added seeds bring their paths only (host `addSeed`); turned on: one pass, open sides closed or call depths 0, pins dropped (`filterPaths`); off: the paths become `pinned` (`unfilterPaths`) (`toggleBetween`) |
| Options > Arrange > Layout debug (gaffy.debugLayout) | [main.ts:2004](../src/webview/main.ts#L2004) | debugging panel (dbgpanel.ts): Rules (switches, alternatives, parameters written to `view.rules`, saved with the graph), Actions (running log of moves and the decisions behind them), Calls (how each call line is drawn); Layout: explain position reads `decisions` (explain.ts) |
| Options > Grouping > by Namespace | [main.ts:1978](../src/webview/main.ts#L1978) | `boxes` |
| Options > Grouping > Tight | [main.ts:1980](../src/webview/main.ts#L1980) | `tight` |
| Options > Grouping > Reset grouping | [main.ts:1982](../src/webview/main.ts#L1982) | `group`, `ungroup` = [], `dropMovesWithin` for each |
| Options > Parenting: first caller found, nearest caller above, left merge | [main.ts:1986](../src/webview/main.ts#L1986) | `parentRule` |
| Options > Arrange > Reset Layout | [main.ts:1998](../src/webview/main.ts#L1998) | `runCmd('resetLayout')` |
| command gaffy.resetView (no menu entry) | [commands.ts:304](../src/host/commands.ts#L304) | forwarded: `runCmd('resetView')` |
| Options > Arrange > Re-arrange | [main.ts:1999](../src/webview/main.ts#L1999) | `runCmd('rearrangeSelection' | 'rearrange')` |
| Options > Arrange > Unlock all | [main.ts:2002](../src/webview/main.ts#L2002) | `runCmd('unlockAll')` |
| Options > Arrange > Expand collapsed | [main.ts:2003](../src/webview/main.ts#L2003) | `runCmd('expandAll')` |
| Options > Folders > Include external code, Include standard library | [main.ts:2017](../src/webview/main.ts#L2017) | host setting; the webview redraws; their folders leave the list when off |
| Options > Folders > a folder | [main.ts:2022](../src/webview/main.ts#L2022) | `exclude`, `include` |
| Options > File > Save (.gaffy), Autosave Graphs, Save as Text, Refresh Language Server | [main.ts:2035](../src/webview/main.ts#L2035) | host: save, setting `gaffy.autoSave` (command `gaffy.toggleAutoSave`, as the canvas menu), export, `refresh` (new data) |
| Options > File > Frozen; toolbar Unfreeze | [main.ts:2039](../src/webview/main.ts#L2039) | host `hold`: Unfreeze writes `live` (this opening) and the Options values into the view; Freeze removes `live`. A view holding a graph opens frozen |

Context menu (`webview/context` entry, host registration; *forwarded* entries post `cmd` to the webview):

| entry | code | calls |
|---|---|---|
| Make Seed, Remove Seed | [package.json:605](../package.json#L605), [commands.ts:500](../src/host/commands.ts#L500) | forwarded: `runCmd('makeSeed' | 'removeSeed')` |
| commands gaffy.node.openCallers, openCalls, closeCallers, closeCalls (no menu entry) | [commands.ts:290](../src/host/commands.ts#L290) | forwarded: `runCmd('openUp' ...)` → `setSide` |
| Isolate Selection, Hide Selection | [package.json:640](../package.json#L640), [commands.ts:314](../src/host/commands.ts#L314) | forwarded: `runCmd('isolateSelection' | 'hideSelection')` (the selection, else the function right clicked; seeds stay) |
| Show Hidden Neighbors... | [package.json:650](../package.json#L650), [commands.ts:309](../src/host/commands.ts#L309) | host quick pick: `hidden` minus the picked |
| Collapse Class / Module / Package | [package.json:655](../package.json#L655), [commands.ts:478](../src/host/commands.ts#L478) | host `collapse(kinds)`: `collapsed` push |
| Expand Container | [package.json:670](../package.json#L670), [commands.ts:497](../src/host/commands.ts#L497) | host: `collapsed` filter |
| Group Module, Ungroup Module, Group Submodules | [package.json:675](../package.json#L675), [commands.ts:482](../src/host/commands.ts#L482) | host: `group`, `ungroup`; `dropMovesWithin` the container |
| Re-arrange selected | [package.json:555](../package.json#L555), [commands.ts:315](../src/host/commands.ts#L315) | forwarded: `runCmd('rearrangeSelection')` |
| Lock Position, Unlock Position | [package.json:695](../package.json#L695), [commands.ts:306](../src/host/commands.ts#L306) | forwarded: `runCmd('lock' | 'unlock')` |
| Move Up One, Move Down One | [package.json:710](../package.json#L710), [commands.ts:518](../src/host/commands.ts#L518) | host `move(±1)`: `sibling` |
| Tag... | [package.json:720](../package.json#L720), [commands.ts:502](../src/host/commands.ts#L502) | host: `tags` (a longer label widens its column) |
| Straighten Call | [package.json:725](../package.json#L725), [commands.ts:294](../src/host/commands.ts#L294) | forwarded: `runCmd('straighten')` (search order only) |
| Isolate Call Subtree, Isolate Path Through Call | [package.json:730](../package.json#L730), [commands.ts:295](../src/host/commands.ts#L295) | forwarded: `runCmd('callSubtree' | 'callPath')` |
| canvas: Save (.gaffy), Autosave Graphs, Save as Text (.txt, .md), Refresh Language Server | [package.json:480](../package.json#L480), [commands.ts:383](../src/host/commands.ts#L383) | host: save, setting, export, `refresh` |
| canvas: Group namespaces, Tight groups, Reset Layout, Re-arrange, Unlock all, Expand collapsed | [package.json:525](../package.json#L525), [commands.ts:282](../src/host/commands.ts#L282) | host `boxes`, `tight`; the rest forwarded to `runCmd` (the Options Arrange entries) |

Outside the view:

| event | code | calls |
|---|---|---|
| editor, explorer: Show gaffy Tree | [commands.ts:206](../src/host/commands.ts#L206), [commands.ts:246](../src/host/commands.ts#L246) | `createView`: a new view, one level up and one down |
| editor, explorer: Add to gaffy Tree | [commands.ts:211](../src/host/commands.ts#L211), [commands.ts:254](../src/host/commands.ts#L254) | seeds added and joined (`view.joins`: drawn with their call paths to the other seeds), one level up and one down (`view.open` both), `Session.refresh`, `Session.pathData` |
| VS Code undo, redo; an edit of the .gaffy text | [editor.ts:678](../src/host/editor.ts#L678) | the webview receives the text (`state`) and redraws |
| saving a source file; renaming a file | [extension.ts:77](../src/host/extension.ts#L77) | refresh of the views that show it |

## 2. Interpreters

| function | code | view fields written | what it does |
|---|---|---|---|
| `commit` | [main.ts:211](../src/webview/main.ts#L211) | any | clones the view, applies the change, redraws, posts the text to the host (an undo step) |
| `toggleSides` | [main.ts:846](../src/webview/main.ts#L846) | `open` | closes both sides, or opens every side with more |
| `setSide` | [main.ts:856](../src/webview/main.ts#L856) | `open`; `hidden`, `cut` (restore) | opens or closes one side; asks the host for data the side lacks; starts the move handover (h34) |
| `markerClick` | [main.ts:891](../src/webview/main.ts#L891) | via `setSide`, `restoreHidden` | opens the side, else brings hidden neighbors back |
| `restoreHidden` | [main.ts:901](../src/webview/main.ts#L901) | `hidden`, `cut` | shows the hidden neighbors of one side and the hidden functions on their way from the seeds |
| `closingOf` | [main.ts:928](../src/webview/main.ts#L928) | via `setSide` | chooses the side an arrowhead closes |
| `isolateCalls`, `isolate`, `hide` | [main.ts:963](../src/webview/main.ts#L963) | `hidden` | keeps the given functions (and their path from the seeds); hides the rest, seeds excepted |
| `dragUnit` | [main.ts:1368](../src/webview/main.ts#L1368) | `offset` or `lock` | drop: cell delta, `settleDrop`, `moveUnit` per unit; anchor on a function that did not move |
| `topUnits` | [main.ts:1359](../src/webview/main.ts#L1359) | - | units a multi-selection drag moves: each selected function with its tree, once |
| `settleDrop` | [main.ts:1477](../src/webview/main.ts#L1477) | - | drop repulsion: tries cells along the drag, then sideways, ≤ 12 cells or 1.5 s |
| `moveUnit` | [main.ts:1429](../src/webview/main.ts#L1429) | `offset[unit]` or `lock[unit]` | adds the move to the lock when locked, else to the stored move (`offset`) |
| `lockUnit`, `unlockUnit` | [main.ts:1501](../src/webview/main.ts#L1501) | `lock`, `offset` | lock: the anchor cell becomes absolute; unlock: the move from the computed place |
| `moveSibling` | [main.ts:1756](../src/webview/main.ts#L1756) | `sibling` | swaps the focused function with its neighbor under one tree parent |
| `collapseInnermost` | [main.ts:1768](../src/webview/main.ts#L1768) | `collapsed` | collapses the innermost container not collapsed yet |
| `toOneLayer` | [main.ts:1853](../src/webview/main.ts#L1853) | `arrange`, `open` | a view in full layout (written earlier or by a script) turned one layer at a time once, the same picture |
| `runCmd` | [main.ts:1546](../src/webview/main.ts#L1546) | per case | command dispatch: the cases below |
| `runCmd: 'remove'` | [main.ts:1608](../src/webview/main.ts#L1608) | `cut` or `hidden` | cuts selected calls (one layer at a time), else hides the selection |
| `runCmd: 'showAll'` | [main.ts:1594](../src/webview/main.ts#L1594) | `hidden`, `cut`, `collapsed` | shows everything hidden, removed or collapsed |
| `runCmd: 'resetView'` | [main.ts:1571](../src/webview/main.ts#L1571) | most fields | back to the seeds: no hidden, collapsed, moves, locks, grouping |
| `runCmd: 'resetLayout'` | [main.ts:1593](../src/webview/main.ts#L1593) | `offset`, `lock`, `sibling`, `straight` | every computed place again |
| `runCmd: 'rearrangeSelection'`, `'rearrange'` | [main.ts:1682](../src/webview/main.ts#L1682) | `offset`, `lock` | the selected units (or all unlocked) back to their computed place |
| `runCmd: 'makeSeed'`, `'removeSeed'` | [main.ts:1661](../src/webview/main.ts#L1661) | `seeds`, `joins` | adds a joined seed (`joins`: closed, its call paths to the other seeds drawn) or drops a seed; the host asks along both directions to the view's depth |
| `runCmd: 'expandAll'` | [main.ts:1693](../src/webview/main.ts#L1693) | `collapsed` | expands every collapsed container |
| `dropMovesWithin` | [viewdoc.ts:33](../src/core/viewdoc.ts#L33) | `offset`, `lock` | drops the moves and locks inside a container whose grouping changes (group, ungroup, reset grouping) |
| `afterRender`: adopt | [main.ts:734](../src/webview/main.ts#L734) | `offset` | move handover: the new parent of a moved function takes its move (h34) |
| `afterRender`: settle | [main.ts:745](../src/webview/main.ts#L745) | `offset` | saves the moves settle drew with, ≤ 3 saves in a row (h35) |
| `anchorAt`, `render` | [main.ts:841](../src/webview/main.ts#L841) | - | no view change: pans so the function acted on keeps its screen spot (h30, h31) |
| host `Session.update`, `write` | [editor.ts:131](../src/host/editor.ts#L131) | any | replaces the document text (host commands, language server data) |
| host `collapse`, `expandContainer`, `move`, group commands | [commands.ts:473](../src/host/commands.ts#L473) | `collapsed`, `sibling`, `group`, `ungroup` | context menu changes made on the host |
| host `Session.revalidate`, `expand`, `ask` | [editor.ts:515](../src/host/editor.ts#L515) | `graph`, `explored` | new calls from the language server: new functions appear where their sides are open |

## 3. Layout

In pipeline order; positions depend on the view document only.

| function | code | what it does | rules |
|---|---|---|---|
| `buildScene` | [scene.ts:159](../src/core/scene.ts#L159) | the pipeline below, run on every redraw |  |
| `excludedKeys`, `quotient` | [scene.ts:106](../src/core/scene.ts#L106) | drops excluded and hidden functions; a collapsed container stands for its members |  |
| `revealView` → `reveal` / `revealDepth` | [scene.ts:434](../src/core/scene.ts#L434) | what is on screen: open sides (one layer at a time) or call depths (full) | [h01](heuristics.md#h01_first_revealer), [h02](heuristics.md#h02_call_depth_by_path) |
| `seedsIn` | [scene.ts:398](../src/core/scene.ts#L398) | the function standing for each seed (itself or its collapsed group) |  |
| `boxTree` | [boxes.ts:45](../src/core/boxes.ts#L45) | groups and their order | [h03](heuristics.md#h03_box_order) |
| `sortKeyOf` | [scene.ts:90](../src/core/scene.ts#L90) | tie order: path, definition line, key | [h04](heuristics.md#h04_sort_key) |
| `layout` | [layout.ts:80](../src/core/layout.ts#L80) | rows of one block: root order, child order, parents, exit rows, trunk columns | [h06](heuristics.md#h06_root_order)–[h12](heuristics.md#h12_lane_packing) |
| `place` → `placeBox` | [place.ts:277](../src/core/place.ts#L277) | the block and subgroups of a group: order, column, row; unmoved groups slide below earlier ones | [h16](heuristics.md#h16_item_order)–[h20](heuristics.md#h20_unmoved_box_descent) |
| `placeBlock` | [place.ts:123](../src/core/place.ts#L123) | one block: caller alignment, rows only down, descent, moves and locks per function | [h13](heuristics.md#h13_caller_alignment)–[h15](heuristics.md#h15_block_descent), [h21](heuristics.md#h21_moved_function_descent) |
| frames | [place.ts:452](../src/core/place.ts#L452) | frame extents (tight or keeping the computed corner) | [h22](heuristics.md#h22_frame_extent) |
| `settleMoved` | [settle.ts:47](../src/core/settle.ts#L47) | moved units on other content go to the nearest clear spot, least displacement first, ≤ 3 rounds | [h23](heuristics.md#h23_settle) |
| `buildGrid` | [grid.ts:140](../src/core/grid.ts#L140) | draws the calls (section 4) | [h24](heuristics.md#h24_tree_lines_first)–[h29](heuristics.md#h29_route_cost) |

## 4. Drawing one call

<pre>
call u → v in the data (graph.edges)
├── u or v in an excluded folder, external, standard library ──────────► not drawn, no marker         <a href="../src/core/scene.ts#L106">scene.ts:106</a>
├── u or v hidden, or the call cut (removed) ──────────────────────────► not drawn; <code>>></code> or <code>└─>></code> on the end shown   <a href="../src/core/scene.ts#L54">scene.ts:54</a>
├── u and v in one collapsed container ─────────────────────────────────► counted on the container (tooltip: internal calls)   <a href="../src/core/quotient.ts#L51">quotient.ts:51</a>
├── u or v in a collapsed container ────────────────────────────────────► drawn from or to the collapsed group
├── an end not revealed (side closed, past the call depth) ─────────────► not drawn; marker on the end shown   <a href="../src/core/reveal.ts#L44">reveal.ts:44</a>
├── u = v, or v above u in the same chain of one block ─────────────────► <code>↻</code>, <code>↻ v()</code> after u's label, no line   <a href="../src/core/layout.ts#L224">layout.ts:224</a>
└── both ends placed
    ├── u is v's parent, one block, one shift ──────────────────────────► branch <code>└─></code> on u's stem (net t:u)   <a href="../src/core/grid.ts#L373">grid.ts:373</a>
    ├── v takes calls through a trunk (callers in the block)
    │   ├── every caller and v share one shift, the trunk column clear ─► trunk <code>┌──┘ └─></code> or <code>&lt;──┘</code> (net l:v)   <a href="../src/core/grid.ts#L374">grid.ts:374</a>
    │   └── otherwise ────────────────────────────────────────────────► path search
    └── path search (A*), in search order: straightened, then callers top to bottom (h25, row)   <a href="../src/core/grid.ts#L440">grid.ts:440</a>
        ├── arrival side, decided per called before path search   <a href="../src/core/grid.ts#L469">grid.ts:469</a>
        │   ├── v's trunk already enters from the left ───────────────► left <code>──> v()</code>
        │   ├── v sends calls from its label end ──────────────────────► left
        │   ├── callers mostly left of v, two cells before v free ─────► left
        │   └── otherwise ────────────────────────────────────────────► right end <code>v() <──</code>
        ├── departure   <a href="../src/core/grid.ts#L596">grid.ts:596</a>
        │   ├── u's label end (cost 0), unless u receives at its end
        │   ├── under or over u's first character (cost 2), when free
        │   └── no start free ────────────────────────────────────────► dashed fallback
        └── search: (cell, heading) states, step 1, bend +3, crossing +6, frame border +4, own line 0.3   <a href="../src/core/grid.ts#L618">grid.ts:618</a>
            ├── pass 1 strict: no running along or turning on another line ► drawn
            ├── pass 2 relaxed: those at +400 and +40 ────────────────► drawn
            └── no route in 400 000 steps ────────────────────────────► dashed fallback L with its arrowhead   <a href="../src/core/grid.ts#L584">grid.ts:584</a>
</pre>

Nets: `t:<parent>` holds a parent's stem and branches, `l:<target>` the trunk of one function: every call into it (trunk columns, searched paths, the arrival). Searched calls join the trunk of their called (cost `bundle`, 0.3).

## 5. Dragging a function or a group

Three mechanisms move the rest of the picture after a drop, in this order: placement (positions from the stored moves), settle (moved units that collide go to the nearest clear place) and the pan (the still function keeps its spot on screen). Content never moved is not relocated to make room, except that an unmoved group slides below an earlier sibling that is locked or stretched by moves inside it.

<pre>
drop: pointer delta in whole cells; zero cells: nothing   <a href="../src/webview/main.ts#L1409">main.ts:1409</a>
├── 1. units: a group with its content (selection ignored); a function with the functions hanging under it, or every selected
│      function with those under it, once each, when one of several selected, or the anchor of Select Callers / Called, is dragged   <a href="../src/webview/main.ts#L1383">main.ts:1383</a>
├── 2. drop spot: as dropped when no call loses its route and the dropped labels collide with nothing; else the
│      nearest such spot up to 12 cells along the drag or sideways (1.5 s); else as dropped   <a href="../src/webview/main.ts#L1477">main.ts:1477</a>
├── 3. stored: a locked unit moves its lock, any other its move   <a href="../src/webview/main.ts#L1429">main.ts:1429</a>
├── 4. placement: what was not moved keeps its computed place
│   ├── a moved function lands at its computed place + move, with the functions under it   <a href="../src/core/place.ts#L204">place.ts:204</a>
│   │   └── labels within 2 cells of another label of its group on the row ─────► slides down until clear   <a href="../src/core/place.ts#L230">place.ts:230</a>
│   ├── a moved group: placed as unmoved, then shifted whole by its move; a locked one onto its cell   <a href="../src/core/place.ts#L388">place.ts:388</a>
│   ├── a sibling placed later (order: locked first, then calling order)   <a href="../src/core/place.ts#L307">place.ts:307</a>
│   │   ├── after a group moved by a drag: counts it at its unmoved place ─────► stays   <a href="../src/core/place.ts#L376">place.ts:376</a>
│   │   └── after a locked group, or one stretched by moves inside it ─────────► slides below it   <a href="../src/core/place.ts#L431">place.ts:431</a>
│   ├── frames grow to hold moved content (Tight groups: fit it on all sides) ────► later siblings of the
│   │   enclosing group may slide below it   <a href="../src/core/place.ts#L452">place.ts:452</a>
│   └── blank margin, or content above row 0 or left of column 0 ──────────────► whole picture shifts to 0, 0   <a href="../src/core/place.ts#L536">place.ts:536</a>
├── 5. settle, up to 3 rounds in every redraw: moved, unlocked units that collide (on content, or a frame
│      touching another frame with no free row or column between) move to the nearest clear spot, the least
│      displacement (distance × labels) first; unmoved and locked units never move here   <a href="../src/core/settle.ts#L47">settle.ts:47</a>
└── 6. the view saves the settled moves (at most 3 saves in a row) and pans so the still function keeps its spot   <a href="../src/webview/main.ts#L724">main.ts:724</a>
</pre>

| condition | code | effect |
|---|---|---|
| which units move | [main.ts:1383](../src/webview/main.ts#L1383) | a group header moves `box:<key>`; a label its unit (`vertexUnit`, `collapsed:<key>` for a collapsed group), or `topUnits` of the selection (with the anchor of Select Callers / Select Called when that is dragged) |
| units of a selection | [main.ts:1359](../src/webview/main.ts#L1359) | each selected function with its tree, skipping one inside another selected function's tree |
| still function | [main.ts:1417](../src/webview/main.ts#L1417) | the first seed, else any function, outside what moves; none: the drop is a pan of everything |
| drop accepted | [main.ts:1491](../src/webview/main.ts#L1491) | a probe redraw: no more unroutable calls, `collisions` of the dropped labels and frames zero; each probe settles (step 5), so the first spot usually passes |
| drop search | [main.ts:1493](../src/webview/main.ts#L1493) | k cells further along the drag, then sideways either way, then back; k ≤ 12 |
| lock or move | [main.ts:1429](../src/webview/main.ts#L1429) | `lock[unit]` when locked, else `offset[unit]` += (Δcolumn, Δrow) |
| function move | [place.ts:204](../src/core/place.ts#L204) | the shift of a function: its lock, else its parent's shift + its move; the functions under it inherit it |
| moved function descent | [place.ts:230](../src/core/place.ts#L230) | labels on one row closer than 2 cells to another label of the group: down one row, at most 500 |
| sibling order | [place.ts:307](../src/core/place.ts#L307) | locked ones first, then the topological order of calls between the block and subgroups; "earlier" in the rows below |
| stacking | [place.ts:359](../src/core/place.ts#L359) | rows and columns of later siblings from earlier siblings' unmoved extents |
| what later groups avoid | [place.ts:376](../src/core/place.ts#L376) | an earlier group moved by a drag at its unmoved place; a locked group, or one stretched by moves inside it, where drawn |
| unmoved block descent | [place.ts:179](../src/core/place.ts#L179) | the functions of a group slide below what they avoid |
| moved group | [place.ts:388](../src/core/place.ts#L388) | placed at the row it would take unmoved, then shifted whole (labels, trunks, inner frames) by its move |
| unmoved group descent | [place.ts:431](../src/core/place.ts#L431) | trial placement, then below the overlapped earlier sibling, by the distance from its top |
| frame extent | [place.ts:452](../src/core/place.ts#L452) | Tight frames: the content's bounding box; otherwise the computed corner, growing to hold content moved up or left |
| picture origin | [place.ts:536](../src/core/place.ts#L536) | everything shifts so the content starts at row 0 and column 0 (with locks: only content above row 0 or left of column 0 shifts back); the pan cancels it on screen |
| settle rounds | [scene.ts:317](../src/core/scene.ts#L317) | at most 3 rounds of settle per redraw |
| settle candidates | [settle.ts:56](../src/core/settle.ts#L56) | units with a move, unlocked, on screen |
| collision | [settle.ts:63](../src/core/settle.ts#L63) | a label on another frame's border; closer than 4 cells to a label of its row; another label inside its frame; its frame partly over another |
| clear spot | [settle.ts:82](../src/core/settle.ts#L82) | rings of up to 12 cells (vertical first), then straight lines up to 80; never off the canvas |
| who moves first | [settle.ts:103](../src/core/settle.ts#L103) | distance × labels moved: a small unit yields to a large one |
| save and pan | [main.ts:724](../src/webview/main.ts#L724) | the settled moves become the view's moves (at most 3 saves in a row); render pans to the still function |

Consequences:
- A group dropped onto unmoved content: the content stays; when the dropped group collides, settle moves it, or another moved unit when that displaces fewer labels.
- A group dropped onto something moved earlier: settle moves whichever of the two displaces fewer labels.
- A function dragged far down or right: its group's frame stretches to hold it, and later siblings of that group in the same parent slide below the stretched frame; the remaining source of large vertical moves.
- Drop repulsion (step 2) seldom changes the drop: each probe redraw settles already, so the dropped spot tests clear.

## Trace

Setting `gaffy.trace` records every view change to `.baggy/gaffy/trace/<view>.jsonl` ([trace.ts:26](../src/host/trace.ts#L26)): the event, its target and grid cell, the functions above that acted, the view fields changed, the labels and groups that moved; undo and redo included. `node tools/gaffy-trace.mjs <file>` prints it as a list ([tools/gaffy-trace.mjs](../tools/gaffy-trace.mjs)).
