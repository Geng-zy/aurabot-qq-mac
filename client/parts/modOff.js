    function ModOff({ name, go }) {
      return h(Card, { title: name }, h(Empty, {
        icon: '🧩', title: '「' + name + '」模块关着',
        text: '这一页的内容由「' + name + '」模块提供；打开它以后设置会出现在这里，聊天里对应的能力也一起恢复。',
        action: go ? '去模块管理' : undefined,
        onAction: go ? () => go('modules') : undefined,
      }))
    }
