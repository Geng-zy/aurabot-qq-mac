// 给对方的某条消息「贴个表情」：要不要贴、贴哪个由她（心智）与配置一起决定，
// 并且和发消息走同一套闸（总开关 / 试运行 / 频率上限）。从 chat/hub.js 拆出（2026-11-30 R3 第十二刀）。

export function createReactSticker({ getConfig, log, mind, mood, channelOf, reactStamps }) {
  const REACT_POOL = ['呲牙', '偷笑', '调皮', '赞', '爱心', '笑哭', '捂脸', '玫瑰']
  async function maybeReact(msg) {
    try {
      const cfg = getConfig()
      // 贴表情也是「对外做了个动作」，必须和发消息走同一套闸（#216 review）：
      // 总开关关掉就什么都不做；试运行开着只记一笔，不真往对方消息上贴。
      if (cfg.enabled === false) return
      if (cfg.dryRun) {
        log.debug?.(`${msg.chatId}：试运行模式，不真贴表情`)
        return
      }
      if (cfg.stickers?.enabled === false || cfg.stickers?.react === false) return
      const chance = cfg.stickers?.reactChance ?? 0
      if (!(chance > 0) || !msg.messageId || msg.messageId === '0') return
      // 心智核心在：想不想贴、贴哪种由她（睡着、讨厌、正生 ta 气就不贴；按心情和这条在说什么挑）
      let wish = null
      try { wish = mind?.reactWish?.({ chatId: msg.chatId, userId: msg.userId, text: msg.text }) || null } catch {}
      if (Math.random() >= chance * (wish ? wish.scale : mood().sticker)) return
      const cap = cfg.stickers?.reactMaxPerHour ?? 10
      const ts = Date.now()
      const recent = (reactStamps.get(msg.chatId) || []).filter((t) => ts - t < 3600_000)
      if (cap <= 0 || recent.length >= cap) { reactStamps.set(msg.chatId, recent); return }
      const channel = channelOf(msg.chatId)
      const faces = channel?.caps?.react && channel.faces
      if (!faces) return
      const pool = (wish?.pool || []).filter((n) => faces.idOf(n))
      const from = pool.length ? pool : REACT_POOL
      const name = from[Math.floor(Math.random() * from.length)]
      const id = faces.idOf(name)
      if (!id) return
      // NapCat 只按位数猜类型（data length > 3 → emoji 码点，否则系统表情）：
      // 四位以上的编号（EMCode 那种）会被当成码点送出去，QQ 收下但不渲染，贴出来是空白，直接不贴。
      if (String(id).length > 3) {
        log.debug?.(`跳过「${name}」（${id}）：编号超过三位，贴出去会是空白`)
        return
      }
      await channelOf(msg.chatId).react(msg.chatId, msg.messageId, id)
      recent.push(ts)
      reactStamps.set(msg.chatId, recent)
      log.info(`${msg.chatId}：给这条消息贴了个「${name}」（${id}）${wish ? '｜' + wish.why : ''}`)
      // 贴表情也是她做过的事：记进她的经历（不发消息）
      try { mind?.said?.({ chatId: msg.chatId, message: `（给${msg.nickname || msg.userId}刚才那条消息贴了个「${name}」）`, kind: 'reaction' }) } catch {}
    } catch (error) {
      log.debug?.('贴表情失败：', error?.message || error)
    }
  }

  return maybeReact
}
