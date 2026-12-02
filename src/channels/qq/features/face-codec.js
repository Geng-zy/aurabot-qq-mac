// QQ 系统表情编解码：<face:名字> ↔ face id，以及文本到消息段。
import { createFaces, textToSegments, stripFaceTags } from '../faces.js'

/** @param {{ call: (action: string, params?: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<unknown>, log: import('../../../../types/aurabot-core.d.ts').Logger }} deps */
export function createFaceCodec({ call, log }) {
  const faces = createFaces({ onebot: { call }, log })
  return {
    faces,
    /** @param {string} text */
    textSegments: (text, withFaces = true) => (withFaces ? textToSegments(text, faces.idOf) : [{ type: 'text', data: { text: stripFaceTags(text) } }]),
  }
}
