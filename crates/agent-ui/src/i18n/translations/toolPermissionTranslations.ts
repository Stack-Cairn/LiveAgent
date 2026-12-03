/** Tool approvals and permission outcomes shown in chat. */
export const TOOL_PERMISSION_TRANSLATIONS = {
  "zh-CN": {
    "chat.tool.denied": "已拒绝",
    "chat.toolApproval.source": "来自子会话 · {source}",
  },
  "en-US": {
    "chat.tool.denied": "Denied",
    "chat.toolApproval.source": "From child conversation · {source}",
  },
} as const satisfies Record<"zh-CN" | "en-US", Record<string, string>>;
