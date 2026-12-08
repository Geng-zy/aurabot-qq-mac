# Kith（kith-mac） — Agent 工作指南

目标宿主：**DeepSeek Harness Desktop `0.2.2-rc.3`**（内置 Node `24.21.0`，Apple Silicon macOS）· 开发分支：`main`。
变更前先核对：[package.json](package.json)、[docs/HOST-COMPAT.md](docs/HOST-COMPAT.md)、[docs/REFACTOR-PLAN.md](docs/REFACTOR-PLAN.md)。

---

## A. Skill 自动调用路由表

命中以下场景时，**先读对应 `SKILL.md`（或先调用指定插件），再动手改代码**：

| 场景 / 分支 | 必读技能或工具入口 |
| :--- | :--- |
| 报错、测试失败、性能回退、DSH / QQ 异常 | `.agents/skills/diagnosing-bugs/SKILL.md` |
| 实现功能或修 Bug（测试先行） | `.agents/skills/tdd/SKILL.md`；按 Spec / 任务单执行时同步读 `.agents/skills/implement/SKILL.md` 或 `.agents/skills/implement-spec/SKILL.md` |
| 拆分模块、深模块边界设计、架构体检 | `.agents/skills/codebase-design/SKILL.md`、`.agents/skills/improve-codebase-architecture/SKILL.md`（迁入 TS 模块边界检查时读 `.agents/skills/setup-ts-deep-modules/SKILL.md`） |
| 梳理领域模型或方案先原型验证 | `.agents/skills/domain-modeling/SKILL.md`、`.agents/skills/prototype/SKILL.md` |
| 修改或设计 `client/` UI、HTML、CSS、交互、可访问性或浏览器 API | **先调用 `modern-web-guidance` 插件技能**，再结合 `.agents/skills/frontend-design/SKILL.md`、`.agents/skills/web-design-guidelines/SKILL.md` 与 `emilkowalski` 设计工程技能（核心：`.agents/skills/emil-design-eng/SKILL.md`、`.agents/skills/apple-design/SKILL.md`；动效与打磨按需读 `animate`、`choreograph`、`gestures`、`animation-performance`、`animation-vocabulary`、`find-animation-opportunities`、`improve-animations`、`remove-animations`、`review-animations`、`break-ui`、`learn-taste`、`ask-emil`） |
| 涉及认证、Token、API Key、`/kith/api/*`、OneBot / Telegram / ComfyUI 网络边界，或阶段收尾前 | `.agents/skills/security-audit/SKILL.md` |
| 每个阶段 / 功能完成后、提交之前 | `.agents/skills/code-review/SKILL.md`（双视角独立审查） |
| PR 描述 / 阶段复盘 / 修改 `AGENTS.md` 或技能 | PR：`.agents/skills/pr/SKILL.md`；复盘：`.agents/skills/retro/SKILL.md`；Agent 文档：`.agents/skills/writing-for-agents/SKILL.md` |
| 不确定的 Node 24 / React / TypeScript / oxlint / esbuild API | 先通过 **Context7** 插件检索最新官方文档，确保使用现行稳定 API（避免过时写法） |

---

## B. 现代代码与现代桌面 UI 基线

- **后端代码**：优先使用 Node 24+ 原生能力（`fetch`、`WebSocket`、`AbortSignal.timeout`、`import.meta.dirname`、`node:test`、`node:sqlite`、`Object.groupBy` 等）与现代 ES2024+ / 严格 TypeScript；顺手清理确认无引用的死代码和冗余旧兼容。
- **前端代码**：采用「模块化 React TSX (`client/src/`) + `esbuild` 单文件打包 `client/client.js`」，修改 `client/src/` 后必须执行 `npm run build:client`；样式使用现代 CSS（CSS 变量、`@container`、`:has()`、CSS Nesting、`color-mix()`、逻辑属性），以样式表类代替大段内联 `style={{}}` 堆砌。
- **现代桌面 UI 标准**：对标 **现代 macOS 原生 + Linear / Raycast 风格工具工作台**——高信噪比、克制留白、清晰排版层级、细腻 1px 半透明表面分隔、键盘优先（`⌥ K`）、骨架屏 / 乐观反馈 / Toast、流畅克制的原生 CSS / Web Animations 过渡（零第三方重型动画库，尊重 `prefers-reduced-motion`）。必须复用 DSH 宿主主题变量，原生适配亮/暗双主题及桌面窄窗 / Web 宽屏；用轻量分层布局替代厚重卡片堆砌、无意义渐变、拥挤表单墙和阻塞式 `alert` / `confirm`。
- **UI 强制验收闭环**：每次修改 UI 必须使用 **Chrome DevTools** 在 **亮色窄窗、亮色宽屏、暗色窄窗、暗色宽屏** 四个视口实拍截图自审；若出现拥挤、错位、对比度不足或观感陈旧，立即自行返工直到四个视口全部达标。

---

## C. `kith-mac` 项目硬约束与架构禁区

1. **宿主与多 Profile 兼容**：目标宿主为 DeepSeek Harness Desktop `0.2.2-rc.3`（Node `24.21.0`），Apple Silicon macOS；所有启动与服务逻辑必须同时兼容 `desktop`、`web`、`headless` 三个 profile（UI / Web 服务不得阻塞无界面启动）。
2. **零运行时依赖底线**：`package.json` 的 `dependencies` 必须始终为空（保证 DSH `--offline` `.tgz` 离线安装）；TypeScript、打包器、lint 等工具仅放入 `devDependencies`。
3. **宿主外部原语声明**：`react` 与 `@deepseek-ai/dsh-client-ui-primitives` 均由 DSH 宿主运行时提供（后者非 npm 公开包）。打包时保持 `external` 并使用本地 `.d.ts` 类型声明；**严禁执行 `npm install @deepseek-ai/dsh-client-ui-primitives`**。
4. **架构禁区与冻结契约**：
   - 保持 `src/mind/` 现有内部结构，禁止盲目拆散（SQLite 事务 / 快照 / 隐私版本强耦合）。
   - 保留 `src/song/` 下的 7 个音频 DSP Python 脚本（仅 `fetch_file.py` 可迁移至 Node 24 原生 `fetch`）。
   - `dsh-purge` 专属集成已彻底移除，禁止恢复或新增任何 `dsh-purge` 专属适配（通用宿主工具发现边界保留在 `src/integration/host-tools.js`）。
   - 严格遵守 [docs/REFACTOR-PLAN.md](docs/REFACTOR-PLAN.md) 第 1.1 节列出的外部接口与存储冻结契约（`package.json` 导出与 `files` 白名单、`cordis.patch.yml`、`/kith/api/*`、`config.json` 与数据目录、会话 ID 映射、`API_VERSION`、`/ext/<id>/...`）。
5. **验证与安全门禁**：
   - 每次修改完成后必须依次通过：`npm run typecheck`、`npm run lint`、`npm run arch:check`、`npm run check`、`npm test`；阶段收尾加跑 `npm run inventory` 与 `npm run verify -- --skip-remote`。
   - 严禁提交密钥、Token 或真实账号配置；QQ 实测仅限测试小号，严禁群发刷接口。
   - 在 `main` 分支提交变更；仅在发布版本时打 `vX.Y.Z` tag 触发 Release workflow，未明确要求不擅自推送或发版。
