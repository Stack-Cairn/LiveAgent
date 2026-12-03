// Session roles regression: in the WebUI a draft's pending role moves to the desktop's
// conversation ID once the first message is accepted (gatewayChatCommandActions.ts movePendingRole).
// When that first turn then creates the session WITHOUT the role (the desktop refused the role with
// a 400 and cleared its own pick, or the backend lost session_roles and the desktop dropped it), the
// WebUI's copy under the accepted ID is never cleared: the conversation is no longer a draft, so the
// composer keeps showing the picked role, read-only badge included, on a session that has no role.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const shared = (relative) =>
  fileURLToPath(new URL(`../../../agent-ui/src/${relative}`, import.meta.url));

const reviewer = {
  id: "reviewer",
  name: "Reviewer",
  description: "",
  prompt: "",
  enabled: true,
  access: "readonly",
};

test("WebUI: a first turn that created no role does not keep showing the picked read-only role", async () => {
  const env = await createDomTestEnv({
    mocks: {
      [shared("components/IconSet.tsx")]: new Proxy({}, { get: () => () => null }),
      [shared("components/ui/dropdown-menu.tsx")]: (() => {
        const pass = ({ children }) => children;
        return {
          DropdownMenu: pass,
          DropdownMenuTrigger: ({ render, children }) => ({
            ...render,
            props: { ...render.props, children },
          }),
          DropdownMenuContent: ({ children }) => children,
          DropdownMenuSeparator: () => null,
          DropdownMenuItem: ({ children, onSelect, className: _c, ...props }) =>
            globalThis.__React.createElement("button", { ...props, onClick: onSelect }, children),
        };
      })(),
    },
  });
  globalThis.__React = env.React;
  const store = env.loadModule("@liveagent/ui/lib/chat/composerRoles.ts");
  const activity = env.loadModule("@liveagent/ui/lib/chat/childSessionActivity.ts");
  const { ComposerRoleControl } = env.loadModule(
    "@liveagent/ui/components/chat/ComposerRoleControl.tsx",
  );
  // The WebUI's own draft rule (useGatewaySettingsSync.ts canChooseWebSessionRole →
  // gatewayLocalDraft.ts isLocalDraftConversationId, prefix "__local_draft__:").
  const LOCAL_DRAFT_PREFIX = "__local_draft__:";
  const isLocalDraftConversationId = (id) => id.trim().startsWith(LOCAL_DRAFT_PREFIX);
  const draftId = `${LOCAL_DRAFT_PREFIX}review-draft`;
  const acceptedId = "desktop-conversation-1";
  const state = { conversationId: draftId, rows: [] };
  function Probe() {
    activity.usePublishChildSessionActivity({
      currentId: state.conversationId,
      items: state.rows,
      running: new Set(),
      approvals: new Set(),
    });
    return env.React.createElement(ComposerRoleControl, {
      conversationId: state.conversationId,
      isSending: false,
      modelOptions: [],
      selectedValue: "p::m",
      onSelectModel: () => {},
      onChatRuntimeControlsChange: () => {},
    });
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = env.createRoot(host);
  const render = () => env.act(async () => root.render(env.React.createElement(Probe)));
  try {
    await env.act(async () =>
      store.publishComposerRoles({
        supported: true,
        roles: [reviewer],
        canChoose: (id) => isLocalDraftConversationId(id.trim()),
      }),
    );
    await render();
    // The user picks the read-only role in the draft and sends.
    await env.act(async () => host.querySelector('[data-composer-role-option="reviewer"]').click());
    assert.equal(store.pendingRoleId(draftId), "reviewer");
    // Accepted by the desktop: the pick follows the conversation (gatewayChatCommandActions.ts:282).
    await env.act(async () => store.movePendingRole(draftId, acceptedId));
    assert.equal(store.pendingRoleId(acceptedId), "reviewer");
    // The desktop created the session without the role; its summary (history sync) has no role.
    state.conversationId = acceptedId;
    state.rows = [
      { id: acceptedId, title: "t", providerId: "p", model: "m", createdAt: 1, updatedAt: 2 },
    ];
    await render();
    const control = host.querySelector("[data-composer-role]");
    // Compare text, not the element: the reporter cannot serialize a jsdom node.
    assert.equal(
      control === null ? null : `${control.getAttribute("data-composer-role")}: ${control.textContent}`,
      null,
      `the composer still shows "${control?.textContent}" (${control?.getAttribute("data-composer-role")}) for a session without a role`,
    );
  } finally {
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup();
    delete globalThis.__React;
  }
});
