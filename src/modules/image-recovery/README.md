# 图片与被拒输入上下文恢复（image-recovery）

当上游模型/网关因历史图片审核失败或整轮输入 `SensitiveContentDetected` 拒绝请求时，通过 DSH 会话日志的 `image/offload` 或 `surfaceOp: replace` 安全移除阻塞后续轮次的图片/未回答输入，同时保留原始会话记录、附件与文字历史，避免会话永久死锁。
