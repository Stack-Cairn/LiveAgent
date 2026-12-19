package pbws

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/liveagent/agent-gateway/internal/config"
	gatewayv2 "github.com/liveagent/agent-gateway/internal/proto/v2"
	"github.com/liveagent/agent-gateway/internal/session"
	"google.golang.org/protobuf/proto"
)

type diagnosticsBrowser struct {
	t    *testing.T
	conn *websocket.Conn
}

// dialDirectKBrain connects a browser to a gateway whose target is the given
// K-brain backend and completes the hello.
func dialDirectKBrain(t *testing.T, backend http.Handler) *diagnosticsBrowser {
	t.Helper()
	kbrainServer := httptest.NewServer(backend)
	t.Cleanup(kbrainServer.Close)
	cfg := &config.Config{Token: "gateway-token", KBrainURL: kbrainServer.URL, KBrainAgentID: "kbrain", KBrainProvider: "fixture", KBrainModel: "model", WebSocketWriteTimeout: time.Second, WebSocketWriteQueueSize: 64, WebSocketHeartbeatPeriod: time.Minute, WebSocketHeartbeatGrace: time.Minute}
	gateway := httptest.NewServer(NewServer(cfg, session.NewManager(), nil).BrowserHandler())
	t.Cleanup(gateway.Close)
	conn, _, err := (&websocket.Dialer{Subprotocols: []string{Subprotocol}}).Dial("ws"+strings.TrimPrefix(gateway.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	browser := &diagnosticsBrowser{t: t, conn: conn}
	browser.write(&gatewayv2.WebClientFrame{RequestId: "hello", Payload: &gatewayv2.WebClientFrame_Hello{Hello: &gatewayv2.ClientHello{ProtocolVersion: ProtocolVersion, Token: cfg.Token}}})
	browser.read("hello")
	return browser
}

func (b *diagnosticsBrowser) write(frame *gatewayv2.WebClientFrame) {
	b.t.Helper()
	data, err := proto.Marshal(frame)
	if err != nil {
		b.t.Fatal(err)
	}
	if err := b.conn.WriteMessage(websocket.BinaryMessage, data); err != nil {
		b.t.Fatal(err)
	}
}

func (b *diagnosticsBrowser) read(requestID string) *gatewayv2.WebServerFrame {
	b.t.Helper()
	_ = b.conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		_, data, err := b.conn.ReadMessage()
		if err != nil {
			b.t.Fatal(err)
		}
		var frame gatewayv2.WebServerFrame
		if err := proto.Unmarshal(data, &frame); err != nil {
			b.t.Fatal(err)
		}
		if frame.GetRequestId() == requestID {
			return &frame
		}
	}
}

func (b *diagnosticsBrowser) request(requestID string, env *gatewayv2.GatewayEnvelope) *gatewayv2.WebServerFrame {
	b.t.Helper()
	b.write(&gatewayv2.WebClientFrame{RequestId: requestID, AgentId: "kbrain", Payload: &gatewayv2.WebClientFrame_AgentRequest{AgentRequest: env}})
	return b.read(requestID)
}

// A browser on a direct K-brain target tests a provider connection and reads
// the redacted log tails through the gateway: both answers come back as K-brain
// wrote them, in provider_probe_resp and diagnostics_logs_resp.
func TestDirectKBrainProbeAndLogsOverWebSocket(t *testing.T) {
	probeBody := make(chan map[string]any, 1)
	browser := dialDirectKBrain(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/health":
			_, _ = w.Write([]byte(`{"status":"ok","version":"kbrain.agent.v1","capabilities":{"provider_probe":1,"diagnostics_logs":1}}`))
		case "/v1/settings/providers/saved/probe":
			var body map[string]any
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &body)
			probeBody <- body
			_, _ = w.Write([]byte(`{"providerId":"saved","steps":[{"name":"tls","ok":false,"skipped":false,"errorCode":"unreachable"}],"ok":false}`))
		case "/v1/diagnostics/logs":
			_, _ = w.Write([]byte(`{"files":[{"name":"k-brain.log","content":"line\n","truncated":false,"originalBytes":5}]}`))
		default:
			http.NotFound(w, r)
		}
	}))

	frame := browser.request("probe", &gatewayv2.GatewayEnvelope{Payload: &gatewayv2.GatewayEnvelope_ProviderProbe{
		ProviderProbe: &gatewayv2.ProviderProbeRequest{ProviderId: "saved", ProviderType: "codex", BaseUrl: "https://host/v1", Model: "gpt-test"},
	}})
	probe := frame.GetAgentResponse().GetProviderProbeResp()
	if probe == nil || probe.GetUnsupported() || !strings.Contains(probe.GetProbeJson(), `"errorCode":"unreachable"`) {
		t.Fatalf("probe frame = %v", frame)
	}
	select {
	case body := <-probeBody:
		if body["model"] != "gpt-test" || body["baseUrl"] != "https://host/v1" {
			t.Fatalf("probe body = %v", body)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("probe request did not reach K-brain")
	}

	frame = browser.request("check", &gatewayv2.GatewayEnvelope{Payload: &gatewayv2.GatewayEnvelope_ProviderProbe{
		ProviderProbe: &gatewayv2.ProviderProbeRequest{CheckOnly: true},
	}})
	if check := frame.GetAgentResponse().GetProviderProbeResp(); check == nil || check.GetUnsupported() || check.GetProbeJson() != "" {
		t.Fatalf("check frame = %v", frame)
	}

	frame = browser.request("logs", &gatewayv2.GatewayEnvelope{Payload: &gatewayv2.GatewayEnvelope_DiagnosticsLogs{DiagnosticsLogs: &gatewayv2.DiagnosticsLogsRequest{}}})
	logs := frame.GetAgentResponse().GetDiagnosticsLogsResp()
	if logs == nil || logs.GetUnsupported() || !strings.Contains(logs.GetLogsJson(), `"k-brain.log"`) {
		t.Fatalf("logs frame = %v", frame)
	}

	frame = browser.request("long", &gatewayv2.GatewayEnvelope{Payload: &gatewayv2.GatewayEnvelope_ProviderProbe{
		ProviderProbe: &gatewayv2.ProviderProbeRequest{ProviderType: "codex", Model: strings.Repeat("m", maxProviderProbeModelLen+1)},
	}})
	if message := frame.GetLocalError().GetMessage(); !strings.Contains(message, "provider_probe") {
		t.Fatalf("oversized model error = %q", message)
	}
}

// An older K-brain (no capability, no route) answers unsupported on both
// requests instead of an error, so the WebUI can grey the button out and export
// a bundle without backend logs.
func TestDirectKBrainDiagnosticsUnsupportedOverWebSocket(t *testing.T) {
	browser := dialDirectKBrain(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/v1/health" {
			_, _ = w.Write([]byte(`{"status":"ok","version":"kbrain.agent.v1","capabilities":{}}`))
			return
		}
		http.NotFound(w, r)
	}))

	frame := browser.request("probe", &gatewayv2.GatewayEnvelope{Payload: &gatewayv2.GatewayEnvelope_ProviderProbe{
		ProviderProbe: &gatewayv2.ProviderProbeRequest{ProviderType: "codex", BaseUrl: "https://host/v1"},
	}})
	if probe := frame.GetAgentResponse().GetProviderProbeResp(); probe == nil || !probe.GetUnsupported() {
		t.Fatalf("probe frame = %v", frame)
	}
	frame = browser.request("logs", &gatewayv2.GatewayEnvelope{Payload: &gatewayv2.GatewayEnvelope_DiagnosticsLogs{DiagnosticsLogs: &gatewayv2.DiagnosticsLogsRequest{}}})
	if logs := frame.GetAgentResponse().GetDiagnosticsLogsResp(); logs == nil || !logs.GetUnsupported() {
		t.Fatalf("logs frame = %v", frame)
	}
}
