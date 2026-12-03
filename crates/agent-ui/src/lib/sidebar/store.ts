// The sidebar state store: one external store per app instance holding the
// workspace/conversation sidebar domain — conversation list, workdir
// summaries, running set, and per-row mutations. Consumed from React through
// useSidebarSelector so a store commit re-renders selector subscribers only,
// never the page-level components. Shared between agent-gui and
// agent-gateway/web; everything platform-specific arrives via SidebarBackend.
//
// Consistency policy (stale-while-revalidate):
// - a fetch failure never clears the visible list;
// - a scope switch first shows the cached slice of the new scope (syncing),
//   the skeleton appears only when nothing is cached (loading);
// - authoritative pages drop server-absent rows except pending drafts,
//   in-flight mutations, and adapter-protected ids — reconnects therefore
//   remove conversations deleted elsewhere instead of resurrecting them.

import { workspaceProjectPathKey } from "@liveagent/app/lib/settings";
import type { SidebarBackend, SidebarListPage } from "./backend";
import {
  applySidebarBackendEvent,
  mergeSidebarConversation,
  reconcileSidebarConversations,
  sortSidebarConversations,
} from "./reconcile";
import { conversationMatchesScope, filterConversationsForScope, sidebarScopeKey } from "./scope";
import type {
  SidebarBackendEvent,
  SidebarConversation,
  SidebarErrorCode,
  SidebarListStatus,
  SidebarMutationKind,
  SidebarRunningItem,
  SidebarScope,
  SidebarWorkdirSummary,
} from "./types";

const DEFAULT_PAGE_SIZE = 80;
const DEFAULT_RECONCILE_INTERVAL_MS = 60_000;
const DEFAULT_WORKDIRS_FALLBACK_MS = 300_000;
const DEFAULT_WORKDIRS_DEBOUNCE_MS = 2_000;
const DEFAULT_POSITION_LOCK_MS = 1_200;

export const WORKSPACE_HISTORY_PAGE_SIZE = 10;

export type WorkspaceHistoryState = {
  cwd: string;
  limit: number;
  requestedLimit: number;
  hasMore: boolean;
  totalCount: number;
  loading: boolean;
  loaded: boolean;
  error: string | null;
};

export type SidebarSnapshot = {
  workspaceHistory: ReadonlyMap<string, WorkspaceHistoryState>;
  revision: number;
  scopeKey: string;
  conversations: readonly SidebarConversation[];
  byId: ReadonlyMap<string, SidebarConversation>;
  totalCount: number;
  hasMore: boolean;
  listStatus: SidebarListStatus;
  isLoadingMore: boolean;
  listError: SidebarErrorCode | null;
  listErrorDetail: string | null;
  workdirs: readonly SidebarWorkdirSummary[];
  workdirActivity: ReadonlyMap<string, number>;
  runningConversationIds: ReadonlySet<string>;
  runningWorkdirPathKeys: ReadonlySet<string>;
  mutations: ReadonlyMap<string, SidebarMutationKind>;
  mutationErrors: ReadonlyMap<string, SidebarErrorCode>;
};

export type SidebarRefreshReason = "reconnect" | "interval" | "manual";
export type SidebarWorkdirsRefreshReason =
  | "initial"
  | "reconnect"
  | "delete"
  | "move"
  | "new-workdir"
  | "fallback";

export type SidebarStore = {
  getSnapshot(): SidebarSnapshot;
  subscribe(listener: () => void): () => void;
  start(): void;
  stop(): void;
  setScope(scope: SidebarScope): void;
  refresh(options?: { reason?: SidebarRefreshReason }): Promise<void>;
  loadMore(): Promise<void>;
  loadWorkspaceHistory(cwd: string, more?: boolean): Promise<void>;
  refreshWorkdirs(reason: SidebarWorkdirsRefreshReason): Promise<void>;
  rename(id: string, title: string): Promise<boolean>;
  setPinned(id: string, isPinned: boolean): Promise<boolean>;
  setCwd(id: string, cwd: string): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  /** Present when the backend can archive conversations (see SidebarArchiveBackend). */
  archive?: SidebarStoreArchive;
  clearMutationError(id: string): void;
  upsertLocal(conversation: SidebarConversation, options?: { reveal?: boolean }): void;
  removeLocal(conversationId: string): void;
  applyRunningPatch(patch: {
    conversationId: string;
    running: boolean;
    workdir?: string | null;
    updatedAt?: number;
  }): void;
  hydrateRunning(items: readonly SidebarRunningItem[]): void;
  peek(conversationId: string): SidebarConversation | undefined;
  peekConversations(): readonly SidebarConversation[];
};

export type SidebarStoreArchive = {
  isSupported(): Promise<boolean>;
  /**
   * Archiving removes the row at once (restored if the backend refuses). Unarchiving
   * targets a row the list does not hold; it reappears through the backend's sync.
   */
  setArchived(id: string, archived: boolean): Promise<boolean>;
  listArchived(page: number, pageSize: number): Promise<SidebarListPage>;
};

export type SidebarStoreOptions = {
  now?: () => number;
  pageSize?: number;
  reconcileIntervalMs?: number;
  workdirsFallbackMs?: number;
  workdirsDebounceMs?: number;
  positionLockMs?: number;
};

function persistedCount(conversations: readonly SidebarConversation[]) {
  let count = 0;
  for (const item of conversations) {
    if (item.isPending !== true) count += 1;
  }
  return count;
}

export function createSidebarStore(
  backend: SidebarBackend,
  options?: SidebarStoreOptions,
): SidebarStore {
  const now = options?.now ?? Date.now;
  const pageSize = options?.pageSize ?? DEFAULT_PAGE_SIZE;
  const reconcileIntervalMs = options?.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS;
  const workdirsFallbackMs = options?.workdirsFallbackMs ?? DEFAULT_WORKDIRS_FALLBACK_MS;
  const workdirsDebounceMs = options?.workdirsDebounceMs ?? DEFAULT_WORKDIRS_DEBOUNCE_MS;
  const positionLockMs = options?.positionLockMs ?? DEFAULT_POSITION_LOCK_MS;

  let scope: SidebarScope = { kind: "none" };
  let byId = new Map<string, SidebarConversation>();
  let running = new Map<string, { workdir: string | null; updatedAt: number }>();
  const runningStatusUpdatedAt = new Map<string, number>();
  const positionLocks = new Map<string, number>();
  let hasAuthoritativeProjection = false;
  let backendIdentity: string | undefined;
  let mutationGeneration = 0;
  const mutationEvents = new Map<
    string,
    Extract<SidebarBackendEvent, { kind: "upsert" | "delete" }>
  >();
  let snapshot: SidebarSnapshot = {
    workspaceHistory: new Map(),
    revision: 0,
    scopeKey: sidebarScopeKey(scope),
    conversations: [],
    byId,
    totalCount: 0,
    hasMore: false,
    listStatus: "initial",
    isLoadingMore: false,
    listError: null,
    listErrorDetail: null,
    workdirs: [],
    workdirActivity: new Map(),
    runningConversationIds: new Set(),
    runningWorkdirPathKeys: new Set(),
    mutations: new Map(),
    mutationErrors: new Map(),
  };
  const listeners = new Set<() => void>();

  let startCount = 0;
  let requestSeq = 0;
  // A first-page refresh supersedes every older pagination request for the
  // same scope. This is separate from requestSeq (scope/lifecycle invalidation):
  // reconnect refreshes do not change scope, but they must still prevent a
  // pre-disconnect loadMore failure from landing after the fresh page succeeds
  // and resurrecting a stale listError.
  let listGeneration = 0;
  // Local upserts newer than a first-page request: that response was computed
  // before the row existed (an edit-resend branch, a just-created session), so
  // its absence there proves nothing. Only a request issued after the upsert
  // may confirm or drop the row.
  let localUpsertSeq = 0;
  const localUpsertSeqById = new Map<string, number>();
  let loadedPageCount = 0;
  let listRequestInFlight = false;
  let queuedListRequest: { authoritative: boolean } | null = null;
  let loadMoreRequestToken: symbol | null = null;
  let workdirsInFlight = false;
  let workdirsQueued = false;
  let workdirsRequestSeq = 0;
  let wasDisconnected = false;
  let unsubscribeEvents: (() => void) | null = null;
  let unsubscribeConnection: (() => void) | null = null;
  let unsubscribeSyncState: (() => void) | null = null;
  let reconcileTimer: ReturnType<typeof setInterval> | null = null;
  let workdirsFallbackTimer: ReturnType<typeof setInterval> | null = null;
  let workdirsDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  const commit = (patch: Partial<SidebarSnapshot>) => {
    snapshot = { ...snapshot, ...patch, revision: snapshot.revision + 1 };
    for (const listener of listeners) {
      listener();
    }
  };

  // Each expanded project owns its limit and request. Fetch the requested
  // prefix so pinning/deletion between clicks cannot shift an offset and skip rows.
  let workspaceGeneration = 0;
  let workspaceDeleteVersion = 0;
  const workspaceDeletedIds = new Map<string, number>();
  const loadWorkspaceHistory = async (cwd: string, more = false) => {
    const key = workspaceProjectPathKey(cwd);
    if (!key) return;
    const previous = snapshot.workspaceHistory.get(key);
    if (previous?.loading) return;
    const limit = previous?.error
      ? previous.requestedLimit
      : (previous?.limit ?? WORKSPACE_HISTORY_PAGE_SIZE) +
        (more && previous?.loaded ? WORKSPACE_HISTORY_PAGE_SIZE : 0);
    const deleteVersion = workspaceDeleteVersion;
    const generation = workspaceGeneration;
    const before = byId;
    const loading = {
      cwd,
      limit: previous?.limit ?? limit,
      requestedLimit: limit,
      hasMore: previous?.hasMore ?? false,
      totalCount: previous?.totalCount ?? 0,
      loaded: previous?.loaded ?? false,
      loading: true,
      error: null,
    };
    // Child effects may ask for a project before the parent starts the store.
    // Remember that request; start() will load it once the transport is owned.
    if (startCount === 0) {
      commit({
        workspaceHistory: new Map(snapshot.workspaceHistory).set(key, {
          ...loading,
          loading: false,
        }),
      });
      return;
    }
    commit({ workspaceHistory: new Map(snapshot.workspaceHistory).set(key, loading) });
    try {
      // The gateway caps individual requests at 200. Read additional pages
      // for larger expanded lists instead of getting stuck at that cap.
      const pinnedCount = Array.from(byId.values()).filter(
        (item) => workspaceProjectPathKey(item.cwd ?? "") === key && item.isPinned,
      ).length;
      const batchSize = Math.min(limit + pinnedCount, 200);
      const page = await backend.listConversations(1, batchSize, { kind: "workdir", cwd });
      let pageNumber = 1;
      while (
        page.items.filter((item) => !item.isPinned).length < limit &&
        page.items.length < page.totalCount
      ) {
        if (generation !== workspaceGeneration) return;
        const next = await backend.listConversations(++pageNumber, batchSize, {
          kind: "workdir",
          cwd,
        });
        page.totalCount = next.totalCount;
        if (next.items.length === 0) break;
        page.items.push(...next.items);
      }
      if (generation !== workspaceGeneration) return;
      const incomingIds = new Set(page.items.map((item) => item.id));
      byId = new Map(byId);
      for (const incoming of page.items) {
        // A concurrent event/mutation owns newer data, including deletion.
        if (
          (workspaceDeletedIds.get(incoming.id) ?? 0) > deleteVersion ||
          byId.get(incoming.id) !== before.get(incoming.id) ||
          snapshot.mutations.has(incoming.id)
        )
          continue;
        byId.set(incoming.id, mergeSidebarConversation(byId.get(incoming.id), incoming));
      }
      if (page.items.length >= page.totalCount) {
        for (const [id, item] of before) {
          if (
            workspaceProjectPathKey(item.cwd ?? "") === key &&
            !incomingIds.has(id) &&
            byId.get(id) === item &&
            !item.isPending &&
            !snapshot.mutations.has(id)
          )
            byId.delete(id);
        }
      }
      commit({
        byId,
        workspaceHistory: new Map(snapshot.workspaceHistory).set(key, {
          cwd,
          limit,
          requestedLimit: limit,
          hasMore: page.items.length < page.totalCount,
          totalCount: page.totalCount,
          loaded: true,
          loading: false,
          error: null,
        }),
      });
    } catch (error) {
      if (generation !== workspaceGeneration) return;
      commit({
        workspaceHistory: new Map(snapshot.workspaceHistory).set(key, {
          ...loading,
          loading: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      });
    }
  };
  let pinnedRequest: symbol | null = null;
  const refreshPinnedHistory = async () => {
    if (!backend.listPinnedConversations || startCount === 0 || pinnedRequest) return;
    const token = Symbol();
    pinnedRequest = token;
    const generation = workspaceGeneration;
    const deleteVersion = workspaceDeleteVersion;
    const before = byId;
    try {
      const pinned = await backend.listPinnedConversations();
      if (generation !== workspaceGeneration) return;
      const ids = new Set(pinned.map((item) => item.id));
      byId = new Map(byId);
      for (const item of pinned) {
        if (
          byId.get(item.id) !== before.get(item.id) ||
          snapshot.mutations.has(item.id) ||
          (workspaceDeletedIds.get(item.id) ?? 0) > deleteVersion
        )
          continue;
        byId.set(item.id, mergeSidebarConversation(byId.get(item.id), item));
      }
      for (const [id, item] of before) {
        if (item.isPinned && !ids.has(id) && byId.get(id) === item && !snapshot.mutations.has(id))
          byId.set(id, { ...item, isPinned: false, pinnedAt: null });
      }
      commit({ byId });
    } catch (error) {
      if (generation === workspaceGeneration)
        commit({
          listError: "listFailed",
          listErrorDetail: error instanceof Error ? error.message : String(error),
        });
    } finally {
      if (pinnedRequest === token) pinnedRequest = null;
    }
  };
  const invalidateWorkspaceRequests = () => {
    workspaceGeneration += 1;
    pinnedRequest = null;
    workspaceDeletedIds.clear();
    commit({
      workspaceHistory: new Map(
        Array.from(snapshot.workspaceHistory, ([key, value]) => [
          key,
          { ...value, loading: false },
        ]),
      ),
    });
  };
  const recordDeletion = (id: string) => {
    if (workspaceDeletedIds.size >= 1024) invalidateWorkspaceRequests();
    workspaceDeletedIds.set(id, ++workspaceDeleteVersion);
  };
  const refreshWorkspaceHistory = () => {
    void refreshPinnedHistory();
    for (const state of snapshot.workspaceHistory.values())
      void loadWorkspaceHistory(state.cwd, false);
  };

  const activePositionLockIds = () => {
    const nowMs = now();
    const ids: string[] = [];
    for (const [id, until] of positionLocks) {
      if (until > nowMs) {
        ids.push(id);
      } else {
        positionLocks.delete(id);
      }
    }
    return ids;
  };

  let revealedConversationId: string | null = null;

  const retainedConversationIds = (upsertSeqAtRequest = Number.POSITIVE_INFINITY) => {
    const ids = new Set<string>(snapshot.mutations.keys());
    for (const [id, seq] of localUpsertSeqById) {
      if (seq > upsertSeqAtRequest) ids.add(id);
    }
    if (revealedConversationId) ids.add(revealedConversationId);
    for (const id of backend.getProtectedConversationIds?.() ?? []) {
      const trimmed = id.trim();
      if (trimmed) ids.add(trimmed);
    }
    return ids;
  };

  const runningWorkdirPathKeysOf = (
    entries: ReadonlyMap<string, { workdir: string | null; updatedAt: number }>,
  ) => {
    const keys = new Set<string>();
    for (const entry of entries.values()) {
      const key = workspaceProjectPathKey(entry.workdir ?? "");
      if (key) keys.add(key);
    }
    return keys;
  };

  const bumpWorkdirActivity = (
    activity: ReadonlyMap<string, number>,
    workdir: string | null | undefined,
    updatedAt: number | undefined,
  ): ReadonlyMap<string, number> => {
    const key = workspaceProjectPathKey(workdir ?? "");
    const at = typeof updatedAt === "number" && Number.isFinite(updatedAt) ? updatedAt : 0;
    if (!key || at <= 0 || (activity.get(key) ?? 0) >= at) {
      return activity;
    }
    const next = new Map(activity);
    next.set(key, at);
    return next;
  };

  const knownWorkdirPathKeys = () => {
    const keys = new Set<string>();
    for (const workdir of snapshot.workdirs) {
      const key = workspaceProjectPathKey(workdir.path);
      if (key) keys.add(key);
    }
    return keys;
  };

  const scheduleWorkdirsDebounce = () => {
    if (workdirsDebounceTimer !== null || startCount === 0) {
      return;
    }
    workdirsDebounceTimer = setTimeout(() => {
      workdirsDebounceTimer = null;
      void refreshWorkdirs("new-workdir");
    }, workdirsDebounceMs);
  };

  const totalCountAfterListChange = (
    previous: readonly SidebarConversation[],
    next: readonly SidebarConversation[],
  ) => {
    const delta = persistedCount(next) - persistedCount(previous);
    return Math.max(persistedCount(next), snapshot.totalCount + delta);
  };

  const commitScopedList = (
    conversations: readonly SidebarConversation[],
    extra?: Partial<SidebarSnapshot>,
  ) => {
    if (hasAuthoritativeProjection) {
      commitAuthoritativeProjection(extra);
      return;
    }
    const totalCount =
      extra?.totalCount ?? totalCountAfterListChange(snapshot.conversations, conversations);
    commit({
      ...extra,
      conversations,
      byId,
      totalCount,
      hasMore: persistedCount(conversations) < totalCount,
    });
  };

  const scopedFromCache = () =>
    sortSidebarConversations(filterConversationsForScope(Array.from(byId.values()), scope));

  const commitAuthoritativeProjection = (extra?: Partial<SidebarSnapshot>) => {
    const all = scopedFromCache();
    const conversations = all.slice(0, pageSize * Math.max(1, loadedPageCount));
    const counts = new Map<
      string,
      { path: string; total: number; unpinned: number; updatedAt: number }
    >();
    for (const item of byId.values()) {
      if (item.isPending) continue;
      const key = workspaceProjectPathKey(item.cwd ?? "");
      const count = counts.get(key) ?? {
        path: item.cwd ?? "",
        total: 0,
        unpinned: 0,
        updatedAt: 0,
      };
      count.total += 1;
      if (!item.isPinned) count.unpinned += 1;
      count.updatedAt = Math.max(count.updatedAt, item.updatedAt);
      counts.set(key, count);
    }
    const workspaceHistory = new Map(snapshot.workspaceHistory);
    for (const [key, state] of workspaceHistory) {
      const count = counts.get(key);
      workspaceHistory.set(key, {
        ...state,
        totalCount: count?.total ?? 0,
        hasMore: (count?.unpinned ?? 0) > state.limit,
        loading: false,
        loaded: true,
        error: null,
      });
    }
    const workdirs = [...counts.values()]
      .filter((count) => count.path.trim())
      .map((count) => ({
        path: count.path,
        conversationCount: count.total,
        updatedAt: count.updatedAt,
      }));
    const workdirActivity = new Map(extra?.workdirActivity ?? snapshot.workdirActivity);
    for (const key of workdirActivity.keys()) {
      if (!counts.has(key) && !snapshot.runningWorkdirPathKeys.has(key))
        workdirActivity.delete(key);
    }
    commit({
      ...extra,
      byId,
      conversations,
      totalCount: persistedCount(all),
      hasMore: persistedCount(conversations) < persistedCount(all),
      workspaceHistory,
      workdirs,
      workdirActivity,
      isLoadingMore: false,
      listStatus: "ready",
      listError: null,
      listErrorDetail: null,
    });
  };

  const applyEvent = (event: SidebarBackendEvent) => {
    if ((event.kind === "upsert" || event.kind === "delete") && event.authoritative) {
      // A legacy list may have been captured before this ordered change. Its
      // result must not overwrite either the new remote row or a local overlay.
      requestSeq += 1;
      listGeneration += 1;
      workspaceGeneration += 1;
      pinnedRequest = null;
      loadMoreRequestToken = null;
      workspaceDeletedIds.clear();
      localUpsertSeqById.delete(event.conversationId);
    }
    if (
      (event.kind === "upsert" || event.kind === "delete") &&
      snapshot.mutations.has(event.conversationId)
    ) {
      // Keep remote truth separately from the optimistic overlay. A failed
      // mutation must restore this value, not the pre-request stale backup.
      mutationEvents.set(event.conversationId, event);
      return;
    }
    switch (event.kind) {
      case "workdirs": {
        // Invalidate a pending legacy refresh before applying the authoritative
        // counts that accompanied a validated increment. Keep the row lists
        // and their identities intact.
        workdirsRequestSeq += 1;
        if (workdirsDebounceTimer !== null) {
          clearTimeout(workdirsDebounceTimer);
          workdirsDebounceTimer = null;
        }
        let workdirActivity = snapshot.workdirActivity;
        const counts = new Map<string, number>();
        for (const workdir of event.workdirs) {
          counts.set(workspaceProjectPathKey(workdir.path), workdir.conversationCount);
          workdirActivity = bumpWorkdirActivity(workdirActivity, workdir.path, workdir.updatedAt);
        }
        const workspaceHistory = new Map(snapshot.workspaceHistory);
        for (const [key, state] of workspaceHistory) {
          const totalCount = counts.get(key) ?? 0;
          const pinnedCount = [...byId.values()].filter(
            (item) => item.isPinned && workspaceProjectPathKey(item.cwd ?? "") === key,
          ).length;
          workspaceHistory.set(key, {
            ...state,
            totalCount,
            hasMore: Math.max(0, totalCount - pinnedCount) > state.limit,
          });
        }
        commit({ workdirs: event.workdirs, workdirActivity, workspaceHistory });
        return;
      }
      case "reset": {
        hasAuthoritativeProjection = true;
        if (event.sourceIdentity && backendIdentity && event.sourceIdentity !== backendIdentity) {
          mutationGeneration += 1;
          mutationEvents.clear();
          commit({ mutations: new Map(), mutationErrors: new Map() });
        }
        if (event.sourceIdentity) backendIdentity = event.sourceIdentity;
        requestSeq += 1;
        listGeneration += 1;
        workdirsRequestSeq += 1;
        invalidateWorkspaceRequests();
        loadMoreRequestToken = null;
        const remote = new Map(event.conversations.map((item) => [item.id, item]));
        const nextById = new Map(remote);
        for (const [id, kind] of snapshot.mutations) {
          const incoming = remote.get(id);
          mutationEvents.set(
            id,
            incoming
              ? { kind: "upsert", conversationId: id, conversation: incoming }
              : { kind: "delete", conversationId: id },
          );
          const optimistic = byId.get(id);
          if (kind === "delete" || !optimistic) nextById.delete(id);
          else nextById.set(id, optimistic);
        }
        for (const [id, item] of byId) {
          if (item.isPending && !remote.has(id)) nextById.set(id, item);
        }
        for (const id of localUpsertSeqById.keys()) {
          if (remote.has(id) || (!nextById.get(id)?.isPending && !snapshot.mutations.has(id))) {
            localUpsertSeqById.delete(id);
          }
        }
        for (const id of positionLocks.keys()) {
          if (!nextById.has(id)) positionLocks.delete(id);
        }
        for (const id of runningStatusUpdatedAt.keys()) {
          if (!nextById.has(id) && !running.has(id)) runningStatusUpdatedAt.delete(id);
        }
        byId = nextById;
        const all = sortSidebarConversations(
          filterConversationsForScope([...byId.values()], scope),
        );
        const limit = pageSize * Math.max(1, loadedPageCount);
        const conversations = all.slice(0, limit);
        const workspaceHistory = new Map(snapshot.workspaceHistory);
        for (const [key, state] of workspaceHistory) {
          const matching = event.conversations.filter(
            (item) => workspaceProjectPathKey(item.cwd ?? "") === key,
          );
          workspaceHistory.set(key, {
            ...state,
            totalCount: matching.length,
            hasMore: matching.filter((item) => !item.isPinned).length > state.limit,
            loading: false,
            loaded: true,
            error: null,
          });
        }
        workspaceDeletedIds.clear();
        commit({
          byId,
          conversations,
          totalCount: persistedCount(all),
          hasMore: persistedCount(conversations) < persistedCount(all),
          workspaceHistory,
          ...(event.workdirs ? { workdirs: event.workdirs } : {}),
          isLoadingMore: false,
          listStatus: "ready",
          listError: null,
          listErrorDetail: null,
        });
        return;
      }
      case "upsert": {
        const incoming = event.conversation;
        const previousCwd = byId.get(incoming.id)?.cwd;
        const preserveUpdatedAtIds = activePositionLockIds();
        const merged = mergeSidebarConversation(byId.get(incoming.id), incoming, {
          preserveExistingUpdatedAt: preserveUpdatedAtIds.includes(incoming.id),
          authoritative: event.authoritative,
        });
        byId = new Map(byId);
        byId.set(merged.id, merged);
        const workdirActivity = bumpWorkdirActivity(
          snapshot.workdirActivity,
          merged.cwd,
          merged.updatedAt,
        );
        const cwdKey = workspaceProjectPathKey(merged.cwd ?? "");
        if (previousCwd !== merged.cwd || (cwdKey && !knownWorkdirPathKeys().has(cwdKey))) {
          scheduleWorkdirsDebounce();
        }
        if (event.authoritative && hasAuthoritativeProjection) {
          commitAuthoritativeProjection({ workdirActivity });
          return;
        }
        const inScope = conversationMatchesScope(merged, scope);
        const wasListed = snapshot.conversations.some((item) => item.id === merged.id);
        const next = inScope
          ? applySidebarBackendEvent(snapshot.conversations, event, {
              preserveUpdatedAtConversationIds: preserveUpdatedAtIds,
            })
          : wasListed
            ? snapshot.conversations.filter((item) => item.id !== merged.id)
            : snapshot.conversations;
        if (next === snapshot.conversations && workdirActivity === snapshot.workdirActivity) {
          commit({ byId });
          return;
        }
        commitScopedList(next, { workdirActivity, listError: null, listErrorDetail: null });
        return;
      }
      case "delete": {
        if (!event.authoritative) {
          recordDeletion(event.conversationId);
        }
        if (byId.has(event.conversationId)) {
          byId = new Map(byId);
          byId.delete(event.conversationId);
        }
        const next = snapshot.conversations.filter((item) => item.id !== event.conversationId);
        scheduleWorkdirsDebounce();
        if (event.authoritative && hasAuthoritativeProjection) {
          positionLocks.delete(event.conversationId);
          runningStatusUpdatedAt.delete(event.conversationId);
          localUpsertSeqById.delete(event.conversationId);
          commitAuthoritativeProjection();
          return;
        }
        if (next === snapshot.conversations || next.length === snapshot.conversations.length) {
          commit({ byId });
          return;
        }
        commitScopedList(next);
        return;
      }
      case "running": {
        const workdir =
          event.workdir?.trim() || byId.get(event.conversationId)?.cwd?.trim() || null;
        const updatedAt =
          typeof event.updatedAt === "number" && Number.isFinite(event.updatedAt)
            ? event.updatedAt
            : now();
        const statusUpdatedAt = runningStatusUpdatedAt.get(event.conversationId);
        const current = running.get(event.conversationId);
        if (
          statusUpdatedAt !== undefined &&
          (statusUpdatedAt > updatedAt || (statusUpdatedAt === updatedAt && !current))
        ) {
          return;
        }
        if (current && current.workdir === workdir && current.updatedAt >= updatedAt) {
          return;
        }
        runningStatusUpdatedAt.set(event.conversationId, updatedAt);
        running = new Map(running);
        running.set(event.conversationId, { workdir, updatedAt });
        commit({
          runningConversationIds: new Set(running.keys()),
          runningWorkdirPathKeys: runningWorkdirPathKeysOf(running),
          workdirActivity: bumpWorkdirActivity(snapshot.workdirActivity, workdir, updatedAt),
        });
        return;
      }
      case "idle": {
        const updatedAt =
          typeof event.updatedAt === "number" && Number.isFinite(event.updatedAt)
            ? event.updatedAt
            : now();
        const statusUpdatedAt = runningStatusUpdatedAt.get(event.conversationId);
        if (statusUpdatedAt !== undefined && statusUpdatedAt > updatedAt) {
          return;
        }
        runningStatusUpdatedAt.set(event.conversationId, updatedAt);
        if (!running.has(event.conversationId)) {
          return;
        }
        running = new Map(running);
        running.delete(event.conversationId);
        commit({
          runningConversationIds: new Set(running.keys()),
          runningWorkdirPathKeys: runningWorkdirPathKeysOf(running),
        });
        return;
      }
    }
  };

  // authoritative=false keeps the pagination cursor and stays silent about
  // status when rows are already visible; authoritative=true is the fresh
  // scope load path (cursor reset). Both reconcile with server-wins.
  const fetchFirstPage = async (authoritative: boolean) => {
    if (startCount === 0) {
      return;
    }
    if (listRequestInFlight) {
      queuedListRequest = {
        authoritative: (queuedListRequest?.authoritative ?? false) || authoritative,
      };
      return;
    }
    listRequestInFlight = true;
    try {
      let nextRequest: { authoritative: boolean } | null = { authoritative };
      while (nextRequest && startCount > 0) {
        queuedListRequest = null;
        await runFirstPageRequest(nextRequest.authoritative);
        nextRequest = queuedListRequest;
      }
    } finally {
      listRequestInFlight = false;
    }
  };

  const runFirstPageRequest = async (authoritative: boolean) => {
    const seq = requestSeq;
    const generation = ++listGeneration;
    const upsertSeqAtRequest = localUpsertSeq;
    const deleteVersion = workspaceDeleteVersion;
    // Release the current-generation pagination gate immediately. Its
    // transport promise may still settle later, but the generation checks
    // make that result inert and a fresh page-2 request need not wait for it.
    loadMoreRequestToken = null;
    const requestScope = scope;
    if (requestScope.kind === "none") {
      byId = new Map(byId);
      commit({
        conversations: [],
        byId,
        totalCount: 0,
        hasMore: false,
        listStatus: "ready",
        isLoadingMore: false,
        listError: null,
        listErrorDetail: null,
      });
      loadedPageCount = 0;
      return;
    }
    const hasRows = snapshot.conversations.length > 0;
    commit({
      listStatus: hasRows ? "syncing" : "loading",
      // The new first page owns pagination truth now. An older loadMore may
      // still settle at the transport layer, but its generation is stale and
      // its UI/result commits are ignored below.
      isLoadingMore: false,
    });
    try {
      const page = await backend.listConversations(1, pageSize, requestScope);
      if (seq !== requestSeq || generation !== listGeneration || startCount === 0) {
        return;
      }
      if (deleteVersion !== workspaceDeleteVersion) {
        queuedListRequest = { authoritative: true };
        return;
      }
      const authoritativeItems = filterConversationsForScope(page.items, requestScope).filter(
        (item) => snapshot.mutations.get(item.id) !== "delete",
      );
      // Upserts this response already covers are settled by it either way.
      for (const [id, upsertSeq] of localUpsertSeqById) {
        if (upsertSeq <= upsertSeqAtRequest) localUpsertSeqById.delete(id);
      }
      const reconciled = reconcileSidebarConversations(snapshot.conversations, authoritativeItems, {
        retainConversationIds: retainedConversationIds(upsertSeqAtRequest),
        preserveUpdatedAtConversationIds: activePositionLockIds(),
        authoritativeComplete: page.items.length < pageSize || page.items.length >= page.totalCount,
      });
      byId = new Map(byId);
      const reconciledIds = new Set<string>();
      for (const item of reconciled) {
        byId.set(item.id, item);
        reconciledIds.add(item.id);
      }
      for (const item of snapshot.conversations) {
        if (!reconciledIds.has(item.id)) {
          byId.delete(item.id);
        }
      }
      const fetchedPageCount = page.items.length > 0 ? 1 : 0;
      loadedPageCount = authoritative
        ? fetchedPageCount
        : Math.max(loadedPageCount, fetchedPageCount);
      const totalCount = Math.max(0, page.totalCount);
      commit({
        conversations: reconciled,
        byId,
        totalCount,
        hasMore: page.items.length > 0 && persistedCount(reconciled) < totalCount,
        listStatus: "ready",
        listError: null,
        listErrorDetail: null,
      });
    } catch (error) {
      if (seq !== requestSeq || generation !== listGeneration || startCount === 0) {
        return;
      }
      commit({
        listStatus: "ready",
        listError: "listFailed",
        listErrorDetail: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const refreshWorkdirs = async (reason: SidebarWorkdirsRefreshReason) => {
    void reason;
    if (startCount === 0) {
      return;
    }
    if (workdirsInFlight) {
      workdirsQueued = true;
      return;
    }
    workdirsInFlight = true;
    try {
      do {
        workdirsQueued = false;
        // Workdirs are global; conversation scope changes cannot invalidate them.
        const seq = workdirsRequestSeq;
        try {
          const workdirs = await backend.listWorkdirs();
          if (seq !== workdirsRequestSeq || startCount === 0) {
            continue;
          }
          let workdirActivity = snapshot.workdirActivity;
          for (const workdir of workdirs) {
            workdirActivity = bumpWorkdirActivity(workdirActivity, workdir.path, workdir.updatedAt);
          }
          commit({ workdirs, workdirActivity });
        } catch {
          if (seq !== workdirsRequestSeq) continue;
          // Workdir summaries are auxiliary (project ordering/activity); the
          // conversation list and the next scheduled refresh are unaffected.
          return;
        }
      } while (workdirsQueued && startCount > 0);
    } finally {
      workdirsInFlight = false;
    }
  };

  const runMutation = async (params: {
    id: string;
    kind: SidebarMutationKind;
    failureCode: SidebarErrorCode;
    blockedCode?: SidebarErrorCode;
    optimistic: (current: SidebarConversation) => SidebarConversation | null;
    execute: () => Promise<SidebarConversation | null>;
  }): Promise<boolean> => {
    const { id, kind, failureCode, blockedCode } = params;
    const generation = mutationGeneration;
    if (snapshot.mutations.has(id)) {
      return false;
    }
    if (blockedCode && running.has(id)) {
      const mutationErrors = new Map(snapshot.mutationErrors);
      mutationErrors.set(id, blockedCode);
      commit({ mutationErrors });
      return false;
    }
    const previous = byId.get(id);
    if (!previous) {
      return false;
    }
    const optimistic = params.optimistic(previous);
    const mutations = new Map(snapshot.mutations);
    mutations.set(id, kind);
    const mutationErrors = new Map(snapshot.mutationErrors);
    mutationErrors.delete(id);
    byId = new Map(byId);
    if (optimistic) {
      byId.set(id, optimistic);
      const rest = snapshot.conversations.filter((item) => item.id !== id);
      const next = conversationMatchesScope(optimistic, scope)
        ? sortSidebarConversations([optimistic, ...rest])
        : rest;
      commitScopedList(next, { mutations, mutationErrors });
    } else {
      byId.delete(id);
      commitScopedList(
        snapshot.conversations.filter((item) => item.id !== id),
        { mutations, mutationErrors },
      );
    }

    try {
      const confirmed = await params.execute();
      if (generation !== mutationGeneration) return false;
      mutationEvents.delete(id);
      const nextMutations = new Map(snapshot.mutations);
      nextMutations.delete(id);
      if (confirmed) {
        positionLocks.set(id, now() + positionLockMs);
        const merged = mergeSidebarConversation(byId.get(id), confirmed, {
          preserveExistingUpdatedAt: true,
          authoritative: hasAuthoritativeProjection,
        });
        byId = new Map(byId);
        byId.set(id, merged);
        const rest = snapshot.conversations.filter((item) => item.id !== id);
        const next = conversationMatchesScope(merged, scope)
          ? sortSidebarConversations([merged, ...rest])
          : rest;
        if (hasAuthoritativeProjection) commitAuthoritativeProjection({ mutations: nextMutations });
        else commitScopedList(next, { mutations: nextMutations });
      } else {
        commit({ mutations: nextMutations, byId });
      }
      return true;
    } catch (error) {
      void error;
      if (generation !== mutationGeneration) return false;
      const nextMutations = new Map(snapshot.mutations);
      nextMutations.delete(id);
      const nextErrors = new Map(snapshot.mutationErrors);
      nextErrors.set(id, failureCode);
      const remote = mutationEvents.get(id);
      mutationEvents.delete(id);
      const recovered = remote?.kind === "upsert" ? remote.conversation : remote ? null : previous;
      byId = new Map(byId);
      if (recovered) byId.set(id, recovered);
      else byId.delete(id);
      const rest = snapshot.conversations.filter((item) => item.id !== id);
      const next =
        recovered && conversationMatchesScope(recovered, scope)
          ? sortSidebarConversations([recovered, ...rest])
          : rest;
      if (hasAuthoritativeProjection)
        commitAuthoritativeProjection({ mutations: nextMutations, mutationErrors: nextErrors });
      else commitScopedList(next, { mutations: nextMutations, mutationErrors: nextErrors });
      return false;
    }
  };

  const refresh = async (refreshOptions?: { reason?: SidebarRefreshReason }) => {
    void refreshOptions;
    await fetchFirstPage(false);
  };

  const loadMore = async () => {
    if (
      startCount === 0 ||
      loadMoreRequestToken !== null ||
      listRequestInFlight ||
      !snapshot.hasMore ||
      scope.kind === "none"
    ) {
      return;
    }
    const requestToken = Symbol("sidebar-load-more");
    loadMoreRequestToken = requestToken;
    const seq = requestSeq;
    const generation = listGeneration;
    const requestScope = scope;
    const pageNumber = loadedPageCount + 1;
    const deleteVersion = workspaceDeleteVersion;
    commit({ isLoadingMore: true });
    try {
      const page = await backend.listConversations(pageNumber, pageSize, requestScope);
      if (seq !== requestSeq || generation !== listGeneration || startCount === 0) {
        return;
      }
      if (deleteVersion !== workspaceDeleteVersion) {
        // Deletion can shift every later offset, even when the deleted row
        // isn't in this page. Re-read the first page and its authoritative count.
        await fetchFirstPage(true);
        return;
      }
      let next = snapshot.conversations;
      for (const item of filterConversationsForScope(page.items, requestScope)) {
        if (snapshot.mutations.get(item.id) !== "delete") next = reconcileMergePageItem(next, item);
      }
      byId = new Map(byId);
      for (const item of next) {
        byId.set(item.id, item);
      }
      if (page.items.length > 0) {
        loadedPageCount = pageNumber;
      }
      const totalCount = Math.max(0, page.totalCount);
      commit({
        conversations: next,
        byId,
        totalCount,
        hasMore: page.items.length > 0 && persistedCount(next) < totalCount,
        isLoadingMore: false,
        listError: null,
        listErrorDetail: null,
      });
    } catch (error) {
      if (seq !== requestSeq || generation !== listGeneration || startCount === 0) {
        return;
      }
      commit({
        isLoadingMore: false,
        listError: "loadMoreFailed",
        listErrorDetail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (loadMoreRequestToken === requestToken) {
        loadMoreRequestToken = null;
      }
    }
  };

  const reconcileMergePageItem = (
    conversations: readonly SidebarConversation[],
    item: SidebarConversation,
  ) => {
    const preserveUpdatedAtIds = activePositionLockIds();
    return applySidebarBackendEvent(
      conversations,
      { kind: "upsert", conversationId: item.id, conversation: item },
      { preserveUpdatedAtConversationIds: preserveUpdatedAtIds },
    );
  };

  const configureReconcile = () => {
    if (reconcileTimer !== null) clearInterval(reconcileTimer);
    reconcileTimer = null;
    if (startCount === 0) return;
    const syncError = backend.getSyncError?.();
    if (syncError) commit({ listError: "listFailed", listErrorDetail: syncError });
    const interval = backend.getReconcileIntervalMs?.();
    if (interval === null) return;
    const delay = interval ?? reconcileIntervalMs;
    if (!Number.isFinite(delay) || delay <= 0) return;
    reconcileTimer = setInterval(() => {
      refreshWorkspaceHistory();
      void fetchFirstPage(false);
    }, delay);
  };

  const createArchive = (archive: NonNullable<SidebarBackend["archive"]>): SidebarStoreArchive => ({
    isSupported: () => archive.isSupported(),
    listArchived: (page, pageSize) => archive.listArchived(page, pageSize),
    setArchived: async (id, archived) => {
      if (archived) {
        const done = await runMutation({
          id,
          kind: "archive",
          failureCode: "archiveFailed",
          optimistic: () => null,
          execute: async () => {
            await archive.setArchived(id, true);
            return null;
          },
        });
        if (done) void refreshWorkdirs("delete");
        return done;
      }
      try {
        await archive.setArchived(id, false);
      } catch {
        return false;
      }
      // Event-sourced backends deliver the row themselves; a polled one needs a reload.
      if (backend.getReconcileIntervalMs?.() !== null) void fetchFirstPage(false);
      void refreshWorkdirs("move");
      return true;
    },
  });

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    start: () => {
      startCount += 1;
      if (startCount > 1) {
        return;
      }
      unsubscribeEvents = backend.subscribeEvents(applyEvent);
      unsubscribeConnection =
        backend.subscribeConnection?.((connected) => {
          if (!connected) {
            hasAuthoritativeProjection = false;
            invalidateWorkspaceRequests();
            wasDisconnected = true;
            return;
          }
          if (wasDisconnected) {
            wasDisconnected = false;
            void fetchFirstPage(false);
            void refreshWorkdirs("reconnect");
            refreshWorkspaceHistory();
          }
        }) ?? null;
      configureReconcile();
      unsubscribeSyncState = backend.subscribeSyncState?.(configureReconcile) ?? null;
      workdirsFallbackTimer = setInterval(() => {
        void refreshWorkdirs("fallback");
      }, workdirsFallbackMs);
      refreshWorkspaceHistory();
      void refreshWorkdirs("initial");
      void fetchFirstPage(true);
    },

    stop: () => {
      if (startCount === 0) {
        return;
      }
      startCount -= 1;
      if (startCount > 0) {
        return;
      }
      mutationGeneration += 1;
      hasAuthoritativeProjection = false;
      for (const event of mutationEvents.values()) {
        if (event.kind === "upsert") byId.set(event.conversationId, event.conversation);
        else byId.delete(event.conversationId);
      }
      mutationEvents.clear();
      snapshot = { ...snapshot, mutations: new Map() };
      invalidateWorkspaceRequests();
      requestSeq += 1;
      listGeneration += 1;
      unsubscribeEvents?.();
      unsubscribeEvents = null;
      unsubscribeConnection?.();
      unsubscribeConnection = null;
      unsubscribeSyncState?.();
      unsubscribeSyncState = null;
      if (reconcileTimer !== null) {
        clearInterval(reconcileTimer);
        reconcileTimer = null;
      }
      if (workdirsFallbackTimer !== null) {
        clearInterval(workdirsFallbackTimer);
        workdirsFallbackTimer = null;
      }
      if (workdirsDebounceTimer !== null) {
        clearTimeout(workdirsDebounceTimer);
        workdirsDebounceTimer = null;
      }
      queuedListRequest = null;
      loadMoreRequestToken = null;
      workdirsRequestSeq++;
      workdirsQueued = false;
      wasDisconnected = false;
    },

    setScope: (nextScope) => {
      const nextKey = sidebarScopeKey(nextScope);
      if (nextKey === snapshot.scopeKey) {
        scope = nextScope;
        return;
      }
      scope = nextScope;
      requestSeq += 1;
      listGeneration += 1;
      loadMoreRequestToken = null;
      loadedPageCount = 0;
      const cached = scopedFromCache();
      commit({
        scopeKey: nextKey,
        conversations: cached,
        totalCount: persistedCount(cached),
        hasMore: false,
        listStatus: nextScope.kind === "none" ? "ready" : cached.length > 0 ? "syncing" : "loading",
        isLoadingMore: false,
        listError: null,
        listErrorDetail: null,
      });
      if (startCount > 0) {
        void fetchFirstPage(true);
      }
    },

    refresh,
    loadMore,
    loadWorkspaceHistory,
    refreshWorkdirs,

    rename: (id, title) =>
      runMutation({
        id,
        kind: "rename",
        failureCode: "renameFailed",
        blockedCode: "renameBlockedRunning",
        optimistic: (current) => ({ ...current, title }),
        execute: () => backend.renameConversation(id, title),
      }),

    setPinned: (id, isPinned) =>
      runMutation({
        id,
        kind: "pin",
        failureCode: "pinFailed",
        optimistic: (current) => ({
          ...current,
          isPinned,
          pinnedAt: isPinned ? now() : null,
        }),
        execute: () => backend.setConversationPinned(id, isPinned),
      }),

    setCwd: async (id, cwd) => {
      const moved = await runMutation({
        id,
        kind: "move",
        failureCode: "moveFailed",
        blockedCode: "moveBlockedRunning",
        optimistic: (current) => ({ ...current, cwd }),
        execute: () => backend.setConversationCwd(id, cwd),
      });
      if (moved) {
        void refreshWorkdirs("move");
      }
      return moved;
    },

    remove: async (id) => {
      const removed = await runMutation({
        id,
        kind: "delete",
        failureCode: "deleteFailed",
        blockedCode: "deleteBlockedRunning",
        optimistic: () => null,
        execute: async () => {
          await backend.deleteConversation(id);
          return null;
        },
      });
      if (removed) {
        recordDeletion(id);
        void refreshWorkdirs("delete");
      }
      return removed;
    },

    ...(backend.archive ? { archive: createArchive(backend.archive) } : {}),

    clearMutationError: (id) => {
      if (!snapshot.mutationErrors.has(id)) {
        return;
      }
      const mutationErrors = new Map(snapshot.mutationErrors);
      mutationErrors.delete(id);
      commit({ mutationErrors });
    },

    upsertLocal: (conversation, options) => {
      if (options?.reveal) revealedConversationId = conversation.id;
      localUpsertSeqById.set(conversation.id, ++localUpsertSeq);
      const existing = byId.get(conversation.id);
      const merged = mergeSidebarConversation(
        options?.reveal && existing ? { ...existing, cwd: conversation.cwd } : existing,
        conversation,
        { partial: true },
      );
      byId = new Map(byId);
      byId.set(merged.id, merged);
      const inScope = conversationMatchesScope(merged, scope);
      const wasVisible = snapshot.conversations.some((item) => item.id === merged.id);
      const workdirActivity = bumpWorkdirActivity(
        snapshot.workdirActivity,
        merged.cwd,
        merged.updatedAt,
      );
      if (!inScope && !wasVisible) {
        // 会话不属于当前作用域且原本不可见：保持 conversations 引用稳定。
        // 否则每次调用都会产生新列表引用，调用方若依据“列表里没有该会话”
        // 反复重插，会形成同步更新风暴（Maximum update depth exceeded）。
        commit({ byId, workdirActivity });
        return;
      }
      const rest = snapshot.conversations.filter((item) => item.id !== merged.id);
      const next = inScope ? sortSidebarConversations([merged, ...rest]) : rest;
      commitScopedList(next, { workdirActivity });
    },

    removeLocal: (conversationId) => {
      localUpsertSeqById.delete(conversationId);
      recordDeletion(conversationId);
      if (!byId.has(conversationId)) {
        return;
      }
      byId = new Map(byId);
      byId.delete(conversationId);
      commitScopedList(snapshot.conversations.filter((item) => item.id !== conversationId));
    },

    applyRunningPatch: (patch) => {
      applyEvent(
        patch.running
          ? {
              kind: "running",
              conversationId: patch.conversationId,
              workdir: patch.workdir,
              updatedAt: patch.updatedAt,
            }
          : {
              kind: "idle",
              conversationId: patch.conversationId,
              updatedAt: patch.updatedAt,
            },
      );
    },

    hydrateRunning: (items) => {
      const next = new Map<string, { workdir: string | null; updatedAt: number }>();
      for (const item of items) {
        const conversationId = item.conversationId.trim();
        if (!conversationId) continue;
        const hasUpdatedAt = typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt);
        const updatedAt =
          typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt)
            ? item.updatedAt
            : now();
        const statusUpdatedAt = runningStatusUpdatedAt.get(conversationId);
        const current = running.get(conversationId);
        const staleAgainstKnownStatus =
          statusUpdatedAt !== undefined &&
          (!hasUpdatedAt ||
            statusUpdatedAt > updatedAt ||
            (statusUpdatedAt === updatedAt && !current));
        if (staleAgainstKnownStatus) {
          if (current) {
            next.set(conversationId, current);
          }
          continue;
        }
        const entry = {
          workdir: item.workdir?.trim() || null,
          updatedAt,
        };
        next.set(conversationId, entry);
        runningStatusUpdatedAt.set(conversationId, updatedAt);
      }
      running = next;
      commit({
        runningConversationIds: new Set(running.keys()),
        runningWorkdirPathKeys: runningWorkdirPathKeysOf(running),
      });
    },

    peek: (conversationId) => byId.get(conversationId),
    peekConversations: () => snapshot.conversations,
  };
}
