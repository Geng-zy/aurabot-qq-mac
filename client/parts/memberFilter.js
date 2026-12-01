    function MemberFilter({ draft, setDraft }) {
      const value = draft.memberFilter || { enabled: true, rules: [] }
      const rules = Array.isArray(value.rules) ? value.rules : []
      const [input, setInput] = useState('')
      const [selected, setSelected] = useState('')
      const current = rules.find((r) => r.userId === selected) || rules[0] || null
      const qq = input.trim()
      const saveRules = (next) => setDraft(setPath(draft, 'memberFilter', { ...value, rules: next }))
      const change = (patch) => saveRules(rules.map((r) => (r.userId === current.userId ? { ...r, ...patch } : r)))
      const valid = /^[1-9]\d{4,11}$/.test(qq) && qq !== String(draft.ownerQQ)
      return h(Card, {
        fold: 'qq-member-filter',
        title: '成员触发限制',
        right: h(Switch, { title: '启用成员限制', on: value.enabled, onChange: (enabled) => setDraft(setPath(draft, 'memberFilter', { ...value, enabled })) }),
        desc: '限制哪些群成员能触发回复（包括 @、引用、戳一戳和模块指令）。私聊和管理员不受影响。',
      },
        !value.enabled ? h('p', { className: 'ab-note warn' }, '名单已暂停，下面的规则暂不生效。') : null,
        h('div', { className: 'ab-flex', style: { marginBottom: 12 } },
          h('input', { className: 'ab-input', 'aria-label': '添加受限的 QQ 号', inputMode: 'numeric', placeholder: '输入一个 QQ 号', value: input, onChange: (e) => setInput(e.target.value) }),
          h(Btn, {
            small: true,
            disabled: !valid || (rules.length >= 100 && !rules.some((r) => r.userId === qq)),
            onClick: () => {
              if (!rules.some((r) => r.userId === qq)) saveRules([...rules, { userId: qq, scope: 'groups', groups: [], mode: 'observe' }])
              setSelected(qq); setInput('')
            },
          }, rules.some((r) => r.userId === qq) ? '查看' : '添加')),
        qq && !valid ? h('p', { className: 'ab-note warn' }, qq === String(draft.ownerQQ) ? '管理员不会被屏蔽，无需添加。' : '请填一个 5～12 位数字 QQ 号。') : null,
        rules.length ? h('div', { className: 'ab-psec-add' }, rules.map((r) => h('button', {
          key: r.userId,
          type: 'button',
          className: cx('ab-chip', current && current.userId === r.userId && 'on'),
          onClick: () => setSelected(r.userId),
        }, r.userId, h('span', { className: 'n' }, r.scope === 'all' ? '所有群' : r.groups.length ? r.groups.length + ' 个群' : '待选群')))) : null,
        !current ? h('p', { className: 'ab-muted' }, '名单为空，没有按 QQ 号限制任何人。') : h('div', { key: current.userId, style: { marginTop: 16 } },
          h('div', { className: 'ab-flex' }, h('b', null, 'QQ ' + current.userId), h('div', { className: 'ab-spacer' }),
            h(Btn, { small: true, kind: 'ghost', onClick: () => saveRules(rules.filter((r) => r.userId !== current.userId)) }, '移出名单')),
          current.userId === String(draft.ownerQQ) ? h('p', { className: 'ab-note' }, '这是当前管理员，规则不会拦截此人。') : null,
          h(Row, { label: '限制方式', hint: current.mode === 'observe' ? '不能主动触发；别人提问时，仍可看到他的文字和图片。' : '不触发，也不把新消息加入聊天背景。' },
            h(Select, {
              ariaLabel: 'QQ ' + current.userId + ' 限制方式',
              value: current.mode || 'ignore',
              options: [{ value: 'observe', label: '仅禁止触发' }, { value: 'ignore', label: '完全忽略' }],
              onChange: (mode) => change({ mode }),
            })),
          h(Row, { label: '生效群聊' },
            h(Select, {
              ariaLabel: 'QQ ' + current.userId + ' 限制范围',
              value: current.scope,
              options: [{ value: 'groups', label: '仅指定群' }, { value: 'all', label: '所有群（含以后加入的群）' }],
              onChange: (scope) => change({ scope }),
            })),
          current.scope === 'groups' ? h(Row, { label: '指定群号', hint: '一行一个，也可用逗号分隔。留空不生效，不会自动变成所有群。' },
            h(ListArea, { value: current.groups, numbers: true, placeholder: '填写要生效的群号', onChange: (groups) => change({ groups }) })) : null,
        ),
      )
    }
