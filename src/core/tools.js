// 工具的写法。具体的工具都在各个模块里（src/modules/*），按会话注册（agent.ctx.tools.register），只出现在 Aurabot 的会话里。
// 工具定义一旦确定尽量别改：改一次，DeepSeek 的前缀缓存就失效一次。
// 注意：没有直接 re-export @deepseek-ai/dsh-tools 的 defineTool，因为它的 parameters 是
// DSH 的 schema spec，而 AuraBot 模块一直传 JSON Schema，且需要 slow/render 元数据；这里保留适配层。

/**
 * 和 @deepseek-ai/dsh-tools 的 defineTool 产物同形：parameters / output.schema 是 JSON Schema。
 * render 可选：默认只回一行文字；工具要把图片之类的内容块放进结果时自己传（见 imagegen 的 qq_draw_image）。
 * @param {{
 *   name: string,
 *   description: string,
 *   properties?: Record<string, unknown>,
 *   required?: string[],
 *   execute: (args: Record<string, unknown>, exec: unknown) => Promise<unknown> | unknown,
 *   render?: (args: unknown, value: Record<string, unknown> | null | undefined) => unknown[],
 *   slow?: string,
 * }} spec
 */
export function defineTool({ name, description, properties = {}, required = [], execute, render, slow }) {
  const parameters = { type: 'object', properties, required, additionalProperties: false }
  return {
    name,
    description,
    // 慢工具（生图、翻唱……）：卡住超过 1.5 秒就先往 QQ 发一条「正在做」的提示（issue #74），
    // 不让管理员干等一整轮；具体提示语就写在这里。快工具不用标。
    ...(slow ? { slow } : {}),
    parameters,
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: render || ((/** @type {unknown} */ _args, /** @type {{ ok?: boolean, message?: string } | null | undefined} */ value) => [{ type: 'text', text: value && value.ok === false ? '✗ ' + (value.message || '没成功') : (value && value.message) || '✓' }]),
    },
    /** @param {Record<string, unknown>} [args] @param {unknown} [exec] */
    async execute(args, exec) {
      try {
        const r = await execute(args || {}, exec)
        return JSON.parse(JSON.stringify(r ?? { ok: true }))
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

/** @param {string} description */
export const str = (description) => ({ type: 'string', description })
/** @param {string} description */
export const int = (description) => ({ type: 'integer', description })
/** @param {string} description */
export const bool = (description) => ({ type: 'boolean', description })

/** 历史 qq_* 工具名到规范跨平台工具名的映射，供运行时兼容分发，避免向 LLM 重复暴露两套 Schema。 */
export const TOOL_ALIASES = Object.freeze(/** @type {Record<string, string>} */ ({
  qq_draw_image: 'draw_image',
  qq_song_cover: 'song_cover',
  qq_generate_video: 'generate_video',
  qq_group_admin: 'group_admin',
}))

/** @param {string} name */
export const resolveToolName = (name) => TOOL_ALIASES[String(name || '')] || String(name || '')
