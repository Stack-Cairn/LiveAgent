// The structured references of a chat command, snake_case payload → proto: the conversations
// the run may read and the roles the user named with @ (only their IDs).

import { create } from "@bufbuild/protobuf";
import {
  ChatConversationReferenceSchema,
  ChatRoleReferenceSchema,
} from "@/lib/proto/gen/proto/v2/gateway_pb";

type J = Record<string, unknown>;

const rec = (value: unknown): J => (value && typeof value === "object" ? (value as J) : {});
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function toI64(value: unknown): bigint {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? BigInt(Math.trunc(parsed)) : 0n;
}

export function chatRequestReferences(inner: J) {
  return {
    referencedConversations: list(inner.referenced_conversations).map((reference) => {
      const raw = rec(reference);
      return create(ChatConversationReferenceSchema, {
        id: str(raw.id),
        title: str(raw.title),
        cwd: str(raw.cwd),
        updatedAt: toI64(raw.updated_at),
      });
    }),
    referencedRoles: list(inner.referenced_roles).map((role) =>
      create(ChatRoleReferenceSchema, { id: str(rec(role).id) }),
    ),
  };
}
