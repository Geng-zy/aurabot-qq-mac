# 宿主工具接缝（integration）

这个目录只放「Aurabot 与 DSH 宿主工具服务之间的轻量只读探测与发现」，不写聊天业务。

## 文件

| 文件 | 职责 |
| --- | --- |
| `host-tools.js` | 全局工具名发现（`knownGlobalToolNames`、`describeDiscovery`、`probeGlobalTools`）；不依赖聊天层 |
| `../chat/tool-scope.js` | 会话工具闸：访客白名单、群聊 `group-full` 的开合 |
| `../chat/privileged-tools.js` | 需要「这一轮全是管理员」才执行的 QQ 工具 |

## 契约

- 接缝只读宿主的公开 API（`agent.ctx.tools.*` / `ctx.tools.view(undefined)`），不 import 宿主内部文件。
- 工具名发现优先读 `tools.view(agent).restrictableNames` 与 `knownNames`，兜底走探针报错解析；全失败时返回 `null`，调用方按最小权限（allow 为空）收窄。

## 测试

```bash
node --test test/host-tools.test.js test/host-tools-runtime.test.js test/host-tools-route.test.js test/tool-scope.test.js
```
