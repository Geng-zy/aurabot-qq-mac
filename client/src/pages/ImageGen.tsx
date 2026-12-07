import React, { useEffect, useRef, useState } from 'react'
import { API, errMsg, get, post } from '../lib/api'
import { AB_CONFIRM } from '../lib/confirmBus'
import { setPath, timeAgo, type ToastFn } from '../lib/format'
import type {
  AurabotConfig, DraftSetter, ImageAppearanceResponse, ImageCodexStatusResponse,
  ImageGalleryItem, ImageGalleryResponse, ImageGenFallbackItem, ImageLastError,
  ImageLocalStatusResponse, ImageStatusResponse,
} from '../types'
import { Btn, Card, Row, Seg, Select } from '../components/Primitives'
import { Empty, ErrorBlock } from '../components/StateViews'
import { ModelPicker, notify, secretPlaceholder, useField } from '../components/FormKit'

function BuiltinLocalImage({ draft, setDraft, toast }: { draft: AurabotConfig; setDraft: DraftSetter; toast: ToastFn }) {
  const f = useField(draft, setDraft)
  const [status, setStatus] = useState<ImageLocalStatusResponse | null>(null)
  const [busy, setBusy] = useState('')
  const [preview, setPreview] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let active = busy === 'install' || Boolean(status?.running) || (status?.pending ?? 0) > 0
    const poll = async () => {
      const next = await get<ImageLocalStatusResponse>('/image/local/status')
      if (!live) return
      if (typeof next.supported === 'boolean') {
        setStatus(next)
        active = Boolean(next.running) || (next.pending ?? 0) > 0
      } else if (!active) setStatus(next)
      if (active) timer = setTimeout(poll, 1500)
    }
    void poll()
    return () => { live = false; if (timer) clearTimeout(timer) }
  }, [busy, status?.running, status?.pending])
  const act = async (action: string) => {
    setNotice('')
    setBusy(action)
    const result = await post<ImageLocalStatusResponse>('/image/local/' + action)
    if (action === 'install' && result.running) setStatus(result)
    setBusy('')
    if (result.image) setPreview(result.image)
    if (result.message) { setNotice(result.message); notify(toast, result) }
  }
  const download = status?.remainingBytes ? `约 ${(status.remainingBytes / 1024 ** 3).toFixed(1)} GiB 权重` : ''
  const label = status?.running ? (status.step || '') : !status ? '正在检查…' : status.supported === false ? '此设备不支持' : status.ready ? '已就绪' : status.supported ? '尚未部署' : '状态读取失败'
  return (
    <div className="ab-grid ab-gap-0">
      <Row label="本地模型" hint="Apple 芯片 · macOS 26 或更新版本 · 建议至少 16 GB 内存">
        <b>Qwen Image 2.1 · 4 位</b>
        <a href="https://huggingface.co/OsaurusAI/Qwen-Image-2.1-mflux-4bit/blob/235fd28de40d745382e9d7a33f008c7735ec21c2/LICENSE" target="_blank" rel="noreferrer">模型许可（非商业研究与评估）</a>
      </Row>
      <Row label="部署状态">
        <span role="status">{label}</span>
        {status?.reusedModel || status?.reusedPython ? <span className="ab-muted ab-small">{status.reusedModel && status.reusedPython ? '复用已有模型和环境' : status.reusedModel ? '复用已有模型' : '复用已有环境'}</span> : null}
        {download && !status?.running ? <span className="ab-muted ab-small">{'待下载 ' + download}</span> : null}
      </Row>
      <Row label="运行环境" hint="已有文件会复用。新环境装在 ~/Aurabot/imagegen，安装后可离线生成。">
        <Btn
          small={true}
          kind={status?.ready ? undefined : 'primary'}
          disabled={!status?.supported || Boolean(status.running) || (status.pending ?? 0) > 0 || Boolean(busy)}
          onClick={async () => {
            if (status?.ready || (await AB_CONFIRM.ask(download ? '下载 ' + download + ' 并安装依赖？' : '安装缺少的依赖？', { hint: '继续表示你已查看并同意模型许可。', confirmLabel: '安装' }))) {
              await act('install')
            }
          }}
        >
          {status?.running || busy === 'install' ? '正在部署…' : status?.ready ? '检查与修复' : '一键部署'}
        </Btn>
        <Btn small={true} disabled={!status?.ready || Boolean(status.running) || (status.pending ?? 0) > 0 || Boolean(busy)} onClick={() => act('test')}>
          {busy === 'test' ? '正在试画…' : '试画一张'}
        </Btn>
      </Row>
      {(notice || status?.message) && !status?.running ? <p className="ab-small" role="status">{notice || status?.message}</p> : null}
      {preview ? <img className="ab-img-preview ab-my-2" src={'data:image/png;base64,' + preview} alt="本地生图试画结果" /> : null}
      <Row label="生成步数" hint="步数越多，生成越慢。保存后应用到聊天里的新任务。">{f.num('imageGen.localSteps', { min: 4, max: 50 })}</Row>
    </div>
  )
}

function CodexSub({ draft, setDraft, toast }: { draft: AurabotConfig; setDraft: DraftSetter; toast: ToastFn }) {
  const f = useField(draft, setDraft)
  const [status, setStatus] = useState<ImageCodexStatusResponse | null>(null)
  const [waiting, setWaiting] = useState<{ url: string; needPaste?: boolean } | null>(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = () => get<ImageCodexStatusResponse>('/image/codex/status').then(setStatus).catch(() => setStatus({ loggedIn: false }))
  useEffect(() => { void refresh() }, [])
  useEffect(() => {
    if (!waiting) return undefined
    let active = true
    let inFlight = false
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = setInterval(async () => {
      if (!active || inFlight) return
      inFlight = true
      try {
        const r = await get<ImageCodexStatusResponse>('/image/codex/login/status', { signal: controller?.signal }).catch(() => null)
        if (!active || !r || r.aborted) return
        if (r.state === 'done' || r.state === 'error') {
          clearInterval(timer); setWaiting(null); setInput(''); void refresh()
          toast(r.state === 'done' ? '登录成功' : r.error || '登录失败')
        }
      } finally {
        inFlight = false
      }
    }, 2000)
    return () => { active = false; clearInterval(timer); controller?.abort() }
  }, [Boolean(waiting)])
  const act = (path: string, body: Record<string, unknown> = {}) => async () => {
    setBusy(true)
    const r = await post<ImageCodexStatusResponse>(path, body).catch(() => ({ ok: false, message: '请求失败', url: undefined, needPaste: undefined }))
    setBusy(false)
    if (!r.ok) { toast(r.message || '操作失败'); return }
    setInput('')
    if (path.endsWith('/login')) setWaiting({ url: r.url || '', needPaste: r.needPaste })
    else { setWaiting(null); void refresh(); toast(path.endsWith('/logout') ? '已退出 ChatGPT' : path.endsWith('/cancel') ? '已取消登录' : '登录成功') }
  }
  return (
    <div>
      <div className="ab-note ab-my-2">实验性订阅接法：使用非公开图片端点，可用性和额度由账号、工作区及服务端决定。登录信息仅存本机。</div>
      <Row label="ChatGPT 账号">
        <span className="ab-small">{status === null ? '读取登录状态…' : status.loggedIn ? '已登录：' + (status.email || status.accountId || '') : '尚未登录'}</span>
        <Btn small={true} onClick={act('/image/codex/login')} disabled={busy || Boolean(waiting)}>登录 ChatGPT</Btn>
        {status?.loggedIn ? <Btn small={true} onClick={act('/image/codex/logout')} disabled={busy}>退出</Btn> : null}
      </Row>
      {waiting ? (
        <div className="ab-note">
          <div>{waiting.needPaste ? '端口 1455 被占用：打开授权链接登录，再粘贴完整回调地址。' : '请在浏览器完成登录。回调成功后自动刷新，也可以手动粘贴完整回调地址。'}</div>
          <a className="ab-link-url" href={waiting.url} target="_blank" rel="noreferrer">打开 ChatGPT 授权页</a>
          <input className="ab-input" value={input} type="password" autoComplete="off" placeholder="粘贴完整回调地址" onChange={(e) => setInput(e.target.value)} />
          <Btn small={true} onClick={act('/image/codex/complete', { input })} disabled={busy || !input.trim()}>完成登录</Btn>
          <Btn small={true} onClick={act('/image/codex/cancel')} disabled={busy}>取消登录</Btn>
        </div>
      ) : null}
      <Row label="模型" hint="可用模型由服务端决定">
        {f.select('imageGen.codex.model', ['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'].map((value) => ({ value, label: value })), { width: 260 })}
      </Row>
      <Row label="质量" hint="所选模型需支持该选项">
        {f.select('imageGen.codex.quality', ['auto', 'low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({ value, label: value })), { width: 180 })}
      </Row>
      <Row label="背景">{f.select('imageGen.codex.background', ['auto', 'opaque', 'transparent'].map((value) => ({ value, label: value })), { width: 180 })}</Row>
      <div className="ab-muted ab-small">订阅接法通过构图提示引导，实际尺寸由服务端选择。</div>
    </div>
  )
}

function ImageFallbacks({ draft, setDraft }: { draft: AurabotConfig; setDraft: DraftSetter }) {
  const f = useField(draft, setDraft)
  const rows: ImageGenFallbackItem[] = draft.imageGen.fallbacks || []
  const write = (list: ImageGenFallbackItem[]) => setDraft(setPath(draft, 'imageGen.fallbacks', list))
  const move = (index: number, delta: number) => {
    const list = [...rows]
    const target = index + delta
    const entry = list[index]
    const swap = list[target]
    if (!entry || !swap) return
    list[index] = swap
    list[target] = entry
    write(list)
  }
  return (
    <Card fold="image-fallbacks" title="备用生图服务" right={f.sw('imageGen.fallbackEnabled')} desc="主服务不可用时按顺序尝试。提示词和参考图会发给尝试的备用服务。试运行会实际生成图片并存入画作库。">
      {rows.map((item, index) => {
        const codex = item.provider === 'codex'
        const set = <K extends keyof ImageGenFallbackItem>(key: K, value: ImageGenFallbackItem[K]) => (
          write(rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)))
        )
        const fieldValue = (key: 'baseUrl' | 'model' | 'apiKey') => String(item[key] ?? '')
        const input = (key: 'baseUrl' | 'model' | 'apiKey', props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
          <input className="ab-input wide" value={fieldValue(key)} onChange={(e) => set(key, e.target.value)} {...props} />
        )
        return (
          <fieldset key={item.id} className="ab-card ab-fieldset ab-mb-2">
            <legend>{'备用服务 ' + (index + 1)}</legend>
            <Row label="接口格式">
              <Select
                value={item.provider || 'openai'}
                onChange={(v) => set('provider', v)}
                options={[{ value: 'openai', label: 'OpenAI 兼容' }, { value: 'seedream', label: '豆包 Seedream' }, { value: 'xai', label: 'xAI' }, { value: 'gemini', label: 'Gemini' }, { value: 'sensenova', label: 'SenseNova' }, { value: 'codex', label: '已登录的 Codex 订阅' }]}
              />
            </Row>
            {!codex ? <Row label="服务地址">{input('baseUrl', { placeholder: 'https://example.com/v1' })}</Row> : null}
            <Row label="模型">{input('model')}</Row>
            {!codex ? (
              <Row label="API Key">
                {input('apiKey', { type: 'password', placeholder: secretPlaceholder(item.apiKeySet, { savedText: '已保存', fallback: '可留空' }) })}
                {item.apiKeySet ? <Btn small={true} onClick={() => set('apiKey', null)}>{item.apiKey === null ? '保存后清空' : '清空'}</Btn> : null}
              </Row>
            ) : null}
            <div className="ab-flex">
              <Btn small={true} disabled={index === 0} onClick={() => move(index, -1)}>上移</Btn>
              <Btn small={true} disabled={index === rows.length - 1} onClick={() => move(index, 1)}>下移</Btn>
              <Btn small={true} kind="danger" onClick={() => write(rows.filter((_, i) => i !== index))}>移除</Btn>
            </div>
          </fieldset>
        )
      })}
      {rows.length < 5 ? (
        <Btn small={true} onClick={() => write([...rows, {
          id: globalThis.crypto?.randomUUID?.() || 'fallback-' + Date.now() + '-' + Math.random().toString(36).slice(2),
          provider: 'openai', baseUrl: '', apiKey: '', model: '',
        }])}>添加备用服务</Btn>
      ) : null}
    </Card>
  )
}

function AppearanceCard({ draft, toast }: { draft: AurabotConfig; toast: ToastFn }) {
  const [d, setD] = useState<(ImageAppearanceResponse & { ok?: boolean }) | null>(null)
  const [busy, setBusy] = useState('')
  const [desc, setDesc] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const load = () => get<ImageAppearanceResponse>('/image/appearance').then((r) => { setD(r); setDesc(null) }).catch(() => setD({ ok: false, list: [] }))
  useEffect(() => { void load() }, [])
  const upload = async (files: FileList | null) => {
    setBusy('upload')
    let n = 0
    try {
      for (const file of Array.from(files || [])) {
        const r = await fetch(API + '/image/appearance/upload', { method: 'POST', body: file }).then((x) => x.json() as Promise<{ ok?: boolean; message?: string }>).catch((e: unknown) => ({ ok: false, message: errMsg(e) }))
        if (r && r.ok) n++
        else toast((file.name || '图片') + '：' + ((r && r.message) || '没导入成功'), 'err')
      }
      if (n) toast('导入了 ' + n + ' 张', 'ok')
    } finally { setBusy(''); if (fileRef.current) fileRef.current.value = ''; void load() }
  }
  const act = async (path: string, body: unknown, ok: string) => {
    const r = await post(path, body)
    notify(toast, r, ok)
    void load()
  }
  const describe = async () => {
    setBusy('describe')
    try { const r = await post('/image/appearance/describe', {}); if (r.ok) { toast('写好了', 'ok'); void load() } else toast(r.message, 'err') } finally { setBusy('') }
  }
  const list = (d && d.list) || []
  const img2imgOff = draft.imageGen && draft.imageGen.img2img === false
  const text = desc === null ? (d && d.description) || '' : desc
  return (
    <Card fold="image-appearance" title="她的形象" desc={'导入几张她的图（最多 ' + ((d && d.max) || 8) + ' 张）。她画自己（自拍、她的样子、合照里有她）时会照着画：主图一定用，能一次收好几张参考图的生图服务（gpt-image 系列）其余几张也一起用。下面的形象描述也会加进提示词。'}>
      {img2imgOff ? <div className="ab-note warn ab-mb-2">「参考图」现在关着：她画自己时只用形象描述，不用这些图。</div> : null}
      <div className="ab-flex ab-gap-2 ab-mb-2">
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple={true} className="ab-hidden-input" onChange={(e) => upload(e.target.files)} />
        <Btn small={true} kind="primary" disabled={busy === 'upload'} onClick={() => fileRef.current && fileRef.current.click()}>
          {busy === 'upload' ? '导入中…' : '导入图片（可以多选）'}
        </Btn>
      </div>
      {!d ? <Empty icon="⏳" text="加载中…" />
        : !list.length ? <Empty icon="🪞" text="还没导入。导入以后，让她发自拍、画她自己时就会照着画。" />
        : (
          <div className="ab-shots">
            {list.map((it) => {
              const src = API + '/image/appearance/image?file=' + encodeURIComponent(it.file)
              return (
                <div key={it.file} className="ab-shot">
                  <a href={src} target="_blank" rel="noreferrer"><img src={src} alt="她的形象" loading="lazy" /></a>
                  <div className="cap">
                    {it.primary ? '★ 主图' : <button type="button" className="ab-link" onClick={() => act('/image/appearance/primary', { file: it.file }, '设成主图了')}>设为主图</button>}
                  </div>
                  <Btn small={true} kind="danger" title="移到废纸篓" onClick={async () => { if (await AB_CONFIRM.ask('把这张移到废纸篓？', { confirmLabel: '移到废纸篓' })) await act('/image/appearance/delete', { file: it.file }, '移到废纸篓了') }}>✕</Btn>
                </div>
              )
            })}
          </div>
        )}
      <Row label="形象描述" hint="画她自己时加进提示词。可以点「看图写一段」让能看图的模型写，也可以自己写、改">
        <div className="ab-flex-1">
          <textarea className="ab-input ab-w-full" rows={4} value={text} placeholder="比如：银白色长发、蓝眼睛、常穿水手服……" onChange={(e) => setDesc(e.target.value)} />
          <div className="ab-flex ab-gap-1 ab-mt-2">
            <Btn small={true} disabled={!list.length || busy === 'describe'} onClick={describe}>{busy === 'describe' ? '正在看图…' : '看图写一段'}</Btn>
            {desc !== null ? <Btn small={true} kind="primary" onClick={() => act('/image/appearance/description', { text: desc }, '存好了')}>保存描述</Btn> : null}
            {text ? <Btn small={true} kind="ghost" onClick={async () => { const r = await post('/mind/self/change', { what: 'looks', content: text, why: '管理员导入了她的形象图' }); toast((r && r.message) || '好了', r && r.ok === false ? 'err' : 'ok') }}>也写进她的「外貌」</Btn> : null}
          </div>
        </div>
      </Row>
    </Card>
  )
}

function PaintCell({ it, onDelete }: { it: ImageGalleryItem; onDelete: () => void }) {
  const src = API + '/image/gallery/image?file=' + encodeURIComponent(it.file)
  const cap = it.prompt ? '「' + it.prompt + '」' : '画作'
  const when = it.at ? timeAgo(it.at) : ''
  return (
    <div className="ab-shot">
      <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={cap} loading="lazy" /></a>
      <div className="cap" title={cap}>{cap + (when ? '　' + when : '')}</div>
      <Btn small={true} kind="danger" title="删除" onClick={onDelete}>✕</Btn>
    </div>
  )
}

export function PaintGallery({ draft, setDraft, toast }: { draft: AurabotConfig; setDraft: DraftSetter; toast: ToastFn }) {
  const f = useField(draft, setDraft)
  const shown = Math.min(50, Math.max(1, Number(draft.imageGen && draft.imageGen.galleryShown) || 20))
  const [data, setData] = useState<ImageGalleryResponse | null>(null)
  const load = async () => {
    const r = await get<ImageGalleryResponse>('/image/gallery?limit=' + shown).catch(() => null)
    setData(r && r.ok ? r : { items: [], total: 0, dir: '' })
  }
  useEffect(() => { void load() }, [shown])
  const del = async (file: string) => {
    if (!(await AB_CONFIRM.ask('删掉这张画？', { hint: file, confirmLabel: '删掉' }))) return
    const r = await post('/image/gallery/delete', { file }).catch(() => ({ ok: false }))
    notify(toast, r, '删掉了')
    void load()
  }
  const galleryItems = data?.items || []
  return (
    <Card
      fold="image-library"
      title={'她的画作' + (data ? '（显示最近 ' + galleryItems.length + ' 张 / 共 ' + (data.total ?? 0) + ' 张）' : '')}
      desc="ta画过的图都存在本机（不会自动删），这里只是面板里显示多少张。想看全部或者清理，点「打开文件夹」。"
      right={(
        <div className="ab-flex">
          <Btn small={true} kind="ghost" onClick={load}>刷新</Btn>
          <Btn small={true} kind="ghost" onClick={() => post('/image/open-folder').then((r) => notify(toast, r)).catch(() => toast('打不开文件夹', 'err'))}>打开文件夹</Btn>
        </div>
      )}
    >
      <Row label="面板显示最近" hint="最多 50 张；只影响面板显示，不删文件">
        {f.num('imageGen.galleryShown', { min: 1, max: 50 })}
        <span className="ab-muted">张</span>
      </Row>
      {data && data.dir ? <div className="ab-muted ab-small ab-mt-1 ab-mb-2 ab-pre-wrap">{'存图目录：' + data.dir}</div> : null}
      {!data ? <Empty icon="⏳" text="加载中…" />
        : galleryItems.length === 0 ? <Empty icon="🎨" text="ta还没画过图。在聊天里说「画一张……」，画好的图会出现在这里。" />
        : <div className="ab-shots">{galleryItems.map((it) => <PaintCell key={it.file} it={it} onDelete={() => del(it.file)} />)}</div>}
    </Card>
  )
}

export function ImageGen({ draft, setDraft, toast }: { draft: AurabotConfig; setDraft: DraftSetter; toast: ToastFn }) {
  const f = useField(draft, setDraft)
  const [imageTest, setImageTest] = useState<{ ok?: boolean; image?: string; message?: string } | null>(null)
  const [testingImage, setTestingImage] = useState(false)
  const [lastImageError, setLastImageError] = useState<ImageLastError | null>(null)
  const [statusErr, setStatusErr] = useState('')
  const loadStatus = () => get<ImageStatusResponse>('/image/status').then((r) => {
    if (r && r.ok !== false) { setLastImageError(r.lastError || null); setStatusErr('') } else setStatusErr(r?.message || '读不到生图状态')
  }).catch((e: unknown) => setStatusErr('连不上插件：' + errMsg(e)))
  useEffect(() => { void loadStatus() }, [])
  const testImage = async () => {
    if (!(await AB_CONFIRM.ask('画一张测试图？', { hint: '会先保存当前生图设置，再调用当前服务画一张，可能消耗额度。', confirmLabel: '继续' }))) return
    setTestingImage(true); setImageTest(null)
    try {
      const saved = await post('/save', { imageGen: draft.imageGen })
      if (!saved.ok) { setImageTest({ ok: false, message: saved.message || '保存生图设置失败' }); return }
      const r = await post<{ image?: string }>('/image/test')
      setImageTest(r.ok ? { ok: true, image: r.image, message: r.message } : { ok: false, message: r.message || '试画失败' })
    } catch (e: unknown) { setImageTest({ ok: false, message: errMsg(e) }) } finally { setTestingImage(false) }
  }
  const c = draft.imageGen
  const custom = c.custom || {}
  const readyNow = (() => {
    if (c.provider === 'local' || c.provider === 'codex') return true
    if (c.provider === 'custom') return Boolean(custom.url)
    if (c.provider === 'comfyui') return Boolean(c.comfy?.workflow && c.comfy?.baseUrl)
    const needsKey = ['openai', 'seedream', 'xai', 'gemini', 'sensenova'].includes(c.provider)
    return Boolean(c.baseUrl || ['seedream', 'xai', 'gemini', 'sensenova'].includes(c.provider)) && (!needsKey || c.apiKey || c.apiKeySet)
  })()
  const isCustom = c.provider === 'custom'
  const isCodex = c.provider === 'codex'
  const isLocal = c.provider === 'local'
  const isComfy = c.provider === 'comfyui'
  const isPost = custom.method === 'POST'
  const params: Array<{ key: string; value: string }> = Array.isArray(custom.params) ? custom.params : []
  const setParams = (next: Array<{ key: string; value: string }>) => setDraft(setPath(draft, 'imageGen.custom.params', next))
  const setP = (i: number, k: 'key' | 'value', v: string) => setParams(params.map((p, j) => (j === i ? { ...p, [k]: v } : p)))

  return (
    <div className="ab-grid">
      {statusErr ? <ErrorBlock title="读不到生图状态" message={statusErr} onRetry={loadStatus} /> : null}
      <Card title="让ta画图" right={f.sw('imageGen.enabled')} desc="选择生图方式。自定义生图脚本可在「系统 → 本地接口」管理。">
        <Row label="生图方式">
          <Select
            value={c.provider || 'openai'}
            width={270}
            onChange={(v) => setDraft(setPath(draft, 'imageGen.provider', v))}
            options={[{ value: 'openai', label: 'OpenAI 格式' }, { value: 'seedream', label: '豆包 Seedream' }, { value: 'xai', label: 'xAI' }, { value: 'gemini', label: 'Gemini' }, { value: 'sensenova', label: 'SenseNova' }, { value: 'comfyui', label: 'ComfyUI' }, { value: 'custom', label: '自定义接口' }, { value: 'codex', label: 'Codex 订阅（实验性）' }, { value: 'local', label: '本地部署' }]}
          />
        </Row>
        {isLocal ? <BuiltinLocalImage draft={draft} setDraft={setDraft} toast={toast} /> : isCodex ? <CodexSub draft={draft} setDraft={setDraft} toast={toast} /> : isComfy ? (
          <div>
            <Row label="ComfyUI 地址" hint="只填到主机和端口，不要带 /prompt">{f.text('imageGen.comfy.baseUrl', { size: 'wide', placeholder: 'http://127.0.0.1:8188' })}</Row>
            <Row label="API workflow" hint="ComfyUI「Save (API Format)」导出的 JSON；没有提示词节点时用 __PROMPT__ 占位，参考图用 __IMAGE__">
              <textarea className="ab-input wide" rows={5} value={c.comfy?.workflow || ''} placeholder='{"6":{"class_type":"CLIPTextEncode","inputs":{"text":"__PROMPT__"}}}' onChange={(e) => setDraft(setPath(draft, 'imageGen.comfy.workflow', e.target.value))} />
            </Row>
            <Row label="提示词节点" hint="可选，如 6；填了就直接改这个节点的 inputs.text">{f.text('imageGen.comfy.promptNode', { placeholder: '6' })}</Row>
            <Row label="参考图节点" hint="可选，LoadImage 节点编号；用参考图时必须填">{f.text('imageGen.comfy.imageNode', { placeholder: '10' })}</Row>
            <Row label="输出节点" hint="可选，只从这个节点的 images 取图">{f.text('imageGen.comfy.outputNode', { placeholder: '9' })}</Row>
            <Row label="轮询间隔" hint="默认 1000ms">{f.num('imageGen.comfy.pollMs', { min: 200, max: 10000, step: 100 })}</Row>
          </div>
        ) : isCustom ? (
          <div>
            <Row label="请求方式" hint="GET 把参数都拼在地址上；POST 放进请求体">
              <Seg value={isPost ? 'POST' : 'GET'} onChange={(v) => setDraft(setPath(draft, 'imageGen.custom.method', v))} options={[{ value: 'GET', label: 'GET' }, { value: 'POST', label: 'POST' }]} />
            </Row>
            <Row label="接口地址" hint="可以用 {prompt} {model} {size} {width} {height} {image}（参考图 base64）">
              {f.text('imageGen.custom.url', { size: 'wide', placeholder: 'https://image.pollinations.ai/prompt/{prompt}' })}
            </Row>
            <Row label="API Key" hint="会以 Authorization: Bearer 发出；不需要就留空">{f.secret('imageGen.apiKey')}</Row>
            <div className="ab-label ab-mt-3">
              <b>{isPost ? '请求体参数' : 'URL 参数'}</b>
              <small>参数名和值都自己填；值里可以用 {'{prompt}'}、{'{image}'}（参考图 base64）；参考图需配置 {'{image}'} 才能使用</small>
            </div>
            {(params || []).length ? params.map((p, i) => (
              <div key={i} className="ab-flex ab-gap-1 ab-mb-2">
                <input className="ab-input ab-input-sm" value={p.key || ''} placeholder="参数名，如 model" onChange={(e) => setP(i, 'key', e.target.value)} />
                <input className="ab-input ab-flex-1" value={p.value || ''} placeholder="值，可以用 {prompt}" onChange={(e) => setP(i, 'value', e.target.value)} />
                <Btn small={true} onClick={() => setParams(params.filter((_, j) => j !== i))}>删</Btn>
              </div>
            )) : <div className="ab-muted ab-small ab-mb-2">还没有参数 —— 比如 model=flux-anime、width=1080、height=1920、nologo=true</div>}
            <div className="ab-flex ab-mb-3">
              <Btn small={true} onClick={() => setParams([...params, { key: '', value: '' }])}>＋ 加一个参数</Btn>
            </div>
            {isPost ? (
              <Row label="请求体格式">
                <Seg value={custom.bodyType === 'form' ? 'form' : 'json'} onChange={(v) => setDraft(setPath(draft, 'imageGen.custom.bodyType', v))} options={[{ value: 'json', label: 'JSON' }, { value: 'form', label: '表单' }]} />
              </Row>
            ) : null}
            <Row label="取值路径" hint="接口直接回图片就留空；回 JSON 时填地址字段">{f.text('imageGen.custom.responsePath', { size: 'wide', placeholder: '如 data.0.url（留空自动找）' })}</Row>
          </div>
        ) : (
          <div>
            <Row label="服务地址" hint="一般以 /v1 结尾">{f.text('imageGen.baseUrl', { size: 'wide', placeholder: 'https://api.siliconflow.cn/v1' })}</Row>
            <Row label="API Key" hint="只存在本机，不会显示出来">{f.secret('imageGen.apiKey')}</Row>
            <Row label="模型">
              <div className="ab-flex-1">
                {f.text('imageGen.model', { size: 'wide', placeholder: '例如 Kwai-Kolors/Kolors' })}
                <ModelPicker kind="image" keyFrom="imageGen" toast={toast} baseUrl={(draft.imageGen || {}).baseUrl} apiKey={(draft.imageGen || {}).apiKey} value={(draft.imageGen || {}).model} onPick={(m) => setDraft(setPath(draft, 'imageGen.model', m))} />
              </div>
            </Row>
          </div>
        )}
        <Row label="默认构图" hint={isLocal ? '本地模型最长边为 1024 像素，按构图比例缩放。' : isCodex ? '通过构图提示引导，实际尺寸由服务端选择，不保证严格比例' : '聊天工具可指定本次构图。服务不支持所选尺寸时会报告失败，请换一种构图；自定义接口需使用尺寸占位符'}>
          {f.select('imageGen.shape', [
            { value: 'her', label: '让ta选择', desc: isCodex ? '未指定时由服务端选择' : '未指定时沿用图片尺寸' },
            { value: 'square', label: isCodex ? '方图 1:1' : '方图 1:1（1024 × 1024）' },
            { value: 'portrait', label: isCodex ? '竖图 2:3' : '竖图 2:3（1024 × 1536）' },
            { value: 'landscape', label: isCodex ? '横图 3:2' : '横图 3:2（1536 × 1024）' },
            { value: 'wide', label: isCodex ? '宽幅 16:9' : '宽幅 16:9（1536 × 864）' },
          ], { width: 260 })}
        </Row>
        {!isCodex && (!c.shape || c.shape === 'her') ? (
          <Row label="图片尺寸" hint={isCustom ? '接口地址 / 参数里可以用 {size} 或 {width}/{height}' : '未指定构图时沿用这个尺寸'}>
            {f.select('imageGen.size', [
              { value: '1024x1024', label: '1024 × 1024', desc: '方图' },
              { value: '768x1024', label: '768 × 1024', desc: '竖图' },
              { value: '1024x768', label: '1024 × 768', desc: '横图' },
              { value: '512x512', label: '512 × 512', desc: '小图，更快' },
              { value: '2048x2048', label: '2K · 2048 × 2048', desc: '2K 方图' },
              { value: '4096x4096', label: '4K · 4096 × 4096', desc: '4K 方图' },
            ].filter((size) => !isLocal || Number(size.value.split('x')[0]) <= 1024), { width: 230 })}
          </Row>
        ) : null}
        <Row label="固定风格" hint="每次画都会加在描述前面">{f.text('imageGen.stylePrompt', { size: 'wide', placeholder: '例如：日系二次元，柔和光线，蓝白配色' })}</Row>
        <Row label="允许参考图改画" hint="默认开启，只接受当前聊天收到的图、引用图或图库文件名；Codex 订阅会走图片编辑端点">{f.sw('imageGen.img2img')}</Row>
        {!isCustom && !isCodex && !isLocal ? <Row label="允许按需生成 GIF" hint="接口需支持 GIF。明确说“动图”或“动起来”时才用，普通画图保持静态；默认生成约 1.6 秒短循环，可能更慢、更费额度。">{f.sw('imageGen.allowGif', { title: '允许按需生成 GIF' })}</Row> : null}
        <Row label="让ta画完自己看一眼" hint="开着才把画好的图传给ta看（模型不支持看图时自动不传）；关掉就只回一句「画好了」，不传图">{f.sw('imageGen.seeOwn')}</Row>
        <Row label="连通性测试" hint="会真的调用当前生图服务画一张 512×512 测试图，可能消耗额度">
          <Btn small={true} disabled={testingImage || !readyNow} onClick={testImage}>{testingImage ? '试画中…' : '试画一张'}</Btn>
          <span className={readyNow ? 'ab-badge' : 'ab-muted ab-small'}>{readyNow ? '配置就绪' : '还缺端点配置'}</span>
          {imageTest ? <span className="ab-muted ab-small">{imageTest.message || (imageTest.ok ? '成功' : '失败')}</span> : null}
        </Row>
        {imageTest?.image ? <img className="ab-img-preview ab-mt-2" src={'data:image/png;base64,' + imageTest.image} alt="生图测试结果" /> : null}
        {lastImageError ? (
          <div className="ab-note ab-mt-2">
            {`上次失败（${new Date(lastImageError.at).toLocaleString()}，${lastImageError.provider || '未知服务'}）：${lastImageError.message}`}
            <Btn small={true} kind="ghost" onClick={async () => { await post('/image/status/clear'); setLastImageError(null) }}>清除</Btn>
          </div>
        ) : null}
        {isCustom ? <div className="ab-note ab-mt-3">例子：地址填 https://image.pollinations.ai/prompt/{'{prompt}'}，再加 model=flux-anime、width=1080、height=1920、nologo=true 四个参数，GET 就会请求 …/prompt/&lt;提示词&gt;?model=flux-anime&amp;width=1080&amp;…</div> : null}
        {!c.enabled ? <div className="ab-note ab-mt-3">{isLocal ? '部署完成后，打开右上角开关并保存。' : '填好接口信息后，打开右上角开关并保存。'}</div> : null}
      </Card>
      {isLocal ? null : <ImageFallbacks draft={draft} setDraft={setDraft} />}
      <AppearanceCard draft={draft} toast={toast} />
      <PaintGallery draft={draft} setDraft={setDraft} toast={toast} />
    </div>
  )
}
