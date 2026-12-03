// A model picked with a role switches the conversation only: the default model for new
// conversations stays the user's own. A manual pick still becomes the default.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const env = await createDomTestEnv({
  mocks: {
    "../../../lib/chat/history/chatHistory": {
      setChatHistoryModel: async (id, json) => ({ id, selectedModelJson: json }),
    },
  },
});
after(() => env.cleanup());
const { React, act, createRoot, loadModule } = env;
const { normalizeSettings } = loadModule("src/lib/settings/index.ts");
const { useChatModelSelection } = loadModule("src/pages/chat/runtime/useChatModelSelection.ts");
const model = (name) => ({ customProviderId: "p", model: name });

test("a role's model applies to the draft only; a manual pick becomes the default", async () => {
  let settings = normalizeSettings({
    customProviders: [
      { id: "p", type: "codex", name: "test", apiKey: "", baseUrl: "", models: ["a", "b", "c"], activeModels: ["a", "b", "c"] },
    ],
    selectedModel: model("a"),
  });
  const rows = new Map([["draft", { id: "draft", selectedModelJson: JSON.stringify(model("a")) }]]);
  const cache = {
    current: new Map([["draft", { selectedModel: model("a"), isSending: false, errorMessage: null }]]),
  };
  const idRef = { current: "draft" };
  const update = (id, fn) => {
    const next = fn(cache.current.get(id));
    cache.current.set(id, next);
    return next;
  };
  const sidebarStore = { peek: (id) => rows.get(id), upsertLocal: (row) => rows.set(row.id, row) };
  let snapshot;
  function Page() {
    snapshot = useChatModelSelection({
      settings,
      setSettings: (fn) => {
        settings = fn(settings);
      },
      t: (key) => key,
      sidebarStore,
      sidebarConversationsById: rows,
      currentConversationId: idRef.current,
      currentConversationSelectedModel: cache.current.get(idRef.current).selectedModel,
      currentConversationIdRef: idRef,
      conversationRuntimeCacheRef: cache,
      updateConversationRuntimeEntry: update,
    });
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = () => act(async () => root.render(React.createElement(Page)));
  try {
    await render();
    await act(async () => snapshot.handleSelectModel(model("b"), { fromRole: true }));
    await render();
    assert.equal(cache.current.get("draft").selectedModel.model, "b", "the draft switched");
    assert.equal(settings.selectedModel.model, "a", "the default stays the user's");
    await act(async () => snapshot.handleSelectModel(model("c")));
    await render();
    assert.equal(settings.selectedModel.model, "c");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
