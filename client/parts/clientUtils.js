    // 面板里几个「到处都要、但谁都不该拥有」的小工具。文件名排在最前几份之后、
    // 使用方（overview / persona / runControls）之前，保证模块求值期也能用。
    const runMode = (cfg) => cfg.debug ? '调试模式' : cfg.dryRun ? '试运行' : '正式模式'
    const personaDraftKey = (id) => 'aurabot.persona.draft.' + id
