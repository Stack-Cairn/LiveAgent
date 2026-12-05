package kbrain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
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

func TestRelayRoleWritesMovePastTheTabsOwnWrites(t *testing.T) {
	revision := uint64(7)
	var bases []string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/roles" || r.Method != http.MethodPut {
			_, _ = io.WriteString(w, `{"providers":[],"models":[]}`)
			return
		}
		var body map[string]json.RawMessage
		_ = json.NewDecoder(r.Body).Decode(&body)
		bases = append(bases, string(body["baseRevision"]))
		if string(body["baseRevision"]) != strconv.FormatUint(revision, 10) {
			w.WriteHeader(http.StatusConflict)
			_, _ = io.WriteString(w, `{"error":"role revision conflict"}`)
			return
		}
		revision++
		_, _ = fmt.Fprintf(w, `{"revision":%d,"roles":[]}`, revision)
	}))
	defer backend.Close()
	client, _ := New(backend.URL, "", backend.Client())
	relay, _ := NewRelay(client, "kb", ModelRef{}, "")
	defer relay.Close()
	update := func(raw string) error {
		_, err := relay.SettingsUpdate(context.Background(), &gatewayv2.SettingsUpdateRequest{SettingsJson: raw})
		return err
	}
	// Two edits of one tab, both made on 7 before it read the table again.
	for range 2 {
		if err := update(`{"roles":[],"rolesRevision":7,"rolesWriter":"tab-1"}`); err != nil {
			t.Fatalf("the tab's own edit was refused: %v (bases %v)", err, bases)
		}
	}
	if revision != 9 || bases[1] != "8" {
		t.Fatalf("revision=%d bases=%v", revision, bases)
	}
	// Another tab, or an edit without a writer, still on 7: changed elsewhere.
	for _, raw := range []string{`{"roles":[],"rolesRevision":7,"rolesWriter":"tab-2"}`, `{"roles":[],"rolesRevision":7}`} {
		if err := update(raw); !errors.Is(err, errRolesChanged) {
			t.Fatalf("%s: err=%v", raw, err)
		}
	}
	if err := update(`{"roles":[],"rolesRevision":7,"rolesWriter":3}`); err == nil {
		t.Fatal("a non-string writer was accepted")
	}
}

func TestRelaySessionWithAPickedRoleNeverDropsIt(t *testing.T) {
	capabilities := `{"session_roles":1}`
	created, deleted := 0, 0
	answer := `{"error":"role \"r1\" is disabled"}`
	status := http.StatusBadRequest
	failDelete := false
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/health":
			_, _ = fmt.Fprintf(w, `{"status":"ok","version":"kbrain.agent.v1","capabilities":%s}`, capabilities)
		case r.Method == http.MethodDelete:
			deleted++
			if failDelete {
				w.WriteHeader(http.StatusInternalServerError)
			}
		default:
			created++
			w.WriteHeader(status)
			_, _ = io.WriteString(w, answer)
		}
	}))
	defer backend.Close()
	client, _ := New(backend.URL, "", backend.Client())
	relay, _ := NewRelay(client, "kb", ModelRef{Model: "m"}, "/w")
	defer relay.Close()
	ctx := context.Background()
	// K-brain refuses the role: the turn fails with the role code.
	if _, err := relay.session(ctx, "c1", nil, "/w", "r1"); !errors.Is(err, errSessionRoleUnavailable) {
		t.Fatalf("refused role: %v", err)
	}
	// Created without the role and the rollback failed: not mapped, and the error says so.
	status, answer, failDelete = http.StatusCreated, `{"id":"kb-x"}`, true
	if _, err := relay.session(ctx, "c2", nil, "/w", "r1"); err == nil || !strings.Contains(err.Error(), "deleting session kb-x failed") {
		t.Fatalf("orphan: %v", err)
	}
	if relay.sessions["c2"] != "" || deleted != 1 {
		t.Fatalf("mapped=%q deleted=%d", relay.sessions["c2"], deleted)
	}
	// The backend has no roles: nothing is created.
	capabilities = `{"child_sessions":1}`
	client.handshakeAt = time.Time{}
	before := created
	if _, err := relay.session(ctx, "c3", nil, "/w", "r1"); !errors.Is(err, errSessionRoleUnavailable) || created != before {
		t.Fatalf("no capability: err=%v created=%d", err, created-before)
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

// role_avatar_icons: the relay's snapshot says whether K-brain stores avatar icons, so the
// WebUI offers icons only where a role write with one would be accepted.
func TestRelaySettingsSayWhetherAvatarsCarryIcons(t *testing.T) {
	for _, test := range []struct {
		name, capabilities, want string
	}{
		{"icons", `{"session_roles":1,"role_avatar_icons":1}`, "true"},
		{"no icons", `{"session_roles":1}`, "false"},
		{"other value", `{"session_roles":1,"role_avatar_icons":2}`, "false"},
	} {
		t.Run(test.name, func(t *testing.T) {
			backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v1/health" {
					_, _ = fmt.Fprintf(w, `{"status":"ok","version":"kbrain.agent.v1","capabilities":%s}`, test.capabilities)
					return
				}
				http.NotFound(w, r)
			}))
			defer backend.Close()
			client, _ := New(backend.URL, "", backend.Client())
			relay, _ := NewRelay(client, "kb", ModelRef{}, "")
			defer relay.Close()
			if got := string(relay.settingsRoleAvatarIcons(context.Background())); got != test.want {
				t.Fatalf("roleAvatarIcons=%s, want %s", got, test.want)
			}
		})
	}
	unreachable := httptest.NewServer(http.NotFoundHandler())
	unreachable.Close()
	client, _ := New(unreachable.URL, "", unreachable.Client())
	relay, _ := NewRelay(client, "kb", ModelRef{}, "")
	defer relay.Close()
	if got := string(relay.settingsRoleAvatarIcons(context.Background())); got != "false" {
		t.Fatalf("unreachable backend: roleAvatarIcons=%s", got)
	}
}

// An avatar's icon reaches summaries and StartSession cards only with the shape K-brain
// accepts; anything else leaves the glyph alone.
func TestRoleAvatarIconPassesThroughWhenValid(t *testing.T) {
	for _, test := range []struct {
		icon string
		keep bool
	}{
		{"magnifying-glass", true},
		{"a11y", true},
		{"Search", false},
		{"-search", false},
		{"search--glass", false},
		{"search glass", false},
		{strings.Repeat("a", 64), true},
		{strings.Repeat("a", 65), false},
	} {
		summary := roleJSON(&SessionRole{ID: "r", Name: "R", Avatar: &RoleAvatar{Glyph: "R", Color: "blue", Icon: test.icon}})
		var role struct {
			Avatar map[string]any `json:"avatar"`
		}
		if err := json.Unmarshal([]byte(summary), &role); err != nil {
			t.Fatal(err)
		}
		if _, has := role.Avatar["icon"]; has != test.keep || (test.keep && role.Avatar["icon"] != test.icon) {
			t.Fatalf("summary icon %q: %s", test.icon, summary)
		}
		card := startSessionRole(map[string]any{"id": "r", "avatar": map[string]any{"glyph": "R", "color": "blue", "icon": test.icon}})
		avatar, _ := card["avatar"].(map[string]any)
		if _, has := avatar["icon"]; has != test.keep || avatar["glyph"] != "R" {
			t.Fatalf("card icon %q: %+v", test.icon, card)
		}
	}
	if card := startSessionRole(map[string]any{"id": "r", "avatar": map[string]any{"glyph": "R", "color": "blue", "icon": 7}}); card["avatar"].(map[string]any)["icon"] != nil {
		t.Fatalf("a non-string icon passed: %+v", card)
	}
}
