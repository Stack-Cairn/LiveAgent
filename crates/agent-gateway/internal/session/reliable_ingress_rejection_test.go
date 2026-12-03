package session

import (
	"testing"
	"time"

	gatewayv2 "github.com/liveagent/agent-gateway/internal/proto/v2"
)

func newReliableIngressSession(t *testing.T, manager *Manager) *AgentSession {
	t.Helper()
	agentSession := NewAgentSession(AuthSnapshot{AgentID: conversationTestAgentID, SessionID: "session-1"})
	agentSession.SetCapabilities([]string{gatewayv2.ChatIngressV1Capability})
	manager.SetSession(agentSession)
	t.Cleanup(func() { manager.ClearSession(agentSession) })
	return agentSession
}

func dispatchChatControl(manager *Manager, agentSession *AgentSession, runID string, control *gatewayv2.ChatControlEvent) {
	control.RequestId = runID
	manager.DispatchFromAgentForSession(agentSession, &gatewayv2.AgentEnvelope{
		RequestId: runID,
		Payload:   &gatewayv2.AgentEnvelope_ChatControl{ChatControl: control},
	})
}

func runFinishedEvents(events []*ConversationEvent) []*ConversationEvent {
	var finished []*ConversationEvent
	for _, event := range events {
		if event.Type == StreamEventRunFinished {
			finished = append(finished, event)
		}
	}
	return finished
}

func TestRoleDraftClaimProtectsOnlyItsOwnStartupAndReplaysUntilTerminal(t *testing.T) {
	for _, terminal := range []string{"started", "cancelled", "refused"} {
		t.Run(terminal, func(t *testing.T) {
			m := NewManager()
			agent := newReliableIngressSession(t, m)
			const run, client = "role-run", "client-role"
			m.StartChatCommand(conversationTestAgentID, run, "", "", client, nil, ChatCommandOptions{RoleDraft: true})
			m.StartChatCommand(conversationTestAgentID, "ordinary", "", "", "ordinary-client", nil)
			dispatchChatControl(m, agent, "ordinary", &gatewayv2.ChatControlEvent{Type: "claimed"})
			m.ingestChatControl("other-agent", run, &gatewayv2.ChatControlEvent{Type: "claimed"})
			if m.ChatCommandSettled(conversationTestAgentID, "ordinary") {
				t.Fatal("ordinary claim disarmed the startup watchdog")
			}
			if _, ok := m.convStreams.commandUpdates[agentScopedKey(conversationTestAgentID, run)]; ok {
				t.Fatal("a foreign claim staged this role draft")
			}
			dispatchChatControl(m, agent, run, &gatewayv2.ChatControlEvent{Type: "claimed"})
			m.ExpireChatCommandStartup(conversationTestAgentID, run)
			start := m.StartChatCommand(conversationTestAgentID, "duplicate", "", "", client, nil)
			if !start.Deduped || !start.RoleDraft || start.RunID != run || start.ConversationID != "" {
				t.Fatalf("claim bound or lost the original command: %+v", start)
			}
			updates, cleanup := m.WatchChatCommand(conversationTestAgentID, run)
			defer cleanup()
			read := func(phase string) ChatCommandUpdate {
				t.Helper()
				select {
				case u := <-updates:
					if u.Phase != phase || u.RunID != run || u.ClientRequestID != client {
						t.Fatalf("got %+v, want %s for original command", u, phase)
					}
					return u
				default:
					t.Fatalf("missing %s update", phase)
					return ChatCommandUpdate{}
				}
			}
			if read("preparing").ConversationID != "" {
				t.Fatal("claim bound the draft")
			}
			// The desktop loses its Gateway link while either preparing (later refused) or
			// already accepted by K-brain (the started frame arrives only on reconnect).
			m.ClearSession(agent)
			m.convStreams.reap(time.Now().Add(chatCommandDedupeRetention + time.Hour))
			duplicate := m.StartChatCommand(conversationTestAgentID, "retry", "", "", client, nil)
			if duplicate.RunID != run || !duplicate.Deduped || duplicate.ConversationID != "" {
				t.Fatalf("partition allowed a duplicate role command: %+v", duplicate)
			}
			agent = newReliableIngressSession(t, m)
			switch terminal {
			case "started":
				dispatchChatControl(m, agent, run, startedControl(run, "canonical"))
				if read("bound").ConversationID != "canonical" {
					t.Fatal("start did not bind the canonical conversation")
				}
			default:
				dispatchChatControl(m, agent, run, &gatewayv2.ChatControlEvent{Type: "failed", ErrorCode: terminal})
				if read("failed").ErrorCode != terminal {
					t.Fatal("desktop failure reason was lost")
				}
			}
			if terminal != "started" {
				dispatchChatControl(m, agent, run, &gatewayv2.ChatControlEvent{Type: "claimed"})
				replay, closeReplay := m.WatchChatCommand(conversationTestAgentID, run)
				defer closeReplay()
				if u := <-replay; u.Phase != "failed" || u.ClientRequestID != client {
					t.Fatalf("late claim replaced replayable failure: %+v", u)
				}
			}
		})
	}
}

func TestDelayedFirstRoleClaimCanStillBindAfterStartupDeadline(t *testing.T) {
	m := NewManager()
	agent := newReliableIngressSession(t, m)
	start := func(id string) {
		m.StartChatCommand(conversationTestAgentID, id, "", "", id, nil, ChatCommandOptions{RoleDraft: true})
	}
	m.StartChatCommand(conversationTestAgentID, "unclaimed", "", "", "ordinary", nil)
	m.ExpireChatCommandStartup(conversationTestAgentID, "unclaimed")
	failed, closeFailed := m.WatchChatCommand(conversationTestAgentID, "unclaimed")
	defer closeFailed()
	if u := <-failed; u.Phase != "failed" || u.ErrorCode != "startup_timeout" {
		t.Fatalf("unclaimed command = %+v", u)
	}
	start("delayed-renderer")
	dispatchChatControl(m, agent, "delayed-renderer", &gatewayv2.ChatControlEvent{Type: "delivered"})
	m.ExpireChatCommandStartup(conversationTestAgentID, "delayed-renderer")
	dispatchChatControl(m, agent, "delayed-renderer", &gatewayv2.ChatControlEvent{Type: "claimed"})
	dispatchChatControl(m, agent, "delayed-renderer", startedControl("delayed-renderer", "canonical-live"))
	if got, ok := m.LookupChatCommand(conversationTestAgentID, "delayed-renderer"); !ok || got.ConversationID != "canonical-live" {
		t.Fatal("a delayed renderer could not bind its role draft on the original connection")
	}
	start("lost-claim")
	m.ClearSession(agent)
	m.ExpireChatCommandStartup(conversationTestAgentID, "lost-claim")
	m.convStreams.reap(time.Now().Add(chatCommandDedupeRetention + time.Hour))
	agent = newReliableIngressSession(t, m)
	dispatchChatControl(m, agent, "lost-claim", startedControl("lost-claim", "canonical"))
	bound, closeBound := m.WatchChatCommand(conversationTestAgentID, "lost-claim")
	defer closeBound()
	if u := <-bound; u.Phase != "bound" || u.ClientRequestID != "lost-claim" {
		t.Fatalf("lost claim and receipt discarded original identity: %+v", u)
	}
}

func TestRoleRefusalAcknowledgesOnlyMatchingDurableOutcomes(t *testing.T) {
	m := NewManager()
	agent := newReliableIngressSession(t, m)
	const run = "role-refusal"
	m.StartChatCommand(conversationTestAgentID, run, "", "", "client", nil, ChatCommandOptions{RoleDraft: true})
	for _, step := range []struct {
		run, state, code string
		ack              bool
	}{
		{run, "role_refusal", "denied", true},
		{run, "role_refusal", "denied", true},
		{run, "role_refusal", "different", false},
		{run, "failed", "denied", false},
		{"unknown", "role_refusal", "denied", false},
	} {
		dispatchChatControl(m, agent, step.run, &gatewayv2.ChatControlEvent{Type: "failed", State: step.state, ErrorCode: step.code, Message: "refused"})
		select {
		case ack := <-agent.Outbound():
			if !step.ack || ack.GetChatCommand().GetType() != "chat.refusal_ack" || ack.GetRequestId() != run {
				t.Fatalf("unexpected ACK for %+v: %+v", step, ack)
			}
		default:
			if step.ack {
				t.Fatalf("missing ACK for %+v", step)
			}
		}
	}
}

func TestReliableIngressAgentRefusalFailsDraftCommandWithItsReason(t *testing.T) {
	manager := NewManager()
	agentSession := newReliableIngressSession(t, manager)
	manager.StartChatCommand(conversationTestAgentID, "run-draft", "", "", "client-1",
		[]map[string]any{{"type": "user_message", "message": "hello"}})

	dispatchChatControl(manager, agentSession, "run-draft", &gatewayv2.ChatControlEvent{
		ConversationId: "conv-desktop",
		Type:           "failed",
		ErrorCode:      "model_config_provider_type_mismatch",
		Message:        "provider type differs",
	})

	updates, cleanup := manager.WatchChatCommand(conversationTestAgentID, "run-draft")
	defer cleanup()
	select {
	case update := <-updates:
		if update.Phase != "failed" ||
			update.ErrorCode != "model_config_provider_type_mismatch" ||
			update.Message != "provider type differs" ||
			update.ClientRequestID != "client-1" {
			t.Fatalf("update = %+v", update)
		}
	default:
		t.Fatal("desktop refusal did not fail the command")
	}

	// The startup watchdog firing later must not replace the real reason.
	manager.FailChatCommand(conversationTestAgentID, "run-draft", "startup_timeout", "timeout")
	select {
	case update := <-updates:
		t.Fatalf("watchdog produced a second update: %+v", update)
	default:
	}
}

func TestReliableIngressAgentRefusalFinishesBoundCommandWithItsReason(t *testing.T) {
	manager := NewManager()
	agentSession := newReliableIngressSession(t, manager)
	manager.StartChatCommand(conversationTestAgentID, "run-bound", "conv-1", "", "client-1",
		[]map[string]any{{"type": "user_message", "message": "hello"}})

	dispatchChatControl(manager, agentSession, "run-bound", &gatewayv2.ChatControlEvent{
		ConversationId: "conv-1",
		Type:           "failed",
		ErrorCode:      "model_config_model_disabled",
		Message:        "model disabled",
	})

	if !manager.ChatCommandSettled(conversationTestAgentID, "run-bound") {
		t.Fatal("refused command is not settled; the startup watchdog would still fire")
	}
	subscription := manager.SubscribeConversationStream(conversationTestAgentID, "conv-1", 0, "")
	defer subscription.Cleanup()
	finished := runFinishedEvents(subscription.Events)
	if len(finished) != 1 {
		t.Fatalf("events = %v", eventTypes(subscription.Events))
	}
	payload := finished[0].Payload
	if payload["status"] != "failed" ||
		payload["error_code"] != "model_config_model_disabled" ||
		payload["message"] != "model disabled" {
		t.Fatalf("run_finished payload = %#v", payload)
	}
}

func TestReliableIngressAgentFailureAfterStartIsLeftToIngress(t *testing.T) {
	manager := NewManager()
	agentSession := newReliableIngressSession(t, manager)
	manager.StartChatCommand(conversationTestAgentID, "run-started", "conv-1", "", "client-1", nil)
	dispatchChatControl(manager, agentSession, "run-started", &gatewayv2.ChatControlEvent{
		ConversationId: "conv-1",
		Type:           "started",
	})
	dispatchChatControl(manager, agentSession, "run-started", &gatewayv2.ChatControlEvent{
		ConversationId: "conv-1",
		Type:           "failed",
		ErrorCode:      "desktop_runtime_error",
		Message:        "boom",
	})

	subscription := manager.SubscribeConversationStream(conversationTestAgentID, "conv-1", 0, "")
	defer subscription.Cleanup()
	if finished := runFinishedEvents(subscription.Events); len(finished) != 0 {
		t.Fatalf("legacy failure finished a started run: %v", eventTypes(subscription.Events))
	}
}

func TestReliableIngressAgentFailureForIngressRunIsIgnored(t *testing.T) {
	manager := NewManager()
	agentSession := newReliableIngressSession(t, manager)
	manager.StartChatCommand(conversationTestAgentID, "run-ingress", "conv-1", "", "client-1", nil)
	manager.ingestChatIngressBatch(conversationTestAgentID, &gatewayv2.ChatIngressBatch{
		RunId:          "run-ingress",
		ConversationId: "conv-1",
		FirstSeq:       1,
		Records:        []*gatewayv2.ChatIngressRecord{reliableIngressDelta(`{"type":"token","text":"hello"}`)},
	})
	dispatchChatControl(manager, agentSession, "run-ingress", &gatewayv2.ChatControlEvent{
		ConversationId: "conv-1",
		Type:           "failed",
		ErrorCode:      "desktop_runtime_error",
		Message:        "boom",
	})

	subscription := manager.SubscribeConversationStream(conversationTestAgentID, "conv-1", 0, "")
	defer subscription.Cleanup()
	if finished := runFinishedEvents(subscription.Events); len(finished) != 0 {
		t.Fatalf("legacy failure finished an ingress run: %v", eventTypes(subscription.Events))
	}
}
