package session

import (
	"testing"

	gatewayv2 "github.com/liveagent/agent-gateway/internal/proto/v2"
)

func finishedEvent(t *testing.T, events []*ConversationEvent) *ConversationEvent {
	t.Helper()
	for _, event := range events {
		if event.Type == StreamEventRunFinished {
			return event
		}
	}
	t.Fatalf("no run_finished in %+v", events)
	return nil
}

// A run K-brain failed reaches subscribers with K-brain's classification, in
// K-brain's field names, so the WebUI can show kind, status and stage live.
func TestFailedControlCarriesErrorDetail(t *testing.T) {
	m := NewManager()
	m.IngestRemoteChatControl(conversationTestAgentID, "r", &gatewayv2.ChatControlEvent{Type: "started", ConversationId: "c"})
	m.IngestRemoteChatControl(conversationTestAgentID, "r", &gatewayv2.ChatControlEvent{
		Type: "failed", ConversationId: "c", Message: "dial tcp: connection refused",
		ErrorDetail: &gatewayv2.ChatErrorDetail{Kind: "unreachable", UpstreamStatus: 502, ProviderMessage: " bad gateway ", Stage: "connect"},
	})
	sub := m.SubscribeConversationStream(conversationTestAgentID, "c", 0, "")
	defer sub.Cleanup()
	payload := finishedEvent(t, sub.Events).Payload
	if payload["status"] != "failed" || payload["message"] != "dial tcp: connection refused" {
		t.Fatalf("payload = %+v", payload)
	}
	detail, ok := payload["error_detail"].(map[string]any)
	if !ok {
		t.Fatalf("payload has no error_detail: %+v", payload)
	}
	if detail["kind"] != "unreachable" || detail["upstream_status"] != int32(502) || detail["provider_message"] != "bad gateway" || detail["stage"] != "connect" {
		t.Fatalf("error_detail = %+v", detail)
	}
}

// Peers that send no detail, a detail without a kind, or a detail on a run that
// did not fail leave run_finished as it was.
func TestRunFinishedOmitsMissingErrorDetail(t *testing.T) {
	cases := []*gatewayv2.ChatControlEvent{
		{Type: "failed", ConversationId: "c", Message: "boom"},
		{Type: "failed", ConversationId: "c", Message: "boom", ErrorDetail: &gatewayv2.ChatErrorDetail{Stage: "dns"}},
		{Type: "completed", ConversationId: "c", ErrorDetail: &gatewayv2.ChatErrorDetail{Kind: "unreachable"}},
	}
	for index, control := range cases {
		m := NewManager()
		m.IngestRemoteChatControl(conversationTestAgentID, "r", &gatewayv2.ChatControlEvent{Type: "started", ConversationId: "c"})
		m.IngestRemoteChatControl(conversationTestAgentID, "r", control)
		sub := m.SubscribeConversationStream(conversationTestAgentID, "c", 0, "")
		if _, present := finishedEvent(t, sub.Events).Payload["error_detail"]; present {
			t.Fatalf("case %d: unexpected error_detail in %+v", index, sub.Events)
		}
		sub.Cleanup()
	}
}

// A desktop on the legacy event channel reports the failure as an error event;
// whatever detail it attached stays on run_finished.
func TestErrorEventKeepsDesktopErrorDetail(t *testing.T) {
	m := NewManager()
	m.IngestRemoteChatControl(conversationTestAgentID, "r", &gatewayv2.ChatControlEvent{Type: "started", ConversationId: "c"})
	m.IngestRemoteChatEvent(conversationTestAgentID, "r", &gatewayv2.ChatEvent{
		Type: gatewayv2.ChatEvent_ERROR, ConversationId: "c",
		Data: `{"type":"error","message":"401 Unauthorized","conversation_id":"c","errorDetail":{"kind":"invalid_api_key","upstreamStatus":401}}`,
	})
	sub := m.SubscribeConversationStream(conversationTestAgentID, "c", 0, "")
	defer sub.Cleanup()
	payload := finishedEvent(t, sub.Events).Payload
	detail, ok := payload["errorDetail"].(map[string]any)
	if payload["status"] != "failed" || payload["message"] != "401 Unauthorized" || !ok || detail["kind"] != "invalid_api_key" {
		t.Fatalf("payload = %+v", payload)
	}
}

// run_finished is stamped once, when the run ends; a later subscriber replays
// the same time instead of its own.
func TestRunFinishedKeepsItsOwnTimeOnReplay(t *testing.T) {
	m := NewManager()
	m.IngestRemoteChatControl(conversationTestAgentID, "r", &gatewayv2.ChatControlEvent{Type: "started", ConversationId: "c"})
	m.IngestRemoteChatControl(conversationTestAgentID, "r", &gatewayv2.ChatControlEvent{Type: "failed", ConversationId: "c", Message: "boom"})
	first := m.SubscribeConversationStream(conversationTestAgentID, "c", 0, "")
	at, ok := finishedEvent(t, first.Events).Payload["at"].(int64)
	first.Cleanup()
	if !ok || at <= 0 {
		t.Fatalf("run_finished has no time: %v", at)
	}
	second := m.SubscribeConversationStream(conversationTestAgentID, "c", 0, "")
	defer second.Cleanup()
	if replayed := finishedEvent(t, second.Events).Payload["at"]; replayed != at {
		t.Fatalf("replayed time = %v, want %v", replayed, at)
	}
}
