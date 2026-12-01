import React, { useEffect, useState } from 'react'
import { errMsg, type ApiResponse, type AurabotConfig, type DraftSetter, type LocalScriptItem, type LocalStatusResponse } from '../types'
import { clipboard, get, post } from '../lib/api'
import { cx, type ToastFn } from '../lib/format'
import { Btn, Card, Row } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { notify, useField } from '../components/FormKit'

export function LocalApi({ draft, setDraft, toast, slot }: { draft: AurabotConfig; setDraft: DraftSetter; toast: ToastFn; slot?: string }) {
  const f = useField(draft, setDraft)
  const [st, setSt] = useState<ApiResponse<LocalStatusResponse> | null>(null)
  const [busy, setBusy] = useState('')
  const [img, setImg] = useState('')
  const [loadErr, setLoadErr] = useState('')
  const load = () => get<LocalStatusResponse>('/local/status').then((r) => {
    if (r && r.ok !== false) { setSt(r); setLoadErr('') } else { setSt(null); setLoadErr(r?.message || '读不到本地接口状态') }
  }).catch((e: unknown) => setLoadErr('连不上插件：' + errMsg(e)))
  useEffect(() => { void load() }, [])
  const act = async (path: string, target: string, label: string) => {
    setBusy(target + label)
    try {
      const r = await post<{ image?: string }>(path, { slot: target })
      notify(toast, r)
      if (r.image) setImg(r.image)
      await load()
    } catch (error: unknown) { toast(errMsg(error), 'err') } finally { setBusy('') }
  }
  if (loadErr) return <div className="ab-grid"><ErrorBlock title="读不到本地接口状态" message={loadErr} hint="脚本放在数据目录 local/，改完即生效。" onRetry={load} /></div>
  const items: LocalScriptItem[] = st ? (st.list || []).filter((x) => !slot || x.slot === slot) : []
  return (
    <div className="ab-grid">
      {slot === 'video' ? <Card title="本地视频脚本" desc="生成视频需要可用的本机服务和接入脚本。" /> : slot ? null : (
        <Card title="本地接口" desc="想用自己电脑上的模型或服务（GPT-SoVITS 语音、SD WebUI / ComfyUI 画图、自己训练的 so-vits-svc 音色、本地语音识别……）？在这里生成一个脚本模板，照注释改，或者点「复制给 DSH」粘给 DSH，让它帮你改。脚本放在插件数据目录的 local 文件夹里，插件升级不会覆盖；改完保存就生效，不用重启。每一项要打开开关才会用，出错时语音和识别会自动退回内置方式。">
          <div className="ab-flex">
            <code className="ab-small ab-code-path">{st ? st.dir : '…'}</code>
            <Btn small={true} onClick={() => post('/local/open').then((r) => toast(r.message))}>打开文件夹</Btn>
          </div>
          <Row label="ffmpeg 路径" hint="语音转换与图片处理共用，留空时自动查找">{f.text('local.ffmpegPath', { placeholder: '/opt/homebrew/bin/ffmpeg' })}</Row>
        </Card>
      )}
      {!st ? <Skeleton kind="row" rows={3} label="正在读本地接口" />
        : items.length === 0 ? <Empty icon="🧰" title="还没有本地脚本" text="语音、生图、翻唱换声、语音识别都能换成自己电脑上的模型：在这一页生成带示例的脚本，放进数据目录 local/ 后立刻生效。" />
        : items.map((x) => (
          <Card key={x.slot} title={x.title + '（' + x.file + '）'} right={f.sw('local.' + x.slot)}>
            <div className="ab-flex ab-mb-2">
              <span className={cx('ab-small', x.active ? 'ab-ok-text' : 'ab-muted')}>
                {x.active ? '● 正在由本地脚本接管' : !x.exists ? '还没有这个脚本' : x.exists && !x.approved ? '脚本还没确认（不会执行）' : !x.enabled ? '脚本已经有了，开关没开（用内置方式）' : '用内置方式'}
              </span>
              {x.last ? <span className={cx('ab-small', x.last.ok ? 'ab-ok-text' : 'ab-err-text')}>{' · 上次' + (x.last.ok ? '成功，' + (x.last.message || '') : '出错：' + (x.last.message || ''))}</span> : null}
            </div>
            <div className="ab-flex">
              {x.exists
                ? (x.approved ? null : <Btn small={true} kind="primary" disabled={!!busy} onClick={() => act('/local/trust', x.slot, 't')}>确认这个脚本</Btn>)
                : <Btn small={true} kind="primary" disabled={!!busy} onClick={() => act('/local/template', x.slot, 't')}>生成模板</Btn>}
              <Btn small={true} onClick={() => { void clipboard(x.prompt || '').then(() => toast('修改提示词复制好了，粘给 DSH，再把【】里那句换成你的情况', 'ok'), () => toast('复制失败，手动选中复制吧', 'err')) }}>复制给 DSH</Btn>
              {x.exists && (x.slot === 'tts' || x.slot === 'image') ? (
                <Btn small={true} disabled={!!busy} onClick={() => act('/local/test', x.slot, 'x')}>{busy === x.slot + 'x' ? '正在试…' : '试一下'}</Btn>
              ) : null}
            </div>
            {x.slot === 'video' ? <Row label="最多等多久" hint="生视频很慢，超过这个时间算失败">{f.num('local.videoTimeoutMin', { min: 1 })}<span className="ab-muted">分钟</span></Row> : null}
            {x.slot === 'image' && img ? <img className="ab-img-preview ab-mt-3" src={'data:image/png;base64,' + img} alt="本地生图脚本测试" /> : null}
          </Card>
        ))}
    </div>
  )
}
