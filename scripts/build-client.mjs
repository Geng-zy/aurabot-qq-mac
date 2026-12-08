// 把 client/src 里的样式与 TSX 组件通过 esbuild 打包成 DSH 需要的单文件 client/client.js。
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const cssResult = await build({
  entryPoints: [join(root, 'client/src/styles/index.css')],
  bundle: true,
  write: false,
  minify: false,
  charset: 'utf8',
  external: ['/aurabot/*'],
  logLevel: 'silent',
})

const cssText = cssResult.outputFiles?.[0]?.text ?? ''
if (!cssText.trim()) throw new Error('client CSS 打包结果为空')

const jsResult = await build({
  entryPoints: [join(root, 'client/src/index.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'transform',
  jsxFactory: 'React.createElement',
  jsxFragment: 'React.Fragment',
  external: ['react', '@deepseek-ai/dsh-client-ui-primitives'],
  minify: false,
  charset: 'utf8',
  define: {
    __AB_STYLE_CSS__: JSON.stringify(cssText),
  },
})

const bundledCode = jsResult.outputFiles?.[0]?.text ?? ''
if (!bundledCode.trim()) throw new Error('client TSX 打包结果为空')

const indentedBody = bundledCode
  .trimEnd()
  .split('\n')
  .map((line) => (line ? `    ${line}` : ''))
  .join('\n')

const out = `// Aurabot · 网页半边：DSH 侧栏入口和 AuraBot 工作台。
// 只读写宿主半边的 /aurabot/api/* 接口，不直接碰会话和 QQ。
// 工作台使用独立配色，随 DSH 切换浅色和深色。

window.__ModuleLoader__.load({
  id: 'dsh-aurabot-qq',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${indentedBody}
    return module.exports;
  },
});
`

writeFileSync(join(root, 'client/client.js'), out)
