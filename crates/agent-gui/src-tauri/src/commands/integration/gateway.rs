use std::sync::Arc;

use serde_json::Value;

use crate::commands::settings::{load_remote_settings, open_db, parse_remote_settings_payload};
use crate::services::gateway::{
    GatewayChatCheckpointCommitResult, GatewayChatCheckpointInput, GatewayChatClaimedRequest,
    GatewayChatIngressAcceptResult, GatewayChatIngressBatchInput, GatewayChatQueueEventInput,
    GatewayChatQueueResponseInput, GatewayClarifyDeltaInput, GatewayClarifyRespondInput,
    GatewayComposerActionRespondInput, GatewayController, GatewayHistorySyncPublishInput,
    GatewayHistorySyncPublishResult, GatewayStatusSnapshot, SettingsSyncAck,
};
use crate::services::provider_usage::{ProviderUsageResult, ProviderUsageService};
use crate::services::tunnel::{
    GatewayTunnelCreateInput, GatewayTunnelUpdateInput, TunnelStatePayload,
};
use crate::services::workspace_watch::WatchSource;

#[tauri::command]
pub async fn provider_usage_query(
    provider_id: String,
    refresh: bool,
    provider_usage_service: tauri::State<'_, Arc<ProviderUsageService>>,
) -> Result<ProviderUsageResult, String> {
    Ok(provider_usage_service.query(&provider_id, refresh).await)
}

#[tauri::command]
pub async fn provider_usage_test(
    provider_id: String,
    config_json: String,
    provider_usage_service: tauri::State<'_, Arc<ProviderUsageService>>,
) -> Result<ProviderUsageResult, String> {
    Ok(provider_usage_service
        .test(&provider_id, &config_json)
        .await)
}

#[tauri::command]
pub async fn gateway_connect(
    payload: Option<Value>,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    let mut config = tauri::async_runtime::spawn_blocking(move || {
        let conn = open_db()?;
        let persisted = load_remote_settings(&conn)?;
        let mut requested = match payload {
            Some(value) => parse_remote_settings_payload(value)?,
            None => persisted.clone(),
        };
        // Agent ID 始终取本地持久化身份，调用方不能借连接命令临时覆盖。
        requested.agent_id = persisted.agent_id;
        Ok::<_, String>(requested)
    })
    .await
    .map_err(|e| format!("gateway_connect join 失败：{e}"))??;
    config.enabled = true;
    gateway_controller.apply_config(config)
}

#[tauri::command]
pub fn gateway_disconnect(
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller.disconnect_runtime()
}

#[tauri::command]
pub fn gateway_status(
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<GatewayStatusSnapshot, String> {
    Ok(gateway_controller.status())
}

#[tauri::command(rename_all = "snake_case")]
pub fn gateway_nudge_connection(
    reason: Option<String>,
    force_reconnect: Option<bool>,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<bool, String> {
    gateway_controller.nudge_connection(
        reason.as_deref().unwrap_or("runtime_wake"),
        force_reconnect.unwrap_or(false),
    )
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_send_chat_ingress_batch(
    input: GatewayChatIngressBatchInput,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<GatewayChatIngressAcceptResult, String> {
    gateway_controller.accept_chat_ingress_batch(input).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_commit_chat_checkpoint(
    input: GatewayChatCheckpointInput,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<GatewayChatCheckpointCommitResult, String> {
    gateway_controller.commit_chat_checkpoint(input).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_chat_claim_next(
    worker_id: String,
    lease_ms: Option<u64>,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<Option<GatewayChatClaimedRequest>, String> {
    gateway_controller
        .claim_next_chat_request(worker_id, lease_ms)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_chat_mark_started(
    request_id: String,
    conversation_id: String,
    worker_id: String,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .mark_chat_request_started(request_id, conversation_id, worker_id)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_chat_mark_local_started(
    request_id: String,
    conversation_id: String,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .mark_local_chat_run_started(request_id, conversation_id)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_chat_mark_local_cancelled(
    request_id: String,
    conversation_id: String,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .mark_local_chat_run_cancelled(request_id, conversation_id)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_chat_mark_queued_in_gui(
    request_id: String,
    conversation_id: String,
    worker_id: String,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .mark_chat_request_queued_in_gui(request_id, conversation_id, worker_id)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_chat_complete(
    request_id: String,
    conversation_id: String,
    worker_id: String,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .complete_chat_request(request_id, conversation_id, worker_id)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_chat_fail(
    request_id: String,
    conversation_id: Option<String>,
    error_code: String,
    message: String,
    terminal: bool,
    worker_id: String,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .fail_chat_request(
            request_id,
            conversation_id,
            error_code,
            message,
            terminal,
            worker_id,
        )
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_chat_cancel_request(
    request_id: String,
    conversation_id: String,
    worker_id: String,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .cancel_chat_request(request_id, conversation_id, worker_id)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_chat_heartbeat(
    request_id: String,
    worker_id: String,
    require_current_lease: Option<bool>,
    role_post: Option<String>,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .heartbeat_chat_request(request_id, worker_id, require_current_lease.unwrap_or(false), role_post)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_chat_runtime_heartbeat(
    worker_id: String,
    state: String,
    visible: bool,
    active_run_count: u32,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .publish_chat_runtime_status(worker_id, state, visible, active_run_count)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub fn gateway_chat_release_lease(
    request_id: String,
    worker_id: String,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller.release_chat_request_lease(request_id, worker_id)
}

#[tauri::command(rename_all = "snake_case")]
pub fn gateway_chat_queue_respond(
    input: GatewayChatQueueResponseInput,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller.respond_chat_queue_request(input)
}

#[tauri::command(rename_all = "snake_case")]
pub fn gateway_clarify_respond(
    input: GatewayClarifyRespondInput,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller.respond_clarify_turn(input)
}

/// WebUI“/”指令非运行动作（/goal clear、/loop）的结果回传。
#[tauri::command(rename_all = "snake_case")]
pub fn gateway_composer_action_respond(
    input: GatewayComposerActionRespondInput,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller.respond_composer_action(input)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_clarify_delta(
    input: GatewayClarifyDeltaInput,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .send_clarify_turn_delta(input.request_id, input.text)
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_publish_chat_queue_event(
    input: GatewayChatQueueEventInput,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller.publish_chat_queue_event(input).await
}

#[tauri::command]
pub async fn gateway_publish_settings_sync(
    payload: Value,
    sync_acks: Option<Vec<SettingsSyncAck>>,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .publish_settings_sync_with_acks(payload, sync_acks.as_deref().unwrap_or_default())
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_publish_history_sync_v2(
    input: GatewayHistorySyncPublishInput,
    window: tauri::WebviewWindow,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<GatewayHistorySyncPublishResult, String> {
    let caller_url = window
        .url()
        .map_err(|error| format!("read history synchronization origin: {error}"))?;
    authorize_history_sync_caller(window.label(), caller_url.as_str())?;
    gateway_controller.publish_history_sync_v2(input).await
}

fn authorize_history_sync_caller(label: &str, raw_url: &str) -> Result<(), String> {
    if label != "main" {
        return Err("history synchronization is restricted to the main window".to_string());
    }
    let url = tauri::Url::parse(raw_url).map_err(|_| "invalid history synchronization origin")?;
    let host = url.host_str().unwrap_or_default();
    let allowed = match url.scheme() {
        "tauri" => host == "localhost",
        "asset" => host.is_empty() || host == "localhost",
        "http" => matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "tauri.localhost"),
        "https" => host == "tauri.localhost",
        _ => false,
    };
    if !allowed {
        return Err("history synchronization origin is not trusted".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod history_sync_command_tests {
    use super::authorize_history_sync_caller;

    #[test]
    fn history_sync_publish_only_accepts_main_local_origins() {
        assert!(authorize_history_sync_caller("main", "http://localhost:1420/").is_ok());
        assert!(authorize_history_sync_caller("main", "http://tauri.localhost/").is_ok());
        assert!(authorize_history_sync_caller("main", "tauri://localhost/").is_ok());
        assert!(authorize_history_sync_caller("shared", "http://localhost:1420/").is_err());
        assert!(authorize_history_sync_caller("main", "https://example.com/").is_err());
        assert!(authorize_history_sync_caller("main", "asset://remote.example/file").is_err());
        assert!(authorize_history_sync_caller("main", "javascript:alert(1)").is_err());
    }
}

#[tauri::command]
pub fn gateway_tunnel_state(
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<TunnelStatePayload, String> {
    Ok(gateway_controller.tunnel_state())
}

#[tauri::command]
pub async fn gateway_tunnel_create(
    input: GatewayTunnelCreateInput,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller.tunnel_create(input).await
}

#[tauri::command]
pub async fn gateway_tunnel_update(
    input: GatewayTunnelUpdateInput,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller.tunnel_update(input).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_tunnel_close(
    tunnel_id: String,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller.tunnel_close(tunnel_id).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gateway_tunnel_check(
    tunnel_id: Option<String>,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller.tunnel_check(tunnel_id).await
}

#[tauri::command]
pub fn workspace_watch_set(
    workdirs: Vec<String>,
    gateway_controller: tauri::State<'_, Arc<GatewayController>>,
) -> Result<(), String> {
    gateway_controller
        .workspace_watch
        .set_desired(WatchSource::Local, workdirs);
    Ok(())
}
