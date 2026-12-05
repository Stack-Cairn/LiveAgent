// The roles page (a workbench hub): its header, empty state, cards, card menu, adding the preset
// roles and the save outcome. Only the lazily loaded page imports this file, so these texts stay
// out of the startup bundle. The preset roles' own names and prompts are in lib/roles/presetRoles.
import { registerTranslations } from "../hostTranslations";

registerTranslations({
  "zh-CN": {
    "rolesPage.subtitle":
      "点卡片编辑职位；卡片右上角的菜单里也能编辑，还可以启用、停用、删除，或用它开新会话。",
    "rolesPage.more": "更多操作",
    "rolesPage.addPresets": "添加预置职位",
    "rolesPage.emptyBody":
      "职位给会话定好名字、职责、提示词和权限。新会话发第一条消息前选一个职位，这个会话就按它工作。可以自己新建，也可以先添加一组预置职位再按需修改。",
    "rolesPage.unsupported": "当前连接的后端不支持职位，这里的职位不能查看或修改。",
    "rolesPage.followSession": "跟随会话",
    "rolesPage.disabled": "已停用",
    "rolesPage.saving": "保存中…",
    "rolesPage.cardActions": "“{name}”的操作",
    "rolesPage.edit": "编辑职位“{name}”",
    "rolesPage.start": "用它开新会话",
    "rolesPage.startDisabled": "职位已停用，启用后才能用它开会话",
    "rolesPage.startSaving": "职位还在保存，保存完成后再开会话",
    "rolesPage.presetsAdded": "已添加 {count} 个预置职位：{names}",
    "rolesPage.listSeparator": "、",
    "rolesPage.presetsNone": "预置职位都已在列表里，没有需要添加的。",
    "rolesPage.presetsOverLimit":
      "没有添加：再加 {count} 个预置职位会超过 {limit} 个职位的上限。先删掉一些职位再添加。",
    "rolesPage.saveFailed": "没有保存成功，列表已按后端的职位表恢复。原因：{reason}",
    "rolesPage.saveUnconfirmed":
      "改动已发给桌面端，但桌面端还没有确认写入后端。桌面端确认后这里会更新；它离线时改动可能没有保存。",
    "rolesPage.dismiss": "关闭",
  },
  "en-US": {
    "rolesPage.subtitle":
      "Click a card to edit the role. The menu in its corner also edits it, enables, disables or deletes it, or starts a conversation with it.",
    "rolesPage.more": "More actions",
    "rolesPage.addPresets": "Add preset roles",
    "rolesPage.emptyBody":
      "A role gives a session its name, duties, prompt and permissions. Pick a role in a new session before its first message and the session works as that role. Create your own, or add a set of preset roles and adjust them.",
    "rolesPage.unsupported":
      "The connected backend has no roles, so roles cannot be viewed or changed here.",
    "rolesPage.followSession": "Follows the session",
    "rolesPage.disabled": "Disabled",
    "rolesPage.saving": "Saving…",
    "rolesPage.cardActions": "Actions for “{name}”",
    "rolesPage.edit": "Edit the role “{name}”",
    "rolesPage.start": "Start a conversation with it",
    "rolesPage.startDisabled": "The role is disabled; enable it to start a conversation with it",
    "rolesPage.startSaving": "The role is still being saved; start a conversation once it is saved",
    "rolesPage.presetsAdded": "Added {count} preset roles: {names}",
    "rolesPage.listSeparator": ", ",
    "rolesPage.presetsNone": "All preset roles are already in the list; there is nothing to add.",
    "rolesPage.presetsOverLimit":
      "Nothing was added: {count} more preset roles would go over the limit of {limit} roles. Delete some roles first.",
    "rolesPage.saveFailed":
      "The change was not saved; the list was restored from the backend's role table. Reason: {reason}",
    "rolesPage.saveUnconfirmed":
      "The change was sent to the desktop, which has not confirmed writing it to the backend yet. This updates once it does; while the desktop is offline the change may not be saved.",
    "rolesPage.dismiss": "Dismiss",
  },
});
