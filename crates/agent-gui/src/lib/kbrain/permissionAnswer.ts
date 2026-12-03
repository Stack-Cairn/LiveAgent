import type { createKBrainClient } from "./client";
import type {
  KBrainPermissionAnswer,
  KBrainPermissionDecision,
  KBrainPermissionRequest,
  KBrainTurnParams,
} from "./turn";

/** How many times a prompt K-brain kept waiting after a refused answer is asked again. */
const PERMISSION_ANSWER_RETRIES = 3;

export async function answerKBrainPermission({
  client,
  sessionId,
  runId,
  request,
  prompt,
  permissionSignal,
  runSignal,
  sameBackend,
}: {
  client: Pick<ReturnType<typeof createKBrainClient>, "resolvePermission">;
  sessionId: string;
  runId: string;
  request: KBrainPermissionRequest;
  prompt: NonNullable<KBrainTurnParams["onPermissionRequest"]>;
  permissionSignal: AbortSignal;
  runSignal: AbortSignal;
  sameBackend: () => boolean;
}) {
  let refusal: string | undefined;
  let refusedAnswers = 0;
  while (!permissionSignal.aborted && !runSignal.aborted) {
    const answer = await prompt(request, permissionSignal, refusal);
    if (permissionSignal.aborted || runSignal.aborted) return;
    const { decision, scope, reason } = permissionAnswerFields(answer);
    try {
      if (!sameBackend()) throw new Error("K-brain backend changed during approval");
      await client.resolvePermission(
        sessionId,
        request.permission_id,
        decision,
        runId,
        reason,
        scope,
      );
      return;
    } catch (error) {
      const { status, errorCode } = error as { status?: number; errorCode?: string };
      if (status === 403 && errorCode === "permission_denied_by_rule") return;
      // A competing remember write temporarily claims the waiter. Its failure can
      // restore the same ID without a new request event. Keep a user decision
      // available until permission.resolved (or the end of the run) cancels it.
      if (status === 404) {
        refusal = error instanceof Error ? error.message : String(error);
        continue;
      }
      // K-brain answers 400 and keeps the prompt waiting when it cannot store the
      // remembered rules (a scope it cannot keep, a failed write): ask again.
      if (status === 400 && refusedAnswers < PERMISSION_ANSWER_RETRIES) {
        refusedAnswers += 1;
        refusal = error instanceof Error ? error.message : String(error);
        continue;
      }
      throw error;
    }
  }
}

// Scope only goes with allow_always and a reason only with reject, so a stray field
// cannot widen or explain a different decision.
function permissionAnswerFields(answer: KBrainPermissionAnswer): {
  decision: KBrainPermissionDecision;
  scope?: string;
  reason?: string;
} {
  if (typeof answer === "string") return { decision: answer };
  const scope = answer.decision === "allow_always" ? answer.scope?.trim() : undefined;
  const reason = answer.decision === "reject" ? answer.reason?.trim() : undefined;
  return {
    decision: answer.decision,
    ...(scope ? { scope } : {}),
    ...(reason ? { reason } : {}),
  };
}
