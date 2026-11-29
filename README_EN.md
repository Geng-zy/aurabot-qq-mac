<div align="center">

<img src="assets/platform-banner.svg" alt="AuraBot for macOS: multi-platform, memory, voice and creation" width="100%">

# AuraBot for macOS

**Bring Aura into QQ and Telegram with one shared memory, mood, and relationship across every conversation.**

A DeepSeek Harness plugin for Apple-silicon Macs · multi-platform adapters · OneBot v11

[![Release](https://img.shields.io/github/v/release/Geng-zy/aurabot-qq-mac?style=flat-square&label=release)](https://github.com/Geng-zy/aurabot-qq-mac/releases/latest)
[![Tests](https://img.shields.io/badge/tests-1572%20passing-brightgreen?style=flat-square)](#development)
[![Node](https://img.shields.io/badge/node-%E2%89%A524-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![License](https://img.shields.io/badge/license-MIT-2e7763?style=flat-square)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-QQ%20%7C%20Telegram-588b78?style=flat-square)](#platforms)

[Download](https://github.com/Geng-zy/aurabot-qq-mac/releases/latest) · [Install](#install) · [Features](#features) · [Manual](docs/USER-MANUAL.md) · [中文](README.md)

</div>

<img src="assets/platform-architecture.svg" alt="AuraBot platform architecture: DSH, ChannelManager, QQ/Telegram adapters and shared layer" width="100%">

> The diagram above shows the platform architecture; UI screenshots live in <a href="docs/screenshots/">docs/screenshots</a>.

## What it is

AuraBot is a macOS plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It combines chat platforms, persona and memory, model routing, voice, and creative tools in one workspace, with one shared mind behind every platform.

```text
DSH host
   ↓
AuraBot Host
   ↓
ChannelManager
   ├── QQ Adapter        OneBot v11 / forward WebSocket
   ├── Telegram Adapter  long polling Bot API
   └── future adapters
   ↓
Shared: chat hub / mind / memory / knowledge / stickers / voice / media
```

A platform only handles connection, message conversion, and delivery. QQ-only capabilities live under `src/channels/qq/features/` and do not leak into shared modules.

## 1.7.23 highlights

### Mid-session preset changes are actually recorded (B19)

- The host's `agent-preset/selected` event is now captured into "current preset" — and handled *before* the chat-mapping fallback, so a preset switch that arrives before any chat event is no longer dropped.
- Fixed a key mismatch: `sessionKey` strips a `session-` prefix, but writes used the stripped form while lookups used the raw id, so a switched session fell back to the stale creation-time header. All three paths now share one normalisation.
- The record is dropped on unmount, so the table no longer only grows.

Per-version changes: [CHANGELOG](CHANGELOG.md).

## Capability notes

### One fish, one mind

- Memory, emotion, personality, and relationships are shared across conversations.
- Outbound privacy, sharing, reminders, and panel views still respect conversation boundaries.
- Runtime fixes include UTF-8 chunk decoding, Host allowlists, POSIX session paths, avatar upload limits, and QQ WebSocket timeouts.

### Group secretary gate

- Optional cheap-model gate decides whether a group message is worth waking the main model.
- Works on every platform; explicit `@`, replies, and wake words bypass the gate.
- Supports global configuration, per-group overrides and switches, decision logs, persistent statistics, and daily summaries.
- UI: `QQ conversations → Reply rules → Secretary gate / Recent decisions`.

### Knowledge base

- Markdown / txt files under `data/knowledge/raw` and `data/knowledge/notes`.
- Scope by `all / private / group / exact conversation`.
- Panel supports browse, full-text search, highlighting, pagination, preview, note writing, file and folder import with directory structure, rename, and delete.
- Model tools: `knowledge_search`, `knowledge_read`, `knowledge_note_create`.

### Sticker library

- QQ faces, QQ favorites, and QQ market `mface` remain supported.
- Shared library uses exact MD5 deduplication and dHash near-duplicate detection.
- Optional WebP conversion; same-name variants and a primary variant are supported.
- Cross-platform delivery degrades by platform capabilities; QQ market stickers are never forced onto other platforms.

### Image generation

Supported providers:

```text
openai
seedream
xai
gemini
sensenova
comfyui
custom
codex
local
```

- ComfyUI direct mode supports API workflows, prompt nodes, LoadImage references, output nodes, and polling.
- The panel includes a real connectivity test, persisted last-error state, and automatic clearing after success.
- Custom endpoints support URL placeholders, reference images, and response paths.

### Platforms and reliability

- QQ: private/group chat, quotes, forward expansion, voice, files, reactions, group admin, friend/group requests, profile, Qzone.
- Telegram: long polling, text, replies, image upload (base64 images go through multipart).
  Capabilities declare only canonical `CAPS` keys; timeouts / network errors / 5xx are marked `uncertain`
  (the message may have been delivered, so it is not resent), while 4xx is a definite failure.
- Other platforms can add a `PlatformAdapter` / `ChannelManager` entry.
- Every JSON file (config, chat map, tasks, usage) goes through one atomic writer: write a uniquely named
  temp file, then rename; a failed write cleans its temp file up. Config-like files opt into `fsync`
  (`durable`), hot paths stay fast without it.
- Capabilities use `caps`; unsupported features degrade or skip instead of forcing platform-specific formats.

## Platforms

| Platform | Current capabilities | Where to configure |
| --- | --- | --- |
| **QQ** | private/group chat, replies, forward expansion, voice, files, reactions, group admin, friend/group requests, profile, Qzone | `QQ conversations` |
| **Telegram** | long polling, text, replies, images (base64 images use multipart upload); canonical caps only; `uncertain` errors never resent | `Platforms → Telegram` |
| **Future** | add another `PlatformAdapter` / `ChannelManager` entry | platform-specific page |

## Features

| Area | What you can do |
| --- | --- |
| **Chat** | Allowlist conversations, control group replies and interjections, merge bursts, quotes, and forwarded messages. |
| **Mind** | Recall experiences by date, keyword, or semantics; inspect sources, relationships, and private-memory visibility. |
| **Secretary gate** | Let a lightweight model decide whether a group message deserves the main model. |
| **Knowledge** | Keep settings, references, and notes in a searchable library with per-conversation visibility. |
| **Agency** | Review inner notes, wants, and actions; decide whether to reach out based on mood and energy. |
| **Voice & creation** | Send voice, use stickers, cover songs, generate images/video, and plug in local or hosted services. |
| **Qzone** | Draft posts, preview images, publish with an audience setting, archive media, and handle social interactions. |
| **Maintenance** | Manage modules, logs, usage, and backups from DSH. |

## Install

**Requirements:** Apple-silicon Mac, [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) desktop, DSH Desktop `0.2.2-rc.3` (the only supported host today) plus the host-maintenance plugin `dsh-purge-community 1.7.23` ([compatibility notes](docs/HOST-COMPAT.md)). QQ also needs an OneBot v11 gateway (for example [SnowLuma](https://github.com/SnowLuma/SnowLuma.Docker.Framework)) with a dedicated bot account.

1. Initialize DSH and configure a chat model.
2. Download `dsh-aurabot-qq-1.7.23.tgz` from [Releases](https://github.com/Geng-zy/aurabot-qq-mac/releases/latest).
3. Quit DSH and install:

   ```bash
   dsh="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
   "$dsh" plugin --profile desktop -- add "file:$HOME/Downloads/dsh-aurabot-qq-1.7.23.tgz" --offline
   ```

4. Reopen DSH and open **Aurabot**.
5. QQ: configure the OneBot WebSocket URL/token, bot account, and owner in `QQ conversations → Connection`.
6. Telegram: configure the Bot Token, owner ID, and allowlists in `Platforms → Telegram`.
7. Start with dry-run, verify the reply in logs, then switch to live mode.

Updating uses the same command with the new `.tgz`, followed by a DSH restart. Plugin code and personal data are stored separately.

[Setup and troubleshooting](docs/USER-MANUAL.md) · [Changelog](CHANGELOG.md)

## UI map

Use **⌥ K** to search settings. Clicking the active group again collapses its subpages. Long lists are collapsed by default. Motion respects the system Reduce Motion setting.

| Task | Where |
| --- | --- |
| Recent events or privacy | Mind → Memory |
| Relationships or inner notes | Mind → Relationships / Thoughts & actions |
| References, notes, and knowledge scope | Mind → Knowledge |
| Persona, traits, background budget | Self & settings |
| QQ connection, allowlists, Qzone | QQ conversations |
| Telegram | Platforms → Telegram |
| Voice, image generation, stickers, covers | Expression & creation |
| Logs, backups, custom scripts | System |


Pages with many settings (allowlists, reply rules, voice, image generation…) carry a **section anchor bar** under the title:
one click expands that section and scrolls to it, and the current section stays marked. In narrow windows the rail becomes
a top row and both the page tabs and the anchor bar scroll horizontally. Action results (save, preview, install progress)
are announced from the window layer, so switching pages never loses them.

Per-item settings pages (mind settings) validate in place: **a number outside its range is marked on that row and never sent**,
and fixing it applies immediately. Each row expands to show its default and its rationale, and can be reset on its own.

The QQ pages validate where the mistake happens: the connection page diagnoses step by step, and allowlist entries that are
not valid QQ numbers are flagged in place and kept in the box for editing instead of being saved silently.

Destructive backup actions confirm in place instead of a full-screen browser dialog, so the page stays readable and the
warning can carry details (what will be replaced, what stays in `backups/`).

Creation pages name their dependency instead of failing silently: when a module is off the page explains that and offers
「去模块管理」; the song page shows a six-part environment check with one-click install progress.

Third-party module panels run isolated: if one throws, only that panel shows an inline error while the page and every other
module keep working; installing or removing a module explains source, capabilities and what gets replaced before it runs.

Every panel page states its condition: a **skeleton** while loading (only after 300 ms, so nothing flickers),
an **inline error block** when data cannot be read (retry plus copy-diagnostics — a toast never stands in for it),
and a **teaching empty state** that explains why it is empty and offers the next action. Edits collect in a bottom
save bar (dirty → saving → saved, **⌘S** anytime); only switches apply immediately.

<p><strong>Workbench</strong> · grouped rail, breadcrumb, feature search and run mode on top.</p>
<img src="docs/screenshots/aurabot-workbench-overview.png" alt="Workbench overview" width="100%">

<p><strong>Section anchors</strong> · chips under the title jump to a section and mark the current one.</p>
<img src="docs/screenshots/aurabot-section-nav.png" alt="Section anchors" width="100%">

<p><strong>Her now</strong> · body, mood and current feelings in one screen; a read failure offers retry in place.</p>
<img src="docs/screenshots/aurabot-mind-now.png" alt="Her now" width="100%">

<p><strong>Mind-group empty state</strong> · not a bare "nothing here", but why it is empty and the next step.</p>
<img src="docs/screenshots/aurabot-mind-empty.png" alt="Relationship empty state" width="100%">

<p><strong>Mind settings</strong> · grouped parameters, each row carrying its default, rationale and its own reset.</p>
<img src="docs/screenshots/aurabot-mind-settings.png" alt="Mind settings" width="100%">

<p><strong>Connection</strong> · one-click diagnostics report each check; an unset gateway gets an actionable empty state.</p>
<img src="docs/screenshots/aurabot-connect.png" alt="Connection" width="100%">

<p><strong>Allowlist</strong> · invalid QQ numbers are flagged in place and kept for editing.</p>
<img src="docs/screenshots/aurabot-whitelist.png" alt="Allowlist" width="100%">

<p><strong>Stickers</strong> · the real library, renameable, with an optional vision model that writes names in bulk.</p>
<img src="docs/screenshots/aurabot-stickers.png" alt="Stickers" width="100%">

<p><strong>Cover songs</strong> · six-part environment check plus one-click install progress.</p>
<img src="docs/screenshots/aurabot-song.png" alt="Cover songs" width="100%">

<p><strong>Backup</strong> · state card explains what an import will replace; every destructive action (import, replace, delete, push, restart) confirms in place instead of a full-screen browser dialog.</p>
<img src="docs/screenshots/aurabot-backup.png" alt="Backup" width="100%">

<p><strong>Modules</strong> · built-in and user modules with switches and expandable errors; a broken panel stays contained.</p>
<img src="docs/screenshots/aurabot-modules.png" alt="Modules" width="100%">

<p><strong>Cannot read</strong> · the error stays on the page with retry and copy-diagnostics.</p>
<img src="docs/screenshots/aurabot-error-state.png" alt="Error state" width="100%">

<p><strong>Nothing yet</strong> · empty states explain the cause and offer one action.</p>
<img src="docs/screenshots/aurabot-empty-state.png" alt="Empty state" width="100%">

## Development and CI

```bash
node scripts/build-client.mjs          # client/parts/* + template → client/client.js
node --test "test/**/*.test.js"        # full suite
node scripts/check-syntax.mjs          # syntax
npx oxlint src client                  # standalone lint
node scripts/repo-inventory.mjs --write # repo inventory (unreviewed must be 0)
node scripts/ui-shot.mjs               # 28 pages + three states + dark + narrow (local Chrome)
node scripts/ui-shot.mjs --pages=overview,persona --states=0 --out=/tmp/ui-smoke  # smoke subset
node scripts/verify-release.mjs        # release check (asset digest vs records)
```

CI runs the same entrypoints: `test` (ubuntu + macOS), `ui-smoke` (ubuntu, playwright-core + Chromium,
representative pages only, output to `/tmp`), and `release-check` (only on `v*` tags, verifies release asset digests).
The workflow itself is guarded by `test/ci-workflow.test.js`.

## Development

Requires Node.js ≥ 24.0.0.

```bash
npm test
npm run check
```

Current regression:

```text
558 files syntax-checked
1572 tests passing, 0 failing, 0 skipped
oxlint: 0 error / 165 warning
```

Use the host's own toolchain when the repo has no binaries installed:

```bash
export PATH="$PWD/.dsh/tools/bin:$PATH"
dsh-node --test --test-concurrency=1 --test-timeout=120000 "test/**/*.test.js"
oxlint src client
```

Offline mind replay:

```bash
npm run mind:replay
npm run mind:privacy
```

## Data and security

| Path | Content |
| --- | --- |
| `~/.dsh/plugins-data/aurabot/` | settings, persona, memory, knowledge, logs, module data |
| `~/Aurabot/` | default QQ workspace and local voice/mind environments |

- Platform tokens, API keys, and WebDAV passwords are never echoed back to the panel.
- Tools degrade according to platform `caps`; platform-specific formats are not forced onto other platforms.
- Host tools in groups are off by default and limited to turns where the owner speaks.
- Review a module's source before installing; modules share the plugin process, and capability declarations are not a sandbox.

## Credits

Maintained by [Geng-zy](https://github.com/Geng-zy). Forked from [aureth-labs/dsh-aurabot-qq](https://github.com/aureth-labs/dsh-aurabot-qq) v1.2.0. QQ chat, voice, stickers, covers, Qzone, and the module system come from the upstream project and its contributors.

[MIT](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.md)
