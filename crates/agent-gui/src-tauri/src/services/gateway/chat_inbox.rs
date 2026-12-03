use std::time::{Duration, Instant};

use serde_json::json;
use tauri::Emitter;

use crate::services::chat_run_ledger::{ChatRunLedger, ChatRunLedgerEntry, ChatRunLedgerState};

use super::*;

#[derive(Debug, Clone)]
pub(crate) struct RemoteChatInboxRecord {
    pub(crate) request: GatewayChatRequestEvent,
    pub(crate) state: String,
    pub(crate) lease_owner: Option<String>,
    pub(crate) lease_expires_at: Option<Instant>,
    pub(crate) attempt: u32,
    pub(crate) draft_conversation_id: Option<String>,
    pub(crate) role_post: Option<String>,
    pub(crate) role_draft_gateway_identity: Option<String>,
    pub(crate) pending_refusal: Option<UnboundChatRefusal>,
    pub(crate) started: bool,
    pub(crate) last_error: Option<String>,
    pub(crate) created_at: Instant,
    pub(crate) updated_at: Instant,
}

// Last runtime status the webview reported, echoed to the gateway by a Rust
// timer while the webview's own heartbeat interval is throttled (hidden or
// occluded window).
#[derive(Debug, Clone)]
pub(crate) struct RuntimeStatusRepublishRecord {
    pub(crate) worker_id: String,
    pub(crate) state: String,
    pub(crate) visible: bool,
    pub(crate) active_run_count: u32,
    pub(crate) updated_at: Instant,
}

#[derive(Debug, Clone)]
pub(crate) struct RemoteChatEnqueueOutcome {
    pub(crate) request_id: String,
    pub(crate) conversation_id: String,
    pub(crate) control_type: &'static str,
    pub(crate) should_wake_runtime: bool,
    pub(crate) inserted: bool,
}

impl GatewayController {
    pub(crate) fn enqueue_remote_chat_request(
        &self,
        request: GatewayChatRequestEvent,
        stored: Option<StoredRoleDraft>,
    ) -> Result<RemoteChatEnqueueOutcome, String> {
        let request_id = request.request_id.trim();
        if request_id.is_empty() {
            return Ok(RemoteChatEnqueueOutcome {
                request_id: String::new(),
                conversation_id: String::new(),
                control_type: "delivered",
                should_wake_runtime: false,
                inserted: false,
            });
        }
        let request_id = request_id.to_string();
        let client_request_id = request.client_request_id.trim().to_string();
        let mut inbox = self
            .remote_chat_inbox
            .lock()
            .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;

        let issuer = stored.as_ref().map(|draft| draft.identity.clone());
        let existing_request_id = if inbox.contains_key(&request_id) {
            Some(request_id.clone())
        } else if client_request_id.is_empty() {
            None
        } else {
            inbox.iter().find_map(|(candidate_request_id, record)| {
                if record.role_draft_gateway_identity == issuer && record.request.client_request_id.trim() == client_request_id {
                    Some(candidate_request_id.clone())
                } else {
                    None
                }
            })
        };

        if let Some(existing_request_id) = existing_request_id {
            let now = Instant::now();
            let record = inbox
                .get_mut(&existing_request_id)
                .ok_or_else(|| "remote chat request disappeared while enqueueing".to_string())?;
            if record.role_draft_gateway_identity != issuer {
                return Err("chat request ID belongs to another Gateway".into());
            }
            Self::merge_duplicate_remote_chat_request(record, request, now);
            return Ok(RemoteChatEnqueueOutcome {
                request_id: existing_request_id,
                conversation_id: record.request.conversation_id.clone(),
                control_type: Self::remote_chat_record_control_type(record),
                should_wake_runtime: Self::remote_chat_record_should_wake_runtime(record, now),
                inserted: false,
            });
        }

        let now = Instant::now();
        inbox.insert(
            request_id.clone(),
            RemoteChatInboxRecord {
                request,
                state: "queued".to_string(),
                lease_owner: None,
                lease_expires_at: None,
                attempt: 0,
                draft_conversation_id: stored.as_ref().map(|draft| draft.conversation_id.clone()),
                role_post: stored.and_then(|draft| draft.post),
                role_draft_gateway_identity: issuer,
                pending_refusal: None,
                started: false,
                last_error: None,
                created_at: now,
                updated_at: now,
            },
        );
        let conversation_id = inbox
            .get(request_id.as_str())
            .map(|record| record.request.conversation_id.clone())
            .unwrap_or_default();
        Ok(RemoteChatEnqueueOutcome {
            request_id,
            conversation_id,
            control_type: "delivered",
            should_wake_runtime: true,
            inserted: true,
        })
    }

    pub(crate) fn remove_remote_chat_request(&self, request_id: &str) -> Result<(), String> {
        let request_id = request_id.trim();
        if request_id.is_empty() {
            return Ok(());
        }
        let mut inbox = self
            .remote_chat_inbox
            .lock()
            .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
        inbox.remove(request_id);
        Ok(())
    }

    pub(crate) fn cancel_remote_chat_request(
        &self,
        request_id: &str,
        conversation_id: &str,
    ) -> Result<(), String> {
        let request_id = request_id.trim();
        let conversation_id = conversation_id.trim();
        let mut inbox = self
            .remote_chat_inbox
            .lock()
            .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
        if !request_id.is_empty() {
            inbox.remove(request_id);
        }
        if !conversation_id.is_empty() {
            inbox.retain(|_, record| {
                record.request.conversation_id.trim() != conversation_id
                    || !Self::remote_chat_record_should_cancel_for_conversation(record)
            });
        }
        Ok(())
    }

    pub(crate) fn merge_duplicate_remote_chat_request(
        record: &mut RemoteChatInboxRecord,
        request: GatewayChatRequestEvent,
        now: Instant,
    ) {
        // A reconnect can replay the same gateway request while the JS runner is
        // already processing it. Preserve local lease/owner/started state and
        // only fill metadata that may have been absent in the original payload.
        if !record.started && record.state.trim() == "queued" {
            let canonical_request_id = record.request.request_id.clone();
            record.request = request;
            record.request.request_id = canonical_request_id;
            record.updated_at = now;
            return;
        }
        if record.request.client_request_id.trim().is_empty()
            && !request.client_request_id.trim().is_empty()
        {
            record.request.client_request_id = request.client_request_id.clone();
        }
        if record.request.conversation_id.trim().is_empty()
            && !request.conversation_id.trim().is_empty()
        {
            record.request.conversation_id = request.conversation_id.clone();
        }
        record.updated_at = now;
    }

    pub(crate) fn remote_chat_record_control_type(record: &RemoteChatInboxRecord) -> &'static str {
        if record.started {
            return "started";
        }
        match record.state.trim() {
            "claimed" => "claimed",
            "starting" => "starting",
            "queued_in_gui" => "queued_in_gui",
            "running" => "started",
            "failed" => "failed",
            "cancelled" => "cancelled",
            "completed" => "completed",
            _ => "delivered",
        }
    }

    pub(crate) fn remote_chat_record_should_wake_runtime(
        record: &RemoteChatInboxRecord,
        now: Instant,
    ) -> bool {
        if record.started {
            return false;
        }
        match record.state.trim() {
            "queued" | "delivered" => true,
            "claimed" | "starting" => record
                .lease_expires_at
                .map(|expires_at| now >= expires_at)
                .unwrap_or(true),
            _ => false,
        }
    }

    pub(crate) fn remote_chat_record_should_cancel_for_conversation(
        record: &RemoteChatInboxRecord,
    ) -> bool {
        if record.started {
            return true;
        }
        matches!(record.state.trim(), "claimed" | "starting" | "running")
    }

    pub(crate) fn remote_chat_record_has_current_lease(
        record: &RemoteChatInboxRecord,
        worker_id: &str,
        now: Instant,
    ) -> bool {
        if worker_id.trim().is_empty() {
            return false;
        }
        if record.lease_owner.as_deref() != Some(worker_id) {
            return false;
        }
        record
            .lease_expires_at
            .map(|expires_at| now < expires_at)
            .unwrap_or(false)
    }

    pub(crate) fn remote_chat_record_is_owned_by_worker(
        record: &RemoteChatInboxRecord,
        worker_id: &str,
    ) -> bool {
        !worker_id.trim().is_empty() && record.lease_owner.as_deref() == Some(worker_id)
    }

    pub(crate) fn remote_chat_record_lease_ms(record: &RemoteChatInboxRecord) -> u64 {
        if record.started {
            GATEWAY_CHAT_RUNNING_LEASE_MS
        } else {
            GATEWAY_CHAT_LEASE_MS
        }
    }

    pub async fn claim_next_chat_request(
        &self,
        worker_id: String,
        lease_ms: Option<u64>,
    ) -> Result<Option<GatewayChatClaimedRequest>, String> {
        let worker_id = worker_id.trim().to_string();
        if worker_id.is_empty() {
            return Err("worker_id is required".to_string());
        }
        let lease_ms = lease_ms
            .unwrap_or(GATEWAY_CHAT_LEASE_MS)
            .clamp(1_000, 120_000);
        let now = Instant::now();
        let identity = self.chat_ingress_identity().ok();
        let claimed = {
            let mut inbox = self
                .remote_chat_inbox
                .lock()
                .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
            let mut selected_request_id: Option<String> = None;
            let mut selected_created_at: Option<Instant> = None;
            for (request_id, record) in inbox.iter() {
                if !Self::role_draft_matches_issuer(record, identity.as_deref()) { continue; }
                let state = record.state.trim();
                let lease_expired = record
                    .lease_expires_at
                    .map(|expires_at| now >= expires_at)
                    .unwrap_or(true);
                if (state == "queued"
                    || ((state == "claimed" || state == "starting")
                        && lease_expired
                        && !record.started))
                    && selected_created_at
                        .map(|created_at| record.created_at < created_at)
                        .unwrap_or(true)
                {
                    selected_request_id = Some(request_id.clone());
                    selected_created_at = Some(record.created_at);
                }
            }
            selected_request_id.and_then(|request_id| {
                inbox.get_mut(&request_id).map(|record| {
                    record.state = "claimed".to_string();
                    record.lease_owner = Some(worker_id.clone());
                    record.lease_expires_at = Some(now + Duration::from_millis(lease_ms));
                    record.attempt = record.attempt.saturating_add(1);
                    record.updated_at = now;
                    if Self::is_unbound_role_draft(record) {
                        record
                            .draft_conversation_id
                            .get_or_insert_with(|| uuid::Uuid::new_v4().to_string());
                    }
                    GatewayChatClaimedRequest {
                        draft_conversation_id: record.draft_conversation_id.clone(),
                        role_post: record.role_post.clone(),
                        request_id: record.request.request_id.clone(),
                        client_request_id: record.request.client_request_id.clone(),
                        conversation_id: record.request.conversation_id.clone(),
                        state: record.state.clone(),
                        attempt: record.attempt,
                        lease_ms,
                        request: record.request.clone(),
                    }
                })
            })
        };
        if let Some(claimed) = claimed.as_ref() {
            self.send_gateway_chat_control_event(
                claimed.request_id.clone(),
                claimed.conversation_id.clone(),
                "claimed",
            )
            .await?;
        }
        Ok(claimed)
    }

    pub async fn mark_chat_request_started(
        &self,
        request_id: String,
        conversation_id: String,
        worker_id: String,
    ) -> Result<(), String> {
        let request_id = request_id.trim().to_string();
        let conversation_id = conversation_id.trim().to_string();
        let worker_id = worker_id.trim().to_string();
        {
            let mut inbox = self
                .remote_chat_inbox
                .lock()
                .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
            let now = Instant::now();
            let record = inbox
                .get_mut(&request_id)
                .ok_or_else(|| "remote chat request lease is no longer active".to_string())?;
            if !Self::role_draft_matches_issuer(record, self.chat_ingress_identity().ok().as_deref()) {
                return Err("waiting for the original role draft Gateway".into());
            }
            let queued_in_gui = record.state.trim() == "queued_in_gui" && !record.started;
            if !queued_in_gui
                && !Self::remote_chat_record_has_current_lease(record, &worker_id, now)
            {
                return Err("remote chat request lease is no longer active".to_string());
            }
            if record.started {
                return Ok(());
            }
            record.state = "running".to_string();
            record.started = true;
            record.lease_owner = Some(worker_id);
            if !conversation_id.is_empty() {
                record.request.conversation_id = conversation_id.clone();
            }
            record.lease_expires_at =
                Some(now + Duration::from_millis(GATEWAY_CHAT_RUNNING_LEASE_MS));
            record.updated_at = now;
        }
        self.ledger_mark_run_running(&request_id, &conversation_id)?;
        self.send_gateway_chat_control_event(request_id, conversation_id, "started")
            .await
    }

    pub async fn mark_local_chat_run_started(
        &self,
        request_id: String,
        conversation_id: String,
    ) -> Result<(), String> {
        let request_id = request_id.trim().to_string();
        let conversation_id = conversation_id.trim().to_string();
        if request_id.is_empty() || conversation_id.is_empty() {
            return Ok(());
        }
        self.ledger_mark_run_running(&request_id, &conversation_id)?;
        self.send_gateway_chat_control_event(request_id, conversation_id, "started")
            .await
    }

    pub async fn mark_local_chat_run_cancelled(
        &self,
        request_id: String,
        conversation_id: String,
    ) -> Result<(), String> {
        let request_id = request_id.trim().to_string();
        let conversation_id = conversation_id.trim().to_string();
        if request_id.is_empty() || conversation_id.is_empty() {
            return Ok(());
        }
        if !self.ledger_mark_run_terminal(
            &request_id,
            &conversation_id,
            ChatRunLedgerState::Cancelled,
            "",
            "",
        )? {
            return Ok(());
        }
        Ok(())
    }

    pub async fn mark_chat_request_queued_in_gui(
        &self,
        request_id: String,
        conversation_id: String,
        worker_id: String,
    ) -> Result<(), String> {
        let request_id = request_id.trim().to_string();
        let conversation_id = conversation_id.trim().to_string();
        let worker_id = worker_id.trim().to_string();
        let should_send = {
            let mut inbox = self
                .remote_chat_inbox
                .lock()
                .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
            let Some(record) = inbox.get_mut(&request_id) else {
                return Ok(());
            };
            if record.started {
                return Ok(());
            }
            if !Self::remote_chat_record_is_owned_by_worker(record, &worker_id) {
                return Ok(());
            }
            record.state = "queued_in_gui".to_string();
            record.lease_owner = None;
            record.lease_expires_at = None;
            if !conversation_id.is_empty() {
                record.request.conversation_id = conversation_id.clone();
            }
            record.updated_at = Instant::now();
            true
        };
        if !should_send {
            return Ok(());
        }
        self.send_gateway_chat_control_event(request_id, conversation_id, "queued_in_gui")
            .await
    }

    pub async fn complete_chat_request(
        &self,
        request_id: String,
        conversation_id: String,
        worker_id: String,
    ) -> Result<(), String> {
        let request_id = request_id.trim().to_string();
        let conversation_id = conversation_id.trim().to_string();
        let worker_id = worker_id.trim().to_string();
        let should_finish = {
            let mut inbox = self
                .remote_chat_inbox
                .lock()
                .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
            let Some(record) = inbox.get(&request_id) else {
                return Ok(());
            };
            if !Self::remote_chat_record_is_owned_by_worker(record, &worker_id) {
                return Ok(());
            }
            inbox.remove(&request_id);
            true
        };
        if !should_finish {
            return Ok(());
        }
        self.ledger_mark_run_terminal(
            &request_id,
            &conversation_id,
            ChatRunLedgerState::Completed,
            "",
            "",
        )?;
        Ok(())
    }

    fn stage_role_refusal(record: &mut RemoteChatInboxRecord, refusal: UnboundChatRefusal) {
        // Stop the poller from claiming this request while the journal write is pending.
        record.state = "refusing".into();
        record.lease_owner = None;
        record.lease_expires_at = None;
        record.pending_refusal = Some(refusal);
    }

    async fn publish_role_refusal(
        &self,
        identity: String,
        refusal: UnboundChatRefusal,
    ) -> Result<(), String> {
        self.chat_ingress
            .store_refusal(identity.clone(), refusal.clone())
            .await?;
        self.remove_remote_chat_request(&refusal.run_id)?;
        if self.chat_ingress_identity().ok().as_ref() == Some(&identity) {
            self.send_role_refusal(&identity, refusal).await?;
        }
        Ok(())
    }

    async fn send_role_refusal(&self, issuer: &str, refusal: UnboundChatRefusal) -> Result<(), String> {
        let sender = self.current_outbound_sender()?;
        if sender.chat_identity.as_deref() != Some(issuer) { return Err("waiting for the issuing Gateway".into()); }
        send_agent_envelope_to(sender, build_gateway_chat_control_event_envelope(
            refusal.run_id,
            String::new(),
            "role_refusal",
            refusal.error_code,
            refusal.message,
        ))
        .await
    }

    pub async fn fail_chat_request(
        &self,
        request_id: String,
        conversation_id: Option<String>,
        error_code: String,
        message: String,
        terminal: bool,
        worker_id: String,
    ) -> Result<(), String> {
        let request_id = request_id.trim().to_string();
        let worker_id = worker_id.trim().to_string();
        let mut conversation_id = conversation_id.unwrap_or_default();
        let mut refusal_identity = None;
        // None: inbox record already gone; Some(true): accepted; Some(false): rejected.
        let inbox_outcome = {
            let mut inbox = self
                .remote_chat_inbox
                .lock()
                .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
            match inbox.get_mut(&request_id) {
                None => None,
                Some(record) => {
                    let queued_in_gui = terminal && record.state.trim() == "queued_in_gui";
                    if !queued_in_gui
                        && !Self::remote_chat_record_is_owned_by_worker(record, &worker_id)
                    {
                        Some(false)
                    } else {
                        if terminal && Self::is_unbound_role_draft(record) {
                            refusal_identity = record.role_draft_gateway_identity.clone();
                            conversation_id.clear();
                        }
                        record.state = if terminal { "failed" } else { "queued" }.to_string();
                        record.lease_owner = None;
                        record.lease_expires_at = None;
                        record.last_error = Some(message.clone());
                        record.updated_at = Instant::now();
                        if refusal_identity.is_some() {
                            Self::stage_role_refusal(record, UnboundChatRefusal {
                                run_id: request_id.clone(), error_code: error_code.clone(), message: message.clone(),
                            });
                        } else if terminal {
                            inbox.remove(&request_id);
                        }
                        Some(true)
                    }
                }
            }
        };
        match inbox_outcome {
            Some(false) => return Ok(()),
            Some(true) => {}
            None => {
                // The inbox record can be gone while the run is still live in
                // the diagnostic ledger (for example, a complete/fail race).
                if !terminal || !self.ledger_has_live_run(&request_id)? {
                    return Ok(());
                }
            }
        }
        if terminal {
            if let Some(identity) = refusal_identity {
                return self.publish_role_refusal(identity, UnboundChatRefusal {
                    run_id: request_id, error_code, message,
                }).await;
            }
            self.ledger_mark_run_terminal(
                &request_id,
                &conversation_id,
                ChatRunLedgerState::Failed,
                &error_code,
                &message,
            )?;
            self.send_gateway_chat_control_event_with_details(
                request_id,
                conversation_id,
                "failed",
                error_code,
                message,
            )
            .await?;
        }
        Ok(())
    }

    pub async fn cancel_chat_request(
        &self,
        request_id: String,
        conversation_id: String,
        worker_id: String,
    ) -> Result<(), String> {
        let request_id = request_id.trim().to_string();
        let conversation_id = conversation_id.trim().to_string();
        let worker_id = worker_id.trim().to_string();
        let should_cancel = {
            let mut inbox = self
                .remote_chat_inbox
                .lock()
                .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
            let Some(record) = inbox.get(&request_id) else {
                return Ok(());
            };
            let queued_in_gui = record.state.trim() == "queued_in_gui";
            if !queued_in_gui && !Self::remote_chat_record_is_owned_by_worker(record, &worker_id) {
                return Ok(());
            }
            inbox.remove(&request_id);
            true
        };
        if !should_cancel {
            return Ok(());
        }
        self.ledger_mark_run_terminal(
            &request_id,
            &conversation_id,
            ChatRunLedgerState::Cancelled,
            "",
            "",
        )?;
        Ok(())
    }

    pub(crate) fn role_draft_matches_issuer(record: &RemoteChatInboxRecord, identity: Option<&str>) -> bool {
        record.role_draft_gateway_identity.as_deref().is_none_or(|issuer| Some(issuer) == identity)
    }

    pub(super) fn role_run_issuer(&self, run_id: &str) -> Result<Option<String>, String> {
        let issuer = self.remote_chat_inbox.lock().map_err(|_| "gateway inbox lock poisoned")?
            .get(run_id).and_then(|record| record.role_draft_gateway_identity.clone());
        if issuer.is_some() { return Ok(issuer); }
        self.with_chat_run_ledger(|ledger| ledger.get(run_id).and_then(|entry| entry.gateway_identity.clone()))
    }

    pub(super) fn chat_identity_for_run(&self, run_id: &str) -> Result<String, String> {
        match self.role_run_issuer(run_id)? {
            Some(identity) => Ok(identity),
            None => self.chat_ingress_identity(),
        }
    }

    fn is_unbound_role_draft(record: &RemoteChatInboxRecord) -> bool {
        !record.started
            && record.request.conversation_id.trim().is_empty()
            && !record.request.role_id.trim().is_empty()
    }

    pub(crate) fn renew_chat_request_lease(
        record: &mut RemoteChatInboxRecord,
        worker_id: &str,
        now: Instant,
    ) -> bool {
        if !Self::remote_chat_record_is_owned_by_worker(record, worker_id) {
            return false;
        }
        let lease_ms = Self::remote_chat_record_lease_ms(record);
        record.lease_expires_at = Some(now + Duration::from_millis(lease_ms));
        record.updated_at = now;
        record.state == "claimed" && Self::is_unbound_role_draft(record)
    }

    pub(crate) fn finish_role_post_write(
        record: &mut RemoteChatInboxRecord, worker_id: &str, attempt: u32, post: String,
        result: Result<Vec<StoredRoleDraft>, String>,
    ) -> Result<(), String> {
        if record.state != "recording_post" || record.attempt != attempt
            || record.lease_owner.as_deref() != Some(worker_id) {
            return Err("role draft owner changed during journal write".into());
        }
        record.state = "claimed".into();
        result?;
        record.role_post = Some(post);
        Ok(())
    }

    pub async fn heartbeat_chat_request(
        &self,
        request_id: String,
        worker_id: String,
        require_current_lease: bool,
        role_post: Option<String>,
    ) -> Result<(), String> {
        let request_id = request_id.trim();
        let worker_id = worker_id.trim();
        if request_id.is_empty() || worker_id.is_empty() {
            return if require_current_lease {
                Err("request_id and worker_id are required".to_string())
            } else {
                Ok(())
            };
        }
        if let Some(post) = role_post {
            let identity = self.chat_ingress_identity()?;
            let attempt = {
                let mut inbox = self.remote_chat_inbox.lock().map_err(|_| "gateway inbox lock poisoned".to_string())?;
                let record = inbox.get_mut(request_id).ok_or("missing gateway role draft")?;
                if !Self::remote_chat_record_has_current_lease(record, worker_id, Instant::now())
                    || record.role_draft_gateway_identity.as_ref() != Some(&identity)
                    || record.state != "claimed"
                    || !Self::is_unbound_role_draft(record)
                    || record.role_post.as_ref().is_some_and(|saved| saved != &post)
                {
                    return Err("gateway role draft submission no longer owns this request".to_string());
                }
                record.state = "recording_post".into();
                record.attempt
            };
            let result = self.chat_ingress.role_drafts(identity.clone(), RoleDraftOperation::RecordPost {
                run_id: request_id.to_string(), post: post.clone(),
            }).await;
            let mut inbox = self.remote_chat_inbox.lock().map_err(|_| "gateway inbox lock poisoned".to_string())?;
            let record = inbox.get_mut(request_id).ok_or("missing gateway role draft")?;
            if record.role_draft_gateway_identity.as_ref() != Some(&identity) {
                return Err("role draft issuer changed during journal write".into());
            }
            Self::finish_role_post_write(record, worker_id, attempt, post, result)?;
        }
        let identity = self.chat_ingress_identity().ok();
        let renew_unbound_claim = {
            let mut inbox = self
                .remote_chat_inbox
                .lock()
                .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
            let now = Instant::now();
            let record = inbox.get_mut(request_id);
            if record.as_deref().is_some_and(|r| !Self::role_draft_matches_issuer(r, identity.as_deref())) {
                return Err("waiting for the original role draft Gateway".into());
            }
            if require_current_lease
                && !record.as_deref().is_some_and(|record| {
                    Self::remote_chat_record_has_current_lease(record, worker_id, now)
                })
            {
                return Err("remote chat request lease is no longer active".to_string());
            }
            record.is_some_and(|record| Self::renew_chat_request_lease(record, worker_id, now))
        };
        self.ledger_touch_run(request_id, "")?;
        // A role-picked draft can still be creating its session. Renew desktop ownership
        // without a conversation ID, so the Gateway keeps waiting for backend acceptance.
        if renew_unbound_claim {
            self.send_gateway_chat_control_event(request_id.to_string(), String::new(), "claimed")
                .await?;
        }
        Ok(())
    }

    pub async fn publish_chat_runtime_status(
        &self,
        worker_id: String,
        state: String,
        visible: bool,
        active_run_count: u32,
    ) -> Result<(), String> {
        let worker_id = worker_id.trim().to_string();
        if worker_id.is_empty() {
            return Ok(());
        }
        let state = match state.trim() {
            "draining" => "draining",
            "busy" => "busy",
            "suspended" => "suspended",
            _ => "ready",
        }
        .to_string();
        self.record_runtime_status_for_republish(&worker_id, &state, visible, active_run_count)?;
        self.send_chat_runtime_status_envelope(worker_id, state, visible, active_run_count)
            .await
    }

    // The republish record's age is stamped only here — by the webview's own
    // publishes — so the Rust echo stops for a webview that vanished without
    // saying "suspended" instead of impersonating it forever.
    fn record_runtime_status_for_republish(
        &self,
        worker_id: &str,
        state: &str,
        visible: bool,
        active_run_count: u32,
    ) -> Result<(), String> {
        let mut slot = self
            .runtime_status_republish
            .lock()
            .map_err(|_| "gateway runtime status republish lock poisoned".to_string())?;
        *slot = Self::next_runtime_status_republish_record(
            worker_id,
            state,
            visible,
            active_run_count,
            Instant::now(),
        );
        Ok(())
    }

    pub(crate) fn next_runtime_status_republish_record(
        worker_id: &str,
        state: &str,
        visible: bool,
        active_run_count: u32,
        now: Instant,
    ) -> Option<RuntimeStatusRepublishRecord> {
        if state == "suspended" {
            return None;
        }
        Some(RuntimeStatusRepublishRecord {
            worker_id: worker_id.to_string(),
            state: state.to_string(),
            visible,
            active_run_count,
            updated_at: now,
        })
    }

    pub(crate) fn runtime_status_republish_payload(
        record: Option<&RuntimeStatusRepublishRecord>,
        now: Instant,
    ) -> Option<(String, String, bool, u32)> {
        let record = record?;
        if now.saturating_duration_since(record.updated_at)
            > GATEWAY_RUNTIME_STATUS_REPUBLISH_MAX_AGE
        {
            return None;
        }
        Some((
            record.worker_id.clone(),
            record.state.clone(),
            record.visible,
            record.active_run_count,
        ))
    }

    pub(crate) fn runtime_status_republish_snapshot(&self) -> Option<(String, String, bool, u32)> {
        let slot = self.runtime_status_republish.lock().ok()?;
        Self::runtime_status_republish_payload(slot.as_ref(), Instant::now())
    }

    pub(crate) async fn send_chat_runtime_status_envelope(
        &self,
        worker_id: String,
        state: String,
        visible: bool,
        active_run_count: u32,
    ) -> Result<(), String> {
        let sender = match self.current_outbound_sender() {
            Ok(sender) => sender,
            Err(error) => return ignore_gateway_outbound_offline(Err(error)),
        };
        let matches_issuer = |entry: &ChatRunLedgerEntry| entry.gateway_identity.as_ref().is_none_or(|issuer| Some(issuer) == sender.chat_identity.as_ref());
        let (mut active_reports, mut finished_reports) = {
            let (now, _now_ms) = chat_run_ledger_now();
            let ledger = self
                .chat_run_ledger
                .lock()
                .map_err(|_| "gateway chat run ledger lock poisoned".to_string())?;
            (ledger.active_reports(now), ledger.recent_terminal_reports())
        };
        active_reports.retain(matches_issuer);
        finished_reports.retain(matches_issuer);
        let active_run_count =
            active_run_count.max(u32::try_from(active_reports.len()).unwrap_or(u32::MAX));
        let envelope = build_gateway_runtime_status_envelope(
            worker_id,
            state,
            visible,
            active_run_count,
            active_reports
                .iter()
                .map(chat_run_report_from_entry)
                .collect(),
            finished_reports
                .iter()
                .map(chat_run_report_from_entry)
                .collect(),
        );
        ignore_gateway_outbound_offline(send_agent_envelope_to(sender, envelope).await)
    }

    pub fn release_chat_request_lease(
        &self,
        request_id: String,
        worker_id: String,
    ) -> Result<(), String> {
        let request_id = request_id.trim();
        let worker_id = worker_id.trim();
        let mut inbox = self
            .remote_chat_inbox
            .lock()
            .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
        if let Some(record) = inbox.get_mut(request_id) {
            if record.lease_owner.as_deref() == Some(worker_id) && record.state == "recording_post" {
                // Stop this caller before POST while allowing the journal result to populate the inbox.
                record.lease_expires_at = Some(Instant::now());
            } else if record.lease_owner.as_deref() == Some(worker_id) && !record.started {
                record.state = "queued".to_string();
                record.lease_owner = None;
                record.lease_expires_at = None;
                record.updated_at = Instant::now();
            }
        }
        Ok(())
    }

    pub(crate) async fn expire_remote_chat_leases(&self) -> Result<(), String> {
        let mut failed: Vec<(String, String)> = Vec::new();
        let mut refusals = Vec::new();
        let mut wake = false;
        {
            let mut inbox = self
                .remote_chat_inbox
                .lock()
                .map_err(|_| "gateway remote chat inbox lock poisoned".to_string())?;
            let now = Instant::now();
            for record in inbox.values_mut() {
                if let (Some(identity), Some(refusal)) = (&record.role_draft_gateway_identity, &record.pending_refusal) {
                    refusals.push((identity.clone(), refusal.clone()));
                    continue;
                }
                // The journal actor owns this short transition until its write settles.
                if record.state == "recording_post" { continue; }
                let Some(expires_at) = record.lease_expires_at else {
                    continue;
                };
                if now < expires_at {
                    continue;
                }
                if record.started && record.role_post.is_some() {
                    // The original backend run may outlive its renderer. Reclaim by receipt.
                    record.started = false;
                    record.request.conversation_id.clear();
                }
                if record.started {
                    record.state = "failed".to_string();
                    failed.push((
                        record.request.request_id.clone(),
                        record.request.conversation_id.clone(),
                    ));
                    continue;
                }
                record.state = "queued".to_string();
                record.lease_owner = None;
                record.lease_expires_at = None;
                record.updated_at = now;
                wake = true;
            }
            for (request_id, _) in &failed {
                inbox.remove(request_id);
            }
        }
        for (identity, refusal) in refusals {
            if let Err(error) = self.publish_role_refusal(identity, refusal).await {
                eprintln!("retry unbound chat refusal failed: {error}");
            }
        }
        if wake {
            let _ = self.app_handle.emit(
                "gateway:chat-request-ready",
                json!({ "reason": "lease_expired" }),
            );
        }
        for (request_id, conversation_id) in failed {
            self.ledger_mark_run_terminal(
                &request_id,
                &conversation_id,
                ChatRunLedgerState::Failed,
                "desktop_runtime_lease_expired",
                "Desktop chat runtime stopped before completing the remote request.",
            )?;
        }
        Ok(())
    }

    pub(crate) fn with_chat_run_ledger<T>(
        &self,
        f: impl FnOnce(&mut ChatRunLedger) -> T,
    ) -> Result<T, String> {
        let mut ledger = self
            .chat_run_ledger
            .lock()
            .map_err(|_| "gateway chat run ledger lock poisoned".to_string())?;
        Ok(f(&mut ledger))
    }

    pub(crate) fn ledger_mark_run_running(
        &self,
        run_id: &str,
        conversation_id: &str,
    ) -> Result<(), String> {
        let (now, now_ms) = chat_run_ledger_now();
        let issuer = self.role_run_issuer(run_id)?;
        self.with_chat_run_ledger(|ledger| {
            ledger.mark_running(run_id, conversation_id, now, now_ms);
            if let Some(issuer) = issuer { ledger.bind_gateway_identity(run_id, issuer); }
        })
    }

    pub(crate) fn ledger_touch_run(
        &self,
        run_id: &str,
        conversation_id: &str,
    ) -> Result<(), String> {
        let (now, now_ms) = chat_run_ledger_now();
        self.with_chat_run_ledger(|ledger| ledger.touch(run_id, conversation_id, now, now_ms))
    }

    pub(crate) fn ledger_mark_run_terminal(
        &self,
        run_id: &str,
        conversation_id: &str,
        state: ChatRunLedgerState,
        error_code: &str,
        message: &str,
    ) -> Result<bool, String> {
        let (now, now_ms) = chat_run_ledger_now();
        self.with_chat_run_ledger(|ledger| {
            ledger.mark_terminal(
                run_id,
                conversation_id,
                state,
                error_code,
                message,
                now,
                now_ms,
            )
        })
    }

    pub(crate) fn ledger_has_live_run(&self, run_id: &str) -> Result<bool, String> {
        self.with_chat_run_ledger(|ledger| {
            ledger
                .get(run_id)
                .map(|entry| !entry.state.is_terminal())
                .unwrap_or(false)
        })
    }

    // A record that is stale relative to the webview's 2s heartbeat cadence
    // but still within the republish max age means the webview is alive yet
    // throttled (hidden/occluded window): its DOM timers — including the 60s
    // run-snapshot keepalive that normally refreshes the ledger through long
    // silent tool calls — are not firing, so an untouched ledger entry proves
    // nothing about the run. Beyond the max age the webview is treated as gone
    // and the normal TTL judgment resumes, keeping diagnostic liveness useful
    // without manufacturing a remote terminal.
    pub(super) fn webview_status_report_stalled_but_alive_at(
        record: Option<&RuntimeStatusRepublishRecord>,
        now: Instant,
    ) -> bool {
        let Some(record) = record else {
            return false;
        };
        if record.active_run_count == 0 {
            return false;
        }
        let age = now.saturating_duration_since(record.updated_at);
        age > GATEWAY_WEBVIEW_REPORT_FRESH_WINDOW && age <= GATEWAY_RUNTIME_STATUS_REPUBLISH_MAX_AGE
    }

    fn webview_status_report_stalled_but_alive(&self) -> bool {
        let Ok(slot) = self.runtime_status_republish.lock() else {
            return false;
        };
        Self::webview_status_report_stalled_but_alive_at(slot.as_ref(), Instant::now())
    }

    // Periodic diagnostic-ledger sweep. Terminal delivery lives in the chat
    // ingress journal; this only refreshes/expires ledger entries.
    pub(crate) fn sweep_chat_run_ledger(&self) -> Result<(), String> {
        if !self.status().online {
            return Ok(());
        }
        let webview_stalled_but_alive = self.webview_status_report_stalled_but_alive();
        {
            let (now, now_ms) = chat_run_ledger_now();
            let mut ledger = self
                .chat_run_ledger
                .lock()
                .map_err(|_| "gateway chat run ledger lock poisoned".to_string())?;
            // While the webview is merely throttled its keepalive cannot vouch
            // for long-silent runs; stand in for it so the sweep below (and the
            // gateway's active_runs reconcile fed by active_reports) never
            // declares a live run desktop_run_lost during a stall.
            if webview_stalled_but_alive {
                ledger.refresh_running(now, now_ms);
            }
            ledger.sweep(now, now_ms);
        }
        Ok(())
    }

    pub(crate) async fn republish_chat_run_states(&self) -> Result<(), String> {
        let active = {
            let (now, _now_ms) = chat_run_ledger_now();
            let ledger = self
                .chat_run_ledger
                .lock()
                .map_err(|_| "gateway chat run ledger lock poisoned".to_string())?;
            ledger.active_reports(now)
        };
        for entry in active {
            if entry.conversation_id.is_empty() {
                continue;
            }
            // "started" is idempotent on the gateway; replaying it re-anchors
            // runs the gateway may have lost across a restart.
            if let Err(error) = self
                .send_gateway_chat_control_event(
                    entry.run_id.clone(),
                    entry.conversation_id.clone(),
                    "started",
                )
                .await
            {
                eprintln!(
                    "republish gateway chat run {} failed: {error}",
                    entry.run_id
                );
            }
            tokio::task::yield_now().await;
        }
        // A local send may have been buffered when the connection dropped. Only the
        // issuing Gateway's explicit refusal ACK retires a rejected draft.
        let identity = self.connected_chat_identity()?;
        for draft in self.chat_ingress.role_drafts(identity.clone(), RoleDraftOperation::Restore).await? {
            let request = serde_json::from_str(&draft.request_json).map_err(|e| format!("decode stored role draft: {e}"))?;
            self.enqueue_remote_chat_request(request, Some(draft))?;
        }
        for refusal in self.chat_ingress.pending_refusals(identity.clone()).await? {
            self.send_role_refusal(&identity, refusal).await?;
        }
        Ok(())
    }
}
