# client 单文件构建

DSH 宿主只加载 `client/client.js` 一个 CommonJS 模块入口，前端源码位于 `client/src/`（TypeScript React + 独立 CSS），由 `scripts/build-client.mjs` 调用 `esbuild` 编译打包成单文件。

```bash
npm run build:client   # 或 node scripts/build-client.mjs
```

- `client/src/index.ts`：面板入口，导出 `inject`、`apply`、`AurabotPage`、`WhaleIcon` 与 `__panelTest`。
- `client/src/styles/`：语义化样式令牌（`tokens.css`）与各层样式规则，打包时内联注入。
- `client/src/lib/`、`client/src/components/`、`client/src/pages/`：严格模式 TS/TSX 业务模块（通过 `npm run typecheck` 检查）。
- `client/client.js`：编译产物，必须提交；`test/client-build.test.js` 与 CI 会校验其与源码同步。

`react` 与 `@deepseek-ai/dsh-client-ui-primitives` 声明为外部依赖（类型见 `types/dsh-host.d.ts`），运行期由 DSH 宿主注入，绝不打进 `client/client.js`。
