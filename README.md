# History Search / 全平台历史搜索

A unified **CodexHost (`manifestVersion: 2`)** extension for full-text local conversation search across **Codex**, **Antigravity**, **CodeBuddy**, and **Claude Code** on both **Codex Desktop** and **CH Web**.

由共享 `codexhost Host` 托管唯一零依赖 Node 后端（内置 `node:sqlite` + FTS5 trigram + `worker_threads`），无需启动独立端口，远程访问 CH Web 同样可用。

## Highlights / 核心特性

- **Four Local Sources (Read-Only)**:
  - **Codex**: `~/.codex/sessions`, `~/.codex/archived_sessions`, `session_index.jsonl`, `thread_history_1.sqlite` & `state_5.sqlite`
  - **Antigravity**: `~/.gemini/antigravity-cli`, legacy `~/.gemini/antigravity`, `~/.gemini/antigravity-ide`, and `~/.codexhost/antigravity-history` (strips `<USER_REQUEST>` / `<ADDITIONAL_METADATA>` / `<USER_SETTINGS_CHANGE>` wrappers)
  - **CodeBuddy**: `~/.codebuddy/projects`
  - **Claude Code**: `~/.claude/projects` (visible user & assistant messages only)
- **Draggable Floating Widget (`widget`)**: Always within reach on Desktop and Web windows with one-click edge tuck (`›` / `‹`) and global `Alt+Shift+K` (`⌥⇧K`) shortcut.
- **Full-Width Standalone Page (`page`) & Web Right-Sidebar Tab (`web`)**: Open from Web **Plugins** workspace top tab bar, Desktop **Settings → Plugin Pages**, or Web right sidebar.
- **In-Place Thread Jumping (`web` + `desktop`)**: Click any mapped result to jump directly inside your current Desktop or Web window via `api.navigate.openThread(threadId)` without opening new tabs.
- **Fast Incremental Indexing (`backend`)**: Per-session SHA-256 fingerprint diff sync inside a `worker_threads` worker with automatic `PRAGMA wal_checkpoint(TRUNCATE)`. Source files are never modified.

## Installation / 安装方法

1. **From CodexHost Plugin Center (Marketplace)**: Search for **History Search / 全平台历史搜索** and click **Install**.
2. **From GitHub Release `.zip`**: Download `codexhost-history-search-<version>.zip` from [Releases](https://github.com/shaunsheepzzz/codexhost-ext-history-search/releases), then import it in **Desktop → Settings → Plugins** or **Web → Plugins**.
3. **From Repository URL**: Paste `https://github.com/shaunsheepzzz/codexhost-ext-history-search` in CodexHost's Plugin import dialog.

## Development & Packaging / 本地开发与打包

Requires Node.js >= 22.5 (Node 24+ recommended, matching CodexHost bundled runtime).

```bash
node --test test/*.test.mjs
node scripts/pack.mjs
```

`scripts/pack.mjs` outputs both the release `.zip` and a clean `unpacked/` local directory outside the repository root (`../codexhost-history-search-releases/`) so local-directory imports never fail on `.git` or `.zip` files.

## License

[MIT](./LICENSE)
