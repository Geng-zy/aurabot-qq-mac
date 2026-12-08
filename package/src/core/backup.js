// @ts-check
// 一键备份公开门面：聚合并再导出策略与保留（backup-policy）、打包与校验（backup-pack）、暂存与恢复（backup-restore）。
// 恢复不能在运行中做：插件内存里的配置和状态随时会写回去，把刚恢复的文件盖掉；
// 导入只解到 .restore/，启动时在读配置之前才原子换上，被换掉的文件挪到 backups/pre-restore-*/。

export {
  MIND_DIR,
  sessionDirName,
  pendingModules,
  setPendingModules,
  pendingRestore,
  pendingSessions,
  pruneLocalBackups,
  prunePreRestore,
  listBackups,
} from './backup-policy.js'

export {
  createBackup,
  inspectBackup,
} from './backup-pack.js'

export {
  stageRestore,
  applyPendingRestore,
  cancelRestore,
  retryPendingSessions,
  cancelPendingSessions,
  stageReceivedBackup,
} from './backup-restore.js'
