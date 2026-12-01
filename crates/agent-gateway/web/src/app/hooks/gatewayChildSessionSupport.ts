// Child sessions started from the WebUI. The WebUI cannot read K-brain's capabilities: the
// desktop refuses a child request with child_sessions_unsupported (a direct K-brain target
// refuses it in the gateway), and the WebUI then hides the entry until the connection drops.
// The parent of a draft lives here until the draft's first message carries it as
// ChatRequest.parent_conversation_id.

export const CHILD_SESSIONS_UNSUPPORTED = "child_sessions_unsupported";

const draftParents = new Map<string, string>();

export function recordGatewayChildConversation(draftId: string, parentId: string): void {
  const id = draftId.trim();
  const parent = parentId.trim();
  if (!id || !parent || id === parent) return;
  draftParents.set(id, parent);
}

export function gatewayChildConversationParent(draftId: string): string | undefined {
  return draftParents.get(draftId.trim());
}

export function clearGatewayChildConversation(draftId: string): void {
  draftParents.delete(draftId.trim());
}

let unsupported = false;
const listeners = new Set<() => void>();

function setUnsupported(next: boolean): void {
  if (unsupported === next) return;
  unsupported = next;
  for (const listener of listeners) listener();
}

export function subscribeGatewayChildSessionsSupport(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function gatewayChildSessionsUnsupported(): boolean {
  return unsupported;
}

/** The desktop sends the code as error_code; the gateway's direct K-brain path as the message. */
export function isChildSessionsUnsupportedFailure(
  errorCode: string | null | undefined,
  message?: string | null,
): boolean {
  return (
    errorCode?.trim() === CHILD_SESSIONS_UNSUPPORTED ||
    message?.trim() === CHILD_SESSIONS_UNSUPPORTED
  );
}

/** Called for every failure text; hides the entry when the backend refused a child. */
export function noteGatewayChildSessionsFailure(
  errorCode: string | null | undefined,
  message?: string | null,
): void {
  if (!isChildSessionsUnsupportedFailure(errorCode, message)) return;
  // A resend of the refused draft goes out as an ordinary conversation.
  draftParents.clear();
  setUnsupported(true);
}

/** A new connection may reach a different desktop or K-brain: offer the entry again. */
export function resetGatewayChildSessionsSupport(): void {
  setUnsupported(false);
}
