package kbrain

import (
	"strings"

	gatewayv2 "github.com/liveagent/agent-gateway/internal/proto/v2"
)

// Child-session reports (K-brain child_reports capability) as the WebUI reads
// them: the summary's pending reports and the refs of a background message.
// Session ids stay K-brain ids; the WebUI finds the child by its session_id.

// maxChildReportRefs bounds what one summary or message carries; K-brain keeps
// at most 256 pending reports per parent.
const maxChildReportRefs = 256

func validChildReportRefs(refs []ChildReportRef) []ChildReportRef {
	out := make([]ChildReportRef, 0, len(refs))
	seen := map[string]bool{}
	for _, ref := range refs {
		id := strings.TrimSpace(ref.SessionID)
		if id == "" || seen[id] || len(out) >= maxChildReportRefs {
			continue
		}
		seen[id] = true
		out = append(out, ChildReportRef{SessionID: id, Title: strings.TrimSpace(ref.Title), State: strings.TrimSpace(ref.State)})
	}
	return out
}

// childReportRefsProto is the summary's pending_child_reports; nil when none.
func childReportRefsProto(refs []ChildReportRef) []*gatewayv2.ChildReportRef {
	valid := validChildReportRefs(refs)
	if len(valid) == 0 {
		return nil
	}
	out := make([]*gatewayv2.ChildReportRef, len(valid))
	for i, ref := range valid {
		out[i] = &gatewayv2.ChildReportRef{SessionId: ref.SessionID, Title: ref.Title, State: ref.State}
	}
	return out
}

// childReportsJSON is a background message's liveAgentChildReports, in the
// shape the desktop history writes; nil when the message carries none.
func childReportsJSON(refs []ChildReportRef) []map[string]any {
	valid := validChildReportRefs(refs)
	if len(valid) == 0 {
		return nil
	}
	out := make([]map[string]any, len(valid))
	for i, ref := range valid {
		out[i] = map[string]any{"sessionId": ref.SessionID, "title": ref.Title, "state": ref.State}
	}
	return out
}
