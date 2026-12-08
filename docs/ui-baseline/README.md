# UI 截图基线

`pages/` 与 `states/` 是**滚动覆盖**的最新一版：跑 `node scripts/ui-shot.mjs --write-baseline` 会整目录重写（默认只落临时目录，不动仓库基线），并同步更新 `panel-inventory.json` 与 `docs/screenshots/`。

| 目录 / 文件 | 内容 | 来源 |
| --- | --- | --- |
| `pages/` | 18 个主页面 + `qq`（合并后的 QQ 统一页）+ `platforms-picker`（`+ 添加平台` 弹窗）+ `visual-stickers` / `audio-song` 子页签正常态 | `scripts/ui-shot.mjs`（真实编译产物 `client/client.js` + 预览快照） |
| `states/` | 18 主页 + `qq` × 加载 / 错误 / 空态 | 同上（桩掉 `/kith/api/*`） |
| `narrow.png` | 620px 窄屏视口布局（`access` 页） | 同上 |
| `theme-dark.png` | Obsidian 深色主题视口（`overview` 页） | 同上 |
| `state.live.json` | `/kith/api/state` 脱敏基线快照 | 对齐 2.2.0 精简侧边栏与多平台结构 |
| `api-fixtures.json` | 31 个面板 API 端点快照 | 供 `scripts/ui-preview.mjs` 离线预览与断言使用 |
| `panel-inventory.json` | 19 个主页面的卡片、表单行与分区盘点清单 | 由 `--write-baseline` 实时采集 DOM 生成 |

**为什么基线不要求逐字节稳定**：同一页面连跑两次也会有少数像素因抗锯齿与字体 hinting 不同而变，因此回归判定依赖 `scripts/ui-shot.mjs` 的结构与交互断言，而不靠二进制 diff 阻断。

```bash
node scripts/ui-shot.mjs                     # 仅跑全量断言，图落临时目录
node scripts/ui-shot.mjs --write-baseline    # 全量重拍基线与 docs/screenshots/
node scripts/ui-shot.mjs --out=/tmp/x        # 输出到指定临时目录
```
