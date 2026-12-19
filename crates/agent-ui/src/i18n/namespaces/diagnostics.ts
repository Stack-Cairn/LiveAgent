// Diagnostics export.
// Only modules of lazily loaded features render these messages; each of them
// imports this file, which registers both locales before the module renders.
import { registerTranslations } from "../hostTranslations";

registerTranslations({
  "zh-CN": {
    "onboarding.reopenAction": "打开引导",
    "diagnostics.title": "导出诊断信息",
    "diagnostics.description":
      "生成一个用于反馈问题的 zip 包。保存前可以展开每个文件检查内容；密钥、对话内容和文件内容不会被包含。",
    "diagnostics.collecting": "正在收集诊断信息…",
    "diagnostics.collectFailed": "收集诊断信息失败：{error}",
    "diagnostics.files": "包含的文件",
    "diagnostics.fileCount": "{count} 个文件，共 {size}",
    "diagnostics.filesHint": "点击文件可查看将要导出的内容。",
    "diagnostics.fileEmpty": "（空文件）",
    "diagnostics.fileClippedHead":
      "预览只显示开头的 {shown}，完整内容（{total}）在保存的诊断包里。",
    "diagnostics.fileClippedTail":
      "预览只显示末尾的 {shown}，完整内容（{total}）在保存的诊断包里。",
    "diagnostics.redactions": "已移除的内容",
    "diagnostics.redactionsNone": "未发现需要移除的敏感内容。",
    "diagnostics.redactionsTotal": "共移除 {count} 处",
    "diagnostics.excluded":
      "始终不包含：API Key、令牌、Cookie、认证请求头、密码、SSH 密钥与主机凭据、对话消息、提示词和文件内容。主目录显示为 ~。",
    "diagnostics.redaction.privateKey": "私钥",
    "diagnostics.redaction.authHeader": "认证请求头",
    "diagnostics.redaction.cookie": "Cookie",
    "diagnostics.redaction.urlCredential": "URL 中的账号密码",
    "diagnostics.redaction.urlSecretParam": "URL 中的密钥参数",
    "diagnostics.redaction.secretAssignment": "环境变量与参数中的密钥",
    "diagnostics.redaction.apiKey": "API Key",
    "diagnostics.redaction.jwt": "JWT 令牌",
    "diagnostics.redaction.highEntropy": "疑似令牌的字符串",
    "diagnostics.redaction.email": "邮箱地址",
    "diagnostics.redaction.homePath": "主目录路径",
    "diagnostics.redaction.secretField": "密钥字段",
    "diagnostics.redaction.contentField": "消息与内容字段",
    "diagnostics.saving": "正在保存…",
    "diagnostics.saved": "诊断包已保存",
    "diagnostics.saveFailed": "保存失败：{error}",
    "diagnostics.copySummary": "复制摘要",
    "diagnostics.summaryCopied": "摘要已复制",
    "diagnostics.copyFailed": "复制失败",
    "diagnostics.exportAction": "导出…",
  },
  "en-US": {
    "onboarding.reopenAction": "Open guide",
    "diagnostics.title": "Export diagnostics",
    "diagnostics.description":
      "Builds a zip for bug reports. Open any file to review it before saving; keys, conversations and file contents are never included.",
    "diagnostics.collecting": "Collecting diagnostics…",
    "diagnostics.collectFailed": "Could not collect diagnostics: {error}",
    "diagnostics.files": "Included files",
    "diagnostics.fileCount": "{count} files, {size} in total",
    "diagnostics.filesHint": "Select a file to see what will be exported.",
    "diagnostics.fileEmpty": "(empty file)",
    "diagnostics.fileClippedHead":
      "The preview shows the first {shown}. The saved bundle has the whole file ({total}).",
    "diagnostics.fileClippedTail":
      "The preview shows the last {shown}. The saved bundle has the whole file ({total}).",
    "diagnostics.redactions": "Removed content",
    "diagnostics.redactionsNone": "Nothing sensitive was found to remove.",
    "diagnostics.redactionsTotal": "{count} items removed",
    "diagnostics.excluded":
      "Never included: API keys, tokens, cookies, auth headers, passwords, SSH keys and host credentials, conversation messages, prompts and file contents. Home folders are shown as ~.",
    "diagnostics.redaction.privateKey": "Private keys",
    "diagnostics.redaction.authHeader": "Auth headers",
    "diagnostics.redaction.cookie": "Cookies",
    "diagnostics.redaction.urlCredential": "Credentials in URLs",
    "diagnostics.redaction.urlSecretParam": "Secret URL parameters",
    "diagnostics.redaction.secretAssignment": "Secrets in env vars and arguments",
    "diagnostics.redaction.apiKey": "API keys",
    "diagnostics.redaction.jwt": "JWT tokens",
    "diagnostics.redaction.highEntropy": "Token-like strings",
    "diagnostics.redaction.email": "Email addresses",
    "diagnostics.redaction.homePath": "Home folder paths",
    "diagnostics.redaction.secretField": "Secret fields",
    "diagnostics.redaction.contentField": "Message and content fields",
    "diagnostics.saving": "Saving…",
    "diagnostics.saved": "Diagnostics saved",
    "diagnostics.saveFailed": "Could not save: {error}",
    "diagnostics.copySummary": "Copy summary",
    "diagnostics.summaryCopied": "Summary copied",
    "diagnostics.copyFailed": "Copy failed",
    "diagnostics.exportAction": "Export…",
  },
});
