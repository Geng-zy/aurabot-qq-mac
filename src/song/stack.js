// 安装清单：两套 Python 环境各装什么（版本都在真实机器上跑通过）。
// 从 song/studio.js 抽出来，供 studio（安装链）与 separator-env（判断环境完整度）共用，避免循环依赖。

export const MAC_STACK = {
  applioExtras: ['python-ffmpeg==2.0.12'],
  // librosa 1.0 不再带 audioread，而 audio-separator 0.48 还在直接 import 它，所以显式补装
  separator: ['audio-separator[cpu]==0.48.0', 'librosa==1.0.0', 'audioread==3.1.0', 'imageio-ffmpeg==0.8.1'],
  // 语音页「安装语音组件」装的 edge-tts（2026-11-09 在 Python 3.13.18 上实测装好并念出语音）
  edgeTts: 'edge-tts==7.3.1',
}

/** Applio/.venv 运行时不需要的 WebUI / 监控 / 实时采集包（仅 RVC 离线推理不需要它们）。 */
export const APPLIO_PRUNED_PACKAGES = new Set([
  'gradio',
  'gradio-client',
  'tensorboard',
  'pypresence',
  'uvicorn',
  'fastapi',
  'sounddevice',
  'webrtcvad-wheels',
])

/**
 * 过滤 Applio `requirements.txt`，移除 WebUI / TensorBoard / Discord RPC 等非推理依赖以瘦身 `.venv`。
 * @param {string} raw
 * @returns {string}
 */
export function filterApplioRequirements(raw) {
  const lines = String(raw || '').split(/\r?\n/)
  const out = []
  let skippingContinuation = false
  for (const line of lines) {
    if (skippingContinuation) {
      skippingContinuation = /\\\s*$/.test(line)
      continue
    }
    const code = line.replace(/#.*$/, '').trim()
    if (!code) {
      out.push(line)
      continue
    }
    const pkg = code.split(/[\s[=<>~!@;]/, 1)[0].toLowerCase().replace(/_/g, '-')
    if (APPLIO_PRUNED_PACKAGES.has(pkg)) {
      skippingContinuation = /\\\s*$/.test(line)
      continue
    }
    out.push(line)
  }
  return out.join('\n')
}
