# gaffy web version: agent instructions

Goal: view and edit gaffy graphs in a browser without VS Code. Optional: produce graphs without VS Code.

## Facts

- github.com runs no JavaScript in markdown. The `.md` export (`<pre>` with `<a href>`, `toHtmlPre` in `src/core/grid.ts`) renders there as static text; with `gaffy.exportWebLinks` its links open code on the git host.
- A `.gaffy` file stores the fetched graph (`graph`, `explored`). Rendering and layout edits need no language server. Opening a side outside the stored graph needs a data source.
- `src/core/` imports no VS Code API. `src/webview/main.ts` reaches the host only through `acquireVsCodeApi().postMessage` and `message` events. `scripts/preview.mjs` runs the webview in a browser with a mock host.
- VS Code-only parts of the webview: context menus (`data-vscode-context` attributes + `contributes.menus["webview/context"]` in `package.json`), theme variables `--vscode-*` (`media/webview.css`).
- `../d3ui`: earlier extraction of core + webview: factory `createGraphView`, in-page menus, events, CSS fallbacks, ESM and IIFE builds, npm package layout. Its core lags gaffy: 10 of 12 shared files differ; no `rules.ts`, `explain.ts`, `paths.ts`, `weblinks.ts`; no layout debugging panel.

## Base: ask human before starting

- A. gaffy repo, browser target: `src/web/host.ts` replaces the VS Code host, webview bundle unchanged, in-page context menu added. Single codebase.
- B. d3ui re-synced from gaffy `src/core/` and `src/webview/`, published as npm package. Two codebases unless gaffy consumes d3ui.
- C. gaffy webview refactored into d3ui factory form; gaffy depends on d3ui. Single source, largest change.

## Browser host

Webview -> host messages (`src/webview/main.ts`, `api.postMessage`):

| message | browser behavior |
|---|---|
| `ready` | post `state`: doc text, name, style, exclude, settings |
| `edit` | keep doc text; store in `localStorage` per file URL |
| `open`, `openAt` | new tab at `blobLink(base, commit, path, line)` (`src/core/weblinks.ts`); base and commit from page config |
| `hover` | no language-server signature: reply `hoverText` with path and line |
| `expand`, `refresh`, `seed` | data source (below); none: `note` naming missing data |
| `hiddenNeighbors` | computed from stored graph |
| `export` | `toText`, `toHtmlPre` in page; download `.txt`, `.md`, `.html` |
| `save` | download `.gaffy` |
| `setting`, `openSettings`, `editStyle` | `localStorage`; style editor optional |
| `warn` | `note` |
| `hold` | toggle `settings.held` (frozen view); repost `state` |

Host -> webview: `state`, `busy`, `progress`, `hoverText`, `note`, `cmd`. VS Code menus post `cmd` with ids from `package.json` (`gaffy.node.*`, `gaffy.edge.*`, `gaffy.canvas.*`; forwarding in `src/host/commands.ts` `forward`). In-page menu: same ids, same `when` conditions.

## Data sources

1. Precomputed: `.gaffy` built in VS Code, committed. No install. Expansion stops at stored graph.
2. CLI, Node, npm package: LSP¹ over stdio to language servers (pyright, typescript-language-server, clangd, rust-analyzer, gopls). Requests: `initialize`, `textDocument/didOpen`, `textDocument/documentSymbol`, `textDocument/prepareCallHierarchy`, `callHierarchy/incomingCalls`, `callHierarchy/outgoingCalls`, `textDocument/definition`, `textDocument/references`. Work: put `LspProvider` (`src/host/lsp.ts`) behind an interface; replace `vscode.commands.executeCommand` calls (`vscode.prepareCallHierarchy`, `vscode.executeDocumentSymbolProvider`, `vscode.executeDefinitionProvider`, `vscode.executeReferenceProvider`, `vscode.provideOutgoingCalls`, `vscode.provideIncomingCalls`), `vscode.Uri`, `workspace.fs`; same for `bridges.ts`, `implicit.ts`, `build.ts`, `cache.ts`. Output: `.gaffy`. Language servers install separately.
3. GitHub Action: runs CLI on push; publishes `.gaffy` and viewer to GitHub Pages.
4. Browser only: tree-sitter² WASM grammars; definitions from syntax, calls matched by name (precedent: `src/core/textcalls.ts`). No types: overloads, instance methods and imports resolve by name only.
5. Code indexes: SCIP³ indexers (scip-python, scip-typescript, scip-clang) emit definitions and references; call = reference inside a definition range [needs-check: `Occurrence.enclosing_range` coverage per indexer].
6. Web extension for github.dev / vscode.dev: `browser` entry in `package.json`; no `node:fs`, `child_process`, git; call hierarchy only where a web language server provides it [needs-check per language].

## Distribution

- Viewer page: GitHub Pages; no install for readers.
- Viewer library: npm (ESM + IIFE); jsDelivr or unpkg serve npm packages to `<script>` tags.
- CLI: npm (`npx <cli> <seed>`); language servers separate.
- VS Code extension: Marketplace or Open VSX, unchanged.

## Security

- `.gaffy`, style and URL parameters are untrusted: `parseDoc` bounds, `boundedStyle`, labels as text (`visible` in `src/core/model.ts`), no `innerHTML` with data.
- Links: `https://` only, from `webBase` (credentials dropped).
- CSP⁴ through `<meta http-equiv="Content-Security-Policy">` (GitHub Pages sets no custom headers): `default-src 'self'`, no `unsafe-eval`; `connect-src` lists data origins only.
- Remote `.gaffy` by URL parameter: same origin or allowlisted origins.

## Acceptance

- Core goldens (`test/golden/`) equal in browser bundle and Node.
- `test/data/*.gaffy` open in page; drag, collapse, hide, lock, undo, export match VS Code webview (steps as in `scripts/preview.mjs`).
- `test/weblinks.test.ts` passes; page links match `blobLink`.
- Network requests only to page origin and configured data origins.
- Bundle size reported.

---
¹ LSP: Language Server Protocol, JSON-RPC between editor and language server, https://microsoft.github.io/language-server-protocol/
² tree-sitter: incremental parser generator with WASM builds, https://tree-sitter.github.io/
³ SCIP: SCIP Code Intelligence Protocol, index format for definitions and references, https://github.com/sourcegraph/scip
⁴ CSP: Content Security Policy, browser policy restricting script, style and connection origins.
