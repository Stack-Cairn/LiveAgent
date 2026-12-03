package pbws

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"

	"github.com/liveagent/agent-gateway/internal/config"
	gatewayv2 "github.com/liveagent/agent-gateway/internal/proto/v2"
	"github.com/liveagent/agent-gateway/internal/session"
	"github.com/liveagent/agent-gateway/internal/transport/wscore"
)

func TestKBrainCommandResumesAfterAcceptanceWriteFails(t *testing.T) {
	var runRequests atomic.Int32
	releaseRun := make(chan struct{})
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/health":
			_, _ = w.Write([]byte(`{"status":"ok","version":"kbrain.agent.v1","capabilities":{"session_roles":1}}`))
		case "/v1/sessions":
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":"backend-session","role":{"id":"writer"}}`))
		case "/v1/sessions/backend-session/runs":
			runRequests.Add(1)
			select {
			case <-releaseRun:
			case <-r.Context().Done():
				return
			}
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"error":"already running"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer backend.Close()
	cfg := &config.Config{Token: "fixture", KBrainURL: backend.URL, KBrainAgentID: "kbrain", KBrainProvider: "fixture", KBrainModel: "model"}
	srv := NewServer(cfg, session.NewManager(), nil)
	defer srv.Close()
	rejectRun := sync.OnceFunc(func() { close(releaseRun) })
	defer rejectRun()
	// A command can already be dispatched when the old browser connection closes.
	// Fill its single control slot so the closed transport cannot enqueue the ACK.
	core := wscore.NewConn(nil, wscore.Config{CtrlQueueSize: 1})
	core.CtrlOutbox <- wscore.Frame{}
	core.Close()
	issuer := &browserConn{cfg: cfg, sm: srv.sm, srv: srv, core: core, done: core.Done()}
	request := &gatewayv2.ChatRequest{ClientRequestId: "role-draft", Message: "hello", RoleId: "writer"}
	issuer.handleChatCommand("submit", "kbrain", &gatewayv2.ChatCommandRequest{Type: "chat.submit", Request: request})
	registered, ok := srv.sm.LookupChatCommand("kbrain", request.ClientRequestId)
	if !ok || registered.ConversationID == "" || registered.RunID == "" {
		t.Fatalf("lost command registration: %+v", registered)
	}

	gateway := httptest.NewServer(srv.BrowserHandler())
	defer gateway.Close()
	conn, _, err := (&websocket.Dialer{Subprotocols: []string{Subprotocol}}).Dial("ws"+strings.TrimPrefix(gateway.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	write := func(frame *gatewayv2.WebClientFrame) {
		t.Helper()
		data, err := proto.Marshal(frame)
		if err != nil {
			t.Fatal(err)
		}
		if err := conn.WriteMessage(websocket.BinaryMessage, data); err != nil {
			t.Fatal(err)
		}
	}
	read := func(id string) *gatewayv2.WebServerFrame {
		t.Helper()
		_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				t.Fatalf("waiting for %q, backend run requests=%d: %v", id, runRequests.Load(), err)
			}
			var frame gatewayv2.WebServerFrame
			if err := proto.Unmarshal(data, &frame); err != nil {
				t.Fatal(err)
			}
			if id == "" || frame.GetRequestId() == id {
				return &frame
			}
		}
	}
	write(&gatewayv2.WebClientFrame{RequestId: "hello", Payload: &gatewayv2.WebClientFrame_Hello{Hello: &gatewayv2.ClientHello{ProtocolVersion: ProtocolVersion, Token: cfg.Token}}})
	if !read("hello").GetHello().GetOk() {
		t.Fatal("reconnect handshake failed")
	}
	for _, kind := range []string{"chat.resume", "chat.submit"} {
		write(&gatewayv2.WebClientFrame{RequestId: kind, AgentId: "kbrain", Payload: &gatewayv2.WebClientFrame_ChatCommand{ChatCommand: &gatewayv2.ChatCommandRequest{Type: kind, Request: request}}})
		accepted := read(kind).GetChatAccepted()
		if !accepted.GetDeduped() || accepted.GetRunId() != registered.RunID || accepted.GetConversationId() != registered.ConversationID {
			t.Fatalf("%s changed registered command: %v", kind, accepted)
		}
	}
	write(&gatewayv2.WebClientFrame{RequestId: "subscribe", AgentId: "kbrain", Payload: &gatewayv2.WebClientFrame_ChatSubscribe{ChatSubscribe: &gatewayv2.ChatSubscribeRequest{ConversationId: registered.ConversationID}}})
	if got := read("subscribe").GetChatSubscribed().GetConversationId(); got != registered.ConversationID {
		t.Fatalf("subscribed to %q, want %q", got, registered.ConversationID)
	}
	rejectRun()
	for {
		event := read("").GetChatEvent()
		if event == nil {
			continue
		}
		var payload map[string]any
		if err := json.Unmarshal(event.GetPayloadJson(), &payload); err != nil {
			t.Fatal(err)
		}
		if payload["type"] == "run_finished" {
			if payload["run_id"] != registered.RunID || payload["status"] != "failed" || payload["error_code"] != "conversation_busy" || runRequests.Load() != 1 {
				t.Fatalf("terminal=%v, backend run requests=%d", payload, runRequests.Load())
			}
			return
		}
	}
}
