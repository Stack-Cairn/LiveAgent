// 删除带子会话的会话：问“只删除此会话 / 连同子会话一起删除 / 取消”。一起删时按先子后父的
// 顺序逐个删；遇到运行中的子会话先停止，停不下或删除失败就停在那里，说明已删和未删的数量，
// 父会话不删。

// Registers the child-session dialog texts before the sidebar renders them.
import "@liveagent/ui/i18n/namespaces/childSessions";
import { useConfirmDialog } from "@liveagent/ui/components/ui/confirm-dialog";
import { useLocale } from "@liveagent/ui/i18n/index";
import type {
  SidebarBatchDeleteOptions,
  SidebarBatchDeleteResult,
} from "@liveagent/ui/lib/sidebar/batchDelete";
import { useCallback, useRef } from "react";
import { deleteOrder } from "../../lib/sidebar/families";
import type { SidebarConversation } from "../../lib/sidebar/types";

/** "only": delete just the chosen conversations; false: cancelled. */
export type SidebarFamilyDeleteChoice = "only" | "withChildren" | false;

export type SidebarFamilyDeleteParams = {
  items: readonly SidebarConversation[];
  /** Running here or in another process (externalRun); such a child is stopped first. */
  isRunning: (id: string) => boolean;
  /** The sidebar's batch delete; called with one ID at a time to keep the order. */
  deleteConversations: (
    ids: readonly string[],
    options?: SidebarBatchDeleteOptions,
  ) => Promise<SidebarBatchDeleteResult>;
  /** Resolves true once the run has ended; without it a running child stops the delete. */
  stopConversation?: (id: string) => Promise<boolean>;
};

export function useSidebarFamilyDelete(params: SidebarFamilyDeleteParams) {
  const { t } = useLocale();
  const latest = useRef(params);
  latest.current = params;
  const { choose: chooseDialog, dialog } = useConfirmDialog();

  /** Descendants of `ids` that are not themselves among `ids`. */
  const descendantCount = useCallback((ids: readonly string[]) => {
    const chosen = new Set(ids);
    return deleteOrder(latest.current.items, ids).filter((id) => !chosen.has(id)).length;
  }, []);

  const choose = useCallback(
    async (ids: readonly string[]): Promise<SidebarFamilyDeleteChoice> => {
      const count = String(descendantCount(ids));
      const single =
        ids.length === 1 ? latest.current.items.find((item) => item.id === ids[0]) : undefined;
      const choice = await chooseDialog({
        title: t("chat.childSessions.delete.title"),
        description: single
          ? t("chat.childSessions.delete.body")
              .replace("{title}", single.title)
              .replace("{count}", count)
          : t("chat.childSessions.delete.bulkBody").replace("{count}", count),
        secondaryConfirmLabel: t(
          single ? "chat.childSessions.delete.onlyThis" : "chat.childSessions.delete.onlySelected",
        ),
        confirmLabel: t("chat.childSessions.delete.withChildren").replace("{count}", count),
        cancelLabel: t("chat.childSessions.delete.cancel"),
        closeLabel: t("chat.childSessions.delete.cancel"),
      });
      return choice === "secondary" ? "only" : choice === "confirm" ? "withChildren" : false;
    },
    [chooseDialog, descendantCount, t],
  );

  const report = useCallback(
    (failure: string | null, deleted: number, remaining: number) => {
      const summary = t("chat.childSessions.delete.interrupted")
        .replace("{deleted}", String(deleted))
        .replace("{remaining}", String(remaining));
      void chooseDialog({
        title: t("chat.childSessions.delete.interruptedTitle"),
        description: failure ? `${failure} ${summary}` : summary,
        confirmLabel: t("chat.childSessions.delete.ok"),
        cancelLabel: t("chat.childSessions.delete.ok"),
        hideCancel: true,
        tone: "default",
      });
    },
    [chooseDialog, t],
  );

  /** Deletes `ids` and every descendant, children first; stops at the first one left behind. */
  const deleteWithChildren = useCallback(
    async (
      ids: readonly string[],
      options?: SidebarBatchDeleteOptions,
    ): Promise<SidebarBatchDeleteResult> => {
      const order = deleteOrder(latest.current.items, ids);
      const deletedIds: string[] = [];
      for (const [index, id] of order.entries()) {
        if (options?.shouldStop?.() === true) {
          return { deletedIds, failedIds: [], skippedIds: order.slice(index) };
        }
        const current = latest.current;
        let failure: string | null = null;
        if (current.isRunning(id) && !(await current.stopConversation?.(id).catch(() => false))) {
          const title = current.items.find((item) => item.id === id)?.title ?? id;
          failure = t("chat.childSessions.delete.stopFailed").replace("{title}", title);
        } else {
          const result = await current.deleteConversations([id]).catch(() => null);
          if (result?.deletedIds.includes(id)) {
            deletedIds.push(id);
            continue;
          }
        }
        // A parent is never deleted while one of its descendants is left behind.
        report(failure, deletedIds.length, order.length - deletedIds.length);
        return { deletedIds, failedIds: [id], skippedIds: order.slice(index + 1) };
      }
      return { deletedIds, failedIds: [], skippedIds: [] };
    },
    [report, t],
  );

  /**
   * Row delete: a conversation with descendants opens the family dialog and returns true;
   * otherwise returns false and the caller keeps its inline confirmation.
   */
  const request = useCallback(
    (id: string, deleteOnlyThis: (id: string) => void) => {
      if (descendantCount([id]) === 0) return false;
      void choose([id]).then((choice) => {
        if (choice === "only") deleteOnlyThis(id);
        else if (choice === "withChildren") void deleteWithChildren([id]);
      });
      return true;
    },
    [choose, deleteWithChildren, descendantCount],
  );

  return { descendantCount, choose, deleteWithChildren, request, dialog };
}
