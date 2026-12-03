import assert from "node:assert/strict";
import test from "node:test";
import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const loader = createWebModuleLoader();
const { ChatCommandPipeline } = loader.loadModule("src/lib/chat/stream/chatCommandPipeline.ts");
const { sendComposerCommandTurn } = loader.loadModule("src/app/sendComposerCommandTurn.ts");
const deferred = () => {
  let resolve;
  return { promise: new Promise(r => { resolve = r; }), resolve: value => resolve(value) };
};
const accepted = { runId: "r", conversationId: "c", acceptedSeq: 0 };
const failed = { runId: "r", conversationId: "c", clientRequestId: "req", phase: "failed", errorCode: "conversation_busy", message: "busy" };
function fixture() {
  const errors = [], optimistic = [];
  const pipeline = new ChatCommandPipeline({ getTranscriptStore: () => ({
    addOptimisticUserEntry: e => optimistic.push(e), removeOptimisticUserEntry() {},
    appendLocalError: e => errors.push(e),
  }) });
  return { pipeline, errors, optimistic };
}

for (const before of [false, true]) test(`composer rejection ${before ? "before" : "after"} acceptance restores caller without transcript pollution`, async () => {
  const f = fixture(), ack = deferred(); let settled = false;
  const result = f.pipeline.submit({ conversationId: "c", clientRequestId: "req", message: "/goal task", waitForStart: true, optimistic: false, submit: () => ack.promise }).then(v => { settled = true; return v; });
  if (before) f.pipeline.handleCommandUpdate(failed);
  ack.resolve(accepted); await Promise.resolve(); await Promise.resolve();
  if (!before) { assert.equal(settled, false); f.pipeline.handleCommandUpdate(failed); }
  assert.equal((await result).errorCode, "conversation_busy");
  assert.deepEqual(f.errors, []); assert.deepEqual(f.optimistic, []); assert.equal(f.pipeline.hasPending("c"), false);
});

test("composer start ignores foreign runs and resolves once on its own run", async () => {
  const {pipeline} = fixture(); let settled = false;
  const result = pipeline.submit({ conversationId: "c", clientRequestId: "req", message: "/plan task", waitForStart: true, submit: async () => accepted }).then(v => { settled = true; return v; });
  await Promise.resolve();pipeline.handleRunSignal("c", "foreign", "other");await Promise.resolve();assert.equal(settled,false);
  pipeline.handleRunSignal("c", "r", "req", false);await Promise.resolve();assert.equal(settled,false);
  pipeline.handleRunSignal("c", "r", "req");assert.equal((await result).kind,"settled");pipeline.reset();
});

for (const terminal of ["started", "cancelled", "expired", "unknown"]) {
  test(`role draft keeps its identity beyond 60s and reconnects before ${terminal}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { pipeline } = fixture();
    const draftAck = { ...accepted, conversationId: "" };
    let sends = 0, resumes = 0;
    const result = pipeline.submit({
      conversationId: "draft", clientRequestId: "req", message: "role turn", waitForStart: true,
      submit: async () => { sends++; return draftAck; },
      resume: async () => {
        resumes++;
        if (terminal === "unknown") throw new Error("chat_command_unknown");
        if (terminal !== "started") pipeline.handleCommandUpdate({ ...failed, conversationId: null, errorCode: terminal });
        return terminal === "started" ? accepted : draftAck;
      },
    });
    const { normalizeCommandUpdate } = loader.loadModule("src/lib/chat/stream/streamTypes.ts");
    pipeline.handleCommandUpdate(normalizeCommandUpdate({ run_id: "r", client_request_id: "req", phase: "preparing" }));
    await Promise.resolve();
    t.mock.timers.tick(65_000);
    assert.equal(pipeline.hasPending("draft"), true);
    assert.equal(pipeline.resolveConversationId("draft"), "draft");
    pipeline.resumePendingCommands();
    await Promise.resolve();
    if (terminal === "started") {
      assert.equal(pipeline.hasPending("c"), true);
      pipeline.handleRunSignal("c", "r", "req");
    }
    const outcome = await result;
    assert.equal(outcome.kind, terminal === "started" ? "settled" : "failed");
    if (terminal === "unknown") assert.equal(outcome.message, "chat_command_unknown");
    else if (terminal !== "started") assert.equal(outcome.errorCode, terminal);
    assert.deepEqual([sends, resumes], [1, 1]);
    assert.equal(pipeline.pendingConversationIds().size, 0);
  });
}

test("lost receipt and claim across a long disconnect only look up the original role request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { pipeline } = fixture();
  let sends = 0, lookups = 0, online = false;
  const result = pipeline.submit({
    conversationId: "draft", clientRequestId: "req", message: "role turn", waitForStart: true,
    submit: async () => { sends++; throw new Error("Gateway WebSocket disconnected"); },
    resume: async () => {
      lookups++;
      if (!online) throw new Error("Gateway WebSocket disconnected");
      return accepted;
    },
  });
  await Promise.resolve();
  t.mock.timers.tick(90_000);
  assert.equal(pipeline.hasPending("draft"), true);
  online = true;
  pipeline.resumePendingCommands();
  await Promise.resolve();
  pipeline.handleRunSignal("c", "r", "req");
  assert.equal((await result).kind, "settled");
  assert.equal(sends, 1);
  assert.ok(lookups >= 2);
});

test("ordinary messages still return immediately and keep their optimistic echo", async () => {
  const f=fixture();assert.equal((await f.pipeline.submit({conversationId:"c",clientRequestId:"req",message:"ordinary",submit:async()=>accepted})).kind,"accepted");assert.equal(f.optimistic.length,1);f.pipeline.reset();
});

test("a new conversation binds before waiting for its actual start", async () => {
  const {pipeline}=fixture();
  const result=pipeline.submit({conversationId:"draft",clientRequestId:"req",message:"/plan task",waitForStart:true,submit:async()=>accepted});
  await Promise.resolve();
  assert.equal(pipeline.resolveConversationId("draft"),"c");assert.equal(pipeline.hasPending("c"),true);
  pipeline.handleRunSignal("c","r","req");assert.equal((await result).kind,"settled");
});

test("single plan command is explicit and busy errors are localized", async () => {
  const calls=[];
  await assert.rejects(sendComposerCommandTurn(async(text,options)=>{calls.push(options);return {kind:"failed",errorCode:"conversation_busy",message:"raw"}},k=>k,"/plan task",{kind:"plan"},{isBusy:()=>false,runtimeControls:{planModeEnabled:true}}),/chat.commands.busy/);
  assert.equal(calls[0].planCommand,true);assert.equal(calls[0].promptCommand,undefined);assert.equal(calls[0].waitForStart,true);assert.equal(calls[0].optimisticEcho,false);
});

test("disconnect leaves startup pending for a replayed rejection, reset releases the waiter", async()=>{
 const {pipeline}=fixture();let submissions=0;const result=pipeline.submit({conversationId:"c",clientRequestId:"req",message:"/goal task",waitForStart:true,submit:async()=>{submissions++;if(submissions===2)queueMicrotask(()=>pipeline.handleCommandUpdate(failed));return accepted;}});await Promise.resolve();pipeline.resumePendingCommands();assert.equal((await result).kind,"failed");assert.equal(submissions,2);
 const next=pipeline.submit({conversationId:"c",clientRequestId:"req2",message:"/goal other",waitForStart:true,submit:async()=>({...accepted,runId:"r2"})});await Promise.resolve();pipeline.reset();assert.equal((await next).kind,"settled");
});
