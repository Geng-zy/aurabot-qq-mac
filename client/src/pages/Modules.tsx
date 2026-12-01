import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useField } from '../components/FormKit'
import { Btn, Card, Row, Seg, Select, Switch } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { API, errMsg, get, isRecord, post } from '../lib/api'
import { copy, cx, getPath, setPath, type ToastFn } from '../lib/format'
import type {
  AurabotConfig, DraftSetter, GoFn, ModuleDescriptor, ModuleSettingSchema,
  ModulesListResponse, ModulesSentMessage, ModulesSimulateResponse,
  ModulesToolCallResponse, ModulesToolItem, ModulesToolsResponse, PanelState,
} from '../types'

interface SandboxMessage {
  token: string
  type: string
  payload?: Record<string, unknown>
}

function isSandboxMessage(v: unknown): v is SandboxMessage {
  return isRecord(v) && typeof v['token'] === 'string' && typeof v['type'] === 'string'
}

export function panelSandboxHtml(token: string, source: string, settings: unknown, draft: unknown): string {
  const safe = (v: unknown) => JSON.stringify(v ?? null).replace(/</g, '\\u003c')
  const shim = [
    '(function(){',
    'const TOKEN=' + safe(token) + ';',
    'const SOURCE=' + safe(source) + ';',
    'const SETTINGS=' + safe(settings) + ';',
    'const DRAFT=' + safe(draft) + ';',
    "const root=document.getElementById('root');",
    'let seq=0,current=SETTINGS,draft=DRAFT,hooks=[],hookPos=0,effects=[],pending=new Map();',
    "function post(type,payload){parent.postMessage({token:TOKEN,type:type,payload:payload},'*')}",
    "function rpc(type,payload){return new Promise(function(resolve){var id=++seq;pending.set(String(id),resolve);post('rpc',{id:id,type:type,payload:payload})})}",
    "window.addEventListener('message',function(e){var d=e.data;if(!d||d.token!==TOKEN||d.type!=='rpc-result')return;var f=pending.get(String(d.id));if(f){pending.delete(String(d.id));f(d.result)}});",
    "function call(path,body){return rpc('call',{path:path,body:body})}",
    "function save(patch){return rpc('save',{patch:patch})}",
    "function toast(text,kind){post('toast',{text:text,kind:kind})}",
    "function reload(){post('reload')}",
    "function setSettings(patch){draft=Object.assign({},draft,patch||{});post('draft',{patch:patch||{}});render()}",
    "function h(type,props){var children=[];for(var i=2;i<arguments.length;i++)children.push(arguments[i]);return{type:type,props:props||{},children:children}}",
    'function flatten(v,out){if(Array.isArray(v)){v.forEach(function(x){flatten(x,out)})}else if(v!==null&&v!==undefined&&v!==false&&v!==true){out.push(v)}return out}',
    "function mount(v,parent){if(v===null||v===undefined||v===false||v===true)return;if(Array.isArray(v)){v.forEach(function(x){mount(x,parent)});return}if(typeof v==='string'||typeof v==='number'){parent.appendChild(document.createTextNode(String(v)));return}if(typeof v.type==='function'){mount(v.type(Object.assign({},v.props,{children:flatten(v.children,[]).concat(flatten(v.props.children,[]))})),parent);return}var tag=v.type==='Fragment'?'div':String(v.type);var el=document.createElement(tag);var p=v.props||{};Object.keys(p).forEach(function(k){var val=p[k];if(k==='children'||val===null||val===undefined)return;if(k==='className'){el.className=val;return}if(k==='style'&&typeof val==='object'){Object.assign(el.style,val);return}if(k==='value'||k==='checked'||k==='selected'||k==='disabled'||k==='placeholder'||k==='type'||k==='title'){el[k]=val;return}if(k.slice(0,2)==='on'&&typeof val==='function'){var ev=k.slice(2).toLowerCase();el.addEventListener(ev,function(e){if(k==='onChange'&&(e.target.type==='checkbox'||e.target.type==='radio')){val(e.target.checked)}else{val(e)}});return}if(k==='html'){el.innerHTML=val;return}try{el.setAttribute(k,val)}catch(e){}});flatten(v.children,[]).concat(flatten(p.children,[])).forEach(function(c){mount(c,el)});parent.appendChild(el)}",
    "function useState(init){var i=hookPos++;if(!(i in hooks))hooks[i]=typeof init==='function'?init():init;return[hooks[i],function(v){hooks[i]=typeof v==='function'?v(hooks[i]):v;schedule()}]}",
    'function useEffect(fn,deps){var i=hookPos++;var prev=hooks[i];if(!prev||!deps||!prev.deps||deps.some(function(x,j){return x!==prev.deps[j]})){hooks[i]={deps:deps,fn:fn};effects.push(fn)}}',
    'function useMemo(fn,deps){var i=hookPos++;var prev=hooks[i];if(!prev||!deps||!prev.deps||deps.some(function(x,j){return x!==prev.deps[j]})){hooks[i]={deps:deps,value:fn()}}return hooks[i].value}',
    'function useRef(v){var i=hookPos++;if(!(i in hooks))hooks[i]={current:v};return hooks[i]}',
    'function useCallback(fn,deps){return useMemo(function(){return fn},deps)}',
    'function schedule(){if(schedule.pending)return;schedule.pending=true;setTimeout(function(){schedule.pending=false;render()},0)}',
    "function render(){hookPos=0;effects=[];root.innerHTML='';try{var node=C({settings:current,draftSettings:draft,setSettings:setSettings,save:save,toast:toast,reload:reload});mount(node,root);effects.forEach(function(fn){try{fn()}catch(e){console.error(e)}});post('height',{height:document.body.scrollHeight+20})}catch(e){root.textContent='面板出错了：'+String(e&&e.message||e);post('error',{message:String(e&&e.message||e)})}}",
    "var React={createElement:h,Fragment:'div',useState:useState,useEffect:useEffect,useMemo:useMemo,useRef:useRef,useCallback:useCallback};",
    "var ui={Card:function(p){return h('section',{className:'card'},p.title?h('h3',null,p.title):null,p.desc?h('p',{className:'muted'},p.desc):null,p.right?h('div',{className:'right'},p.right):null,p.children)},Btn:function(p){return h('button',{className:'btn '+(p.kind||'')+(p.small?' small':''),disabled:p.disabled,onClick:p.onClick},p.children)},Switch:function(p){return h('input',{type:'checkbox',checked:!!p.value,onChange:p.onChange})},Row:function(p){return h('div',{className:'row'},p.label?h('label',null,p.label):null,h('div',null,p.children))},Empty:function(p){return h('div',{className:'empty'},p.text||'暂无')},Select:function(p){return h('select',{value:p.value,onChange:function(e){p.onChange&&p.onChange(e.target.value)}}, (p.options||[]).map(function(o){var v=typeof o==='string'?o:o.value;var l=typeof o==='string'?o:o.label;return h('option',{value:v,key:v,selected:String(v)===String(p.value)},l)}))},Seg:function(p){return h('div',{className:'seg'},p.children)},Range:function(p){return h('input',{type:'range',min:p.min,max:p.max,step:p.step,value:p.value,onChange:function(e){p.onChange&&p.onChange(Number(e.target.value))}})}};",
    "var C;try{C=new Function('React','h','ui','call','save','toast','reload','settings','draftSettings','setSettings',SOURCE)(React,h,ui,call,save,toast,reload,current,draft,setSettings);if(typeof C!=='function')throw new Error('panel.js 最后要 return 一个组件（函数）')}catch(e){root.textContent='面板加载失败：'+String(e&&e.message||e);post('error',{message:String(e&&e.message||e)});throw e}",
    "render();post('ready',{});",
    '})();',
  ].join('\n')
  return '<!doctype html><html><head><meta charset="utf-8"><style>'
    + 'body{font:13px/1.5 system-ui,sans-serif;margin:0;padding:8px;color:#ddd;background:transparent}.card{border:1px solid #333;border-radius:8px;padding:10px;margin:8px 0}.muted{color:#999;font-size:12px}.btn{border:1px solid #444;background:#222;color:#eee;border-radius:6px;padding:4px 10px;cursor:pointer}.btn.primary{background:#3b6ea8}.btn.small{padding:2px 7px;font-size:12px}.row{display:flex;gap:8px;align-items:center;margin:6px 0}.row>label{min-width:90px;color:#aaa}.right{float:right}.empty{color:#888;padding:12px}.seg{display:flex;gap:4px}select,input{background:#1c1c1c;color:#eee;border:1px solid #444;border-radius:4px;padding:3px}'
    + '</style></head><body><div id="root"></div><script>' + shim + '</script></body></html>'
}

class PanelBoundary extends React.Component<{ children?: React.ReactNode }, { error: unknown }> {
  constructor(p: { children?: React.ReactNode }) {
    super(p)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error: unknown) {
    return { error }
  }
  render() {
    if (!this.state.error) {
      try {
        return this.props.children
      } catch (error) {
        this.state = { error }
      }
    }
    const err = this.state.error
    return (
      <ErrorBlock
        title="这个模块的面板出错了"
        message={errMsg(err)}
        hint="只影响这个模块；右侧「模块管理」里能看到它的报错记录，也可以临时关掉它。"
      />
    )
  }
}

function ExtPanel({ m, settings, draftSettings, setSettings, toast, reload }: {
  m: ModuleDescriptor
  settings: Record<string, unknown>
  draftSettings: Record<string, unknown>
  setSettings: (patch: Record<string, unknown>) => void
  toast: ToastFn
  reload: () => void
}) {
  const [src, setSrc] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const [height, setHeight] = useState(160)
  const frame = useRef<HTMLIFrameElement | null>(null)
  const token = useMemo(() => 'panel-' + m.id + '-' + Date.now() + '-' + Math.random().toString(36).slice(2), [m.id, m.startedAt])
  useEffect(() => {
    let alive = true
    fetch(API + '/modules/panel?id=' + encodeURIComponent(m.id) + '&t=' + Date.now(), { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('读不到 panel.js'))))
      .then((text) => { if (alive) setSrc(text) })
      .catch((e: unknown) => { if (alive) setErr(errMsg(e)) })
    return () => { alive = false }
  }, [m.id, m.startedAt])
  const doc = useMemo(
    () => (src ? panelSandboxHtml(token, src, settings, draftSettings) : ''),
    [token, src, JSON.stringify(settings), JSON.stringify(draftSettings)],
  )
  useEffect(() => {
    const base = m.routesAtRoot ? '' : '/ext/' + m.id
    const allowedRootRoutes = m.routesAtRoot ? new Set(Array.isArray(m.routes) ? m.routes : []) : null
    const onMessage = async (event: MessageEvent) => {
      if (event.origin !== 'null') return
      if (!frame.current || event.source !== frame.current.contentWindow) return
      const data = event.data
      if (!isSandboxMessage(data) || data.token !== token) return
      const rawPayload = isRecord(data.payload) ? data.payload : null
      if (data.type === 'rpc' && rawPayload && rawPayload['id'] !== undefined) {
        let result: unknown = null
        try {
          const rpcType = typeof rawPayload['type'] === 'string' ? rawPayload['type'] : ''
          const rpcArgs = isRecord(rawPayload['payload']) ? rawPayload['payload'] : {}
          if (rpcType === 'call') {
            const p = String(rpcArgs['path'] || '')
            let decoded = p
            try { decoded = decodeURIComponent(p) } catch {}
            if (!p.startsWith('/') || p.startsWith('//') || decoded.includes('..') || decoded.includes('\\') || decoded.includes('://')) {
              throw new Error('panel 接口路径不合法')
            }
            const u = new URL(p, 'http://localhost')
            if (u.origin !== 'http://localhost') throw new Error('panel 接口路径不合法')
            if (allowedRootRoutes && !allowedRootRoutes.has(u.pathname)) {
              throw new Error('panel 接口路径不合法')
            }
            const safePath = u.pathname + u.search
            result = rpcArgs['body'] === undefined ? await get(base + safePath) : await post(base + safePath, rpcArgs['body'])
          } else if (rpcType === 'save') {
            result = await post('/save', { ext: { [m.id]: rpcArgs['patch'] } })
          }
        } catch (error: unknown) {
          result = { ok: false, message: errMsg(error) }
        }
        frame.current.contentWindow?.postMessage({ token, type: 'rpc-result', id: rawPayload['id'], result }, '*')
      } else if (data.type === 'draft') {
        const rawPatch = rawPayload?.['patch']
        setSettings?.(isRecord(rawPatch) ? rawPatch : {})
      } else if (data.type === 'toast') {
        const kind = rawPayload?.['kind'] === 'err' ? 'err' : 'ok'
        toast?.(rawPayload?.['text'] || '', kind)
      } else if (data.type === 'height') {
        setHeight(Math.max(80, Math.min(2000, Number(rawPayload?.['height']) || 160)))
      } else if (data.type === 'reload') {
        reload?.()
      } else if (data.type === 'error') {
        const msg = rawPayload?.['message']
        setErr(typeof msg === 'string' && msg ? msg : 'panel.js 出错')
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [token, m.id, m.startedAt, m.routesAtRoot, toast, reload])
  if (err) return <ErrorBlock title="面板加载失败" message={err} hint="模块的 panel.js 没读出来；它自己的功能可能仍然正常。" />
  if (!src) return <Skeleton kind="card" label="正在加载模块面板" />
  return (
    <PanelBoundary>
      <iframe
        ref={frame}
        sandbox="allow-scripts"
        srcDoc={doc}
        title={m.name || m.id}
        className="ab-panel-iframe"
        style={{ height }}
      />
    </PanelBoundary>
  )
}

export function ExtPage({ st, draft, setDraft, toast, reload, mod, embedded }: {
  st: PanelState
  draft: AurabotConfig
  setDraft: DraftSetter
  toast: ToastFn
  reload: () => void
  mod?: string
  embedded?: boolean
}) {
  const m = mod ? (st.modules || []).find((x) => x.id === mod) : undefined
  const f = useField(draft, setDraft)
  if (!m) return <Empty icon="🧩" text="这个模块没在跑了" />
  const base = 'ext.' + m.id + '.'
  const settings: Record<string, unknown> = { ...m.defaults, ...st.config.ext?.[m.id] }
  const draftSettings: Record<string, unknown> = { ...m.defaults, ...draft.ext?.[m.id] }
  const setSettings = (patch: Record<string, unknown>) => setDraft((previous) => ({
    ...previous,
    ext: { ...previous.ext, [m.id]: { ...(previous.ext || {})[m.id], ...patch } },
  }))
  const field = (s: ModuleSettingSchema) => {
    const p = base + s.key
    if (s.type === 'switch') return f.sw(p)
    if (s.type === 'number') return f.num(p, { min: s.min, max: s.max, step: s.step })
    if (s.type === 'select') return f.select(p, (s.options || []).map((o) => (typeof o === 'string' ? { value: o, label: o } : { value: String(o.value), label: o.label })))
    if (s.type === 'textarea') {
      return (
        <textarea
          className="ab-textarea"
          value={String(getPath(draft, p) ?? '')}
          placeholder={s.placeholder}
          onChange={(e) => setDraft(setPath(draft, p, e.target.value))}
        />
      )
    }
    if (s.type === 'password') return f.secret(p, { fallback: s.placeholder || '' })
    return f.text(p, { placeholder: s.placeholder })
  }
  return (
    <div className="ab-grid">
      {(m.settings || []).length || (m.errors || []).length || !m.panel ? (
        <Card
          title={m.name}
          desc={m.description}
          right={<span className="ab-badge mine">{embedded ? '扩展模块 · ' + m.id : m.id}</span>}
        >
          {(m.settings || []).map((s) => (
            <Row key={s.key} label={s.label || s.key} hint={s.hint}>{field(s)}</Row>
          ))}
          {(m.settings || []).length ? <div className="ab-small ab-muted">改完点下面的「保存设置」。</div> : null}
          {(m.errors || []).length ? (
            <details className="ab-param-details ab-mt-2">
              <summary>{'最近 ' + (m.errors || []).length + ' 条报错'}</summary>
              <div className="ab-list">
                {(m.errors || []).slice(0, 5).map((e, i) => {
                  const at = typeof e !== 'string' ? e.at : undefined
                  const msg = typeof e === 'string' ? e : (e.message || '')
                  return (
                    <div key={i} className="ab-li">
                      <div className="meta">{at ? new Date(at).toLocaleString('zh-CN') : ''}</div>
                      <div className="body">{msg.slice(0, 400)}</div>
                    </div>
                  )
                })}
              </div>
            </details>
          ) : null}
        </Card>
      ) : null}
      {m.panel ? <ExtPanel m={m} settings={settings} draftSettings={draftSettings} setSettings={setSettings} toast={toast} reload={reload} /> : null}
    </div>
  )
}

const MOD_STATE = (m: ModuleDescriptor) => {
  if (m.safeSkipped) return { cls: 'dim', text: '安全模式，没加载' }
  if (!m.enabled) return { cls: 'dim', text: '关着' }
  if (m.running === 'user' && m.builtin) return { cls: 'mine', text: '用的是你的版本' }
  if (m.running === 'user') return { cls: 'mine', text: '在跑' }
  if (m.running === 'builtin' && m.fallback) return { cls: 'warn', text: '你的版本没加载成功，先用内置的' }
  if (m.running === 'builtin') return { cls: '', text: '在跑' }
  return { cls: 'err', text: m.error ? '没加载成功' : '没在跑' }
}

function ModuleRow({ m, draft, setModules, toast, reload }: {
  m: ModuleDescriptor
  draft: AurabotConfig
  setModules: (list: ModuleDescriptor[]) => void
  toast: ToastFn
  reload: () => void
}) {
  const s = MOD_STATE(m)
  const [open, setOpen] = useState(false)
  const setMod = async (patch: { enabled?: boolean; useBuiltin?: boolean }) => {
    const prev = draft.modules?.[m.id]
    const prevObj: { enabled?: boolean; useBuiltin?: boolean } = typeof prev === 'object' && prev !== null ? prev : {}
    const r = await post<{ modules?: ModuleDescriptor[] }>('/save', { modules: { [m.id]: { ...prevObj, ...patch } } })
    if (r.ok === false) return toast(r.message, 'err')
    toast(patch.enabled === false ? `「${m.name}」关掉了` : patch.enabled ? `「${m.name}」打开了` : '好了', 'ok')
    if (r.modules) setModules(r.modules)
    reload()
  }
  const act = async (path: string, body: unknown, okMsg: string) => {
    const r = await post<{ list?: ModuleDescriptor[]; prompt?: string }>(path, body)
    toast(r.message || okMsg, r.ok === false ? 'err' : 'ok')
    if (r.list) setModules(r.list)
    if (r.prompt && r.ok) copy(r.prompt, toast)
    reload()
    return r
  }
  const what = [
    (m.tools || []).length ? '工具：' + (m.tools || []).join('、') : '',
    (m.commands || []).length ? '命令：' + (m.commands || []).map((c) => '/' + c).join(' ') : '',
  ].filter(Boolean).join('　')
  const normalizedErrors: Array<{ at?: number; label?: string; message: string }> = (m.errors || []).map((e) => (
    typeof e === 'string' ? { message: e } : { at: e.at, label: e.label, message: e.message || '' }
  ))
  const errs: Array<{ at?: number; label?: string; message: string }> = [
    ...(m.error ? [{ label: '加载', message: m.error }] : []),
    ...normalizedErrors,
  ]
  return (
    <div className="ab-mod">
      <div className="main">
        <div className="nm">
          {m.name}
          <code>{m.id}</code>
          <span className={cx('ab-badge', s.cls)}>{s.text}</span>
          {m.outdated ? (
            <span className="ab-badge warn" title={'你复制 / 替换时内置的是 ' + (m.forkedFrom || '') + '，现在是 ' + (m.builtinVersion || '')}>
              内置版本更新了
            </span>
          ) : null}
        </div>
        {m.description ? <div className="ds">{m.description}</div> : null}
        {what ? <div className="what">{what}</div> : null}
        {errs.length ? (
          <div className="ab-note err ab-mt-2">
            <button type="button" className="ab-link ab-mod-err" onClick={() => setOpen(!open)}>
              {(open ? '▾ ' : '▸ ') + errs.length + ' 条报错：' + String(errs[0]?.message || '').split('\n')[0]?.slice(0, 120)}
            </button>
            {open ? (
              <div className="ab-code">
                {errs.map((e) => (e.at ? new Date(e.at).toLocaleTimeString() + ' ' : '') + (e.label || '') + '：' + (e.message || '')).join('\n\n')}
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="acts">
          {m.builtin && !m.hasUser ? (
            <Btn
              small={true}
              onClick={() => act('/modules/fork', { id: m.id }, '复制好了')}
              title={'把这个内置模块的源码复制到 modules/' + m.id + '/，改了就替换内置的'}
            >
              复制一份来改
            </Btn>
          ) : null}
          {m.hasUser ? (
            <Btn small={true} onClick={() => post('/modules/open?id=' + encodeURIComponent(m.id)).then((r) => toast(r.message))}>
              打开文件夹
            </Btn>
          ) : null}
          {m.hasUser ? (
            <Btn
              small={true}
              onClick={() => get<{ prompt?: string }>('/modules/prompt?id=' + encodeURIComponent(m.id)).then((r) => copy(r.prompt || '', toast, '修改提示词复制好了，粘给 DSH，把【】里那句换成你想要的'))}
            >
              复制给 DSH
            </Btn>
          ) : null}
          {m.hasUser && !m.safeSkipped ? (
            <Btn small={true} onClick={() => act('/modules/reload', { id: m.id }, '重新加载好了')}>
              重新加载
            </Btn>
          ) : null}
        </div>
      </div>
      <div className="side">
        <Switch on={Boolean(m.enabled)} onChange={(v) => setMod({ enabled: v })} title={m.enabled ? '关掉这个模块' : '打开这个模块'} />
        {m.builtin && m.hasUser ? (
          <label className="ab-small ab-muted ab-checkline">
            用内置的
            <Switch on={Boolean(m.useBuiltin)} onChange={(v) => setMod({ useBuiltin: v })} />
          </label>
        ) : null}
      </div>
    </div>
  )
}

function Simulate({ toast }: { toast: ToastFn }) {
  const [as, setAs] = useState('owner')
  const [kind, setKind] = useState('private')
  const [text, setText] = useState('')
  const [reply, setReply] = useState('')
  const [out, setOut] = useState<ModulesSimulateResponse | null>(null)
  const [tools, setTools] = useState<ModulesToolItem[]>([])
  const [tool, setTool] = useState('')
  const [args, setArgs] = useState('{}')
  const [tout, setTout] = useState<ModulesToolCallResponse | null>(null)
  useEffect(() => {
    void get<ModulesToolsResponse>('/modules/tools?as=' + as + '&kind=' + kind).then((r) => {
      const l = r.list || []
      setTools(l)
      if (!l.some((t) => t.name === tool)) setTool(l[0] ? l[0].name : '')
    })
  }, [as, kind])
  const cur = tools.find((t) => t.name === tool)
  const run = async () => {
    const r = await post<ModulesSimulateResponse>('/modules/simulate', { as, kind, text, reply })
    if (r.ok === false) return toast(r.message, 'err')
    setOut(r)
  }
  const call = async () => {
    let a: unknown
    try { a = JSON.parse(args || '{}') } catch { return toast('参数要是 JSON，比如 {"city":"北京"}', 'err') }
    const r = await post<ModulesToolCallResponse>('/modules/tool', { as, kind, name: tool, args: a })
    if (r.ok === false) return toast(r.message, 'err')
    setTout(r)
  }
  const sentList = (sent: ModulesSentMessage[]) => (sent && sent.length
    ? <div className="ab-code">{sent.map((s) => '→ ' + s.chatId + '：' + s.text).join('\n')}</div>
    : <div className="ab-small ab-muted ab-mt-2">没有发出任何消息</div>)
  return (
    <Card
      fold="modules-simulate"
      title="模拟测试"
      desc="不用上 QQ 就能试模块：这里发出去的消息只截下来显示，不会真发到 QQ。（模块直接调 api.onebot 的操作，比如禁言、发空间，是真的会执行的；会改设置的内置命令不执行。）"
    >
      <Row label="假装是" hint="谁在说话、在哪儿说">
        <div className="ab-flex">
          <Seg value={as} options={[{ value: 'owner', label: '管理员' }, { value: 'other', label: '别人' }]} onChange={setAs} />
          <Seg value={kind} options={[{ value: 'private', label: '私聊' }, { value: 'group', label: '群聊' }]} onChange={setKind} />
        </div>
      </Row>
      <Row label="发一条消息" hint="看哪个模块接管、命令回什么（/开头是命令）">
        <input className="ab-input" value={text} placeholder="比如：早安，或 /weather 北京" onChange={(e) => setText(e.target.value)} />
      </Row>
      <Row label="ta的回复" hint="可选：假设ta这样回，看经过各个模块改写后最后发出去什么（可以用 ||| 分条、<voice>…</voice>）">
        <input className="ab-input" value={reply} placeholder="比如：早呀|||今天也要加油" onChange={(e) => setReply(e.target.value)} />
      </Row>
      <div className="ab-flex">
        <Btn kind="primary" small={true} disabled={!text.trim() && !reply.trim()} onClick={run}>模拟</Btn>
      </div>
      {out ? (
        <div className="ab-mt-2">
          {(out.steps || []).map((s, i) => <div key={i} className="ab-small">{'· ' + s}</div>)}
          {sentList(out.sent || [])}
        </div>
      ) : null}
      <div className="ab-section-title">调用工具</div>
      {tools.length ? (
        <div>
          <Row label="工具" hint={cur ? cur.description : ''}>
            <Select
              value={tool}
              options={tools.map((t) => ({ value: t.name, label: t.name }))}
              onChange={(v) => { setTool(v); setArgs('{}'); setTout(null) }}
            />
          </Row>
          {cur && cur.parameters && Object.keys(cur.parameters.properties || {}).length ? (
            <div className="ab-small ab-muted ab-mb-2">
              {'参数：' + Object.entries(cur.parameters.properties || {}).map(([k, v]) => k + (v.description ? '（' + v.description + '）' : '')).join('；')}
            </div>
          ) : null}
          <textarea
            className="ab-textarea ab-textarea-mono"
            value={args}
            onChange={(e) => setArgs(e.target.value)}
          />
          <div className="ab-flex ab-mt-2">
            <Btn small={true} onClick={call} disabled={!tool}>调用</Btn>
          </div>
          {tout ? (
            <div>
              <div className="ab-code">{JSON.stringify(tout.result, null, 2)}</div>
              {sentList(tout.sent || [])}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="ab-small ab-muted">这个场合没有工具</div>
      )}
    </Card>
  )
}

export function Modules({ st, draft, toast, reload, go }: {
  st: PanelState
  draft: AurabotConfig
  toast: ToastFn
  reload: () => void
  go: GoFn
}) {
  const [data, setData] = useState<ModulesListResponse | null>(null)
  const [newId, setNewId] = useState('')
  const [newName, setNewName] = useState('')
  const [loadErr, setLoadErr] = useState('')
  const load = () => get<ModulesListResponse>('/modules')
    .then((r) => {
      if (r && r.ok !== false) { setData(r); setLoadErr('') }
      else setLoadErr(r?.message || '读不到模块列表')
    })
    .catch((e: unknown) => setLoadErr('连不上插件：' + errMsg(e)))
  useEffect(() => { void load() }, [])
  useEffect(() => {
    if (data && st.modules) setData((d) => ({ ...d, list: st.modules }))
  }, [JSON.stringify(st.modules)])
  const setModules = (list: ModuleDescriptor[]) => list && setData((d) => ({ ...d, list }))
  if (loadErr) return <ErrorBlock title="读不到模块列表" message={loadErr} onRetry={load} />
  if (!data) return <Skeleton kind="card" label="正在读模块列表" />
  const list = data.list || []
  const platformFeatures = list.filter((m) => m.platformFeature)
  const builtin = list.filter((m) => m.builtin && !m.platformFeature)
  const mine = list.filter((m) => !m.builtin && !m.community)
  const fromCommunity = list.filter((m) => m.community)
  const props = { draft, setModules, toast, reload: () => { reload(); void load() } }
  const create = async () => {
    const r = await post<{ list?: ModuleDescriptor[]; prompt?: string }>('/modules/create', { id: newId.trim(), name: newName.trim() })
    if (!r.ok) return toast(r.message, 'err')
    setNewId('')
    setNewName('')
    if (r.list) setModules(r.list)
    copy(r.prompt || '', toast, '建好了，修改提示词已复制，粘给 DSH 让它帮你写')
    reload()
  }
  return (
    <div className="ab-grid">
      <Card
        title="已安装"
        right={<Btn small={true} kind="primary" onClick={() => go('market')}>逛模块库</Btn>}
        desc="ta的每项本事都是一个模块：能单独关掉；能复制一份来改，改了就替换内置的；也能自己写新模块，让ta学会你想要的任何事。自己写的东西放在下面这个文件夹，插件升级不会动；改完保存几秒内自动生效，不用重启。不会写代码？点「复制给 DSH」，粘给 DSH，说你想要什么。"
      >
        <div className="ab-flex">
          <code className="ab-small ab-code-path">{data.dir}</code>
          <Btn small={true} onClick={() => post('/modules/open').then((r) => toast(r.message))}>打开文件夹</Btn>
          <Btn small={true} onClick={() => copy(data.prompt || '', toast, '修改提示词复制好了，粘给 DSH，把【】里那句换成你想要的')}>复制给 DSH</Btn>
          <Btn small={true} kind="ghost" onClick={async () => { const r = await post<{ list?: ModuleDescriptor[] }>('/modules/reload', {}); if (r.list) setModules(r.list); toast(r.message) }}>重新检查</Btn>
        </div>
        <Row label="安全模式" hint="打开后你写的模块一个都不加载，内置的全部恢复。出了问题先开它，看是不是你的模块引起的。">
          <Switch
            on={st.config.safeMode}
            onChange={async (v) => {
              const r = await post<{ modules?: ModuleDescriptor[] }>('/save', { safeMode: v })
              toast(v ? '安全模式开了：只跑内置模块' : '安全模式关了', 'ok')
              if (r.modules) setModules(r.modules)
              reload()
            }}
          />
        </Row>
        {st.config.safeMode ? <div className="ab-note warn">安全模式开着：你写的模块现在都没加载。</div> : null}
      </Card>
      {fromCommunity.length ? (
        <Card title={'从市场装的（' + fromCommunity.length + '）'}>
          <div>{fromCommunity.map((m) => <ModuleRow key={m.id} m={m} {...props} />)}</div>
        </Card>
      ) : null}
      {mine.length ? (
        <Card title={'自己写的（' + mine.length + '）'}>
          <div>{mine.map((m) => <ModuleRow key={m.id} m={m} {...props} />)}</div>
        </Card>
      ) : null}
      {platformFeatures.length ? (
        <div className="ab-note ab-mb-1">
          QQ 平台功能（群管、联系人、资料、空间日记、语音、基础 QQ 工具）随 QQ 连接加载，不再作为通用模块显示；相关开关在 QQ 页面。
        </div>
      ) : null}
      <Card
        title={'内置模块（' + builtin.length + '）'}
        desc="关掉的模块：ta就没有这项本事，相关的标签页也会藏起来。连接、权限、人格、聊天这些是核心，不能关。"
      >
        <div>{builtin.map((m) => <ModuleRow key={m.id} m={m} {...props} />)}</div>
      </Card>
      <details className="ab-card">
        <summary className="ab-details-summary">写模块的工具</summary>
        <p className="ab-desc ab-mt-2">自己写模块或排查问题时才用得上。</p>
        <div className="ab-grid">
          <Card
            fold="modules-create"
            title="新建一个模块"
            desc="从模板建一个能直接跑的例子（关键词自动回复 + 一个命令 + 一个工具），在它上面改。id 用小写英文，比如 weather。想改内置的本事，用下面内置模块那一行的「复制一份来改」。"
          >
            <div className="ab-flex">
              <input className="ab-input ab-input-mid" placeholder="id，如 weather" value={newId} onChange={(e) => setNewId(e.target.value.toLowerCase())} />
              <input className="ab-input" placeholder="名字，如 查天气" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <Btn kind="primary" small={true} disabled={!newId.trim()} onClick={create}>新建</Btn>
            </div>
          </Card>
          <Simulate toast={toast} />
        </div>
      </details>
    </div>
  )
}
