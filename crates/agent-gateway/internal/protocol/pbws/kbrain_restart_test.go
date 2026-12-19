package pbws

import (
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/liveagent/agent-gateway/internal/config"
	"github.com/liveagent/agent-gateway/internal/session"
)

// The Android app starts K-brain on a free port each time, with the same data.
func TestKBrainTargetSurvivesANewPort(t *testing.T) {
	for _, ephemeral := range []bool{true, false} {
		db := filepath.Join(t.TempDir(), "agents.db")
		available := func() bool {
			backend := httptest.NewServer(nil)
			t.Cleanup(backend.Close) // Both stay open, so the ports differ.
			server := NewServer(&config.Config{
				AgentDB: db, KBrainURL: backend.URL, KBrainAgentID: "kbrain", KBrainEphemeralPort: ephemeral,
			}, session.NewManager(), nil)
			defer server.Close()
			return server.kbrainRelay != nil
		}
		if !available() {
			t.Fatal("no K-brain target on the first start")
		}
		if got := available(); got != ephemeral {
			t.Fatalf("ephemeral port %v: K-brain target after a restart on another port = %v", ephemeral, got)
		}
	}
}
