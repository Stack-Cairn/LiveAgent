package handler

import (
	"regexp"
	"strings"

	gatewayv2 "github.com/liveagent/agent-gateway/internal/proto/v2"
)

// MaxChatRoleReferences is K-brain's limit of roles one message can name.
const MaxChatRoleReferences = 8

var chatRoleIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// ChatRoleReferenceBody is a role the user named with the WebUI @ menu.
type ChatRoleReferenceBody struct {
	ID string `json:"id"`
}

// NormalizeChatRoleReferences keeps valid role IDs, each once, at most
// MaxChatRoleReferences. Whether a role exists and is enabled is the
// desktop's check against its own role table.
func NormalizeChatRoleReferences(input []ChatRoleReferenceBody) []ChatRoleReferenceBody {
	out := make([]ChatRoleReferenceBody, 0, min(len(input), MaxChatRoleReferences))
	seen := make(map[string]struct{}, len(input))
	for _, item := range input {
		id := strings.TrimSpace(item.ID)
		if !chatRoleIDPattern.MatchString(id) {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, ChatRoleReferenceBody{ID: id})
		if len(out) == MaxChatRoleReferences {
			break
		}
	}
	return out
}

func ToProtoChatRoleReferences(input []ChatRoleReferenceBody) []*gatewayv2.ChatRoleReference {
	if len(input) == 0 {
		return nil
	}
	out := make([]*gatewayv2.ChatRoleReference, 0, len(input))
	for _, item := range input {
		out = append(out, &gatewayv2.ChatRoleReference{Id: item.ID})
	}
	return out
}
