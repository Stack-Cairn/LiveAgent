package kbrain

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	gatewayv2 "github.com/liveagent/agent-gateway/internal/proto/v2"
)

type diagnosticsFixture struct {
	capability string
	status     int
	answer     string
	calls      int
	path       string
	method     string
	body       map[string]any
}

func newDiagnosticsRelay(t *testing.T, fixture *diagnosticsFixture) *Relay {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/v1/health" {
			fmt.Fprintf(w, `{"status":"ok","version":"kbrain.agent.v1","capabilities":{%s}}`, fixture.capability)
			return
		}
		if !strings.HasSuffix(r.URL.Path, "/probe") && r.URL.Path != "/v1/diagnostics/logs" {
			http.NotFound(w, r)
			return
		}
		fixture.calls++
		fixture.path = r.URL.Path
		fixture.method = r.Method
		fixture.body = nil
		if raw, _ := io.ReadAll(r.Body); len(raw) > 0 {
			if err := json.Unmarshal(raw, &fixture.body); err != nil {
				t.Errorf("request body is not JSON: %v", err)
			}
		}
		status := fixture.status
		if status == 0 {
			status = http.StatusOK
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, fixture.answer)
	}))
	t.Cleanup(server.Close)
	client, err := New(server.URL, "secret-token", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	relay, err := NewRelay(client, "kbrain", ModelRef{}, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { relay.Close() })
	return relay
}

// The probe posts the same draft model discovery takes, plus the model for the
// chat step, to K-brain's probe route and returns the answer untouched.
func TestProviderProbeRelaysDraftAndReturnsAnswer(t *testing.T) {
	answer := `{"providerId":"saved","endpoint":"https://host:8443","addressClass":"private","proxy":{"mode":"managed","route":"direct","useSystemProxy":false},"steps":[{"name":"dns","ok":true,"skipped":false,"durationMs":3}],"ok":true}`
	fixture := &diagnosticsFixture{capability: `"provider_probe":1`, answer: answer}
	relay := newDiagnosticsRelay(t, fixture)
	full := true
	response, err := relay.ProviderProbe(context.Background(), &gatewayv2.ProviderProbeRequest{
		ProviderId:     " saved ",
		ProviderType:   "codex",
		BaseUrl:        " https://host:8443/v1 ",
		ApiKey:         "sk-secret",
		UseSystemProxy: true,
		ModelsUrl:      "https://host:8443/v1/models",
		IsFullUrl:      &full,
		CustomHeaders:  &gatewayv2.ProviderCustomHeaders{Headers: []*gatewayv2.ProviderCustomHeader{{Name: "X-Org", Value: "acme"}}},
		RequestFormat:  "responses",
		Model:          " gpt-test ",
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.GetUnsupported() || response.GetProbeJson() != answer {
		t.Fatalf("response = %+v", response)
	}
	if fixture.method != http.MethodPost || fixture.path != "/v1/settings/providers/saved/probe" {
		t.Fatalf("request = %s %s", fixture.method, fixture.path)
	}
	want := map[string]any{
		"providerId": "saved", "type": "codex", "baseUrl": "https://host:8443/v1", "apiKey": "sk-secret",
		"useSystemProxy": true, "modelsUrl": "https://host:8443/v1/models", "requestFormat": "responses",
		"isFullUrl": true, "model": "gpt-test",
	}
	for key, value := range want {
		if fixture.body[key] != value {
			t.Fatalf("body[%s] = %v, want %v (body %v)", key, fixture.body[key], value, fixture.body)
		}
	}
	headers, _ := fixture.body["customHeaders"].([]any)
	if len(headers) != 1 || headers[0].(map[string]any)["key"] != "X-Org" || headers[0].(map[string]any)["value"] != "acme" {
		t.Fatalf("customHeaders = %v", fixture.body["customHeaders"])
	}
}

// Optional draft fields stay absent so K-brain falls back to the saved provider
// and picks the chat model itself; an unsaved draft probes as "draft".
func TestProviderProbeOmitsUnsetDraftFields(t *testing.T) {
	fixture := &diagnosticsFixture{capability: `"provider_probe":1`, answer: `{"ok":false,"steps":[]}`}
	relay := newDiagnosticsRelay(t, fixture)
	if _, err := relay.ProviderProbe(context.Background(), &gatewayv2.ProviderProbeRequest{ProviderType: "codex", BaseUrl: "https://draft.example/v1"}); err != nil {
		t.Fatal(err)
	}
	if fixture.path != "/v1/settings/providers/draft/probe" || fixture.body["providerId"] != "draft" {
		t.Fatalf("request = %s body %v", fixture.path, fixture.body)
	}
	for _, key := range []string{"isFullUrl", "customHeaders", "model"} {
		if _, present := fixture.body[key]; present {
			t.Fatalf("body carries %s: %v", key, fixture.body)
		}
	}
}

// An older backend is reported as unsupported, never as a failed probe: without
// the capability no request is sent, and a 404 behind a stale handshake reads
// the same.
func TestProviderProbeReportsUnsupportedBackend(t *testing.T) {
	fixture := &diagnosticsFixture{capability: `"usage_stats":1`}
	relay := newDiagnosticsRelay(t, fixture)
	response, err := relay.ProviderProbe(context.Background(), &gatewayv2.ProviderProbeRequest{ProviderType: "codex", BaseUrl: "https://draft.example/v1"})
	if err != nil || !response.GetUnsupported() || response.GetProbeJson() != "" || fixture.calls != 0 {
		t.Fatalf("response = %+v err = %v calls = %d", response, err, fixture.calls)
	}

	for _, answer := range []string{`{"error":"route not found"}`, `404 page not found`, ``} {
		fixture = &diagnosticsFixture{capability: `"provider_probe":1`, status: http.StatusNotFound, answer: answer}
		relay = newDiagnosticsRelay(t, fixture)
		response, err = relay.ProviderProbe(context.Background(), &gatewayv2.ProviderProbeRequest{ProviderType: "codex", BaseUrl: "https://draft.example/v1"})
		if err != nil || !response.GetUnsupported() || fixture.calls != 1 {
			t.Fatalf("answer %q: response = %+v err = %v calls = %d", answer, response, err, fixture.calls)
		}
	}
}

// K-brain also answers 404 when the draft names a provider it does not have.
// That is a rejected request with a reason, not a backend without the probe.
func TestProviderProbeNotFoundProviderIsAnError(t *testing.T) {
	fixture := &diagnosticsFixture{capability: `"provider_probe":1`, status: http.StatusNotFound, answer: `{"error":"provider not found"}`}
	relay := newDiagnosticsRelay(t, fixture)
	response, err := relay.ProviderProbe(context.Background(), &gatewayv2.ProviderProbeRequest{ProviderId: "gone", ProviderType: "codex"})
	if err == nil || err.Error() != "provider not found" || response != nil {
		t.Fatalf("response = %+v err = %v", response, err)
	}
	// 403 is only "missing" for the loopback-only log route.
	fixture = &diagnosticsFixture{capability: `"provider_probe":1`, status: http.StatusForbidden, answer: `{"error":"forbidden"}`}
	relay = newDiagnosticsRelay(t, fixture)
	if _, err := relay.ProviderProbe(context.Background(), &gatewayv2.ProviderProbeRequest{ProviderType: "codex"}); err == nil || err.Error() != "forbidden" {
		t.Fatalf("error = %v", err)
	}
}

// check_only answers whether the probe exists without touching the provider.
func TestProviderProbeCheckOnlySendsNoProbe(t *testing.T) {
	fixture := &diagnosticsFixture{capability: `"provider_probe":1`}
	relay := newDiagnosticsRelay(t, fixture)
	response, err := relay.ProviderProbe(context.Background(), &gatewayv2.ProviderProbeRequest{CheckOnly: true})
	if err != nil || response.GetUnsupported() || response.GetProbeJson() != "" || fixture.calls != 0 {
		t.Fatalf("response = %+v err = %v calls = %d", response, err, fixture.calls)
	}

	fixture = &diagnosticsFixture{capability: ``}
	relay = newDiagnosticsRelay(t, fixture)
	response, err = relay.ProviderProbe(context.Background(), &gatewayv2.ProviderProbeRequest{CheckOnly: true})
	if err != nil || !response.GetUnsupported() || fixture.calls != 0 {
		t.Fatalf("response = %+v err = %v calls = %d", response, err, fixture.calls)
	}
}

// Invalid input is K-brain's 4xx: its reason reaches the caller, and a body
// that is not a JSON object is refused instead of being relayed.
func TestProviderProbeKeepsRejectionReason(t *testing.T) {
	fixture := &diagnosticsFixture{capability: `"provider_probe":1`, status: http.StatusBadRequest, answer: `{"error":"baseUrl is required"}`}
	relay := newDiagnosticsRelay(t, fixture)
	_, err := relay.ProviderProbe(context.Background(), &gatewayv2.ProviderProbeRequest{ProviderType: "codex"})
	if err == nil || err.Error() != "baseUrl is required" {
		t.Fatalf("error = %v", err)
	}

	fixture = &diagnosticsFixture{capability: `"provider_probe":1`, answer: `[]`}
	relay = newDiagnosticsRelay(t, fixture)
	if _, err := relay.ProviderProbe(context.Background(), &gatewayv2.ProviderProbeRequest{ProviderType: "codex"}); err == nil || !strings.Contains(err.Error(), "not a JSON object") {
		t.Fatalf("error = %v", err)
	}
	if _, err := relay.ProviderProbe(context.Background(), nil); err == nil {
		t.Fatal("nil request was accepted")
	}
}

// The WebUI's diagnostics export reads K-brain's redacted log tails as is.
func TestDiagnosticsLogsRelayReturnsAnswer(t *testing.T) {
	answer := `{"files":[{"name":"k-brain.log","content":"2026-12-19T00:00:00Z model.request kind=unreachable\n","truncated":true,"originalBytes":859552}]}`
	fixture := &diagnosticsFixture{capability: `"diagnostics_logs":1`, answer: answer}
	relay := newDiagnosticsRelay(t, fixture)
	response, err := relay.DiagnosticsLogs(context.Background(), &gatewayv2.DiagnosticsLogsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if response.GetUnsupported() || response.GetLogsJson() != answer {
		t.Fatalf("response = %+v", response)
	}
	if fixture.method != http.MethodGet || fixture.path != "/v1/diagnostics/logs" || fixture.body != nil {
		t.Fatalf("request = %s %s body %v", fixture.method, fixture.path, fixture.body)
	}
}

func TestDiagnosticsLogsReportsUnsupportedBackend(t *testing.T) {
	fixture := &diagnosticsFixture{capability: `"provider_probe":1`}
	relay := newDiagnosticsRelay(t, fixture)
	response, err := relay.DiagnosticsLogs(context.Background(), &gatewayv2.DiagnosticsLogsRequest{})
	if err != nil || !response.GetUnsupported() || response.GetLogsJson() != "" || fixture.calls != 0 {
		t.Fatalf("response = %+v err = %v calls = %d", response, err, fixture.calls)
	}

	fixture = &diagnosticsFixture{capability: `"diagnostics_logs":1`, status: http.StatusNotFound}
	relay = newDiagnosticsRelay(t, fixture)
	response, err = relay.DiagnosticsLogs(context.Background(), &gatewayv2.DiagnosticsLogsRequest{})
	if err != nil || !response.GetUnsupported() {
		t.Fatalf("response = %+v err = %v", response, err)
	}

	// A Gateway that reaches K-brain off loopback is refused the logs for good.
	fixture = &diagnosticsFixture{capability: `"diagnostics_logs":1`, status: http.StatusForbidden, answer: `{"error":"diagnostic logs are only served to loopback clients"}`}
	relay = newDiagnosticsRelay(t, fixture)
	response, err = relay.DiagnosticsLogs(context.Background(), &gatewayv2.DiagnosticsLogsRequest{})
	if err != nil || !response.GetUnsupported() || response.GetLogsJson() != "" {
		t.Fatalf("response = %+v err = %v", response, err)
	}

	fixture = &diagnosticsFixture{capability: `"diagnostics_logs":1`, status: http.StatusInternalServerError, answer: `{"error":"read log failed"}`}
	relay = newDiagnosticsRelay(t, fixture)
	if _, err := relay.DiagnosticsLogs(context.Background(), &gatewayv2.DiagnosticsLogsRequest{}); err == nil || err.Error() != "read log failed" {
		t.Fatalf("error = %v", err)
	}
}
