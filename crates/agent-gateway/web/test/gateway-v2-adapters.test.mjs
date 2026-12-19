import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const loader = createWebModuleLoader({
  rootDir: fileURLToPath(new URL("../", import.meta.url)),
});

const adapters = loader.loadModule("src/lib/gatewaySocketV2/adapters.ts");
const socketShared = loader.loadModule("src/lib/gatewaySocketShared.ts");
const pb = loader.loadModule("@bufbuild/protobuf");
const v2 = loader.loadModule("src/lib/proto/gen/proto/v2/gateway_ws_pb.ts");

const { decodeServerFrame, decodeServerFrameBinary, encodeRequestFrame } = adapters;

function serverFrame(init) {
  return pb.fromJson(v2.WebServerFrameSchema, init);
}

function roundtrip(frame) {
  return decodeServerFrameBinary(pb.toBinary(v2.WebServerFrameSchema, frame));
}

function decodeClientFrame(bytes) {
  return pb.fromBinary(v2.WebClientFrameSchema, bytes);
}

test("chat command payload normalizes conversation references before transport", () => {
  const command = socketShared.buildChatCommandPayload({
    type: "chat.submit",
    conversationId: "conversation-current",
    message: "compare prior conversations",
    referencedConversations: [
      { id: "conversation-current", title: "Current" },
      { id: "conversation-a", title: "  Earlier   investigation  ", cwd: " /a " },
      { id: "conversation-a", title: "Duplicate" },
      { id: "conversation-b", title: "Second" },
      { id: "conversation-c", title: "Third" },
      { id: "conversation-d", title: "Fourth" },
    ],
  });

  assert.deepEqual(command.payload.referenced_conversations, [
    { id: "conversation-a", title: "Earlier investigation", cwd: "/a", updated_at: 0 },
    { id: "conversation-b", title: "Second", cwd: "", updated_at: 0 },
    { id: "conversation-c", title: "Third", cwd: "", updated_at: 0 },
  ]);
});

test("a child conversation's first message carries its parent to the desktop", () => {
  const command = socketShared.buildChatCommandPayload({
    type: "chat.submit",
    message: "first turn",
    parentConversationId: " conversation-parent ",
  });
  assert.equal(command.payload.parent_conversation_id, "conversation-parent");
  const plain = socketShared.buildChatCommandPayload({ type: "chat.submit", message: "hi" });
  assert.equal(plain.payload.parent_conversation_id, "");

  const frame = decodeClientFrame(encodeRequestFrame("req-child", "chat.command", command, "agent-a"));
  assert.equal(frame.payload.case, "chatCommand");
  assert.equal(frame.payload.value.request.parentConversationId, "conversation-parent");
  const plainFrame = decodeClientFrame(
    encodeRequestFrame("req-plain", "chat.command", plain, "agent-a"),
  );
  assert.equal(plainFrame.payload.value.request.parentConversationId, "");
});

test("conversation summaries keep the child-session relation in snake_case", () => {
  const decoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "history-1",
        agent_id: "agent-1",
        agent_response: {
          request_id: "history-1",
          history_list_resp: {
            conversations: [
              { id: "parent", title: "Parent" },
              { id: "child", title: "Child", parent_id: "parent", origin: "user", depth: 1 },
            ],
            total_count: 2,
          },
        },
      }),
    ),
    { agentOnline: true },
  );
  assert.equal(decoded.kind, "response");
  const [parent, child] = decoded.payload.conversations;
  assert.equal(parent.parent_id, "");
  assert.equal(parent.origin, "");
  assert.equal(parent.depth, 0);
  assert.equal(child.parent_id, "parent");
  assert.equal(child.origin, "user");
  assert.equal(child.depth, 1);
});

test("a new conversation's first message carries its role (role_id)", () => {
  const command = socketShared.buildChatCommandPayload({
    type: "chat.submit",
    message: "first turn",
    roleId: " role-1 ",
  });
  assert.equal(command.payload.role_id, "role-1");
  const plain = socketShared.buildChatCommandPayload({ type: "chat.submit", message: "hi" });
  assert.equal(plain.payload.role_id, "");
  const frame = decodeClientFrame(encodeRequestFrame("req-role", "chat.command", command, "agent-a"));
  assert.equal(frame.payload.value.request.roleId, "role-1");
  const plainFrame = decodeClientFrame(
    encodeRequestFrame("req-plain", "chat.command", plain, "agent-a"),
  );
  assert.equal(plainFrame.payload.value.request.roleId, "");
});

test("roles named with @ travel as referenced_roles: IDs only, each once, at most eight", () => {
  const named = [
    { id: "backend", name: "Backend" },
    { id: "backend", name: "again" },
    { id: "bad id", name: "x" },
    ...Array.from({ length: 10 }, (_, index) => ({ id: `r${index}`, name: `R${index}` })),
  ];
  const command = socketShared.buildChatCommandPayload({
    type: "chat.submit",
    message: "ask [role: Backend](role:backend)",
    referencedRoles: named,
  });
  assert.deepEqual(command.payload.referenced_roles.slice(0, 2), [{ id: "backend" }, { id: "r0" }]);
  assert.equal(command.payload.referenced_roles.length, 8);
  const frame = decodeClientFrame(encodeRequestFrame("req-roles", "chat.command", command, "agent-a"));
  assert.deepEqual(
    frame.payload.value.request.referencedRoles.map((role) => role.id),
    ["backend", "r0", "r1", "r2", "r3", "r4", "r5", "r6"],
  );
  // The conversation references still travel next to them.
  const plain = socketShared.buildChatCommandPayload({
    type: "chat.submit",
    message: "hi",
    referencedConversations: [{ id: "c-1", title: "Earlier" }],
  });
  assert.deepEqual(plain.payload.referenced_roles, []);
  const plainFrame = decodeClientFrame(
    encodeRequestFrame("req-plain-roles", "chat.command", plain, "agent-a"),
  );
  assert.deepEqual(plainFrame.payload.value.request.referencedRoles, []);
  assert.equal(plainFrame.payload.value.request.referencedConversations[0].id, "c-1");
});

test("conversation summaries carry the role snapshot as role_json", () => {
  const role = JSON.stringify({ id: "role-1", name: "Reviewer", access: "readonly" });
  const decoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "history-2",
        agent_id: "agent-1",
        agent_response: {
          request_id: "history-2",
          history_list_resp: {
            conversations: [
              { id: "plain", title: "Plain" },
              { id: "with-role", title: "Role", role_json: role },
            ],
            total_count: 2,
          },
        },
      }),
    ),
    { agentOnline: true },
  );
  const [plain, withRole] = decoded.payload.conversations;
  assert.equal(plain.role_json, "");
  assert.equal(withRole.role_json, role);
});

test("provider model requests carry the stored provider identity to the desktop", () => {
  const encoded = encodeRequestFrame(
    "provider-models-1",
    "provider.models",
    {
      type: "codex",
      base_url: "https://relay.example.com/v1",
      api_key: "",
      use_system_proxy: true,
      models_url: "https://relay.example.com/models",
      provider_id: "provider-a",
      is_full_url: true,
      request_format: "openai-completions",
    },
    "agent-1",
  );
  const frame = decodeClientFrame(encoded);
  assert.equal(frame.agentId, "agent-1");
  assert.equal(frame.payload.value.payload.case, "providerModels");
  assert.deepEqual(
    {
      providerType: frame.payload.value.payload.value.providerType,
      baseUrl: frame.payload.value.payload.value.baseUrl,
      apiKey: frame.payload.value.payload.value.apiKey,
      useSystemProxy: frame.payload.value.payload.value.useSystemProxy,
      modelsUrl: frame.payload.value.payload.value.modelsUrl,
      providerId: frame.payload.value.payload.value.providerId,
      isFullUrl: frame.payload.value.payload.value.isFullUrl,
      requestFormat: frame.payload.value.payload.value.requestFormat,
    },
    {
      providerType: "codex",
      baseUrl: "https://relay.example.com/v1",
      apiKey: "",
      useSystemProxy: true,
      modelsUrl: "https://relay.example.com/models",
      providerId: "provider-a",
      isFullUrl: true,
      requestFormat: "openai-completions",
    },
  );
});

test("chat file open requests remain agent-scoped and preserve source locations", () => {
  const encoded = encodeRequestFrame(
    "file-open-1",
    "chat.file_open",
    {
      conversation_id: "conversation-1",
      workdir: "C:/work",
      path: "src/a.ts",
      source: "relative",
      line: 12,
      end_line: 20,
      column: 4,
      open_in_file_manager: false,
    },
    "agent-1",
  );
  const frame = decodeClientFrame(encoded);
  assert.equal(frame.agentId, "agent-1");
  assert.equal(frame.payload.case, "agentRequest");
  assert.equal(frame.payload.value.payload.case, "chatFileOpen");
  assert.deepEqual(
    {
      conversationId: frame.payload.value.payload.value.conversationId,
      workdir: frame.payload.value.payload.value.workdir,
      path: frame.payload.value.payload.value.path,
      source: frame.payload.value.payload.value.source,
      line: frame.payload.value.payload.value.line,
      endLine: frame.payload.value.payload.value.endLine,
      column: frame.payload.value.payload.value.column,
    },
    {
      conversationId: "conversation-1",
      workdir: "C:/work",
      path: "src/a.ts",
      source: "relative",
      line: 12,
      endLine: 20,
      column: 4,
    },
  );

  const decoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "file-open-1",
        agent_id: "agent-1",
        agent_response: {
          request_id: "file-open-1",
          chat_file_open_resp: {
            action: "editor",
            kind: "file",
            workdir: "C:/work",
            path: "src/a.ts",
            line: 12,
            end_line: 20,
            column: 4,
          },
        },
      }),
    ),
    { agentOnline: true },
  );
  assert.equal(decoded.kind, "response");
  assert.deepEqual(decoded.payload, {
    action: "editor",
    kind: "file",
    workdir: "C:/work",
    path: "src/a.ts",
    line: 12,
    endLine: 20,
    column: 4,
    outsideWorkspace: false,
  });
});

test("workspace root grants round-trip through the agent-scoped gateway protocol", () => {
  const encoded = encodeRequestFrame(
    "workspace-roots-1",
    "workspace_root_grants.apply",
    {
      project_id: "project-1",
      project_path: "C:/work/project",
      grants: [
        {
          id: "grant-1",
          alias: "shared",
          display_path: "C:/work/shared",
          access: "read",
        },
        {
          alias: "generated",
          display_path: "C:/work/generated",
          access: "write",
        },
      ],
    },
    "agent-1",
  );
  const frame = decodeClientFrame(encoded);
  assert.equal(frame.agentId, "agent-1");
  assert.equal(frame.payload.value.payload.case, "workspaceRootGrants");
  assert.equal(frame.payload.value.payload.value.action, "apply");
  assert.equal(frame.payload.value.payload.value.grants[0].id, "grant-1");
  assert.equal(frame.payload.value.payload.value.grants[1].id, undefined);
  assert.equal(frame.payload.value.payload.value.grants[1].access, "write");

  const decoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "workspace-roots-1",
        agent_id: "agent-1",
        agent_response: {
          request_id: "workspace-roots-1",
          workspace_root_grants_resp: {
            grants: [
              {
                id: "grant-1",
                project_id: "project-1",
                project_path_key: "c:/work/project",
                alias: "shared",
                display_path: "C:/work/shared",
                canonical_path: "C:/work/shared",
                access: "read",
                state: "active",
                created_at: 1700000000000,
                updated_at: 1700000001000,
              },
            ],
          },
        },
      }),
    ),
    { agentOnline: true },
  );
  assert.equal(decoded.kind, "response");
  assert.deepEqual(decoded.payload.grants[0], {
    id: "grant-1",
    projectId: "project-1",
    projectPathKey: "c:/work/project",
    alias: "shared",
    displayPath: "C:/work/shared",
    canonicalPath: "C:/work/shared",
    access: "read",
    state: "active",
    createdAt: 1700000000000,
    updatedAt: 1700000001000,
  });

  const revokeFrame = decodeClientFrame(
    encodeRequestFrame(
      "workspace-roots-revoke-1",
      "workspace_root_grants.revoke",
      { project_id: "history-a1b2c3" },
      "agent-1",
    ),
  );
  assert.equal(revokeFrame.agentId, "agent-1");
  assert.equal(revokeFrame.payload.value.payload.case, "workspaceRootGrants");
  assert.deepEqual(
    {
      action: revokeFrame.payload.value.payload.value.action,
      projectId: revokeFrame.payload.value.payload.value.projectId,
      projectPath: revokeFrame.payload.value.payload.value.projectPath,
      grants: revokeFrame.payload.value.payload.value.grants,
    },
    {
      action: "revoke",
      projectId: "history-a1b2c3",
      projectPath: "",
      grants: [],
    },
  );
});

test("checkpoint requests and responses round-trip through the agent-scoped gateway protocol", () => {
  const common = {
    conversation_id: "conversation-1",
    turn_seq: 7,
    authorized_roots: ["C:/work/project", "C:/work/shared"],
  };
  for (const [type, expectedCount] of [
    ["checkpoint.list", 0],
    ["checkpoint.diff", 0],
    ["checkpoint.rewind", 1],
  ]) {
    const encoded = encodeRequestFrame(
      `checkpoint-${type}`,
      type,
      {
        ...common,
        expected:
          expectedCount > 0
            ? [{ key: "C:/work/project\u0001src/a.ts", current_hash: "hash-at-preview" }]
            : undefined,
      },
      "agent-1",
    );
    const frame = decodeClientFrame(encoded);
    assert.equal(frame.agentId, "agent-1");
    assert.equal(frame.payload.value.payload.case, "checkpoint");
    assert.equal(frame.payload.value.payload.value.action, type.slice("checkpoint.".length));
    assert.equal(frame.payload.value.payload.value.conversationId, common.conversation_id);
    assert.equal(Number(frame.payload.value.payload.value.turnSeq), common.turn_seq);
    assert.deepEqual(frame.payload.value.payload.value.authorizedRoots, common.authorized_roots);
    assert.equal(frame.payload.value.payload.value.expected.length, expectedCount);
    if (expectedCount > 0) {
      assert.deepEqual(
        {
          key: frame.payload.value.payload.value.expected[0].key,
          currentHash: frame.payload.value.payload.value.expected[0].currentHash,
        },
        {
          key: "C:/work/project\u0001src/a.ts",
          currentHash: "hash-at-preview",
        },
      );
    }
  }

  const decoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "checkpoint-list",
        agent_id: "agent-1",
        agent_response: {
          checkpoint_resp: {
            action: "list",
            result_json: JSON.stringify([
              {
                turnSeq: 7,
                turnId: "message-7",
                fileCount: 1,
                dirCount: 0,
                incomplete: false,
                firstCapturedAt: 1700000000000,
              },
            ]),
          },
        },
      }),
    ),
    { agentOnline: true },
  );
  assert.equal(decoded.kind, "response");
  assert.deepEqual(decoded.payload, [
    {
      turnSeq: 7,
      turnId: "message-7",
      fileCount: 1,
      dirCount: 0,
      incomplete: false,
      firstCapturedAt: 1700000000000,
    },
  ]);
});

test("adapters convert int64/uint64 fields to Number at realistic maxima", () => {
  // 毫秒时间戳（2100 年）与 MAX_SAFE_INTEGER 边界都必须无损转换。
  const year2100Ms = 4102444800000;
  const maxSafe = Number.MAX_SAFE_INTEGER;

  const statusDecoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        status: {
          online: true,
          connected_since: year2100Ms,
          last_heartbeat: maxSafe,
          runtime_last_heartbeat: year2100Ms,
          runtime_state: "ready",
        },
      }),
    ),
    { agentOnline: true },
  );
  assert.equal(statusDecoded.kind, "event");
  assert.equal(statusDecoded.payload.connected_since, year2100Ms);
  assert.equal(statusDecoded.payload.last_heartbeat, maxSafe);
  assert.equal(statusDecoded.payload.runtime_last_heartbeat, year2100Ms);
  assert.equal(typeof statusDecoded.payload.connected_since, "number");

  const activityDecoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        chat_activity: {
          conversation_id: "conversation-1",
          running: true,
          updated_at_ms: year2100Ms,
        },
      }),
    ),
    { agentOnline: true },
  );
  assert.equal(activityDecoded.payload.updated_at, year2100Ms);

  // uint64 revision（tunnel_state）同样落在 Number 域。
  const tunnelDecoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        tunnel_state: { revision: maxSafe, agent_online: true },
      }),
    ),
    { agentOnline: true },
  );
  assert.equal(tunnelDecoded.payload.revision, maxSafe);
  assert.equal(typeof tunnelDecoded.payload.revision, "number");
});

test("decodeServerFrame dispatches on the oneof arm", () => {
  const ping = decodeServerFrame(roundtrip(serverFrame({ ping: { timestamp: 123 } })), {
    agentOnline: false,
  });
  assert.deepEqual(ping, { kind: "ping", timestamp: 123 });

  const localError = decodeServerFrame(
    roundtrip(serverFrame({ request_id: "req-1", local_error: { message: "agent offline" } })),
    { agentOnline: false },
  );
  assert.deepEqual(localError, {
    kind: "error",
    requestId: "req-1",
    agentId: "",
    message: "agent offline",
  });

  // status 臂：带 request_id 是响应，空 request_id 是广播。
  const statusResponse = decodeServerFrame(
    roundtrip(serverFrame({ request_id: "req-2", status: { online: true } })),
    { agentOnline: false },
  );
  assert.equal(statusResponse.kind, "response");
  const statusEvent = decodeServerFrame(roundtrip(serverFrame({ status: { online: true } })), {
    agentOnline: false,
  });
  assert.equal(statusEvent.kind, "event");
  assert.equal(statusEvent.type, "status.event");

  const ack = decodeServerFrame(
    roundtrip(serverFrame({ request_id: "req-3", ack: { ok: true } })),
    { agentOnline: false },
  );
  assert.deepEqual(ack, { kind: "response", requestId: "req-3", agentId: "", payload: { ok: true } });

  // agent_response 的 error 臂映射为统一请求错误。
  const agentError = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "req-4",
        agent_response: { error: { code: 99, message: "boom" } },
      }),
    ),
    { agentOnline: false },
  );
  assert.deepEqual(agentError, { kind: "error", requestId: "req-4", agentId: "", message: "boom" });

  // 空载荷帧被忽略。
  const empty = decodeServerFrame(pb.create(v2.WebServerFrameSchema, {}), { agentOnline: false });
  assert.equal(empty, null);
});

test("agent_list status entries preserve optional client names", () => {
  const decoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "agents-with-names",
        agent_list: {
          agents: [
            { agent_id: "agent-a", online: true, name: "Office desktop" },
            { agent_id: "agent-b", online: false },
          ],
        },
      }),
    ),
    { agentOnline: true },
  );

  assert.equal(decoded.kind, "response");
  assert.equal(decoded.payload.agents[0].name, "Office desktop");
  assert.equal(decoded.payload.agents[1].name, undefined);
});

test("chat_event payload_json roundtrips to the expected event object", () => {
  const payload = {
    type: "token",
    conversation_id: "conversation-1",
    run_id: "run-1",
    seq: 42,
    text: "你好 · emoji 🎯",
    usage: { input: 10, output: 20 },
  };
  const decoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        chat_event: {
          conversation_id: "conversation-1",
          seq: 42,
          payload_json: Buffer.from(JSON.stringify(payload)).toString("base64"),
        },
      }),
    ),
    { agentOnline: false },
  );
  assert.equal(decoded.kind, "event");
  assert.equal(decoded.type, "chat.event");
  assert.deepEqual(decoded.payload, payload);

  // chat_subscribed 的 events_json 逐条解析。
  const subscribed = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "req-1",
        chat_subscribed: {
          conversation_id: "conversation-1",
          stream_epoch: "epoch-1",
          latest_seq: 42,
          events_json: [Buffer.from(JSON.stringify(payload)).toString("base64")],
        },
      }),
    ),
    { agentOnline: false },
  );
  assert.equal(subscribed.kind, "response");
  assert.deepEqual(subscribed.payload.events, [payload]);
  assert.equal(subscribed.payload.latest_seq, 42);
});

test("process_state injects the client-tracked agent_online flag", () => {
  const frame = roundtrip(
    serverFrame({
      process_state: {
        revision: 7,
        processes: [
          {
            id: "proc-1",
            label: "dev server",
            pid: 4321,
            started_at: 1700000000000,
            running: true,
          },
        ],
      },
    }),
  );
  const online = decodeServerFrame(frame, { agentOnline: true });
  assert.equal(online.type, "process.state");
  assert.equal(online.payload.agent_online, true);
  assert.equal(online.payload.revision, 7);
  assert.equal(online.payload.processes[0].started_at, 1700000000000);
  // 未置位的 optional finished_at / exit_code 不出现在结果中。
  assert.equal("finished_at" in online.payload.processes[0], false);
  assert.equal("exit_code" in online.payload.processes[0], false);

  const offline = decodeServerFrame(frame, { agentOnline: false });
  assert.equal(offline.payload.agent_online, false);
});

test("encodeRequestFrame maps request types onto GatewayEnvelope arms", () => {
  const listFrame = decodeClientFrame(
    encodeRequestFrame("req-1", "history.list", { page: 2, page_size: 50, cwd: "/tmp/p" }, "agent-a"),
  );
  assert.equal(listFrame.requestId, "req-1");
  assert.equal(listFrame.payload.case, "agentRequest");
  assert.equal(listFrame.payload.value.payload.case, "historyList");
  assert.deepEqual(
    {
      page: listFrame.payload.value.payload.value.page,
      pageSize: listFrame.payload.value.payload.value.pageSize,
      cwd: listFrame.payload.value.payload.value.cwd,
    },
    { page: 2, pageSize: 50, cwd: "/tmp/p" },
  );

  const terminalFrame = decodeClientFrame(
    encodeRequestFrame("req-2", "terminal.create", {
      conversation_id: "conversation-1",
      run_id: "run-1",
      cwd: "/workspace",
      project_path_key: "/workspace",
      cols: 120,
      rows: 40,
    }, "agent-a"),
  );
  assert.equal(terminalFrame.payload.value.payload.case, "terminalRequest");
  assert.equal(terminalFrame.payload.value.payload.value.action, "create");
  assert.equal(terminalFrame.payload.value.payload.value.conversationId, "conversation-1");
  assert.equal(terminalFrame.payload.value.payload.value.runId, "run-1");
  assert.equal(terminalFrame.payload.value.payload.value.cols, 120);

  // chat.command 的 64 位字段在出站边界收窄为 bigint。
  const commandFrame = decodeClientFrame(
    encodeRequestFrame("req-3", "chat.command", {
      type: "chat.submit",
      payload: {
        message: "hi",
        conversation_id: "conversation-1",
        client_request_id: "client-1",
        uploaded_files: [
          {
            relative_path: "a.png",
            absolute_path: "/tmp/a.png",
            file_name: "a.png",
            kind: "image",
            size_bytes: 4102444800000,
          },
        ],
        referenced_conversations: [
          {
            id: "conversation-source",
            title: "Earlier investigation",
            cwd: "/workspace/source",
            updated_at: 1772000000000,
          },
        ],
        queue_policy: "auto",
      },
    }, "agent-a"),
  );
  assert.equal(commandFrame.payload.case, "chatCommand");
  assert.equal(commandFrame.payload.value.request.uploadedFiles[0].sizeBytes, 4102444800000n);
  assert.deepEqual(commandFrame.payload.value.request.referencedConversations, [
    {
      $typeName: "liveagent.gateway.v2.ChatConversationReference",
      id: "conversation-source",
      title: "Earlier investigation",
      cwd: "/workspace/source",
      updatedAt: 1772000000000n,
    },
  ]);

  assert.throws(
    () => encodeRequestFrame("missing-agent", "status.get", {}),
    /agent_id is required/,
  );
  assert.throws(
    () => encodeRequestFrame("req-4", "not.a.request", {}),
    /unsupported gateway request type/,
  );
});

test("trajectory fetch keeps prompt section ids and subagent run ids in separate proto fields", () => {
  const frame = decodeClientFrame(
    encodeRequestFrame(
      "trajectory-1",
      "trajectory.fetch",
      {
        conversation_id: "conversation-1",
        section_ids: ["section-a"],
        subagent_run_ids: ["run-a", "run-b"],
        include_subagent_runs: true,
      },
      "agent-a",
    ),
  );

  assert.equal(frame.payload.value.payload.case, "trajectoryFetch");
  const request = frame.payload.value.payload.value;
  assert.deepEqual(request.sectionIds, ["section-a"]);
  assert.deepEqual(request.subagentRunIds, ["run-a", "run-b"]);
  assert.equal(request.includeSubagentRuns, true);
});

// Computer Use 设置页只中继两个只读 action；返回的 JSON 就是桌面端那两条 Tauri
// 命令的原始返回值，设置页在两端读到的是同一个对象。
test("cua driver status requests carry the read-only action and decode the host payload verbatim", () => {
  const probe = decodeClientFrame(
    encodeRequestFrame("cua-1", "cua.driver.probe", {}, "agent-1"),
  );
  assert.equal(probe.payload.value.payload.case, "cuaDriver");
  assert.equal(probe.payload.value.payload.value.action, "probe");

  const permissions = decodeClientFrame(
    encodeRequestFrame("cua-2", "cua.driver.permissions_status", {}, "agent-1"),
  );
  assert.equal(permissions.payload.value.payload.case, "cuaDriver");
  assert.equal(permissions.payload.value.payload.value.action, "permissions_status");

  const decoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "cua-1",
        agent_id: "agent-1",
        agent_response: {
          request_id: "cua-1",
          cua_driver_resp: {
            action: "probe",
            result_json: JSON.stringify({
              installed: true,
              path: "/Users/a/.local/bin/cua-driver",
              version: "0.4.1",
              mcpCommand: "/Users/a/.local/bin/cua-driver",
              mcpArgs: ["mcp"],
              permissionsRequired: true,
              error: null,
            }),
          },
        },
      }),
    ),
    { agentOnline: true },
  );
  assert.equal(decoded.kind, "response");
  assert.deepEqual(decoded.payload, {
    installed: true,
    path: "/Users/a/.local/bin/cua-driver",
    version: "0.4.1",
    mcpCommand: "/Users/a/.local/bin/cua-driver",
    mcpArgs: ["mcp"],
    permissionsRequired: true,
    error: null,
  });
});

test("queue edit responses decode through the real adapter into native editor JSON fields", () => {
  for (const uploadedFilesJson of [undefined, "", "[]", '[{"id":"file-1"}]']) {
    const item = {
      id: "queued-1", previewText: "edit me", fileCount: 0, createdAt: 1,
      source: "webui", editable: true,
      draftJson: JSON.stringify({ text: "edit me", segments: [{ type: "text", text: "edit me" }] }),
      ...(uploadedFilesJson === undefined ? {} : { uploadedFilesJson }),
    };
    const decoded = decodeServerFrame(roundtrip(serverFrame({
      requestId: "queue-edit", agentId: "kbrain",
      agentResponse: { chatQueueResp: {
        accepted: true, revision: "6", itemJson: JSON.stringify(item),
        snapshotJson: JSON.stringify({ conversationId: "conv-1", revision: 6, items: [] }),
      } },
    })), { agentOnline: true });
    const response = socketShared.normalizeChatQueueResponse(decoded.payload);
    assert.equal(response.accepted, true);
    assert.equal(response.item.id, "queued-1");
    assert.equal(response.snapshot.revision, 6);
    assert.equal(JSON.parse(response.item.draftJson).text, "edit me");
    assert.deepEqual(JSON.parse(response.item.uploadedFilesJson), JSON.parse(uploadedFilesJson || "[]"));
    const commit = decodeClientFrame(encodeRequestFrame("queue-commit", "chat_queue.edit_commit", {
      conversation_id: "conv-1", item_id: response.item.id, revision: response.snapshot.revision,
      draft_json: response.item.draftJson, uploaded_files_json: response.item.uploadedFilesJson,
    }, "kbrain"));
    assert.equal(commit.payload.value.payload.value.draftJson, response.item.draftJson);
    assert.equal(commit.payload.value.payload.value.uploadedFilesJson, response.item.uploadedFilesJson);
  }
});

test("queued command update decoded by the adapter settles the actual startup pipeline", async () => {
  const { ChatCommandPipeline } = loader.loadModule("src/lib/chat/stream/chatCommandPipeline.ts");
  const errors = [];
  const pipeline = new ChatCommandPipeline({
    getTranscriptStore: () => ({ removeOptimisticUserEntry() {}, appendLocalError: (message) => errors.push(message) }),
  });
  try {
    await pipeline.submit({ conversationId: "conv-1", clientRequestId: "client-1", message: "queued", optimistic: false,
      submit: async () => ({ runId: "run-1", conversationId: "conv-1", acceptedSeq: 1 }),
    });
    assert.equal(pipeline.hasPending("conv-1"), true);
    const decoded = decodeServerFrame(roundtrip(serverFrame({ chatCommandUpdate: {
      runId: "run-1", clientRequestId: "client-1", conversationId: "conv-1", phase: "queued_in_gui",
    } })), { agentOnline: true });
    pipeline.handleCommandUpdate({ runId: decoded.payload.run_id, clientRequestId: decoded.payload.client_request_id,
      conversationId: decoded.payload.conversation_id, phase: decoded.payload.phase });
    assert.equal(pipeline.hasPending("conv-1"), false);
    assert.deepEqual(errors, []);
  } finally {
    pipeline.reset();
  }
});

test("queue edit cancel preserves the original conversation and removed item identity", () => {
  const encoded = decodeClientFrame(encodeRequestFrame("cancel-edit", "chat_queue.edit_cancel", {
    conversation_id: "conversation-original",
    item_id: "removed-queue-item",
  }, "kbrain"));
  assert.equal(encoded.agentId, "kbrain");
  assert.equal(encoded.payload.value.payload.value.action, "edit_cancel");
  assert.equal(encoded.payload.value.payload.value.conversationId, "conversation-original");
  assert.equal(encoded.payload.value.payload.value.itemId, "removed-queue-item");
});

// 代理服务检测：检测与测速都在桌面宿主上执行，测速参数规整成固定三个字段，
// 返回的 JSON 与桌面 Tauri 命令同一份。
test("proxy detect requests carry the action and normalized test input", () => {
  const detect = decodeClientFrame(encodeRequestFrame("proxy-1", "proxy.detect", {}, "agent-1"));
  assert.equal(detect.payload.value.payload.case, "proxyDetect");
  assert.equal(detect.payload.value.payload.value.action, "detect");
  assert.equal(detect.payload.value.payload.value.inputJson, "");

  const probe = decodeClientFrame(
    encodeRequestFrame(
      "proxy-2",
      "proxy.test",
      { type: "socks5", host: " 127.0.0.1 ", port: 7891, password: "secret" },
      "agent-1",
    ),
  );
  assert.equal(probe.payload.value.payload.case, "proxyDetect");
  assert.equal(probe.payload.value.payload.value.action, "test");
  assert.deepEqual(JSON.parse(probe.payload.value.payload.value.inputJson), {
    type: "socks5",
    host: "127.0.0.1",
    port: 7891,
  });

  const candidates = [
    {
      id: "http://127.0.0.1:7890",
      type: "http",
      host: "127.0.0.1",
      port: 7890,
      processName: "FlClashCore",
      sources: ["os", "listen"],
      authRequired: false,
    },
  ];
  const decoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "proxy-1",
        agent_id: "agent-1",
        agent_response: {
          request_id: "proxy-1",
          proxy_detect_resp: { action: "detect", result_json: JSON.stringify({ candidates }) },
        },
      }),
    ),
    { agentOnline: true },
  );
  assert.equal(decoded.kind, "response");
  assert.deepEqual(decoded.payload, { candidates });
});

test("Planning v2 preserves CAS and taxonomy payloads and identifies the invalidated Agent", () => {
  const input = { requestId: "request-stable", action: "todo.update", id: "todo-1", expectedRevision: 7, data: { groupId: "group-1", tagIds: ["tag-1"], projectId: "project-1", reminderMinutes: 15 } };
  const frame = decodeClientFrame(encodeRequestFrame("planning-1", "planning.manage", { action: "mutate", input }, "agent-1"));
  assert.equal(frame.payload.value.payload.case, "planning");
  assert.equal(frame.payload.value.payload.value.action, "mutate");
  assert.deepEqual(JSON.parse(frame.payload.value.payload.value.inputJson), input);
  const conflict = {status:"conflict",seq:8,item:{id:"todo-1",revision:8}};
  const decoded = decodeServerFrame(roundtrip(serverFrame({request_id:"planning-1",agent_id:"agent-1",agent_response:{request_id:"planning-1",planning_resp:{result_json:JSON.stringify(conflict)}}})),{agentOnline:true});
  assert.equal(decoded.kind,"response");assert.deepEqual(decoded.payload,conflict);
  const changed = decodeServerFrame(roundtrip(serverFrame({agent_id:"agent-1",planning_changed:{seq:"9"}})),{agentOnline:true});
  assert.equal(changed.type,"planning.changed");assert.equal(changed.agentId,"agent-1");assert.equal(changed.payload.seq,9);
});

test("permission rules requests carry the action and only the rule fields", () => {
  const list = decodeClientFrame(
    encodeRequestFrame("rules-1", "permission.rules.list", { workspace: "D:\\w", session_id: "s1" }, "agent-1"),
  );
  assert.equal(list.payload.value.payload.case, "permissionRules");
  assert.equal(list.payload.value.payload.value.action, "list");
  assert.deepEqual(JSON.parse(list.payload.value.payload.value.inputJson), { workspace: "D:\\w" });

  const add = decodeClientFrame(
    encodeRequestFrame(
      "rules-2",
      "permission.rules.add",
      { rule: " Bash(rm:*) ", effect: "deny", scope: "project", workspace: "/w", extra: 1 },
      "agent-1",
    ),
  );
  assert.equal(add.payload.value.payload.value.action, "add");
  assert.deepEqual(JSON.parse(add.payload.value.payload.value.inputJson), {
    rule: "Bash(rm:*)",
    effect: "deny",
    scope: "project",
    workspace: "/w",
  });

  const remove = decodeClientFrame(
    encodeRequestFrame("rules-3", "permission.rules.delete", { id: "r_1", scope: "user" }, "agent-1"),
  );
  assert.equal(remove.payload.value.payload.value.action, "delete");
  assert.deepEqual(JSON.parse(remove.payload.value.payload.value.inputJson), { id: "r_1", scope: "user" });

  const rules = { project_root: "D:\\w", rules: [{ id: "r_1", rule: "Bash(ls:*)", effect: "allow", scope: "project" }] };
  const decoded = decodeServerFrame(
    roundtrip(
      serverFrame({
        request_id: "rules-1",
        agent_id: "agent-1",
        agent_response: {
          request_id: "rules-1",
          permission_rules_resp: { result_json: JSON.stringify(rules) },
        },
      }),
    ),
    { agentOnline: true },
  );
  assert.equal(decoded.kind, "response");
  assert.deepEqual(decoded.payload, rules);
});

test("usage stats requests carry days and time zone; unsupported answers are not errors", () => {
  const request = decodeClientFrame(
    encodeRequestFrame("usage-1", "usage.stats", { days: 371, timezone: " Asia/Shanghai ", extra: 1 }, "agent-1"),
  );
  assert.equal(request.payload.value.payload.case, "usageStats");
  assert.equal(request.payload.value.payload.value.days, 371);
  assert.equal(request.payload.value.payload.value.timezone, "Asia/Shanghai");

  const response = (usage_stats_resp) =>
    decodeServerFrame(
      roundtrip(
        serverFrame({
          request_id: "usage-1",
          agent_id: "agent-1",
          agent_response: { request_id: "usage-1", usage_stats_resp },
        }),
      ),
      { agentOnline: true },
    );
  const stats = { timezone: "Asia/Shanghai", totals: { total: 12 }, daily: [], models: [] };
  const ready = response({ result_json: JSON.stringify(stats) });
  assert.equal(ready.kind, "response");
  assert.deepEqual(ready.payload, { available: true, stats });
  assert.deepEqual(response({ unsupported: true }).payload, { available: false });
});

test("provider probe requests carry the discovery draft plus the chat model", () => {
  const request = decodeClientFrame(
    encodeRequestFrame(
      "probe-1",
      "provider.probe",
      {
        type: " codex ",
        base_url: "https://relay.example.com/v1",
        api_key: "",
        use_system_proxy: true,
        models_url: "https://relay.example.com/models",
        provider_id: "provider-a",
        is_full_url: false,
        custom_headers: [{ key: " X-Org ", value: "acme" }],
        request_format: "openai-completions",
        model: " gpt-test ",
      },
      "agent-1",
    ),
  );
  assert.equal(request.agentId, "agent-1");
  assert.equal(request.payload.value.payload.case, "providerProbe");
  const probe = request.payload.value.payload.value;
  assert.deepEqual(
    {
      providerType: probe.providerType,
      baseUrl: probe.baseUrl,
      apiKey: probe.apiKey,
      useSystemProxy: probe.useSystemProxy,
      modelsUrl: probe.modelsUrl,
      providerId: probe.providerId,
      isFullUrl: probe.isFullUrl,
      headers: probe.customHeaders.headers.map(({ name, value }) => ({ name, value })),
      requestFormat: probe.requestFormat,
      model: probe.model,
      checkOnly: probe.checkOnly,
    },
    {
      providerType: "codex",
      baseUrl: "https://relay.example.com/v1",
      apiKey: "",
      useSystemProxy: true,
      modelsUrl: "https://relay.example.com/models",
      providerId: "provider-a",
      isFullUrl: false,
      headers: [{ name: "X-Org", value: "acme" }],
      requestFormat: "openai-completions",
      model: "gpt-test",
      checkOnly: false,
    },
  );

  // A draft that names neither stays three-state, so the desktop keeps the saved values.
  const bare = decodeClientFrame(
    encodeRequestFrame("probe-2", "provider.probe", { type: "codex", base_url: "https://h/v1" }, "agent-1"),
  ).payload.value.payload.value;
  assert.equal(bare.isFullUrl, undefined);
  assert.equal(bare.customHeaders, undefined);
  assert.equal(bare.model, "");

  const check = decodeClientFrame(
    encodeRequestFrame("probe-3", "provider.probe.check", { type: "codex" }, "agent-1"),
  ).payload.value.payload;
  assert.equal(check.case, "providerProbe");
  assert.equal(check.value.checkOnly, true);
  assert.equal(check.value.providerType, "");
});

test("provider probe and diagnostics log answers keep K-brain's JSON; unsupported is not an error", () => {
  const response = (agent_response) =>
    decodeServerFrame(
      roundtrip(
        serverFrame({
          request_id: "diag-1",
          agent_id: "agent-1",
          agent_response: { request_id: "diag-1", ...agent_response },
        }),
      ),
      { agentOnline: true },
    );

  const probe = {
    providerId: "provider-a",
    endpoint: "https://relay.example.com",
    addressClass: "public",
    proxy: { mode: "managed", route: "direct", useSystemProxy: false },
    steps: [{ name: "tls", ok: false, skipped: false, errorCode: "unreachable" }],
    ok: false,
  };
  const ready = response({ provider_probe_resp: { probe_json: JSON.stringify(probe) } });
  assert.equal(ready.kind, "response");
  assert.deepEqual(ready.payload, { available: true, probe });
  assert.deepEqual(response({ provider_probe_resp: {} }).payload, { available: true, probe: null });
  assert.deepEqual(response({ provider_probe_resp: { unsupported: true } }).payload, {
    available: false,
  });

  const request = decodeClientFrame(
    encodeRequestFrame("logs-1", "diagnostics.logs", { anything: 1 }, "agent-1"),
  );
  assert.equal(request.payload.value.payload.case, "diagnosticsLogs");
  const logs = {
    files: [{ name: "k-brain.log", content: "line\n", truncated: true, originalBytes: 859552 }],
  };
  assert.deepEqual(response({ diagnostics_logs_resp: { logs_json: JSON.stringify(logs) } }).payload, {
    available: true,
    logs,
  });
  assert.deepEqual(response({ diagnostics_logs_resp: { unsupported: true } }).payload, {
    available: false,
  });
});
