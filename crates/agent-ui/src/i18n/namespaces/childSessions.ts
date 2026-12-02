// Child sessions: starting one, folding a family, the hint on a child whose parent is not
// listed, deleting a parent that has children, and the child sessions the model starts (its
// suggestion card, the card of its call, the task message and the limit setting). The modules
// that render these messages import this file, which registers both locales before they render.
import { registerTranslations } from "../hostTranslations";

registerTranslations({
  "zh-CN": {
    // 内置指令 /child 的说明；通用表已到行数上限，放在这里。
    "chat.commands.builtin.child.description": "在当前对话下开一个子会话",
    "chat.childSessions.start": "开子会话",
    "chat.childSessions.startTitle": "在这个会话下开一个子会话",
    "chat.childSessions.collapse": "折叠子会话",
    "chat.childSessions.expand": "展开 {count} 个子会话",
    "chat.childSessions.expandChildren": "展开子会话",
    "chat.childSessions.parentMissing": "父会话不在列表中",
    "chat.childSessions.parentMissingTitle": "父会话可能在其他页、已归档或已删除",
    "chat.childSessions.delete.title": "删除带子会话的会话",
    "chat.childSessions.delete.body":
      "“{title}”下有 {count} 个子会话。只删除此会话时，子会话保留，显示为父会话不在列表中。",
    "chat.childSessions.delete.bulkBody":
      "选中的会话下共有 {count} 个子会话。只删除选中的会话时，子会话保留。",
    "chat.childSessions.delete.onlyThis": "只删除此会话",
    "chat.childSessions.delete.onlySelected": "只删除选中的会话",
    "chat.childSessions.delete.withChildren": "连同 {count} 个子会话一起删除",
    "chat.childSessions.delete.cancel": "取消",
    "chat.childSessions.delete.interruptedTitle": "删除没有完成",
    "chat.childSessions.delete.interrupted":
      "删除在中途停下：已删除 {deleted} 个，{remaining} 个未删除。父会话没有删除。",
    "chat.childSessions.delete.ok": "知道了",
    "chat.childSessions.delete.stopFailed": "“{title}”正在运行且无法停止，已停止删除。",
    "chat.childSessions.unavailable.unsupported": "当前后端版本不支持子会话，请更新 K-brain。",
    "chat.childSessions.unavailable.noSession": "这个会话还没有发过消息，发一条后才能开子会话。",
    "chat.childSessions.unavailable.maxDepth": "子会话最多 3 层，这一层不能再往下开。",
    "chat.childSessions.unavailable.pending": "这个会话还在保存，稍后再试。",
    "chat.childSessions.modelBadge": "模型开的子会话",
    "chat.childSessions.suggest.heading": "模型建议开一个子会话",
    "chat.childSessions.suggest.reason": "理由：{reason}",
    "chat.childSessions.suggest.brief": "任务说明",
    "chat.childSessions.suggest.start": "开启",
    "chat.childSessions.suggest.doHere": "在本会话做",
    "chat.childSessions.suggest.decline": "不做",
    "chat.childSessions.showMore": "展开",
    "chat.childSessions.showLess": "收起",
    "chat.childSessions.card.label": "子会话",
    "chat.childSessions.card.starting": "正在开启",
    "chat.childSessions.card.running": "运行中",
    "chat.childSessions.card.awaiting": "等你处理",
    "chat.childSessions.card.finished": "已结束",
    "chat.childSessions.card.interrupted": "已中断",
    "chat.childSessions.card.notStarted": "没有开启",
    "chat.childSessions.card.open": "打开",
    "chat.childSessions.delegated.heading": "父会话交办的任务",
    "chat.childSessions.delegated.from": "来自“{title}”",
    "chat.childSessions.delegated.openParent": "打开父会话",
    "chat.childSessions.limit.title": "子会话同时运行上限",
    "chat.childSessions.limit.description":
      "模型开的子会话同时运行达到这个数后，再开新的子会话会先问你。范围 1 到 20。",
  },
  "en-US": {
    "chat.commands.builtin.child.description": "Start a child session under this conversation",
    "chat.childSessions.start": "Start child session",
    "chat.childSessions.startTitle": "Start a child session under this conversation",
    "chat.childSessions.collapse": "Collapse child sessions",
    "chat.childSessions.expand": "Expand {count} child sessions",
    "chat.childSessions.expandChildren": "Expand child sessions",
    "chat.childSessions.parentMissing": "Parent not in this list",
    "chat.childSessions.parentMissingTitle":
      "The parent may be on another page, archived or deleted",
    "chat.childSessions.delete.title": "Delete a conversation with child sessions",
    "chat.childSessions.delete.body":
      '"{title}" has {count} child sessions. If you delete only this conversation, its child sessions stay and show that their parent is not in the list.',
    "chat.childSessions.delete.bulkBody":
      "The selected conversations have {count} child sessions in total. If you delete only the selected conversations, the child sessions stay.",
    "chat.childSessions.delete.onlyThis": "Delete only this conversation",
    "chat.childSessions.delete.onlySelected": "Delete only the selected conversations",
    "chat.childSessions.delete.withChildren": "Delete with {count} child sessions",
    "chat.childSessions.delete.cancel": "Cancel",
    "chat.childSessions.delete.interruptedTitle": "Deletion not finished",
    "chat.childSessions.delete.interrupted":
      "Deletion stopped part way: {deleted} deleted, {remaining} not deleted. The parent was not deleted.",
    "chat.childSessions.delete.ok": "OK",
    "chat.childSessions.delete.stopFailed":
      '"{title}" is running and could not be stopped, so deletion stopped.',
    "chat.childSessions.unavailable.unsupported":
      "This backend version does not support child sessions. Update K-brain.",
    "chat.childSessions.unavailable.noSession":
      "This conversation has no messages yet. Send one before starting a child session.",
    "chat.childSessions.unavailable.maxDepth":
      "Child sessions go at most 3 levels deep; this one cannot have children.",
    "chat.childSessions.unavailable.pending":
      "This conversation is still being saved. Try again shortly.",
    "chat.childSessions.modelBadge": "Started by the model",
    "chat.childSessions.suggest.heading": "The model suggests a child session",
    "chat.childSessions.suggest.reason": "Why: {reason}",
    "chat.childSessions.suggest.brief": "Task",
    "chat.childSessions.suggest.start": "Start",
    "chat.childSessions.suggest.doHere": "Do it here",
    "chat.childSessions.suggest.decline": "Skip",
    "chat.childSessions.showMore": "Show more",
    "chat.childSessions.showLess": "Show less",
    "chat.childSessions.card.label": "Child session",
    "chat.childSessions.card.starting": "Starting",
    "chat.childSessions.card.running": "Running",
    "chat.childSessions.card.awaiting": "Needs you",
    "chat.childSessions.card.finished": "Finished",
    "chat.childSessions.card.interrupted": "Interrupted",
    "chat.childSessions.card.notStarted": "Not started",
    "chat.childSessions.card.open": "Open",
    "chat.childSessions.delegated.heading": "Task from the parent conversation",
    "chat.childSessions.delegated.from": 'From "{title}"',
    "chat.childSessions.delegated.openParent": "Open parent",
    "chat.childSessions.limit.title": "Running child sessions limit",
    "chat.childSessions.limit.description":
      "Once this many child sessions started by the model are running, a new one asks you first. 1 to 20.",
  },
});
