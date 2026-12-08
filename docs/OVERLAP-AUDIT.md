# 与 DSH 的能力重叠审计

对照 DSH `0.2.2-rc.3` 的包清单（`@deepseek-ai/dsh-*`）。结论分三类：真重复、名义重复但不等价、AuraBot 独有。

## 真重复，已处理

| 能力 | AuraBot 旧实现 | DSH 对应 | 处理 |
|---|---|---|---|
| 插件更新检查/一键更新 | `src/core/update.js`、`/update/check`、`/update/apply`、面板更新卡 | `dsh-plugin-manager`、`dsh-plugin-market`、桌面更新器 | P2-C1 按 Clean-Room 恢复 `update.js` + `github-mirror.js`（镜像加速与 `link` 开发软链接保护），并与 DSH 插件管理器并存 |
| 旧模块源码路径 | `src/modules/qq-api/*`、`qq-tools/*`、`qzone-social/*`、`features/qzone-social.js` | 无直接对应，但只是 re-export | 已删除；外部模块迁移时改新路径 |

## 名义重复但不等价，保留

| 能力 | 为什么保留 |
|---|---|
| `src/core/community.js` + 模块库 | 装的是 AuraBot 自己的 `.mjs` 模块，不是 DSH 插件；`dsh-market` 不能安装这种模块。面板名为「模块库」，并在说明里区分上游参考和本分支可安装 |
| `src/core/models-list.js` | 按用户临时填的 `baseUrl + apiKey` 问外部生图/ASR/向量/精排服务的 `/models`；DSH 只知道 profile 里注册的 provider |
| `src/tools/tools.js` | DSH `defineTool` 的 `parameters` 是 schema spec，AuraBot 模块一直传 JSON Schema，还要 `slow`/`render` 元数据；这是适配层，直接 re-export 会改坏所有模块工具 |
| `src/core/modules.js` | 和 Cordis 插件生命周期有重叠，但 AuraBot 模块是「按 QQ 会话挂载的能力」，不是 profile 级插件；整体迁移属于 P2 |
| `src/core/config.js` + 面板设置 UI | 通用表单/持久化与 `dsh-settings` 重叠，但 AuraBot 有大量 QQ/心智域配置；迁到 DSH settings schema 属于 P2 |

## 看起来重复，但属于 AuraBot 产品能力

- QQ 与多平台渠道（OneBot、Telegram、飞书、QQ 官方 Bot、钉钉、企业微信、微信 ClawBot、Bridge）及 L2 能力矩阵；
- 心智核心（SQLite Schema v4、长期人格、关系星图、情绪、记忆、念头与显式提醒）；
- 动态人格/规则变量（DSH persona 是静态 prefix/suffix）；
- 豆包 v3 / Fish / Edge TTS、RVC 翻唱、多后端生图/生视频/视频理解、Bilibili 模块、空间日记、表情库；
- 审批转聊中台、her-voice、备份/云备份、工作区搬家与 `src/integration/host-tools.js` 只读宿主工具探测。

## 后续 P1/P2

- P1：`usage.js`、`tasks.js`、`chat-log.js`、`recent-media.js` 改成 DSH 会话/任务/附件数据的投影；`danger.js` 黑名单交给 DSH 审批，只留 QQ 中转；确认 `host/http.js` 能否复用 DSH 路由鉴权。
- P2（`ag-optimize` 已完成落地）：前后端全量严格 TypeScript（`client/src/` TSX + `esbuild` 单文件 `client/client.js` + `src/` `checkJs`）、全仓 `dependency-cruiser` DAG 零违规、8 平台适配器与 L2 能力矩阵、SQLite Schema v4 + 24/7 加固。

## 安全守卫核复（`danger.js`）

- 保留本地高危命令拦截与聊天审批中继，将纯规则/shell 解析拆分至 `src/security/danger-rules.js`，行为隔离不退化。
| `usage.js` → DSH sessionStats | DSH 的 stats 只有 turns/steps/耗时，没有 token、费用和模块归因 | 保留 AuraBot 的按调用账本 |
| `tasks.js` → DSH jobs | DSH jobs 面向 shell 后台进程；生图/翻唱需要自己的排队长、取消、发送未确认状态 | 保留创作任务状态机 |
| `chat-log.js` → DSH session query | session query 有会话日志，但没有 QQ 聊天的按天保留、管理员私聊隐私标记和空间/日记读取语义 | 暂保留，后续做只读投影再替换 |
| `recent-media.js` → DSH attachment | attachment store 没有“最近 N 张给模型选”的公开选取接口 | 保留短期引用缓存 |
| `host/http.js` → DSH 路由鉴权 | DSH `webServer.register` 只做路由匹配，没有插件路由级鉴权中间件 | 保留本机/Host/CSRF 闸 |

P1 只做了可证明不改变行为的拆分；把上面这些直接删掉会改变权限或数据语义，不属于中等风险。
