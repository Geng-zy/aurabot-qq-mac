// 生图的纯逻辑：模板填值、尺寸解析、按路径从返回 JSON 里取图、模型能力判断。
// 从 features/imagegen.js 抽出来：那边是网络与供应商编排（489 行），
// 这边不碰网络、不碰配置，给一组输入就能算出结果 —— 这些规则以前只能靠「跑一次真接口」去验。

/** 把模板里的 {占位符} 替换掉；不认识的占位符原样留着。
 * @param {unknown} tpl
 * @param {Record<string, unknown>} vars
 */
export function fill(tpl, vars) {
  return String(tpl ?? '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k])))
}

/** "1024x768" → { width, height }。 @param {unknown} size */
export function dimsOf(size) {
  const m = /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(String(size || ''))
  return m ? { width: m[1], height: m[2] } : { width: '', height: '' }
}

/** 按 "data.0.url" 这种路径取值。 @param {unknown} obj @param {unknown} path @returns {unknown} */
export function dotted(obj, path) {
  /** @type {unknown} */
  let cur = obj
  for (const k of String(path || '').split('.').map((s) => s.trim()).filter(Boolean)) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return null
    cur = /** @type {Record<string, unknown>} */ (cur)[k]
  }
  return cur ?? null
}

/** 没配取值路径时，在返回的 JSON 里随便找个像图片的东西（http 地址 / data:image）。
 * @param {unknown} obj
 * @param {number} [depth]
 * @returns {string | null}
 */
export function findImage(obj, depth = 0) {
  if (depth > 6 || obj === null || obj === undefined) return null
  if (typeof obj === 'string') {
    if (/^data:image\//i.test(obj)) return obj
    if (/^https?:\/\//i.test(obj) && /\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(obj)) return obj
    return null
  }
  if (Array.isArray(obj)) {
    for (const it of obj) { const r = findImage(it, depth + 1); if (r) return r }
    return null
  }
  if (typeof obj === 'object') {
    const rec = /** @type {Record<string, unknown>} */ (obj)
    for (const k of ['url', 'image', 'imageUrl', 'image_url', 'output', 'data', 'images', 'result']) {
      if (k in rec) { const r = findImage(rec[k], depth + 1); if (r) return r }
    }
    for (const v of Object.values(rec)) { const r = findImage(v, depth + 1); if (r) return r }
  }
  return null
}

/** 这个模型能不能一次收好几张参考图（OpenAI 的 gpt-image 系列可以）。 @param {unknown} model */
export const multiReference = (model) => /gpt-image/i.test(String(model || ''))
