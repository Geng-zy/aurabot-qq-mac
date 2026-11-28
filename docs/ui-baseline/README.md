# UI 截图基线

`pages/` 与 `states/` 是**滚动覆盖**的最新一版：跑 `node scripts/ui-shot.mjs --write-baseline` 会整目录重写（默认跑只落临时目录，不动这里）。
`archive/<版本>/` 是某一版的定格，用来做「这一批改了什么」的对比；只保留关键节点，不逐版堆积。

| 目录 | 内容 | 怎么来的 |
|---|---|---|
| `pages/` | 28 个页面的正常态 | `ui-shot.mjs`（真组件 + 真机快照，不连宿主） |
| `states/` | 29 页 × 加载 / 错误 / 空态 | 同上（桩掉 `/aurabot/api/*`） |
| `narrow.png` | 620px 窄屏 | 同上 |
| `theme-dark.png` | 深色 | 同上 |
| `state.live.json` | Mini 的 `/state` 快照 | `curl /aurabot/api/state`（升级后重抓） |
| `api-fixtures.json` | 23 个接口的抓包快照 | Mini 上一次抓取，供预览渲染真实形状 |
| `panel-inventory.json` | 28 页的组件树盘点 | UI 规划那一轮的渲染脚本 |
| `archive/` | 历次定格 | 手工复制 |

**为什么基线不要求逐字节稳定**：同一页面连跑两次也会有几十个像素因抗锯齿/字体 hinting 不同而变（实测
`about.png` 两次摘要不同）。所以回归判定靠 `ui-shot` 的**断言**，不靠 `git diff` 图片；归档是为了肉眼对比与留痕。

**什么时候归档**：一个 UI 批次（B0…B7）收尾、或大改版前后。归档后不要删，对比时才用得上。

**默认不写仓库**（2026-11-29 起）：截图哪怕只差几个抗锯齿像素也会变字节，天天刷新只会让 git 一直脏。
要更新仓库里的基线必须显式加 `--write-baseline`；平时跑只落到临时目录，断言照旧生效。

```bash
node scripts/ui-shot.mjs                     # 跑断言，图落临时目录（不碰仓库）
node scripts/ui-shot.mjs --write-baseline    # 真要刷新基线时才加这个
node scripts/ui-shot.mjs --out=/tmp/x        # 或者自己指定目录
cp -R docs/ui-baseline/{pages,states,narrow.png,theme-dark.png} docs/ui-baseline/archive/<版本>/
```
