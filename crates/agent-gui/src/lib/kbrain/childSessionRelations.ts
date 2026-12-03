// Child conversations started here whose K-brain session does not exist yet. The first turn
// reads the parent from this table when it creates the session; after that the session summary
// carries the parent, so the table only needs to live as long as the window.

export type ChildConversationRelation = { parentId: string; origin: "user" };

const relations = new Map<string, ChildConversationRelation>();

export function recordChildConversation(conversationId: string, parentId: string): void {
  const id = conversationId.trim();
  const parent = parentId.trim();
  if (!id || !parent || id === parent) return;
  relations.set(id, { parentId: parent, origin: "user" });
}

export function childConversationRelation(
  conversationId: string,
): ChildConversationRelation | undefined {
  return relations.get(conversationId.trim());
}

export function clearChildConversation(conversationId: string): void {
  relations.delete(conversationId.trim());
}

/** The parent's session was deleted: its unsent children are created as top-level sessions. */
export function releaseChildConversationsOf(parentId: string): void {
  const parent = parentId.trim();
  for (const [id, relation] of relations) {
    if (relation.parentId === parent) relations.delete(id);
  }
}
