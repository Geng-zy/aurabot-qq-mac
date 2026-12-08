// 交给她之前，往这一轮的内容里补两段「上下文备注」，都在读后即删：
//   1) 这个聊天刚才发生的事（撤回、禁言、进群……），只是记录，不要求逐条回应；
//   2) 她之前在别处安排下、已经在这里发出去的话（带时间），免得她重复或前后矛盾。
// 另加一条「管理员正在叫你」的回应要求。从 chat/hub.js 拆出（2026-11-30 R3 第十刀）。

/**
 * @param {{
 *   content: Array<{ type: string, text?: string } & Record<string, unknown>>,
 *   chatId: string,
 *   noticesFor: Map<string, string[]>,
 *   saidElsewhere: Map<string, Array<{ at: number, text: string }>>,
 *   mustReply?: boolean,
 * }} o
 */
export function applyContextNotes({ content, chatId, noticesFor, saidElsewhere, mustReply }) {
    const happened = noticesFor.get(chatId)
    if (happened?.length) {
      noticesFor.delete(chatId)
      content = [{ type: 'text', text: `【这个聊天刚才发生的事，只是记录，不用逐条回应】\n${happened.join('\n')}\n` }, ...content]
    }
    const earlier = saidElsewhere.get(chatId)
    if (earlier?.length) {
      saidElsewhere.delete(chatId)
      const lines = earlier.map((x) => `${new Date(x.at).toTimeString().slice(0, 5)} 你：${x.text}`)
      content = [{ type: 'text', text: `【你之前在这个聊天里主动说过（是在别处安排下发的，这里的人都看到了）】\n${lines.join('\n')}\n` }, ...content]
    }
  if (mustReply) content = [...content, { type: 'text', text: '【本轮回应要求】管理员正在叫你。请给他一条简短的正文回应；需要确认时问一句。' }]
  return content
}
