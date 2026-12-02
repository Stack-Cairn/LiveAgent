package kbrain

import (
	"encoding/json"
	"testing"
)

func TestHistoryMessagesJSONCarriesChildReportsOnBackgroundNotices(t *testing.T) {
	refs := []ChildReportRef{
		{SessionID: " kb-child ", Title: "Find typos", State: "completed"},
		{SessionID: "", Title: "broken", State: "failed"},
		{SessionID: "kb-child", Title: "duplicate", State: "failed"},
	}
	messages := []Message{
		{ID: "n1", Role: "user", Origin: OriginBackground, ChildReports: refs, Content: []ContentBlock{{Type: "text", Text: "Child session reports:"}}},
		// A user message never carries the refs, whatever K-brain sent.
		{ID: "u2", Role: "user", ChildReports: refs, Content: []ContentBlock{{Type: "text", Text: "fake"}}},
		{ID: "n3", Role: "user", Origin: OriginBackground, Content: []ContentBlock{{Type: "text", Text: "[wait w1 done] ok"}}},
	}
	raw, err := historyMessagesJSON(messages, 0)
	if err != nil {
		t.Fatal(err)
	}
	var out []map[string]any
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	got, _ := out[0]["liveAgentChildReports"].([]any)
	if len(got) != 1 {
		t.Fatalf("report refs = %v", out[0])
	}
	first, _ := got[0].(map[string]any)
	if first["sessionId"] != "kb-child" || first["title"] != "Find typos" || first["state"] != "completed" {
		t.Fatalf("report ref = %v", first)
	}
	for _, i := range []int{1, 2} {
		if _, ok := out[i]["liveAgentChildReports"]; ok {
			t.Fatalf("entry %d must not carry report refs (%v)", i, out[i])
		}
	}
}

func TestSessionSummaryCarriesPendingChildReports(t *testing.T) {
	summary := sessionSummary("browser-parent", Session{
		ID:    "kb-parent",
		Title: "Refactor",
		PendingChildReports: []ChildReportRef{
			{SessionID: "kb-child", Title: "Find typos", State: "completed"},
			{SessionID: "  ", Title: "broken", State: "failed"},
		},
		ChildReportsHeld: true,
	})
	pending := summary.GetPendingChildReports()
	if len(pending) != 1 || pending[0].GetSessionId() != "kb-child" || pending[0].GetState() != "completed" {
		t.Fatalf("pending reports = %v", pending)
	}
	if !summary.GetChildReportsHeld() {
		t.Fatal("child_reports_held was dropped")
	}
	plain := sessionSummary("browser-other", Session{ID: "kb-other"})
	if plain.GetPendingChildReports() != nil || plain.GetChildReportsHeld() {
		t.Fatalf("a session without reports = %v", plain)
	}

	// The K-brain summary JSON decodes into the session the relay converts.
	var decoded Session
	if err := json.Unmarshal([]byte(`{"id":"kb-parent","pending_child_reports":[{"session_id":"kb-child","title":"T","state":"failed"}],"child_reports_held":true}`), &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.PendingChildReports) != 1 || decoded.PendingChildReports[0].State != "failed" || !decoded.ChildReportsHeld {
		t.Fatalf("decoded session = %+v", decoded)
	}
}
