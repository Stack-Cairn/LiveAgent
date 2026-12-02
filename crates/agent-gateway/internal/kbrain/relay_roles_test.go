package kbrain

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	gatewayv2 "github.com/liveagent/agent-gateway/internal/proto/v2"
)

func TestRelaySettingsCarryTheRoleTable(t *testing.T) {
	for _, test := range []struct {
		name, status, body, roles, revision string
	}{
		{"table", "200", `{"version":"kbrain.agent.v1","revision":7,"roles":[{"id":"r1","name":"Reviewer","description":"","prompt":"p","enabled":true}]}`, `[{"id":"r1","name":"Reviewer","description":"","prompt":"p","enabled":true}]`, "7"},
		{"old backend", "404", `404 page not found`, `[]`, "null"},
		{"no table", "501", `{"error":"roles are not available"}`, `[]`, "null"},
	} {
		t.Run(test.name, func(t *testing.T) {
			backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/v1/settings":
					_, _ = io.WriteString(w, `{"providers":[],"models":[]}`)
				case "/v1/mcp":
					_, _ = io.WriteString(w, `{"settings":{"servers":[]}}`)
				case "/v1/skills/manage":
					_, _ = io.WriteString(w, `{"settings":{"enabled":true,"selected":[]}}`)
				case "/v1/prompts":
					_, _ = io.WriteString(w, `{"revision":1,"globalTemplates":[]}`)
				case "/v1/roles":
					if test.status == "404" {
						http.NotFound(w, r)
						return
					}
					if test.status == "501" {
						w.WriteHeader(http.StatusNotImplemented)
					}
					_, _ = io.WriteString(w, test.body)
				default:
					_, _ = io.WriteString(w, `{}`)
				}
			}))
			defer backend.Close()
			client, _ := New(backend.URL, "", backend.Client())
			relay, _ := NewRelay(client, "kb", ModelRef{}, "")
			defer relay.Close()
			roles, revision := relay.settingsRoles(context.Background())
			if string(roles) != test.roles || string(revision) != test.revision {
				t.Fatalf("roles=%s revision=%s", roles, revision)
			}
		})
	}
}

func TestRelaySettingsUpdateWritesRolesAgainstTheRevision(t *testing.T) {
	var bodies []map[string]json.RawMessage
	conflict := false
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/settings":
			if r.Method != http.MethodGet {
				t.Error("roles written into the settings document")
			}
			_, _ = io.WriteString(w, `{"providers":[],"models":[]}`)
		case "/v1/roles":
			if r.Method != http.MethodPut {
				t.Errorf("unexpected role request %s", r.Method)
			}
			var body map[string]json.RawMessage
			_ = json.NewDecoder(r.Body).Decode(&body)
			bodies = append(bodies, body)
			if conflict {
				w.WriteHeader(http.StatusConflict)
				_, _ = io.WriteString(w, `{"error":"role revision conflict"}`)
				return
			}
			_, _ = io.WriteString(w, `{"revision":8,"roles":[]}`)
		default:
			t.Errorf("unexpected resource: %s", r.URL)
		}
	}))
	defer backend.Close()
	client, _ := New(backend.URL, "", backend.Client())
	relay, _ := NewRelay(client, "kb", ModelRef{}, "")
	defer relay.Close()
	role := `[{"id":"r1","name":"Reviewer","description":"","prompt":"p","enabled":true,"model":{"provider":"p","model":"m","reasoning":"high"}}]`
	out, err := relay.SettingsUpdate(context.Background(), &gatewayv2.SettingsUpdateRequest{SettingsJson: `{"roles":` + role + `,"rolesRevision":7}`})
	if err != nil || !out.GetAccepted() {
		t.Fatalf("save=%v err=%v", out, err)
	}
	if len(bodies) != 1 || string(bodies[0]["baseRevision"]) != "7" || !strings.Contains(string(bodies[0]["roles"]), `"provider":"p"`) {
		t.Fatalf("PUT body=%v", bodies)
	}
	conflict = true
	_, err = relay.SettingsUpdate(context.Background(), &gatewayv2.SettingsUpdateRequest{SettingsJson: `{"roles":[],"rolesRevision":7}`})
	if !errors.Is(err, errRolesChanged) || !strings.HasPrefix(err.Error(), "roles_changed") {
		t.Fatalf("a stale revision was not reported as a conflict: %v", err)
	}
	for _, raw := range []string{`{"roles":null}`, `{"roles":{}}`, `{"roles":[],"rolesRevision":-1}`, `{"roles":[],"rolesRevision":"7"}`} {
		if _, err := relay.SettingsUpdate(context.Background(), &gatewayv2.SettingsUpdateRequest{SettingsJson: raw}); err == nil {
			t.Fatalf("accepted %s", raw)
		}
	}
	if len(bodies) != 2 {
		t.Fatalf("a malformed update reached the backend: %d", len(bodies))
	}
}

func TestCreateSessionWithRoleChecksTheEcho(t *testing.T) {
	deleted := 0
	echo := `"role":{"id":"r1","name":"Reviewer"}`
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			deleted++
			_, _ = io.WriteString(w, `{"ok":true}`)
			return
		}
		var body map[string]json.RawMessage
		_ = json.NewDecoder(r.Body).Decode(&body)
		if role, sent := body["role_id"]; sent && string(role) != `"r1"` {
			t.Errorf("role_id=%s", role)
		}
		w.WriteHeader(http.StatusCreated)
		if _, sent := body["role_id"]; sent {
			_, _ = io.WriteString(w, `{"id":"kb-1",`+echo+`}`)
			return
		}
		_, _ = io.WriteString(w, `{"id":"kb-2"}`)
	}))
	defer backend.Close()
	client, _ := New(backend.URL, "", backend.Client())
	ctx := context.Background()
	if id, err := client.CreateSessionWithRole(ctx, "/w", ModelRef{Provider: "p", Model: "m"}, " r1 "); err != nil || id != "kb-1" {
		t.Fatalf("id=%q err=%v", id, err)
	}
	if id, err := client.CreateSession(ctx, "/w", ModelRef{Provider: "p", Model: "m"}); err != nil || id != "kb-2" {
		t.Fatalf("plain id=%q err=%v", id, err)
	}
	echo = `"role":{"id":"other","name":"Other"}`
	if _, err := client.CreateSessionWithRole(ctx, "/w", ModelRef{Model: "m"}, "r1"); err == nil || deleted != 1 {
		t.Fatalf("a session with the wrong role was kept: err=%v deleted=%d", err, deleted)
	}
}

func TestSessionSummaryRoleJSON(t *testing.T) {
	now := time.Now()
	plain := sessionSummary("c1", Session{ID: "kb-1", CreatedAt: now})
	if plain.GetRoleJson() != "" {
		t.Fatalf("a session without a role sent %q", plain.GetRoleJson())
	}
	var decoded Session
	if err := json.Unmarshal([]byte(`{"id":"kb-2","role":{"id":" r1 ","name":"Reviewer","avatar":{"glyph":"🧐","color":""},"access":"future"}}`), &decoded); err != nil {
		t.Fatal(err)
	}
	var role map[string]any
	if err := json.Unmarshal([]byte(sessionSummary("c2", decoded).GetRoleJson()), &role); err != nil {
		t.Fatal(err)
	}
	avatar, _ := role["avatar"].(map[string]any)
	if role["id"] != "r1" || role["name"] != "Reviewer" || role["access"] != "readonly" || avatar["glyph"] != "🧐" || avatar["color"] != "gray" {
		t.Fatalf("role_json=%v", role)
	}
	if got := roleJSON(&SessionRole{ID: "r", Access: "default"}); got != `{"id":"r","name":"r"}` {
		t.Fatalf("default access: %s", got)
	}
}
