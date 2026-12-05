use uuid::Uuid;
use prost::Message;
use std::collections::HashSet;

use crate::commands::chat_history::ChatHistorySummary;

use super::*;

pub fn build_history_sync_upsert(summary: &ChatHistorySummary) -> GatewayHistorySyncEvent {
    GatewayHistorySyncEvent {
        kind: "upsert".to_string(),
        conversation_id: summary.id.clone(),
        conversation: Some(GatewayHistorySyncConversation {
            id: summary.id.clone(),
            title: summary.title.clone(),
            provider_id: Some(summary.provider_id.clone()),
            model: Some(summary.model.clone()),
            session_id: summary.session_id.clone(),
            cwd: summary.cwd.clone(),
            selected_model_json: summary.selected_model_json.clone(),
            created_at: summary.created_at,
            updated_at: summary.updated_at,
            message_count: summary.message_count,
            is_pinned: summary.is_pinned,
            pinned_at: summary.pinned_at,
            is_shared: summary.is_shared,
            // Local history has no child sessions.
            parent_id: None,
            origin: None,
            depth: None,
            pending_child_reports: None,
            child_reports_held: None,
            role: None,
        }),
    }
}

/// ConversationSummary.role_json from a summary's role: only the snapshot fields the WebUI
/// shows (id, name, avatar, access), the same shape the Gateway's direct path sends. Unknown
/// access values read as read-only. Empty when the session has no role.
pub(crate) fn role_json(role: Option<&serde_json::Value>) -> String {
    let text = |value: &serde_json::Value| {
        value
            .as_str()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
    };
    let Some(role) = role.filter(|role| role.is_object()) else {
        return String::new();
    };
    let Some(id) = text(&role["id"]) else {
        return String::new();
    };
    let mut out = serde_json::Map::new();
    out.insert(
        "name".into(),
        text(&role["name"]).unwrap_or_else(|| id.clone()).into(),
    );
    out.insert("id".into(), id.into());
    if let Some(glyph) = text(&role["avatar"]["glyph"]) {
        let color = text(&role["avatar"]["color"]).unwrap_or_else(|| "gray".to_string());
        let mut avatar = serde_json::json!({ "glyph": glyph, "color": color });
        if let Some(icon) = role_avatar_icon(&role["avatar"]["icon"]) {
            avatar["icon"] = icon.into();
        }
        out.insert("avatar".into(), avatar);
    }
    if text(&role["access"]).is_some_and(|access| access != "default") {
        out.insert("access".into(), "readonly".into());
    }
    serde_json::Value::Object(out).to_string()
}

/// An avatar's icon name (K-brain role_avatar_icons) when it has the shape K-brain accepts:
/// lowercase letters and digits in words joined by "-", at most 64 characters.
fn role_avatar_icon(value: &serde_json::Value) -> Option<&str> {
    let icon = value.as_str()?;
    let words = icon.split('-').all(|word| {
        !word.is_empty()
            && word
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    });
    (icon.len() <= 64 && words).then_some(icon)
}

/// The summary's role back from ConversationSummary.role_json; None when empty or not an object.
fn role_from_json(json: &str) -> Option<serde_json::Value> {
    serde_json::from_str::<serde_json::Value>(json.trim())
        .ok()
        .filter(serde_json::Value::is_object)
}

/// Pending child reports for the proto summary; refs without a session id are dropped.
fn child_report_refs_proto(refs: Option<Vec<GatewayChildReportRef>>) -> Vec<proto::ChildReportRef> {
    refs.unwrap_or_default()
        .into_iter()
        .filter(|item| !item.session_id.trim().is_empty())
        .take(256)
        .map(|item| proto::ChildReportRef {
            session_id: item.session_id.trim().to_string(),
            title: item.title,
            state: item.state,
        })
        .collect()
}

fn child_report_refs_from_proto(refs: &[proto::ChildReportRef]) -> Option<Vec<GatewayChildReportRef>> {
    (!refs.is_empty()).then(|| {
        refs.iter()
            .map(|item| GatewayChildReportRef {
                session_id: item.session_id.clone(),
                title: item.title.clone(),
                state: item.state.clone(),
            })
            .collect()
    })
}

pub fn build_history_sync_delete(conversation_id: impl Into<String>) -> GatewayHistorySyncEvent {
    let conversation_id = conversation_id.into();
    GatewayHistorySyncEvent {
        kind: "delete".to_string(),
        conversation_id,
        conversation: None,
    }
}

pub(crate) fn build_history_sync_upsert_from_proto(
    summary: &proto::ConversationSummary,
) -> GatewayHistorySyncEvent {
    GatewayHistorySyncEvent {
        kind: "upsert".to_string(),
        conversation_id: summary.id.clone(),
        conversation: Some(GatewayHistorySyncConversation {
            id: summary.id.clone(),
            title: summary.title.clone(),
            provider_id: (!summary.provider_id.trim().is_empty())
                .then(|| summary.provider_id.clone()),
            model: (!summary.model.trim().is_empty()).then(|| summary.model.clone()),
            session_id: (!summary.session_id.trim().is_empty()).then(|| summary.session_id.clone()),
            cwd: (!summary.cwd.trim().is_empty()).then(|| summary.cwd.clone()),
            selected_model_json: (!summary.selected_model_json.trim().is_empty())
                .then(|| summary.selected_model_json.clone()),
            created_at: summary.created_at,
            updated_at: summary.updated_at,
            message_count: i64::from(summary.message_count),
            is_pinned: summary.is_pinned,
            pinned_at: (summary.pinned_at > 0).then_some(summary.pinned_at),
            is_shared: summary.is_shared,
            parent_id: (!summary.parent_id.trim().is_empty()).then(|| summary.parent_id.clone()),
            origin: (!summary.origin.trim().is_empty()).then(|| summary.origin.clone()),
            depth: (summary.depth > 0).then_some(summary.depth),
            pending_child_reports: child_report_refs_from_proto(&summary.pending_child_reports),
            child_reports_held: summary.child_reports_held.then_some(true),
            role: role_from_json(&summary.role_json),
        }),
    }
}

pub(crate) fn history_share_resolve_error_code(message: &str) -> i32 {
    let normalized = message.trim();
    if normalized.is_empty() {
        return 500;
    }
    if normalized.contains("分享 token 不能为空") || normalized.contains("share token is required")
    {
        return 400;
    }
    // K-brain's public share route answers every unknown or disabled token with
    // "share not found".
    if normalized.contains("分享链接不存在或已关闭")
        || normalized.contains("未找到对应的历史对话")
        || normalized.contains("share not found")
    {
        return 404;
    }
    500
}

pub(crate) fn build_history_sync_envelope(
    event: GatewayHistorySyncEvent,
) -> Result<proto::AgentEnvelope, String> {
    let conversation = event
        .conversation
        .map(|conversation| proto::ConversationSummary {
            id: conversation.id,
            title: conversation.title,
            created_at: conversation.created_at,
            updated_at: conversation.updated_at,
            message_count: i32::try_from(conversation.message_count).unwrap_or(i32::MAX),
            provider_id: conversation.provider_id.unwrap_or_default(),
            model: conversation.model.unwrap_or_default(),
            session_id: conversation.session_id.unwrap_or_default(),
            cwd: conversation.cwd.unwrap_or_default(),
            selected_model_json: conversation.selected_model_json.unwrap_or_default(),
            is_pinned: conversation.is_pinned,
            pinned_at: conversation.pinned_at.unwrap_or_default(),
            is_shared: conversation.is_shared,
            parent_id: conversation.parent_id.unwrap_or_default(),
            origin: conversation.origin.unwrap_or_default(),
            depth: conversation.depth.unwrap_or_default().max(0),
            role_json: role_json(conversation.role.as_ref()),
            pending_child_reports: child_report_refs_proto(conversation.pending_child_reports),
            child_reports_held: conversation.child_reports_held == Some(true),
        });

    Ok(proto::AgentEnvelope {
        request_id: format!("history-sync-{}", Uuid::new_v4()),
        timestamp: now_unix_seconds(),
        payload: Some(proto::agent_envelope::Payload::HistorySync(
            proto::HistorySyncEvent {
                kind: event.kind,
                conversation,
                conversation_id: event.conversation_id,
                source_id: String::new(),
                generation: String::new(),
                delivery_seq: 0,
            },
        )),
    })
}

fn history_sync_conversation_proto(
    conversation: GatewayHistorySyncConversation,
) -> proto::ConversationSummary {
    proto::ConversationSummary {
        id: conversation.id,
        title: conversation.title,
        created_at: conversation.created_at,
        updated_at: conversation.updated_at,
        message_count: i32::try_from(conversation.message_count).unwrap_or(i32::MAX),
        provider_id: conversation.provider_id.unwrap_or_default(),
        model: conversation.model.unwrap_or_default(),
        session_id: conversation.session_id.unwrap_or_default(),
        cwd: conversation.cwd.unwrap_or_default(),
        is_pinned: conversation.is_pinned,
        pinned_at: conversation.pinned_at.unwrap_or_default(),
        is_shared: conversation.is_shared,
        selected_model_json: conversation.selected_model_json.unwrap_or_default(),
        parent_id: conversation.parent_id.unwrap_or_default(),
        origin: conversation.origin.unwrap_or_default(),
        depth: conversation.depth.unwrap_or_default().max(0),
        role_json: role_json(conversation.role.as_ref()),
        pending_child_reports: child_report_refs_proto(conversation.pending_child_reports),
        child_reports_held: conversation.child_reports_held == Some(true),
    }
}

pub(crate) fn build_history_sync_v2_envelope(
    input: GatewayHistorySyncPublishInput,
) -> Result<proto::AgentEnvelope, String> {
    let kind = input.kind.trim();
    let source_id = input.source_id.trim().to_string();
    let generation = input.generation.trim().to_string();
    if source_id.is_empty() || generation.is_empty() {
        return Err("history sync sourceId and generation are required".to_string());
    }
    if source_id.len() > 512 || generation.len() > 128 {
        return Err("history sync identity exceeds capacity".to_string());
    }
    if input.delivery_seq > 9_007_199_254_740_991 {
        return Err("history sync deliverySeq exceeds the JavaScript safe range".to_string());
    }

    let payload = match kind {
        "event" => {
            let event = input
                .event
                .ok_or_else(|| "history sync event payload is required".to_string())?;
            let event_kind = event.kind.trim().to_string();
            if event_kind != "upsert" && event_kind != "delete" {
                return Err("history sync event kind must be upsert or delete".to_string());
            }
            let conversation_id = event.conversation_id.trim().to_string();
            if conversation_id.is_empty() {
                return Err("history sync conversationId is required".to_string());
            }
            if event_kind == "upsert" && event.conversation.is_none() {
                return Err("history sync upsert conversation is required".to_string());
            }
            if let Some(conversation) = event.conversation.as_ref() {
                if conversation.id.trim() != conversation_id {
                    return Err("history sync conversation identity mismatch".to_string());
                }
            }
            let conversation = event.conversation.map(history_sync_conversation_proto);
            if conversation.as_ref().is_some_and(|value| value.encoded_len() > 8 << 20) {
                return Err("history sync conversation exceeds the browser frame budget".to_string());
            }
            proto::agent_envelope::Payload::HistorySync(proto::HistorySyncEvent {
                kind: event_kind,
                conversation,
                conversation_id,
                source_id,
                generation,
                delivery_seq: input.delivery_seq,
            })
        }
        "status" => proto::agent_envelope::Payload::HistorySyncStatus(proto::HistorySyncStatus {
            source_id,
            generation,
            latest_delivery_seq: input.delivery_seq,
            available: input.available,
            needs_resync: !input.available,
            resync_token: String::new(),
        }),
        "snapshot" => {
            if input.conversations.len() > 100_000 || input.workdirs.len() > 100_000 {
                return Err("history sync snapshot exceeds item capacity".to_string());
            }
            let mut ids = HashSet::with_capacity(input.conversations.len());
            for conversation in &input.conversations {
                let id = conversation.id.trim();
                if id.is_empty() || !ids.insert(id) {
                    return Err("history sync snapshot contains an invalid or duplicate id".to_string());
                }
            }
            if input
                .workdirs
                .iter()
                .any(|item| item.path.trim().is_empty() || item.conversation_count < 0)
            {
                return Err("history sync snapshot contains an invalid workdir".to_string());
            }
            let total_count = input.conversations.len() as u32;
            let conversations: Vec<proto::ConversationSummary> = input
                .conversations
                .into_iter()
                .map(history_sync_conversation_proto)
                .collect();
            if conversations
                .iter()
                .any(|value: &proto::ConversationSummary| value.encoded_len() > 8 << 20)
            {
                return Err("history sync conversation exceeds the browser frame budget".to_string());
            }
            let workdirs = input
                .workdirs
                .into_iter()
                .map(|item| proto::HistoryWorkdirSummary {
                    path: item.path,
                    conversation_count: item.conversation_count,
                    updated_at: item.updated_at,
                })
                .collect();
            proto::agent_envelope::Payload::HistorySyncSnapshot(proto::HistorySyncSnapshot {
                source_id,
                generation,
                cut_delivery_seq: input.delivery_seq,
                resync_token: String::new(),
                conversations,
                workdirs,
                offset: 0,
                next_offset: 0,
                total_count,
            })
        }
        _ => return Err("history sync kind must be status, snapshot, or event".to_string()),
    };

    let envelope = proto::AgentEnvelope {
        request_id: format!("history-sync-v2-{}", Uuid::new_v4()),
        timestamp: now_unix_seconds(),
        payload: Some(payload),
    };
    if envelope.encoded_len() > 64 << 20 {
        return Err("history sync payload exceeds the transport budget".to_string());
    }
    Ok(envelope)
}

#[cfg(test)]
mod history_sync_v2_tests {
    use super::*;

    fn base(kind: &str) -> GatewayHistorySyncPublishInput {
        GatewayHistorySyncPublishInput {
            kind: kind.to_string(),
            source_id: "source".to_string(),
            generation: "generation".to_string(),
            delivery_seq: 1,
            available: true,
            conversations: vec![],
            workdirs: vec![],
            event: None,
        }
    }

    fn conversation(id: &str) -> GatewayHistorySyncConversation {
        GatewayHistorySyncConversation {
            id: id.to_string(), title: "Title".to_string(), provider_id: None, model: None,
            session_id: None, cwd: None, selected_model_json: None, created_at: 1, updated_at: 1,
            message_count: 1, is_pinned: false, pinned_at: None, is_shared: false,
            parent_id: None, origin: None, depth: None,
            pending_child_reports: None, child_reports_held: None, role: None,
        }
    }

    #[test]
    fn v2_history_sync_carries_the_session_role() {
        let reviewer: GatewayHistorySyncConversation = serde_json::from_value(serde_json::json!({
            "id": "reviewer", "title": "Review", "createdAt": 1, "updatedAt": 1,
            "messageCount": 2, "isPinned": false, "isShared": false,
            "role": {
                "id": "role-1", "name": "Reviewer", "prompt": "never sent",
                "avatar": {"glyph": "🧐", "color": "teal"}, "access": "something-new"
            }
        }))
        .expect("payload with a role");
        let summary = history_sync_conversation_proto(reviewer);
        let role: serde_json::Value =
            serde_json::from_str(&summary.role_json).expect("role_json is JSON");
        assert_eq!(
            role,
            serde_json::json!({
                "id": "role-1", "name": "Reviewer",
                "avatar": {"glyph": "🧐", "color": "teal"}, "access": "readonly"
            })
        );
        // Back from the proto summary (a Gateway snapshot) the role is the same object.
        let back = build_history_sync_upsert_from_proto(&summary);
        assert_eq!(back.conversation.and_then(|c| c.role), Some(role));
        // No role, an empty id or a non-object sends nothing.
        assert_eq!(history_sync_conversation_proto(conversation("plain")).role_json, "");
        assert_eq!(role_json(Some(&serde_json::json!({"id": " ", "name": "X"}))), "");
        assert_eq!(role_json(Some(&serde_json::json!("role-1"))), "");
        let default_access = role_json(Some(&serde_json::json!({"id": "r", "access": "default"})));
        assert_eq!(default_access, r#"{"id":"r","name":"r"}"#);
    }

    #[test]
    fn v2_history_sync_keeps_a_valid_avatar_icon_only() {
        let avatar = |icon: serde_json::Value| {
            let json = role_json(Some(&serde_json::json!({
                "id": "r", "name": "R", "avatar": {"glyph": "R", "color": "blue", "icon": icon}
            })));
            serde_json::from_str::<serde_json::Value>(&json).expect("role JSON")["avatar"].clone()
        };
        assert_eq!(
            avatar(serde_json::json!("magnifying-glass")),
            serde_json::json!({"glyph": "R", "color": "blue", "icon": "magnifying-glass"})
        );
        for invalid in [
            serde_json::json!("Search"),
            serde_json::json!("-search"),
            serde_json::json!("search--glass"),
            serde_json::json!("search glass"),
            serde_json::json!(""),
            serde_json::json!("a".repeat(65)),
            serde_json::json!(7),
        ] {
            assert_eq!(
                avatar(invalid.clone()),
                serde_json::json!({"glyph": "R", "color": "blue"}),
                "{invalid}"
            );
        }
    }

    #[test]
    fn v2_history_sync_carries_pending_child_reports() {
        let mut parent: GatewayHistorySyncConversation = serde_json::from_value(serde_json::json!({
            "id": "parent", "title": "Parent", "createdAt": 1, "updatedAt": 1, "messageCount": 2,
            "isPinned": false, "isShared": false, "childReportsHeld": true,
            "pendingChildReports": [
                {"sessionId": "kb-child", "title": "Child", "state": "completed"},
                {"sessionId": "  ", "title": "Broken", "state": "failed"}
            ]
        }))
        .expect("payload with child reports");
        let mut event = base("event");
        event.event = Some(GatewayHistorySyncEventInput {
            kind: "upsert".to_string(), conversation_id: "parent".to_string(),
            conversation: Some(parent.clone()),
        });
        let envelope = build_history_sync_v2_envelope(event).expect("event envelope");
        let Some(proto::agent_envelope::Payload::HistorySync(payload)) = envelope.payload else {
            panic!("expected a history sync event");
        };
        let summary = payload.conversation.expect("conversation");
        assert!(summary.child_reports_held);
        assert_eq!(summary.pending_child_reports.len(), 1);
        assert_eq!(summary.pending_child_reports[0].session_id, "kb-child");
        assert_eq!(summary.pending_child_reports[0].state, "completed");

        // A cleared summary sends neither; older payloads omit both keys.
        parent.pending_child_reports = None;
        parent.child_reports_held = None;
        let cleared = history_sync_conversation_proto(parent);
        assert!(cleared.pending_child_reports.is_empty() && !cleared.child_reports_held);
        let back = build_history_sync_upsert_from_proto(&summary);
        let conversation = back.conversation.expect("upsert conversation");
        assert_eq!(conversation.child_reports_held, Some(true));
        assert_eq!(conversation.pending_child_reports.map(|refs| refs.len()), Some(1));
    }

    #[test]
    fn v2_history_sync_carries_child_session_relation() {
        let mut child = conversation("child");
        child.parent_id = Some("parent".to_string());
        child.origin = Some("user".to_string());
        child.depth = Some(1);
        let mut snapshot = base("snapshot");
        snapshot.conversations = vec![conversation("parent"), child];
        let envelope = build_history_sync_v2_envelope(snapshot).expect("snapshot envelope");
        let Some(proto::agent_envelope::Payload::HistorySyncSnapshot(payload)) = envelope.payload
        else {
            panic!("expected a history sync snapshot");
        };
        assert_eq!(payload.conversations[0].parent_id, "");
        assert_eq!(payload.conversations[0].depth, 0);
        assert_eq!(payload.conversations[1].parent_id, "parent");
        assert_eq!(payload.conversations[1].origin, "user");
        assert_eq!(payload.conversations[1].depth, 1);

        let legacy: GatewayHistorySyncConversation = serde_json::from_value(serde_json::json!({
            "id": "old", "title": "Old", "createdAt": 1, "updatedAt": 1, "messageCount": 0,
            "isPinned": false, "isShared": false
        }))
        .expect("payload without child fields");
        assert!(legacy.parent_id.is_none() && legacy.origin.is_none() && legacy.depth.is_none());
    }

    #[test]
    fn v2_history_sync_rejects_unsafe_sequence_and_identity_mismatch() {
        let mut unsafe_seq = base("status");
        unsafe_seq.delivery_seq = 9_007_199_254_740_992;
        assert!(build_history_sync_v2_envelope(unsafe_seq).is_err());

        let mut mismatch = base("event");
        mismatch.event = Some(GatewayHistorySyncEventInput {
            kind: "upsert".to_string(), conversation_id: "expected".to_string(),
            conversation: Some(conversation("other")),
        });
        assert!(build_history_sync_v2_envelope(mismatch).is_err());
    }

    #[test]
    fn v2_history_sync_rejects_duplicate_snapshot_and_unbounded_identity() {
        let mut duplicate = base("snapshot");
        duplicate.conversations = vec![conversation("same"), conversation("same")];
        assert!(build_history_sync_v2_envelope(duplicate).is_err());

        let mut identity = base("status");
        identity.source_id = "x".repeat(513);
        assert!(build_history_sync_v2_envelope(identity).is_err());
    }
}
