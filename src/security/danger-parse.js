// 危险命令判定用的「命令串切分」工具：token 化、去引号、取 basename、按 ; | && 分段。
// 从 security/danger-rules.js 拆出（2026-11-30 R3 第三刀）：纯字符串处理，可单独测；
// 规则表与判定逻辑仍留在 danger-rules.js。

export const TOKEN_RE = /(?:[^\s"'`]+|"(?:[^"\\]|\\.)*"|'[^']*'|`(?:[^`\\]|\\.)*`)/g

/** 去掉最外层一层引号（tokenizer 保留引号）。 @param {unknown} s */
export function unquote (s) {
  const t = String(s == null ? '' : s)
  if (t.length >= 2) {
    const a = t[0]
    if ((a === '"' || a === "'" || a === '`') && t[t.length - 1] === a) {
      const body = t.slice(1, -1)
      // 双引号里的 " 是引号转义，恢复回来再交给下一层扫描（bash -c "bash -c \"…\""）
      return a === '"' ? body.replace(/\\"/g, '"') : body
    }
  }
  return t
}

/** 命令名取 basename、转小写（兼容 /usr/bin/mkfs、C:\Windows\system32\format.exe）。 @param {unknown} s */
export function baseName (s) {
  return unquote(s).replace(/^.*[\\/]/, '').toLowerCase()
}

/** 按 shell 分隔符切段，尊重引号；不切重定向 `>`，免得 `cat x > /dev/sda` 被拆散。 @param {string} text */
export function splitSegments (text) {
  const out = []
  let cur = ''
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      cur += ch
      if (ch === '\\' && quote === '"') {
        if (i + 1 < text.length) cur += text[++i]
        continue
      }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; cur += ch; continue }
    if ('\n;|&()'.includes(ch)) { out.push(cur); cur = ''; continue }
    cur += ch
  }
  out.push(cur)
  return out
}

/** 命令前的修饰词：跳过它们继续找真正的命令。 */
export const PREFIX_WORDS = new Set(['sudo', 'doas', 'env', 'nohup', 'command', 'builtin', 'exec', 'time', 'timeout', 'nice', 'ionice', 'stdbuf', 'chrt', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{'])
export const PREFIX_ARG_FLAGS = {
  sudo: new Set(['-u', '-g', '-p', '-c', '-C', '-h', '-r', '-t', '-U', '-T', '-D', '-R']),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']),
  nice: new Set(['-n', '--adjustment']),
  ionice: new Set(['-c', '-n', '-p', '-u', '--class', '--classdata']),
  stdbuf: new Set(['-i', '-o', '-e']),
  chrt: new Set(['-p', '-P', '-T', '-D']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  time: new Set(['-f', '-o', '--format', '--output']),
}

/** tokens 里第一个「真正执行命令」的下标；跳过 sudo/env 等前缀和变量赋值。 */
