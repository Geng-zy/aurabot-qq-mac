    function ModuleTutorial({ toast }) {
      const [text, setText] = useState('')
      const [err, setErr] = useState('')
      const open = (e) => {
        if (!e.target.open || text) return
        get('/modules/tutorial').then((r) => (r.ok ? setText(r.text) : setErr(r.message)))
      }
      return h('details', { className: 'ab-card', onToggle: open },
        h('summary', { style: { cursor: 'pointer', fontWeight: 620 } }, '想自己写一个模块？'),
        h('p', { className: 'ab-desc', style: { marginTop: 8 } }, '从零写一个模块，或者改现有模块。不会写代码也行：复制教程给 DSH，告诉它你想要什么。'),
        h('div', { className: 'ab-flex', style: { marginBottom: 10 } },
          h(Btn, { small: true, kind: 'primary', disabled: !text, onClick: () => copy(text, toast, '写模块教程复制好了') }, '复制教程'),
          h('a', { className: 'ab-small', href: TUTORIAL_URL, target: '_blank', rel: 'noreferrer' }, '在 GitHub 上看')),
        err ? h('div', { className: 'ab-note warn' }, err) : null,
        text ? h('pre', { className: 'ab-small', style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 420, overflow: 'auto', margin: 0 } }, text) : (err ? null : h('div', { className: 'ab-small ab-muted' }, '加载中…')))
    }

    /** 模块库：逛、搜、装、更新、卸载社区模块。安装前给用户看来源和能力，能力声明不是沙箱。 */
    const TUTORIAL_URL = PROJECT_REPO + '/blob/main/docs/MODULE-TUTORIAL.md'
