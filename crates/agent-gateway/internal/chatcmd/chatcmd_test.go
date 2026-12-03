package chatcmd

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/liveagent/agent-gateway/internal/config"
	"github.com/liveagent/agent-gateway/internal/handler"
	gatewayv2 "github.com/liveagent/agent-gateway/internal/proto/v2"
	"github.com/liveagent/agent-gateway/internal/session"
)

func TestConversationReferencesSurviveGatewayCommandRoundTrip(t *testing.T) {
	request := &gatewayv2.ChatRequest{
		ConversationId:  "conversation-current",
		ClientRequestId: "client-reference-roundtrip",
		Message:         "compare prior conversations",
		ReferencedConversations: []*gatewayv2.ChatConversationReference{
			{Id: "conversation-current", Title: "Current"},
			{Id: "conversation-a", Title: "  Earlier   investigation  ", Cwd: " /source "},
			{Id: "conversation-a", Title: "Duplicate"},
			{Id: "conversation-b", Title: "Second"},
			{Id: "conversation-c", Title: "Third"},
			{Id: "conversation-d", Title: "Fourth"},
		},
	}
	body := RequestBodyFromProto(request)
	if err := NormalizeRequestBody(&body); err != nil {
		t.Fatalf("NormalizeRequestBody() error = %v", err)
	}

	envelope := buildCommandEnvelope("run-reference-roundtrip", "chat.submit", body, nil)
	forwarded := envelope.GetChatCommand().GetRequest().GetReferencedConversations()
	if len(forwarded) != 3 {
		t.Fatalf("forwarded references = %#v, want 3 normalized entries", forwarded)
	}
	if forwarded[0].GetId() != "conversation-a" ||
		forwarded[0].GetTitle() != "Earlier investigation" ||
		forwarded[0].GetCwd() != "/source" {
		t.Fatalf("first forwarded reference = %#v", forwarded[0])
	}
	if forwarded[1].GetId() != "conversation-b" || forwarded[2].GetId() != "conversation-c" {
		t.Fatalf("forwarded reference ids = %q, %q", forwarded[1].GetId(), forwarded[2].GetId())
	}
}

func TestRoleIDSurvivesGatewayCommandRoundTrip(t *testing.T) {
	body := RequestBodyFromProto(&gatewayv2.ChatRequest{Message: "hi", ClientRequestId: "client-role", RoleId: " role-1 "})
	if err := NormalizeRequestBody(&body); err != nil {
		t.Fatalf("NormalizeRequestBody() error = %v", err)
	}
	if body.RoleID != "role-1" {
		t.Fatalf("RoleID = %q", body.RoleID)
	}
	envelope := buildCommandEnvelope("run-role", "chat.submit", body, nil)
	if got := envelope.GetChatCommand().GetRequest().GetRoleId(); got != "role-1" {
		t.Fatalf("forwarded role_id = %q", got)
	}
}

func TestReferencedRolesAreNormalizedAndForwarded(t *testing.T) {
	roles := []*gatewayv2.ChatRoleReference{{Id: " backend "}, {Id: "backend"}, {Id: "bad id"}, {Id: ""}}
	for index := 0; index < 10; index++ {
		roles = append(roles, &gatewayv2.ChatRoleReference{Id: fmt.Sprintf("r%d", index)})
	}
	body := RequestBodyFromProto(&gatewayv2.ChatRequest{Message: "hi", ClientRequestId: "client-roles", ReferencedRoles: roles})
	if err := NormalizeRequestBody(&body); err != nil {
		t.Fatalf("NormalizeRequestBody() error = %v", err)
	}
	if len(body.ReferencedRoles) != handler.MaxChatRoleReferences || body.ReferencedRoles[0].ID != "backend" || body.ReferencedRoles[1].ID != "r0" {
		t.Fatalf("ReferencedRoles = %+v", body.ReferencedRoles)
	}
	forwarded := buildCommandEnvelope("run-roles", "chat.submit", body, nil).GetChatCommand().GetRequest().GetReferencedRoles()
	if len(forwarded) != handler.MaxChatRoleReferences || forwarded[0].GetId() != "backend" || forwarded[7].GetId() != "r6" {
		t.Fatalf("forwarded roles = %+v", forwarded)
	}
	none := RequestBodyFromProto(&gatewayv2.ChatRequest{Message: "hi", ClientRequestId: "client-none"})
	if err := NormalizeRequestBody(&none); err != nil {
		t.Fatalf("NormalizeRequestBody() error = %v", err)
	}
	if got := buildCommandEnvelope("run-none", "chat.submit", none, nil).GetChatCommand().GetRequest().GetReferencedRoles(); len(got) != 0 {
		t.Fatalf("forwarded roles without any = %+v", got)
	}
}

func TestComposerCommandSurvivesGatewayCommandRoundTrip(t *testing.T) {
	cases := []struct {
		name    string
		request *gatewayv2.ChatRequest
		action  string
		text    string
		prompt  bool
		plan    bool
	}{
		{
			name:    "goal set",
			request: &gatewayv2.ChatRequest{GoalAction: " set ", GoalText: "  ship it  "},
			action:  "set", text: "ship it",
		},
		{
			name:    "goal resume drops text",
			request: &gatewayv2.ChatRequest{GoalAction: "resume", GoalText: ""},
			action:  "resume",
		},
		{
			name:    "prompt command",
			request: &gatewayv2.ChatRequest{PromptCommand: true},
			prompt:  true,
		},
		{
			name:    "plan command",
			request: &gatewayv2.ChatRequest{PlanCommand: true},
			plan:    true,
		},
	}
	for _, tc := range cases {
		tc.request.ConversationId = "conversation-1"
		tc.request.ClientRequestId = "client-" + tc.name
		tc.request.Message = "/cmd args"
		body := RequestBodyFromProto(tc.request)
		if err := NormalizeRequestBody(&body); err != nil {
			t.Fatalf("%s: NormalizeRequestBody() error = %v", tc.name, err)
		}
		if !HasComposerCommand(body) {
			t.Fatalf("%s: HasComposerCommand() = false", tc.name)
		}
		forwarded := buildCommandEnvelope("run-1", "chat.submit", body, nil).GetChatCommand().GetRequest()
		if forwarded.GetGoalAction() != tc.action ||
			forwarded.GetGoalText() != tc.text ||
			forwarded.GetPromptCommand() != tc.prompt || forwarded.GetPlanCommand() != tc.plan {
			t.Fatalf("%s: forwarded = action %q text %q prompt %v", tc.name,
				forwarded.GetGoalAction(), forwarded.GetGoalText(), forwarded.GetPromptCommand())
		}
	}
}

func TestNormalizeRequestBodyRejectsInvalidComposerCommands(t *testing.T) {
	for name, body := range map[string]handler.ChatRequestBody{
		"unknown goal action":      {GoalAction: "clear"},
		"goal set without text":    {GoalAction: "set", GoalText: "  "},
		"goal text too long":       {GoalAction: "set", GoalText: strings.Repeat("g", MaxGoalTextLen+1)},
		"goal text without action": {GoalText: "ship it"},
		"goal with prompt command": {GoalAction: "resume", PromptCommand: true},
		"plan with goal":           {PlanCommand: true, GoalAction: "resume"},
		"plan with prompt":         {PlanCommand: true, PromptCommand: true},
		"plan with goal text":      {PlanCommand: true, GoalText: "task"},
	} {
		body.ConversationID = "conversation-1"
		body.ClientRequestID = "client-1"
		body.Message = "/goal x"
		if err := NormalizeRequestBody(&body); err == nil {
			t.Fatalf("%s: NormalizeRequestBody() error = nil, want rejection", name)
		}
	}
	plain := handler.ChatRequestBody{ConversationID: "c", ClientRequestID: "r", Message: "hello"}
	if err := NormalizeRequestBody(&plain); err != nil || HasComposerCommand(plain) {
		t.Fatalf("plain message: err = %v, composer = %v", err, HasComposerCommand(plain))
	}
}

func newCommandTestManager(t *testing.T) (*session.Manager, *session.AgentSession) {
	t.Helper()
	sm := session.NewManager()
	sm.RecordAuthentication("desktop-agent", "test", "session-test")
	sess := session.NewAgentSession(sm.LatestAuthSnapshot("desktop-agent"))
	sm.SetSession(sess)
	t.Cleanup(func() { sm.ClearSession(sess) })
	return sm, sess
}

func TestProbeRuntimeRejectsDesktopWithoutChatIngressV1(t *testing.T) {
	sm, sess := newCommandTestManager(t)

	err := ProbeRuntime(context.Background(), sm, "desktop-agent")
	if !errors.Is(err, session.ErrChatProtocolIncompatible) {
		t.Fatalf("ProbeRuntime() error = %v, want ErrChatProtocolIncompatible", err)
	}
	select {
	case outbound := <-sess.Outbound():
		t.Fatalf("incompatible desktop received probe envelope: %#v", outbound.GatewayEnvelope)
	default:
	}
}

func TestChatTimeoutDefaultsAreShortAndDedicated(t *testing.T) {
	t.Parallel()

	if got := PrepareTimeout(nil); got != 2*time.Second {
		t.Fatalf("PrepareTimeout(nil) = %s, want 2s", got)
	}
	if got := DeliveryTimeout(nil); got != 5*time.Second {
		t.Fatalf("DeliveryTimeout(nil) = %s, want 5s", got)
	}
	if got := StartTimeout(nil); got != 5*time.Second {
		t.Fatalf("StartTimeout(nil) = %s, want 5s", got)
	}
	if got := RenderStartTimeout(nil); got != 10*time.Second {
		t.Fatalf("RenderStartTimeout(nil) = %s, want 10s", got)
	}
}

func TestDispatchAcceptedCommandUsesDeliveryTimeout(t *testing.T) {
	t.Parallel()

	sm, _ := newCommandTestManager(t)
	start := sm.StartChatCommand("desktop-agent", "run-delivery-timeout", "conv-1", "", "client-1", nil)
	cfg := &config.Config{ChatDeliveryTimeout: 30 * time.Millisecond}
	body := handler.ChatRequestBody{
		ConversationID:  "conv-1",
		ClientRequestID: "client-1",
		Message:         "hello",
	}

	startedAt := time.Now()
	DispatchAcceptedCommand(
		context.Background(), cfg, sm, "desktop-agent", nil, start, body, nil, "trace-delivery-timeout",
	)
	elapsed := time.Since(startedAt)
	if elapsed < 20*time.Millisecond || elapsed > 500*time.Millisecond {
		t.Fatalf("delivery timeout elapsed = %s, want about 30ms", elapsed)
	}

	sub := sm.SubscribeConversationStream("desktop-agent", "conv-1", 0, "")
	defer sub.Cleanup()
	if len(sub.Events) == 0 {
		t.Fatal("delivery timeout did not terminalize the accepted run")
	}
	last := sub.Events[len(sub.Events)-1]
	if last.Type != session.StreamEventRunFinished ||
		last.Payload["error_code"] != "desktop_runtime_unavailable" {
		t.Fatalf("delivery timeout terminal = %s %#v", last.Type, last.Payload)
	}
}

func TestRoleDraftWriteAcknowledgementLossRetainsRun(t *testing.T) {
	sm, desktop := newCommandTestManager(t)
	const agent, run, client = "desktop-agent", "role-write", "role-client"
	start := sm.StartChatCommand(agent, run, "", "", client, nil, session.ChatCommandOptions{RoleDraft: true})
	body := handler.ChatRequestBody{ClientRequestID: client, Message: "hello", RoleID: "writer"}
	done := make(chan struct{})
	go func() {
		DispatchAcceptedCommand(context.Background(), nil, sm, agent, nil, start, body, nil, "")
		close(done)
	}()
	outbound := <-desktop.Outbound()
	outbound.Ack(errors.New("socket lost after write"))
	<-done
	sm.ExpireChatCommandStartup(agent, run)
	sm.IngestRemoteChatControl(agent, run, &gatewayv2.ChatControlEvent{Type: "started", ConversationId: "canonical"})
	if got, ok := sm.LookupChatCommand(agent, client); !ok || got.RunID != run || got.ConversationID != "canonical" {
		t.Fatalf("ambiguous write discarded original identity: %+v", got)
	}

	sm.ClearSession(desktop)
	start = sm.StartChatCommand(agent, "not-delivered", "", "", "offline-client", nil, session.ChatCommandOptions{RoleDraft: true})
	DispatchAcceptedCommand(context.Background(), nil, sm, agent, nil, start, body, nil, "")
	updates, cleanup := sm.WatchChatCommand(agent, start.RunID)
	defer cleanup()
	select {
	case u := <-updates:
		if u.Phase != "failed" || u.ErrorCode != "desktop_runtime_unavailable" {
			t.Fatalf("definitive pre-enqueue failure = %+v", u)
		}
	default:
		t.Fatal("undelivered role draft did not report failure")
	}
}

func TestChatStartupWatchdogUsesShortCombinedWindow(t *testing.T) {
	t.Parallel()

	sm, _ := newCommandTestManager(t)
	sm.StartChatCommand("desktop-agent", "run-start-timeout", "conv-1", "", "client-1", nil)
	cfg := &config.Config{
		ChatStartTimeout:       15 * time.Millisecond,
		ChatRenderStartTimeout: 20 * time.Millisecond,
	}

	startedAt := time.Now()
	WatchAcceptedCommandStartup(context.Background(), cfg, sm, "desktop-agent", "run-start-timeout")
	elapsed := time.Since(startedAt)
	if elapsed < 25*time.Millisecond || elapsed > 500*time.Millisecond {
		t.Fatalf("startup watchdog elapsed = %s, want about 35ms", elapsed)
	}

	sub := sm.SubscribeConversationStream("desktop-agent", "conv-1", 0, "")
	defer sub.Cleanup()
	last := sub.Events[len(sub.Events)-1]
	if last.Type != session.StreamEventRunFinished || last.Payload["error_code"] != "startup_timeout" {
		t.Fatalf("startup watchdog terminal = %s %#v", last.Type, last.Payload)
	}
}

func TestProjectMCPServerSelectionSurvivesGatewayCommandRoundTrip(t *testing.T) {
	for name, selection := range map[string]*gatewayv2.ChatMcpServerSelection{
		"inherit": nil,
		"none":    {},
		"custom":  {ServerIds: []string{"docs"}},
	} {
		body := RequestBodyFromProto(&gatewayv2.ChatRequest{Message: "hi", ClientRequestId: "client-mcp", McpServers: selection})
		if err := NormalizeRequestBody(&body); err != nil {
			t.Fatalf("%s: NormalizeRequestBody() error = %v", name, err)
		}
		forwarded := buildCommandEnvelope("run-mcp", "chat.submit", body, nil).GetChatCommand().GetRequest().GetMcpServers()
		if (forwarded == nil) != (selection == nil) {
			t.Fatalf("%s: presence lost: %#v", name, forwarded)
		}
		if selection != nil && strings.Join(forwarded.GetServerIds(), ",") != strings.Join(selection.GetServerIds(), ",") {
			t.Fatalf("%s: server ids = %#v", name, forwarded.GetServerIds())
		}
	}
}
