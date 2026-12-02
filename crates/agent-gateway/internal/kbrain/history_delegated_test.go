package kbrain

import (
	"encoding/json"
	"testing"
)

func TestHistoryMessagesJSONMarksDelegatedTask(t *testing.T) {
	messages := []Message{
		{ID: "u1", Role: "user", Origin: OriginDelegated, Content: []ContentBlock{{Type: "text", Text: "Find the typos in README"}}},
		{ID: "a1", Role: "assistant", Content: []ContentBlock{{Type: "text", Text: "ok"}}},
		{ID: "u2", Role: "user", Content: []ContentBlock{{Type: "text", Text: "thanks"}}},
	}
	raw, err := historyMessagesJSON(messages, 0)
	if err != nil {
		t.Fatal(err)
	}
	var out []map[string]any
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	for i, want := range []bool{true, false, false} {
		if got := out[i]["liveAgentDelegatedTask"] == true; got != want {
			t.Fatalf("entry %d delegated task = %v, want %v (%v)", i, got, want, out[i])
		}
		if out[i]["liveAgentBackgroundNotice"] == true {
			t.Fatalf("entry %d must not be a background notice (%v)", i, out[i])
		}
	}
}
