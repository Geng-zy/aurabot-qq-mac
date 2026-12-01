    // ---------------- 面板路由元数据 ----------------
    // 文件名 zz 前缀把这份文件排在所有页面片段之后：TAB_CONTENT 在模块求值期就要拿到
    // Overview/MindNow/… 这些组件，位置必须靠后。原来是塞在 wizard.js 尾部，与向导无关。
    const TAB_CONTENT = {
      overview: Overview, now: MindNow, mood: Mood, knowledge: Knowledge, persona: MindPeople, inner: MindInner, selfmind: Identity, mindsettings: MindSettings, platforms: Platforms,
      connect: Connect, group: Group, model: Model, asr: Asr, access: Access, diary: Diary,
      voice: Voice, stickers: Stickers, imagegen: ImageGen, song: Song, video: LocalApi,
      logs: Logs, backup: Backup, security: Security, browser: Browser, local: LocalApi, about: About,
      modules: Modules, market: Market,
    }
    const moduleSearchText = (m) => [m.description, ...(m.settings || []).flatMap((s) => [s.label, s.key, s.hint])].filter(Boolean).join(' ')
    const TAB_KEYS = {
      connect: ['platforms', 'snowluma', 'botQQ', 'workspaceDir'], platforms: ['platforms'], access: ['platforms', 'ownerQQ', 'ownerName', 'ownerLevel', 'freedom', 'approvalNotify', 'notice', 'approvalViaQQ', 'qqApi', 'longTasks', 'profilePerms', 'allow', 'drawAllow', 'subagentBackground', 'files', 'group.ownerTools', 'group.ownerToolsGroups'],
      group: ['group.wakeWords', 'group.mustMaxPerHour', 'group.ignoreAtOthers', 'group.crossRead', 'group.engagedMax', 'group.burstMax', 'group.burstWindowSec', 'group.cooldownSec', 'group.minRecentMessages', 'group.activeWindowSec', 'group.overrides', 'merge', 'memberFilter', 'titleFilter', 'chat'],
      model: ['model', 'chatModels'], voice: ['voice'], asr: ['voice.asr', 'voice.asrApi'], stickers: ['stickers'],
      imagegen: ['imageGen', 'local'], diary: ['diary', 'qzoneSocial'], mood: ['mind', 'memory'], song: ['song'],
      local: ['local'], video: ['local'], browser: ['browser'], security: ['security'], modules: ['modules', 'safeMode'],
    }
