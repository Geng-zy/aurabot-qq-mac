// 会话挂载的决策：是否为管理员私聊完整权限会话、以及挂载指纹是什么。
//
// 纯函数：不读配置、不碰文件、不看时间，调用方（chat/mount.js）负责副作用。
// 约定：
//   · 只有「管理员私聊 + 完整权限 + 配置里的级别也是 full」才算完整权限会话，三者缺一不可；
//   · 指纹（key）必须把工具名、被禁工具、权限范围和模块代际都算进去，任何一个变了就整套重挂。

/**
 * @param {object} [input]
 * @param {string} [input.chatKind]       'private' | 'group' | …
 * @param {string} [input.level]          这一轮要给的权限级别（mount 的入参）
 * @param {string} [input.groupLevel]     配置里对这个聊天的级别（levelFor 的结果）
 * @param {string} [input.botQQ]        管理员会话指纹里要带机器人号
 * @param {string} [input.ownerRevision] 管理员授权版本号（换管理员后必须重挂）
 * @param {string[]} [input.denied]     会话级被禁的工具名
 * @param {string[]} [input.toolNames]  这次要挂的工具名
 * @param {number} [input.generation]   模块（重）启动代际
 * @returns {{ownerMaintenance: boolean, maintenanceKey: string, key: string}}
 */
export function planMount({
  chatKind = '', level = '', groupLevel = '',
  botQQ = '', ownerRevision = '',
  denied = [], toolNames = [], generation = 0,
} = {}) {
  const ownerMaintenance = chatKind === 'private' && level === 'full' && groupLevel === 'full'
  const maintenanceKey = ownerMaintenance ? `owner:${botQQ}:${ownerRevision}` : ''
  const key = [...toolNames].sort().join(',')
    + '|' + [...denied].join(',')
    + '|' + maintenanceKey
    + '|gen:' + generation
  return { ownerMaintenance, maintenanceKey, key }
}
