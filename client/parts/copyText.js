    // 复制到剪贴板并给一句反馈：面板里五处「复制给 DSH / 复制教程」共用。
    const copy = (text, toast, msg) => {
      Promise.resolve().then(() => clipboard(text)).then(() => { if (msg) toast(msg, 'ok') }, () => toast('复制失败，手动选中复制吧', 'err'))
    }
