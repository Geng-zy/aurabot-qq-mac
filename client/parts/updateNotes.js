    function UpdateNotes({ st }) {
      const [notes, setNotes] = useState(null)
      useEffect(() => {
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        let seen = null
        try { seen = localStorage.getItem('aurabot.seenVersion') } catch (e) {}
        if (seen && seen !== st.version) {
          get('/changelog', { signal: controller?.signal }).then((r) => {
            if (!r?.aborted && r?.notes) setNotes(r.notes)
          })
        } else if (!seen) { try { localStorage.setItem('aurabot.seenVersion', st.version) } catch (e) {} }
        return () => controller?.abort()
      }, [st.version])
      const dismiss = () => { try { localStorage.setItem('aurabot.seenVersion', st.version) } catch (e) {} setNotes(null) }
      return notes ? h('div', { className: 'ab-note' },
        h('div', { className: 'ab-flex' }, h('b', null, '已更新到 v' + st.version), h('div', { className: 'ab-spacer' }), h(Btn, { small: true, kind: 'ghost', onClick: dismiss }, '知道了')),
        h('div', { style: { whiteSpace: 'pre-wrap', marginTop: 6 } }, notes)) : null
    }
