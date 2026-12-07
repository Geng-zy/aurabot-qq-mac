<div align="center">

<img src="assets/platform-banner.svg" alt="AuraBot for macOS: 8-Platform AI Companion, Memory, Voice & Creation" width="100%">

# AuraBot for macOS

**Full-featured multi-platform AI companion plugin for Apple Silicon macOS and DeepSeek Harness (`desktop` / `web` / `headless`).**

8 on-demand chat platforms · Shared SQLite v4 + FTS5 mind · Doubao v3 / Fish / Edge TTS · Bilibili · Video understanding & generation · Local MLX / MFLUX · Node 24 zero runtime dependencies

[![Release](https://img.shields.io/github/v/release/Geng-zy/aurabot-qq-mac?style=flat-square&label=release)](https://github.com/Geng-zy/aurabot-qq-mac/releases/latest)
[![Tests](https://img.shields.io/badge/tests-1949%20passing-0f766e?style=flat-square)](#development--testing)
[![Node](https://img.shields.io/badge/node-%E2%89%A524-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![Dependencies](https://img.shields.io/badge/runtime%20deps-0-0f766e?style=flat-square)](package.json)
[![Lint](https://img.shields.io/badge/oxlint-0%20warnings-0f766e?style=flat-square)](#development--testing)
[![Architecture](https://img.shields.io/badge/arch-0%20violations%20%7C%20DAG-0f766e?style=flat-square)](#development--testing)
[![License](https://img.shields.io/badge/license-MIT-1e293b?style=flat-square)](LICENSE)

[Latest Release](https://github.com/Geng-zy/aurabot-qq-mac/releases/latest) · [Install & Upgrade](#install--upgrade) · [Core Capabilities](#core-capabilities) · [UI Tour](#workbench-tour) · [Manual](docs/USER-MANUAL.md) · [中文](README.md)

</div>

<img src="assets/platform-architecture.svg" alt="AuraBot architecture: DSH Host, 8 Platform Adapters, L2 Capability Matrix, Mind & Creation Layers" width="100%">

## What It Is

**AuraBot** is the Apple Silicon macOS edition of a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) companion plugin supporting `desktop`, `web`, and `headless` profiles. It unifies 8 messaging platforms, persistent memory and personality evolution, proactive outreach and reminders, multi-engine voice & RVC song covers, local MLX / MFLUX inference, multi-backend video understanding & generation, and a Bilibili module behind one **Porcelain / Obsidian + Deep Sea Teal** desktop workbench — all sharing a single mind.

```text
DeepSeek Harness (desktop / web / headless)
   └── AuraBot Host (host.js + host/*, React TSX -> client/client.js)
          ├── ChannelManager & L2 Capability Matrix (features / can / require)
          │     ├── QQ (OneBot v11 WS/HTTP + Qzone)
          │     ├── Telegram (Bot API long polling)
          │     ├── Feishu / Lark (PBBP2 WS / encrypted Webhook)
          │     ├── QQ Official Bot (Gateway WS / Ed25519 Webhook)
          │     ├── DingTalk (Stream Mode / sessionWebhook / signed callback)
          │     ├── WeCom (AES-256-CBC Webhook / optional WS relay)
          │     ├── WeChat ClawBot (iLink QR auth · 0o600 credential isolation)
          │     └── Generic Bridge (outbound WS / HMAC Webhook)
          └── Shared Mind, Media & Modules
                ├── Mind Core (SQLite Schema v4 · FTS5 · SAVEPOINT · vector buckets · cross-platform binding)
                ├── 9 Built-in Modules (stickers · voice · imagegen · song · video-understand · video · bili · image-recovery · input-rejection-notice)
                └── 24/7 Hardening (atomic/durable writes · log disk caps · SSRF/CSRF · Webhook replay window)
```

---

## Core Capabilities

### 1. 8 On-Demand Platforms & L2 Capability Matrix
Platforms are added on demand via **"+ Add Platform"**, keeping unused adapters hidden from the sidebar and wiping credentials + QR state cleanly upon removal.

| Platform | Transport & Auth | Key Capabilities | Config Location |
| --- | --- | --- | --- |
| **QQ** | OneBot v11 WS / HTTP (SnowLuma, NapCat, LLOneBot) | Private/group chat, quotes, forward expansion, voice, files, reactions, group admin, profile, **Qzone diary & social** | `Platforms → QQ` (unified Connection + Qzone tabs) |
| **Telegram** | Bot API long polling (no public port) | Private/group/topics (threads), Markdown, quote replies, multipart image upload, `uncertain` no-resend guard | `Platforms → Telegram` |
| **Feishu / Lark** | PBBP2 binary WebSocket / encrypted Webhook | Private/group `@` detection, quotes, Markdown, image/file transfer, Lark domain switch | `Platforms → Feishu / Lark` |
| **QQ Official Bot** | Gateway WebSocket / Ed25519 Webhook | C2C & group `@` interactions, monotonic `msg_seq`, sandbox mode, Markdown, files/images, strict `op=13` signature check | `Platforms → QQ Official Bot` |
| **DingTalk** | Stream Mode / signed Webhook | `sessionWebhook` fast reply + OpenAPI fallback, Markdown, private/group `@` | `Platforms → DingTalk` |
| **WeCom** | AES-256-CBC Webhook (`GET echostr`) / optional WS relay | Linear ReDoS-safe XML parser, Markdown, image & file delivery | `Platforms → WeCom` |
| **WeChat ClawBot** | iLink QR login (`core.qr` + `0o600` credential store) | Long-polling send/receive, quotes, files, SILK/FFmpeg voice fallback, auto-pause on expiry | `Platforms → WeChat ClawBot` |
| **Generic Bridge** | Outbound WebSocket / `HMAC-SHA256` Webhook | Standard bidirectional JSON bridge with redirect-disabled outbound POST | `Platforms → Generic Bridge` |

- Extends the 15 canonical `CAPS` keys with an **L2 capability matrix** (`features`, `can`, `require`), unified cross-platform canonical tool names (`draw_image`, `song_cover`, `generate_video`, `group_admin`, with legacy `qq_*` aliases supported in the module simulator), and graceful degradation across platforms.

### 2. Long-Term Mind (SQLite Schema v4) & Cross-Platform Identity
- **SQLite Schema v4 & Transactional Safety**: Enables `foreign_keys = ON`, `cache_size = -16000`, `temp_store = MEMORY`; adds `perception_who_at`, `perception_at`, `versions_kind_id`, and partial expression indexes (`episodes_intention_due`, `episodes_intention_open`, `episodes_pending_followup`); supports nested `SAVEPOINT` with LIFO `onRollback` vector cache restoration and `TRUNCATE`/`PASSIVE` WAL checkpoints.
- **Hybrid Search & Retention**: Queries of `>= 3` code points route through `episodes_fts` (FTS5); `rows(ids)` uses a single cached `json_each(?)` statement to eliminate N+1 reads; supports remote or bundled offline Chinese embeddings + rerank, and configurable 180-day `perception` pruning.
- **Body, Mood, 19-Trait Personality & Relationship Graph**: Simulated energy/hunger/sleep cycles, decaying multi-emotion state, reversible personality evolution with shadow mode, interactive relationship constellation graph, night consolidation & dreaming.
- **Proactive Outreach, Reminders & Compaction**: `set_reminder` / `close_reminder` tools with owner/private allowlist isolation; configurable long-session auto-compaction thresholds (`Sessions → Chat Model`).
- **Cross-Platform Identity Binding**: 10-minute high-entropy binding codes (single-use, brute-force lock, takeover guard) and transactional `unlinkPerson` in `Mind → Relationships` to carry shared memories cleanly across platforms while keeping private chats isolated.

### 3. Bilibili Module & Multi-Backend Video
- **Bilibili Built-in Module (`bili`)**: Unified `core.qr` login (`0o600` persistence, `-101/-111/-352/-412` auto-pause), strict official-host SSRF allowlist & `b23.tv` expansion, WBI request signing, `bili_inspect_video` / `bili_search` / `bili_share` / `bili_dynamic` tools, subtitle/danmaku/top-comment extraction, per-group queue & cooldown limits, and paginated screenshot gallery.
- **Video Understanding (`video-understand`)**: Three-tier pipeline (platform subtitles → audio ASR → managed FFmpeg frame extraction + VLM) with content-hash caching.
- **Video Generation (`video`)**: Local script backend, MiniMax Hailuo, and custom async HTTP backend with sender confirmation gate, optional prompt expansion, and post-generation 4-frame VLM inspection.

### 4. Multi-Engine Voice, ImageGen, Stickers & RVC Song Covers
- **TTS & ASR**: **Doubao / Volcano v3** (Seed-TTS 1.0/2.0 matching & presets), **Fish Audio** (multi-key pool & balance check), **Breeze**, **Edge-TTS** (reusing existing `Applio/.venv` or isolated lightweight `~/Aurabot/pyenv` decoupled from `rvc/`), macOS `say`, custom HTTP TTS, and local scripts; Cloud/DSH/local ASR + RVC voice conversion.
- **Image Generation & Local MLX/MFLUX**: Supports `openai`, `seedream`, `xai`, `gemini`, `sensenova`, `comfyui`, `custom`, `codex`, and Apple Silicon `local` (`Qwen-Image-2.1-mflux-4bit`), plus multi-reference appearance images and local gallery.
- **Shared Runtime & Cache Consolidation**: Unified `~/Aurabot/cache/{uv,hf}` across Python installers, shared `~/Aurabot/bin/ffmpeg` reuse/SHA-256 managed install, pruned headless `Applio/.venv` (excluding `gradio`/`tensorboard`/`fastapi`/etc.), and local `Qwen3.5-9B-mlx4` inner-thought inference.
- **RVC Cover Songs (`song`)**: Netease search & Node 24 native resumable download → `audio-separator` (Leap Xe default) → `Applio` RVC conversion & remix → voice note delivery.

### 5. 24/7 Reliability & Security Hardening
- **Crash-Safe Persistence**: Atomic writes with `fsync` (`writeFileDurable`) across config, session maps, usage ledger (flushed on shutdown via `flushUsage()`), task state, stickers, knowledge base, and paintings; line-tolerant JSONL chatlog parsing.
- **Disk & Network Guardrails**: Per-file & directory-level (100 MB default) log rotation/caps, SSRF DNS checks (`strict` / `loose`), loopback/trusted-proxy + Host + CSRF guards, Webhook `±5 min` replay protection, `0o600` credential files, and universal token redaction.

---

## Install & Upgrade

### Prerequisites
- **OS & Runtime**: Apple Silicon macOS (`darwin/arm64` recommended), Node.js `>= 24.0.0`
- **Host**: [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`desktop`, `web`, or `headless` profile; verified against DSH Desktop `0.2.2-rc.3`)
- **Gateway (when using QQ)**: An OneBot v11 gateway such as [SnowLuma](https://github.com/SnowLuma/SnowLuma.Docker.Framework), NapCat, or LLOneBot with a dedicated bot account.

### Option A: Offline `.tgz` Release Install (Recommended)
1. Download `dsh-aurabot-qq-<version>.tgz` from [GitHub Releases](https://github.com/Geng-zy/aurabot-qq-mac/releases/latest).
2. Create a backup from **System → Backup & Restore** before upgrading.
3. Install offline using the DSH CLI and restart DSH (zero runtime `dependencies` required):
   ```bash
   dsh plugin install /path/to/dsh-aurabot-qq-1.7.50.tgz --offline
   ```

### Option B: Build from Source (`ag-optimize`)
```bash
git clone -b ag-optimize https://github.com/Geng-zy/aurabot-qq-mac.git
cd aurabot-qq-mac

npm install            # dev tooling only (tsc / oxlint / depcruise / esbuild)
npm run build:client   # compiles client/src/** -> client/client.js
npm pack
dsh plugin install ./dsh-aurabot-qq-*.tgz --offline
```

---

## Workbench Tour

Redesigned with **Porcelain / Obsidian + Deep Sea Teal** tokens, automatic light/dark theme parity, responsive narrow/wide layouts, `⌥ K` command/setting palette, and inline confirmations for destructive actions.

<p><strong>Overview (Porcelain Light & Obsidian Dark)</strong> · Run mode, live connection status, daily metrics, and quick actions</p>
<img src="docs/screenshots/aurabot-workbench-overview.png" alt="Workbench Overview (Porcelain Light)" width="100%">
<img src="docs/screenshots/aurabot-theme-dark.png" alt="Workbench Overview (Obsidian Dark)" width="100%">

<details>
<summary>Expand additional screenshots (Multi-Platform / Unified QQ / Bilibili / Finder / Mind / Media / Security / States)</summary>

<img src="docs/screenshots/aurabot-platforms.png" alt="Platforms Overview" width="100%">
<img src="docs/screenshots/aurabot-platforms-picker.png" alt="Add Platform Picker Modal" width="100%">
<img src="docs/screenshots/aurabot-qq.png" alt="Unified QQ View" width="100%">
<img src="docs/screenshots/aurabot-bili.png" alt="Bilibili Module" width="100%">
<img src="docs/screenshots/aurabot-search.png" alt="Feature Finder" width="100%">
<img src="docs/screenshots/aurabot-mind-now.png" alt="Her Now" width="100%">
<img src="docs/screenshots/aurabot-relationships.png" alt="Relationship Graph" width="100%">
<img src="docs/screenshots/aurabot-mind-settings.png" alt="Mind Settings" width="100%">
<img src="docs/screenshots/aurabot-mind-settings-error.png" alt="Field Validation" width="100%">
<img src="docs/screenshots/aurabot-whitelist.png" alt="Allowlist & Permissions" width="100%">
<img src="docs/screenshots/aurabot-stickers.png" alt="Sticker Library" width="100%">
<img src="docs/screenshots/aurabot-song.png" alt="RVC Cover Pipeline" width="100%">
<img src="docs/screenshots/aurabot-backup.png" alt="Backup & Restore" width="100%">
<img src="docs/screenshots/aurabot-security.png" alt="Security & Browser Settings" width="100%">
<img src="docs/screenshots/aurabot-modules.png" alt="Module Manager" width="100%">
<img src="docs/screenshots/aurabot-error-state.png" alt="Inline Error Block" width="100%">
<img src="docs/screenshots/aurabot-empty-state.png" alt="Instructional Empty State" width="100%">
<img src="docs/screenshots/aurabot-narrow.png" alt="Narrow 620px Viewport" width="100%">

</details>

---

## Development & Testing

Requires **Node.js `>= 24.0.0`** with zero runtime dependencies.

```bash
npm run build:client     # esbuild client/src/** -> client/client.js
npm run typecheck        # strict TypeScript + checkJs (0 errors, 0 any)
npm run lint             # oxlint src client/src scripts (0 warnings, 0 errors)
npm run arch:check       # dependency-cruiser DAG enforcement (0 violations, 0 circular)
npm run check            # syntax check across codebase
npm run inventory        # update docs/REPO-INVENTORY.md (0 unreviewed required)
npm test                 # parallel unit suite (230 files) + serial E2E (test/e2e.test.js)
```

Offline mind replay and headless Chrome UI baseline verification:

```bash
npm run mind:replay
npm run mind:privacy
node scripts/ui-shot.mjs
node scripts/verify-release.mjs --skip-remote
```

---

## Credits & License

Maintained by [Geng-zy](https://github.com/Geng-zy), originally forked from [aureth-labs/dsh-aurabot-qq](https://github.com/aureth-labs/dsh-aurabot-qq) `v1.2.0` and rebuilt on `ag-optimize` with strict TypeScript, zero-cycle DAG layering, Porcelain/Obsidian UI, and an 8-platform adapter suite.

- License: [MIT](LICENSE) · Third-party notices: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)
- Documentation: [User Manual](docs/USER-MANUAL.md) · [Features & Implementation](docs/FEATURES-AND-IMPLEMENTATION.md) · [Design Notes](docs/DESIGN.md) · [External Acceptance](docs/EXTERNAL-ACCEPTANCE.md) · [Module Tutorial](docs/MODULE-TUTORIAL.md) · [Module API](src/modules/API.md) · [Host Compatibility](docs/HOST-COMPAT.md) · [Changelog](CHANGELOG.md)
