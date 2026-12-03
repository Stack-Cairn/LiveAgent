package session

import (
	"strings"
	"time"
)

// FailChatCommand fails a command that never produced a bound run (agent
// unreachable, startup watchdog) or force-finishes its run when bound.
func (m *Manager) FailChatCommand(agentID string, runID string, errorCode string, message string) {
	s := m.convStreams
	agentID = strings.TrimSpace(agentID)
	runID = strings.TrimSpace(runID)
	if agentID == "" || runID == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.failChatCommandLocked(agentID, runID, errorCode, message, time.Now())
}

// failUnstartedChatCommand settles a command the desktop app refused before
// its run started (model or provider config, busy conversation, invalid
// command). An agent on the reliable chat ingress never mirrors such a run, so
// the desktop's failed control is the only terminal signal it will ever get;
// without it the startup watchdog would replace the real reason with a
// timeout. Runs that started or that the reliable ingress owns are left to
// the ingress.
func (m *Manager) failUnstartedChatCommand(agentID string, runID string, errorCode string, message string) bool {
	s := m.convStreams
	agentID = strings.TrimSpace(agentID)
	runID = strings.TrimSpace(runID)
	if agentID == "" || runID == "" {
		return false
	}
	key := agentScopedKey(agentID, runID)

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.reliableIngressOwnsRunLocked(agentID, runID) {
		return false
	}
	if record := s.runs[key]; record != nil && record.started {
		return false
	}
	pending := s.pendingRuns[key]
	s.failChatCommandLocked(agentID, runID, strings.TrimSpace(errorCode), strings.TrimSpace(message), time.Now())
	record := s.commandUpdates[key]
	if pending != nil && pending.roleDraft {
		record.roleRefusal = true
		s.commandUpdates[key] = record
	}
	return record.roleRefusal && record.update.ErrorCode == strings.TrimSpace(errorCode) &&
		record.update.Message == strings.TrimSpace(message)
}

func (s *conversationStreamStore) failChatCommandLocked(agentID string, runID string, errorCode string, message string, now time.Time) {
	key := agentScopedKey(agentID, runID)
	if pending := s.pendingRuns[key]; pending != nil {
		delete(s.pendingRuns, key)
		s.fireCommandUpdateLocked(ChatCommandUpdate{
			AgentID:         agentID,
			RunID:           runID,
			ClientRequestID: pending.clientRequestID,
			Phase:           "failed",
			ErrorCode:       errorCode,
			Message:         message,
		})
		return
	}

	record := s.runs[key]
	if record == nil || record.conversationID == "" {
		return
	}
	stream := s.streams[conversationStreamKey(agentID, record.conversationID)]
	if stream == nil {
		return
	}
	if record.composerCommand && !record.started {
		s.rejectComposerCommandLocked(stream, runID, record, errorCode, message, now)
		return
	}
	// Seeds deferred at accept time surface now so the failure has its user
	// message for context; runFinishedLocked follows with the error.
	s.flushDeferredSeedsLocked(stream, runID, record, now)
	s.runFinishedLocked(stream, runID, "failed", errorCode, message, nil, now)
}

func (s *conversationStreamStore) rejectComposerCommandLocked(stream *conversationStream, runID string, record *chatRunRecord, errorCode, message string, now time.Time) {
	if stream.runFinishedRecently(runID) {
		return
	}
	record.deferredSeeds = nil
	s.fireCommandUpdateLocked(ChatCommandUpdate{
		AgentID: stream.agentID, RunID: runID, ClientRequestID: record.clientRequestID,
		ConversationID: record.conversationID, Phase: "failed", ErrorCode: errorCode, Message: message,
	})
	stream.finishedRuns = append(stream.finishedRuns, runID)
	if len(stream.finishedRuns) > conversationFinishedRunMemory {
		evicted := stream.finishedRuns[0]
		stream.finishedRuns = stream.finishedRuns[1:]
		delete(s.runs, agentScopedKey(stream.agentID, evicted))
	}
	if stream.activity != nil && stream.activity.RunID == runID {
		stream.activity = nil
		s.publishActivityLocked(stream, now)
	}
}

// ChatCommandSettled reports whether a command reached a state the startup
// watchdog must not interfere with: its run started, finished, or was parked
// in the desktop prompt queue.
func (m *Manager) ChatCommandSettled(agentID string, runID string) bool {
	s := m.convStreams
	agentID = strings.TrimSpace(agentID)
	runID = strings.TrimSpace(runID)
	if agentID == "" || runID == "" {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.startupWatchdogDoneLocked(agentID, runID)
}

// Check and fail under one lock: a claim or start at the timeout boundary wins
// if it arrived first.
func (m *Manager) ExpireChatCommandStartup(agentID, runID string) {
	s := m.convStreams
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.startupWatchdogDoneLocked(agentID, runID) {
		s.failChatCommandLocked(agentID, runID, "startup_timeout",
			"The desktop app did not start the remote chat request. Please retry.", time.Now())
	}
}

func (s *conversationStreamStore) startupWatchdogDoneLocked(agentID, runID string) bool {
	key := agentScopedKey(agentID, runID)
	// A role draft delivered to the native inbox may wait for a suspended renderer.
	// Silence from that renderer cannot establish that the request will never run.
	if pending := s.pendingRuns[key]; pending != nil && pending.roleDraft {
		return true
	}
	record := s.runs[key]
	if record == nil {
		return false
	}
	if record.queuedInGUI {
		return true
	}
	if record.conversationID == "" {
		return false
	}
	stream := s.streams[conversationStreamKey(agentID, record.conversationID)]
	if stream == nil {
		return false
	}
	if stream.runFinishedRecently(runID) {
		return true
	}
	return stream.activity != nil &&
		stream.activity.RunID == runID &&
		stream.activity.State != RunActivityQueued
}
