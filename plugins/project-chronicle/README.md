# Project Chronicle (`bb-plugin-project-chronicle`)

Free-editable living rich-text project document for BB. Instead of browsing only a flat sidebar list of threads, each project becomes a chronological living document organized by collapsible `##` feature modules, where linked sentences trace directly back to their real BB sessions.

## Features

- **Free-editable rich-text document (TipTap v3)**: Click anywhere to write, format (`H1`–`H3`, bold, italic, inline code, bullet lists, task lists, blockquotes), or reorganize content freely.
- **Collapsible `##` feature modules**: Each `H2` heading folds and unfolds with an inline preview strip, linked session count, live in-progress badge, and left-sidebar outline navigation.
- **`Enter` newline, `⌘/Ctrl + Enter` prompt dispatch**: Press `Enter` for normal newlines; press `⌘ + Enter` (`Ctrl + Enter`) to collect all currently unlinked plain text in the document as one prompt, start a new real BB thread, bind every collected range with a single inline loading pill, and persist immediately to plugin-local SQLite.
- **Native `ThreadChat` side pane**: Clicking any linked sentence (`↗` or live loading pill) opens BB's native `ThreadChat` component right next to the document, with one-click split-pane and full-thread actions.
- **Seamless handoff re-linking**: Switching agents/providers mid-thread (`Continue from @thread:<id>`) automatically re-links the original sentence in place without injecting machine stubs into your document.
- **Optional sidebar thread-list view**: Switch the sidebar view to "项目文档视图" so clicking any project opens its living document directly.

## Install

```sh
bb plugin install git:https://github.com/invclaw/bb-plugins.git@main --plugin project-chronicle
```

## Verify

```sh
npm ci --no-audit --no-fund --legacy-peer-deps
npm run typecheck
npm test
bb plugin build
```
