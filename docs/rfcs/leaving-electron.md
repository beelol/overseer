# Leaving Electron

Status: design, not started. Owner: leaving Electron is wanted; giving up its language server support and text editor is the open question.

This document lists what Overseer takes from VSCodium and Electron today, measures what that costs,
compares the ways off Electron with their gains and what each one breaks, and recommends a plan.
Sources are cited inline; every outside claim links to the project's own documentation or
repository.

## The short answer

- **Leaving Electron does not mean losing the text editor or language servers.** The editor is
  Monaco, MIT-licensed and published on its own; Overseer already ships it outside the VS Code
  workbench in the Diffs tab. Language servers are separate programs that speak a standard protocol
  (LSP) to any editor. Both work in a system web view.
- **What Overseer would lose is the VS Code extension host and the API Overseer is written
  against.** About 13,400 lines of Overseer's own code call that API, every UI scenario drives the app
  through Chromium's DevTools protocol, and the Code tab's language features come from VS Code
  extensions rather than from Overseer.
- **Electron and the workbench are most of the cost.** Measured today, the app idles at 1,813 MiB against 1,449 MiB for
  stock VSCodium; Overseer's own daemon is 25 MiB of that. The app is 630 MB on disk, 276 MB of it
  Electron's framework. Start-up matches stock (about 1.06 s to the first surface).
- **Recommendation: stay on VSCodium for now, and make leaving cheap.** Move logic out of the
  extension host into the daemon and the web views (phase 1), then build a measured Tauri spike
  (phase 2) and decide on its numbers. If the spike earns it, the target is a Tauri 2 shell: Rust
  like the daemon, the system web view, Overseer's existing HTML views, Monaco for editing and
  language servers started by the daemon.

## What Overseer uses today

The Mac app is VSCodium 1.143.17183 (`standalone/base.json`) with Overseer's extension built in and
three bounded native patchsets (`standalone/overlay.json`, budget enforced by `standalone/release.js`).
The patchsets may not touch the editor, Git, the terminal, language support, debugging or the
extension host.

| Piece | Comes from | What Overseer uses it for | How tied Overseer is to it |
| --- | --- | --- | --- |
| Electron main process | Electron | Overseer's native window coordinator: window roles (main, Agent view, Agent grid, Overseer chat, tool windows), bounds, display recovery, Reset, the early first surface (`standalone/native`, about 1,000 lines) | Written against Electron's `BrowserWindow` API |
| Chromium renderers and GPU process | Electron | One renderer per window; the GPU process draws them ([Electron process model](https://www.electronjs.org/docs/latest/tutorial/process-model)) | Implicit |
| VS Code workbench | Code - OSS (MIT) | Three fixed slots and the agents list as the side bar, quick picks (Jump To, Switch Agent, Continuity, Local Models), the command palette, keybindings, the status bar, colour themes (Overseer Dark, Overseer Light and Overseer are VS Code colour themes generated from `extension/design/tokens.js`) | Heavily; STANDALONE-AC-03 already hides most of it |
| Extension host | Code - OSS, a Node process ([extension host](https://code.visualstudio.com/api/advanced-topics/extension-host)) | All of Overseer's app logic: `extension/src`, 67 files, about 13,400 lines. It calls `registerCommand` 122 times, `tabGroups` 77 times, quick picks and input boxes 67 times, configuration 35 times, Workspace Trust 34 times, 11 web view panels, 2 custom editors, 1 web view view, a file system provider, text editors and documents, decorations, 1 terminal and 2 authentication sessions | Heavily: this is the real lock-in |
| Web views | Code - OSS on Chromium | Every Overseer view: home and its composer, Overseer chat, the Agent view (Audit, Code, Diffs, Chat), the Agent grid, New Agent, Mods, Settings, Phone Access (`extension/media`, about 8,500 lines of script and 1,500 of CSS). None of them requires `vscode`; they talk to the host by messages ([shared-code-migration.md](shared-code-migration.md), 1.2) | Lightly: plain HTML, CSS and JavaScript |
| Monaco, inside the workbench | Code - OSS | The Code tab opens the agent's files in real VS Code editors (`showTextDocument` in `agent-head.js`): editing, undo, multicursor, editor keybindings | Through the workbench |
| Monaco, standalone | `monaco-editor` 0.56.0, pinned in `extension/branch-diff/tooling/review/package.json` | The Diffs tab's editable review (`extension/branch-diff/review`, about 3,500 lines), with its own web workers | Not tied to VS Code at all |
| Language servers | VSCodium's built-in language extensions and any Open VSX extension the user installs (STANDALONE-AC-06 tests an Open VSX install) | Language features in the Code tab. Overseer registers no language support itself (no `vscode.languages` call) | Through VS Code extensions |
| Integrated terminal | Code - OSS (xterm.js and node-pty) | Only account sign-in: the harness's login command runs in a terminal (`extension.js`, STANDALONE-AC-03) | One call |
| Already outside Electron | Overseer | The daemon `overseerd` (Rust), the terminal app `overseer-tui` (Rust, ratatui), Overseer Notifier and Overseer Menu (Swift), the phone (React Native) | None |

Two things follow from the table. The parts the owner asked about (the editor and language
servers) are the most portable. The extension host, with the workbench conveniences Overseer leans
on (tab groups, quick picks, the command palette, Workspace Trust), is where the work is.

## Today's app, measured

Measured with `test/standalone/scenario-benchmark.js` (the STANDALONE-AC-10
benchmark) on a hidden isolated test build of main `7864da51f` (built from a branch whose app sources
are identical), against stock VSCodium 1.143.17183 from the same archive. Each app started 5 times
after one warm-up, alternately, in a fresh profile with no agents; memory is the summed resident
memory of every process the app owns after 20 s idle (shared pages count in each process, so the
sum overstates what the Mac loses). Apple M5 Max, 18 cores, 128 GB, load average about 7.5 from
other work on the Mac. Full record: summary (`docs/verification/evidence/leaving-electron/baseline-7864da51f/summary.md`),
result.json (`docs/verification/evidence/leaving-electron/baseline-7864da51f/result.json`).

| Measure (median of 5) | Overseer | Stock VSCodium | Overseer / stock |
| --- | --- | --- | --- |
| Start-up: launch to the first usable surface | 1060 ms | 1077 ms | 98% |
| Start-up p95 | 1106 ms | 1168 ms | 95% |
| Launch to Overseer's real home view ready | 1654 ms | (none) | 154% of stock's start-up |
| Idle memory, all processes | 1813 MiB | 1449 MiB | 125% |

Where Overseer's idle memory goes (median run):

| Process | Count | Memory | What it is |
| --- | --- | --- | --- |
| Renderers | 3 | 850 MiB | The workbench window's renderer and two more holding Overseer's web views (stock has 1 renderer, 547 MiB) |
| Node services | 3 | 433 MiB | The extension host running Overseer's code and two VS Code background services (stock: 415 MiB) |
| Main process | 1 | 286 MiB | Electron's main process with Overseer's window coordinator |
| GPU process | 1 | 99 MiB | Chromium's drawing process |
| Others | 2 | 120 MiB | Chromium's network service and one helper |
| The daemon, `overseerd` | 1 | 25 MiB | Overseer's Rust daemon, which runs the agents |

On disk the app is 630 MB: Electron's framework 276 MB, VS Code's workbench code and modules
about 150 MB, VSCodium's other built-in extensions (about 95) with their shared modules 107 MB,
and Overseer's extension 47 MB (of which the daemon is 27 MB and its three Mac helper apps 12 MB).

Two findings stand out. Overseer's own daemon is 25 MiB of the 1,813; nearly all the rest is
Chromium, Node and the workbench. And idle memory is now 125% of stock, over the 120% rule of
STANDALONE-AC-10 (it was 117%), mostly from the two extra web view renderers.
Start-up is on par with stock because the early first surface paints before the workbench is done;
the real home view is ready about 0.6 s later.

## The options

Each option is judged on the same questions: what it costs to build, what it gains in memory,
start-up and size, and what stops working.

### A. Stay on VSCodium and Electron

Keep the current app and keep trimming it (STANDALONE-AC-03 already removed most of the workbench).

- **Costs:** nothing new. Electron ships a new major version every 8 weeks and supports the latest
  three ([Electron timelines](https://www.electronjs.org/docs/latest/tutorial/electron-timelines));
  VSCodium follows Code - OSS, and Overseer already re-pins it under a three-patchset budget
  (STANDALONE-AC-05).
- **Gains:** none in size. Some memory can come back inside Electron: the two web view renderers
  account for most of the gap to stock, so fewer always-open web views would help. Everything keeps
  working, including Open VSX extensions ([Open VSX](https://github.com/eclipse/openvsx)) and the
  whole UI test suite.
- **Breaks:** nothing. The cost stays as measured above: a full Chromium per app, plus the extension
  host, the shared process and the workbench Overseer mostly hides.

### B. Tauri 2: the system web view with a Rust core

[Tauri](https://v2.tauri.app/concept/process-model/) uses the operating system's web view (WKWebView
on macOS, WebView2 on Windows, WebKitGTK on Linux), links it at run time instead of shipping it, and
routes every message through one Rust core process. Overseer's views would move as they are (they are
already plain web pages); the extension host's job moves to the Rust core and the daemon.

- **Editor and language servers:** the Code tab uses standalone Monaco, which Overseer already ships
  for Diffs. Monaco is "the fully featured code editor from VS Code", MIT, but runs no VS Code
  extensions ([monaco-editor](https://github.com/microsoft/monaco-editor)). Language features come
  from language servers, which are separate processes speaking JSON-RPC over stdio, so "a single
  Language Server can be re-used in multiple development tools"
  ([LSP overview](https://microsoft.github.io/language-server-protocol/overviews/lsp/overview/),
  [specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/)).
  The daemon would start servers such as
  [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server)
  or [rust-analyzer](https://rust-analyzer.github.io/book/) and bridge them to Monaco through
  [monaco-languageclient](https://github.com/TypeFox/monaco-languageclient) (MIT), over a Tauri
  channel, which Tauri documents as the fast, ordered path for streams
  ([calling the frontend](https://v2.tauri.app/develop/calling-frontend/)).
- **Keeping VS Code extensions instead:** [monaco-vscode-api](https://github.com/CodinGame/monaco-vscode-api)
  (MIT) runs VS Code's services on top of Monaco and can attach to a VS Code server or a VSCodium
  remote extension host, so Node extensions keep working
  ([its server guide](https://github.com/CodinGame/monaco-vscode-api/blob/main/docs/vscode_server.md)).
  That keeps Open VSX language extensions at the price of keeping a Node extension host process and
  tracking VS Code's internals release by release.
- **Terminal for sign-in:** [xterm.js](https://github.com/xtermjs/xterm.js) in a web view over a pty
  owned by Rust ([portable-pty](https://docs.rs/portable-pty/latest/portable_pty/)), or simply open
  the login command in the Mac's own Terminal.
- **Costs:** rewrite the extension host's 13,400 lines as Rust commands, daemon methods or web view
  code; rebuild what the workbench gave for free (the three slots, quick picks, the palette,
  keybindings, Workspace Trust, theme switching); rewrite the native coordinator against Tauri's
  windows. Several web views in one window need Tauri's `unstable` multiwebview feature
  ([docs.rs](https://docs.rs/tauri/latest/tauri/window/struct.Window.html),
  [Tauri 2.0](https://v2.tauri.app/blog/tauri-20/)); one page per window with the slots drawn inside
  it avoids that. The test harness is the largest hidden cost: the 164 UI scenarios (`test/ui`) and
  19 standalone scenarios (`test/standalone`) drive the app through Chromium's DevTools protocol,
  113 of them evaluate code in the workbench or in Electron's main process, and WKWebView offers no
  such protocol. Tauri's own
  WebDriver tool does not run on macOS, "as macOS has no WKWebView driver tool available"
  ([Tauri WebDriver](https://v2.tauri.app/develop/tests/webdriver/)), and Playwright connects over
  that protocol only to Chromium ([Playwright](https://playwright.dev/docs/api/class-browsertype)).
- **Gains:** a much smaller bundle (Tauri: "a minimal Tauri app can be less than 600KB",
  [start](https://v2.tauri.app/start/)), no bundled Chromium, no Node extension host and no hidden
  workbench. Memory and start-up gains are likely but not established: Tauri publishes no macOS
  memory figure, its official benchmark measures memory "only on Linux", and its Electron series
  stopped in 2023 ([benchmark results](https://github.com/tauri-apps/benchmark_results),
  [charts](https://tauri-apps.github.io/benchmark_results/)). WebKit still runs its own web content,
  GPU and networking processes, which have to be counted. This is why phase 2 measures before
  anything is committed.
- **Breaks:** Open VSX extensions in the Code tab (unless monaco-vscode-api is used); Chromium-only
  web features, since WebKit "is updated with the regular OS updates"
  ([webview versions](https://v2.tauri.app/reference/webview-versions/)); Chrome DevTools (Safari's
  Web Inspector replaces it, through Apple's public
  [`isInspectable`](https://developer.apple.com/documentation/webkit/wkwebview/isinspectable)); the
  current UI test harness.

### C. A native Mac shell: Swift with WKWebView

The same as B, with AppKit or SwiftUI around [WKWebView](https://developer.apple.com/documentation/webkit/wkwebview)
instead of Tauri. Overseer already has two Swift helpers (Overseer Notifier and Overseer Menu).

- **Costs:** everything in B, in Swift instead of Rust, with a second language between the shell and
  the daemon. SwiftUI's own `WebView` needs macOS 26 or later
  ([WebView](https://developer.apple.com/documentation/webkit/webview-swift.struct)).
- **Gains:** the most Mac-like windows, menus and shortcuts; the same web view and memory picture as B.
- **Breaks:** what B breaks, and the Linux design target (the main RFC targets macOS and Linux):
  Linux would need a second shell.

### D. A native Rust UI drawn on the GPU (Zed's GPUI, Lapce's Floem)

Redraw every view natively, as [Zed](https://github.com/zed-industries/zed) and
[Lapce](https://github.com/lapce/lapce) do.

- **Costs:** rewrite all 8,500 lines of web view script and the CSS as native views, and build or
  adopt a code editor and an LSP client. GPUI is "for the near future" tied to Zed
  ([gpui.rs](https://www.gpui.rs/)), and most of Zed's editor is GPL-3.0-or-later, which Overseer's
  "MIT OR Apache-2.0" licence cannot take in. Floem is "still maturing", with breaking changes on the
  way to 1.0 ([Floem](https://github.com/lapce/floem)).
- **Gains:** the smallest and fastest app possible. Zed's own comparison page claims about 600 MB
  of memory against "3-4GB+" for VS Code, without a published method
  ([Zed vs VS Code](https://zed.dev/compare/vscode)).
- **Breaks:** everything visual is new, the brand and themes have to be rebuilt natively, the phone
  can no longer share the web views' words and layout, and VS Code extensions are gone (Zed's
  extensions are Rust compiled to WebAssembly,
  [Zed extensions](https://zed.dev/blog/zed-decoded-extensions)).

### E. Other ways, and why they do not fit

- **A browser-served workbench in a system web view.**
  [openvscode-server](https://github.com/gitpod-io/openvscode-server) (MIT) or
  [code-server](https://github.com/coder/code-server) (MIT) serve the whole workbench to a browser,
  with the extension host as a server process. Shown in WKWebView, this keeps the workbench and
  Node extensions without Electron, but VS Code lists Safari with caveats ("webviews may misbehave
  in Safari", [VS Code for the Web](https://code.visualstudio.com/docs/setup/vscode-web)), multiple
  native windows and Overseer's native coordinator have no equivalent, and the extension host stays.
  It trades Electron for a local web server and keeps most of the cost.
- **[Eclipse Theia](https://theia-ide.org/docs/architecture/):** VS Code extension compatible, but its
  desktop build runs on Electron, and it is EPL-2.0 or GPL-2.0 with the Classpath exception
  ([Theia](https://theia-ide.org/docs/)).
- **[CEF](https://github.com/chromiumembedded/cef):** a native shell around Chromium. It removes Node
  and the workbench but keeps Chromium, the largest part of the size.
- **[Wails](https://github.com/wailsapp/wails)** (Go), **[Neutralinojs](https://neutralino.js.org/docs/)**
  and **[Electrobun](https://github.com/blackboardsh/electrobun)** (Bun): system web views like B,
  but around Go, a small C++ core or Bun instead of Rust, the daemon's language. Electrobun is
  macOS 14+ and young.

### Side by side

| | A. Stay | B. Tauri | C. Swift | D. Native Rust UI | E. Served workbench |
| --- | --- | --- | --- | --- | --- |
| Overseer's web views | Kept | Kept | Kept | Rewritten | Kept |
| Extension host code (13,400 lines) | Kept | Moved to Rust and the views | Moved to Swift, Rust and the views | Rewritten | Kept |
| Code tab editor | VS Code's | Monaco | Monaco | New | VS Code's |
| Language features | VS Code extensions | Language servers through the daemon (or VS Code extensions through monaco-vscode-api) | Same as B | New LSP client | VS Code extensions |
| Bundled browser engine | Chromium | None (system WebKit) | None (system WebKit) | None | None (system WebKit) |
| UI test harness | Kept | Rebuilt | Rebuilt | Rebuilt | Rebuilt |
| Linux later | Yes | Yes (WebKitGTK) | Second shell | Yes | Yes |
| Size of the change | None | Large | Large | Largest | Medium, with the cost kept |

## Plan

Each phase is useful on its own, so the work can stop after any of them.

1. **Thin the extension host (inside today's app).** Carry out the moves in
   [shared-code-migration.md](shared-code-migration.md): state and decisions go to the daemon, words
   and layout to the web views, and the extension host keeps only calls into VS Code. New features go
   through the daemon protocol and plain web views, never new VS Code API. Measure: lines of
   `extension/src` that still `require('vscode')`. This helps the phone and the TUI even if Overseer
   never leaves Electron.
2. **A measured Tauri spike (a branch, no owner app change).** One Tauri 2 window showing home,
   Overseer chat and the Agent view's Audit and Diffs from the existing web view files, talking to a
   dev daemon. Measure it with the method of `test/standalone/scenario-benchmark.js` (fresh profile,
   5 runs plus a warm-up, summed RSS of every process the app owns after 20 s idle, WebKit's web
   content, GPU and networking processes included) against today's numbers above. **Decision gate:**
   continue only if idle memory and start-up both improve clearly (proposed: at least 30%), and the
   owner has looked at the spike side by side with today's app.
3. **Editing in the spike.** The Code tab on standalone Monaco with the daemon starting language
   servers (TypeScript and Rust first) through monaco-languageclient. Compare with the Code tab
   today on the same files. If Open VSX extensions turn out to matter, try monaco-vscode-api with a
   VSCodium remote extension host instead, and measure that host's memory too.
4. **A test harness that does not need Chromium.** Drive the views through a test bridge in the
   Rust core (the same messages the views send), plus WebDriver through WebdriverIO's embedded
   driver where clicks must be real ([Tauri WebDriver](https://v2.tauri.app/develop/tests/webdriver/)).
   Port the scenarios of the criteria that the new shell touches first.
5. **Parity, then the switch.** Windows and Reset, quick picks, keybindings, Workspace Trust,
   sign-in, notices, themes straight from the tokens. The new app ships beside the old one until the
   standalone criteria (STANDALONE-AC-02, 03, 10, 11, 15, 16) pass in it, then replaces it in one
   deploy. No compatibility layer between the two (AGENTS.md, no backward compatibility).

## Recommendation

Do phase 1 now: it is cheap, it is useful whatever happens, and it is what makes any later move
affordable. Run phase 2 when the current release work is done, and decide on its numbers. If it
passes, Tauri 2 (option B) is the target: it is Rust like the daemon, it reuses every web view
Overseer has, it keeps Linux open, and it answers the owner's worry, because Monaco and language
servers both come along. Do not plan a native GPU rewrite (D) or a Swift shell (C): D throws away
the web views and has no usable permissive editor, and C costs the same as B with Linux lost.

## Sources

Electron: [process model](https://www.electronjs.org/docs/latest/tutorial/process-model),
[utility process](https://www.electronjs.org/docs/latest/api/utility-process),
[performance](https://www.electronjs.org/docs/latest/tutorial/performance) (advice only, no published
memory figures), [timelines](https://www.electronjs.org/docs/latest/tutorial/electron-timelines).
VS Code: [extension host](https://code.visualstudio.com/api/advanced-topics/extension-host),
[process sandboxing](https://code.visualstudio.com/blogs/2022/11/28/vscode-sandbox),
[VS Code for the Web](https://code.visualstudio.com/docs/setup/vscode-web),
[web extensions](https://code.visualstudio.com/api/extension-guides/web-extensions),
[requirements](https://code.visualstudio.com/docs/supporting/requirements),
[Code - OSS](https://github.com/microsoft/vscode), [Open VSX](https://github.com/eclipse/openvsx).
Editor and languages: [monaco-editor](https://github.com/microsoft/monaco-editor),
[monaco-vscode-api](https://github.com/CodinGame/monaco-vscode-api),
[monaco-languageclient](https://github.com/TypeFox/monaco-languageclient),
[LSP](https://microsoft.github.io/language-server-protocol/overviews/lsp/overview/).
Tauri: [process model](https://v2.tauri.app/concept/process-model/),
[IPC](https://v2.tauri.app/concept/inter-process-communication/),
[sidecars](https://v2.tauri.app/develop/sidecar/), [debugging](https://v2.tauri.app/develop/debug/),
[WebDriver](https://v2.tauri.app/develop/tests/webdriver/), [wry](https://github.com/tauri-apps/wry),
[benchmarks](https://github.com/tauri-apps/benchmark_results).
Terminal: [xterm.js](https://github.com/xtermjs/xterm.js), [node-pty](https://github.com/microsoft/node-pty),
[alacritty_terminal](https://docs.rs/alacritty_terminal/latest/alacritty_terminal/),
[portable-pty](https://docs.rs/portable-pty/latest/portable_pty/).
Native: [GPUI](https://www.gpui.rs/), [Zed](https://github.com/zed-industries/zed),
[Lapce](https://github.com/lapce/lapce), [Floem](https://github.com/lapce/floem),
[WKWebView](https://developer.apple.com/documentation/webkit/wkwebview).
All links were read.
