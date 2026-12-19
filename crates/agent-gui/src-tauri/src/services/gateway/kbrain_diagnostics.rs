//! Connection diagnostics over the desktop-owned Gateway. The WebUI asks the
//! desktop to test a provider connection (`provider_probe`) and to hand over
//! K-brain's redacted log tails (`diagnostics_logs`); the desktop relays both to
//! its local K-brain (`POST /v1/settings/providers/{id}/probe`,
//! `GET /v1/diagnostics/logs`) and returns the JSON as is. A K-brain without the
//! capability answers `unsupported`, so the page can grey the button out or
//! export a bundle without backend logs instead of showing a failure.

use std::io::Read as _;
use std::sync::Arc;
use std::time::Duration;

use reqwest::blocking::{Client, Response};
use reqwest::header::AUTHORIZATION;
use reqwest::StatusCode;
use serde_json::{json, Value};
use tauri::Manager as _;

use super::gateway_proto::v2 as proto;
use crate::services::kbrain_backend::{KBrainBackendConnection, KBrainBackendState};

const PROBE_CAPABILITY: &str = "provider_probe";
const LOGS_CAPABILITY: &str = "diagnostics_logs";
/// K-brain gives the whole probe 30 seconds; leave room for it to answer.
const PROBE_TIMEOUT: Duration = Duration::from_secs(45);
const LOGS_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_PROBE_ANSWER_BYTES: u64 = 1 << 20;
/// K-brain caps the tails at 3 MiB of text; JSON escaping can roughly double it.
const MAX_LOGS_ANSWER_BYTES: u64 = 16 << 20;

pub(crate) fn supports_capability(health: &Value, capability: &str) -> bool {
    health
        .get("capabilities")
        .and_then(|caps| caps.get(capability))
        .and_then(Value::as_f64)
        .is_some_and(|version| version >= 1.0)
}

/// The probe draft exactly as the WebUI edited it, in the shape K-brain's model
/// discovery takes plus the model for the chat step. An empty key with a provider
/// ID asks K-brain to use the stored one; K-brain rejects invalid drafts itself.
pub(crate) fn probe_request_body(request: &proto::ProviderProbeRequest) -> Result<Value, String> {
    let provider_type = request.provider_type.trim();
    let api = match provider_type {
        "gemini" => "google-generative-ai",
        "claude_code" => "anthropic-messages",
        "codex" => match request.request_format.trim() {
            "openai-completions" => "openai-completions",
            _ => "openai-responses",
        },
        "xai" => "openai-responses",
        "deepseek" => "openai-completions",
        other => return Err(format!("unsupported provider type: {other}")),
    };
    let mut body = json!({
        "type": provider_type,
        "api": api,
        "baseUrl": request.base_url.trim(),
        "apiKey": request.api_key.trim(),
        "modelsUrl": request.models_url.trim(),
        "useSystemProxy": request.use_system_proxy,
        "requestFormat": request.request_format.trim(),
    });
    let provider_id = request.provider_id.trim();
    if !provider_id.is_empty() {
        body["providerId"] = Value::String(provider_id.to_string());
    }
    if let Some(is_full_url) = request.is_full_url {
        body["isFullUrl"] = Value::Bool(is_full_url);
    }
    if let Some(headers) = &request.custom_headers {
        body["customHeaders"] = Value::Array(
            headers
                .headers
                .iter()
                .map(|header| json!({ "key": header.name, "value": header.value }))
                .collect(),
        );
    }
    let model = request.model.trim();
    if !model.is_empty() {
        body["model"] = Value::String(model.to_string());
    }
    Ok(body)
}

fn connection(app: &tauri::AppHandle) -> Result<KBrainBackendConnection, String> {
    let backend = app
        .try_state::<Arc<KBrainBackendState>>()
        .ok_or_else(|| "K-brain backend state is unavailable".to_string())?;
    backend.ensure_started(app)
}

/// Gateway entry: starts K-brain when needed, like the other settings pages.
/// Blocking; the envelope handler runs it off the dispatch loop.
pub(crate) fn handle_provider_probe(
    app: &tauri::AppHandle,
    request: proto::ProviderProbeRequest,
) -> Result<proto::ProviderProbeResponse, String> {
    // check_only never touches the provider, so the draft need not be valid yet.
    let body = if request.check_only {
        None
    } else {
        Some(probe_request_body(&request)?)
    };
    let connection = connection(app)?;
    run_provider_probe(&connection, request.provider_id.trim(), body)
}

/// Gateway entry for the WebUI's diagnostics export. Blocking.
pub(crate) fn handle_diagnostics_logs(
    app: &tauri::AppHandle,
    _request: proto::DiagnosticsLogsRequest,
) -> Result<proto::DiagnosticsLogsResponse, String> {
    let connection = connection(app)?;
    fetch_diagnostics_logs(&connection)
}

fn client(timeout: Duration) -> Result<Client, String> {
    Client::builder()
        .no_proxy()
        .timeout(timeout)
        .build()
        .map_err(|error| format!("failed to create K-brain client: {error}"))
}

fn url(connection: &KBrainBackendConnection, path: &str) -> String {
    format!("{}{path}", connection.base_url.trim_end_matches('/'))
}

/// `Ok(false)` when K-brain has no `/v1/health` or does not declare the
/// capability. Errors never carry the URL or the token.
fn backend_supports(
    client: &Client,
    connection: &KBrainBackendConnection,
    capability: &str,
    label: &str,
) -> Result<bool, String> {
    let health = client
        .get(url(connection, "/v1/health"))
        .header(AUTHORIZATION, format!("Bearer {}", connection.token))
        .send()
        .map_err(|error| format!("{label} request failed: {}", error.without_url()))?;
    if health.status() == StatusCode::NOT_FOUND {
        return Ok(false);
    }
    if !health.status().is_success() {
        return Err(format!(
            "K-brain health check failed: HTTP {}",
            health.status()
        ));
    }
    let health: Value = health
        .json()
        .map_err(|error| format!("K-brain health was invalid JSON: {}", error.without_url()))?;
    Ok(supports_capability(&health, capability))
}

/// The text K-brain answers an unknown route with.
const ROUTE_NOT_FOUND: &str = "route not found";

/// The JSON object K-brain answered, as text. `Ok(None)` when the route is gone
/// (the capability was reported by a backend since downgraded): a 404 with no
/// reason or K-brain's "route not found". A 404 that names something else
/// ("provider not found") is a rejected request like any other failure, and
/// K-brain's `{"error": ...}` text is passed on.
fn read_json_object(
    response: Response,
    max_bytes: u64,
    label: &str,
) -> Result<Option<String>, String> {
    let status = response.status();
    let mut body = Vec::new();
    response
        .take(max_bytes + 1)
        .read_to_end(&mut body)
        .map_err(|error| format!("read {label} failed: {error}"))?;
    if body.len() as u64 > max_bytes {
        return Err(format!("K-brain {label} response is too large"));
    }
    let parsed = serde_json::from_slice::<Value>(&body);
    if !status.is_success() {
        let reason = parsed
            .ok()
            .and_then(|value| value.get("error").and_then(Value::as_str).map(str::to_owned))
            .map(|reason| reason.trim().to_string())
            .filter(|reason| !reason.is_empty());
        if status == StatusCode::NOT_FOUND
            && matches!(reason.as_deref(), None | Some(ROUTE_NOT_FOUND))
        {
            return Ok(None);
        }
        return Err(match reason {
            Some(reason) => format!("{label} failed: {reason}"),
            None => format!("{label} failed: HTTP {status}"),
        });
    }
    match parsed {
        Ok(Value::Object(_)) => Ok(Some(String::from_utf8_lossy(&body).into_owned())),
        _ => Err(format!("K-brain {label} response is not a JSON object")),
    }
}

/// Reads `/v1/health`, then posts the draft to the probe route. `body` is `None`
/// for a check-only request, which stops after the capability check.
pub(crate) fn run_provider_probe(
    connection: &KBrainBackendConnection,
    provider_id: &str,
    body: Option<Value>,
) -> Result<proto::ProviderProbeResponse, String> {
    let label = "provider probe";
    let client = client(PROBE_TIMEOUT)?;
    let unsupported = proto::ProviderProbeResponse {
        probe_json: String::new(),
        unsupported: true,
    };
    if !backend_supports(&client, connection, PROBE_CAPABILITY, label)? {
        return Ok(unsupported);
    }
    let Some(body) = body else {
        return Ok(proto::ProviderProbeResponse {
            probe_json: String::new(),
            unsupported: false,
        });
    };
    let provider_id = if provider_id.is_empty() {
        "draft"
    } else {
        provider_id
    };
    let response = client
        .post(url(
            connection,
            &format!(
                "/v1/settings/providers/{}/probe",
                urlencoding::encode(provider_id)
            ),
        ))
        .header(AUTHORIZATION, format!("Bearer {}", connection.token))
        .json(&body)
        .send()
        .map_err(|error| format!("{label} request failed: {}", error.without_url()))?;
    Ok(
        match read_json_object(response, MAX_PROBE_ANSWER_BYTES, label)? {
            Some(probe_json) => proto::ProviderProbeResponse {
                probe_json,
                unsupported: false,
            },
            None => unsupported,
        },
    )
}

/// Reads `/v1/health`, then `/v1/diagnostics/logs`. K-brain redacts the tails
/// in-process; nothing is rewritten here.
pub(crate) fn fetch_diagnostics_logs(
    connection: &KBrainBackendConnection,
) -> Result<proto::DiagnosticsLogsResponse, String> {
    let label = "diagnostics logs";
    let client = client(LOGS_TIMEOUT)?;
    let unsupported = proto::DiagnosticsLogsResponse {
        logs_json: String::new(),
        unsupported: true,
    };
    if !backend_supports(&client, connection, LOGS_CAPABILITY, label)? {
        return Ok(unsupported);
    }
    let response = client
        .get(url(connection, "/v1/diagnostics/logs"))
        .header(AUTHORIZATION, format!("Bearer {}", connection.token))
        .send()
        .map_err(|error| format!("{label} request failed: {}", error.without_url()))?;
    Ok(
        match read_json_object(response, MAX_LOGS_ANSWER_BYTES, label)? {
            Some(logs_json) => proto::DiagnosticsLogsResponse {
                logs_json,
                unsupported: false,
            },
            None => unsupported,
        },
    )
}

impl super::GatewayController {
    /// Answers a connection test from the WebUI. K-brain can run for 30 seconds,
    /// so the relay goes to a blocking thread and the single-threaded dispatch
    /// loop is not held up.
    pub(crate) fn spawn_provider_probe_response(
        self: &Arc<Self>,
        request_id: String,
        request: proto::ProviderProbeRequest,
    ) -> Result<(), String> {
        let this = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let app = this.app_handle.clone();
            let outcome = tauri::async_runtime::spawn_blocking(move || {
                handle_provider_probe(&app, request)
            })
            .await
            .unwrap_or_else(|error| Err(format!("provider probe task failed: {error}")));
            let result = match outcome {
                Ok(response) => {
                    this.send_agent_envelope(proto::AgentEnvelope {
                        request_id: request_id.clone(),
                        timestamp: super::now_unix_seconds(),
                        payload: Some(proto::agent_envelope::Payload::ProviderProbeResp(response)),
                    })
                    .await
                }
                Err(error) => this.send_error_response(request_id, 502, error).await,
            };
            if let Err(error) = result {
                eprintln!("handle provider probe failed: {error}");
            }
        });
        Ok(())
    }

    /// Answers the diagnostics export with K-brain's redacted log tails, read
    /// on a blocking thread like the probe.
    pub(crate) fn spawn_diagnostics_logs_response(
        self: &Arc<Self>,
        request_id: String,
        request: proto::DiagnosticsLogsRequest,
    ) -> Result<(), String> {
        let this = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let app = this.app_handle.clone();
            let outcome = tauri::async_runtime::spawn_blocking(move || {
                handle_diagnostics_logs(&app, request)
            })
            .await
            .unwrap_or_else(|error| Err(format!("diagnostics logs task failed: {error}")));
            let result = match outcome {
                Ok(response) => {
                    this.send_agent_envelope(proto::AgentEnvelope {
                        request_id: request_id.clone(),
                        timestamp: super::now_unix_seconds(),
                        payload: Some(proto::agent_envelope::Payload::DiagnosticsLogsResp(
                            response,
                        )),
                    })
                    .await
                }
                Err(error) => this.send_error_response(request_id, 502, error).await,
            };
            if let Err(error) = result {
                eprintln!("handle diagnostics logs failed: {error}");
            }
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const TOKEN: &str = "diagnostics-secret-token";

    /// Serves one answer per connection, in order, and returns each request
    /// (head and body) as text.
    fn kbrain_stub(
        answers: Vec<(&'static str, String)>,
    ) -> (KBrainBackendConnection, std::thread::JoinHandle<Vec<String>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind stub");
        let base_url = format!("http://{}", listener.local_addr().expect("stub addr"));
        let handle = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for (status, body) in answers {
                let (mut stream, _) = listener.accept().expect("accept");
                stream
                    .set_read_timeout(Some(Duration::from_millis(500)))
                    .expect("read timeout");
                let mut request = Vec::new();
                let mut chunk = [0_u8; 4096];
                loop {
                    let text = String::from_utf8_lossy(&request).into_owned();
                    if let Some(head_end) = text.find("\r\n\r\n") {
                        let expected = text[..head_end]
                            .lines()
                            .find_map(|line| {
                                let (name, value) = line.split_once(':')?;
                                name.eq_ignore_ascii_case("content-length")
                                    .then(|| value.trim().parse::<usize>().ok())
                                    .flatten()
                            })
                            .unwrap_or(0);
                        if request.len() >= head_end + 4 + expected {
                            break;
                        }
                    }
                    match stream.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(read) => request.extend_from_slice(&chunk[..read]),
                    }
                }
                let response = format!(
                    "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
                seen.push(String::from_utf8_lossy(&request).into_owned());
            }
            seen
        });
        let connection = KBrainBackendConnection {
            base_url,
            token: TOKEN.into(),
            protocol_version: "diagnostics".into(),
            storage_id: "diagnostics".into(),
        };
        (connection, handle)
    }

    fn health(capabilities: Value) -> (&'static str, String) {
        (
            "200 OK",
            json!({ "status": "ok", "capabilities": capabilities }).to_string(),
        )
    }

    fn request_json(request: &str) -> Value {
        let body = request.split_once("\r\n\r\n").expect("request body").1;
        serde_json::from_str(body).expect("JSON request body")
    }

    #[test]
    fn capability_needs_version_one() {
        let health = json!({"capabilities": {"provider_probe": 1, "diagnostics_logs": 0}});
        assert!(supports_capability(&health, PROBE_CAPABILITY));
        assert!(!supports_capability(&health, LOGS_CAPABILITY));
        assert!(!supports_capability(
            &json!({"capabilities": {"provider_probe": true}}),
            PROBE_CAPABILITY
        ));
        assert!(!supports_capability(&json!({}), PROBE_CAPABILITY));
    }

    #[test]
    fn probe_body_matches_the_discovery_draft_and_adds_the_model() {
        let body = probe_request_body(&proto::ProviderProbeRequest {
            provider_type: " codex ".into(),
            base_url: " https://host:8443/v1 ".into(),
            api_key: " sk-test ".into(),
            use_system_proxy: true,
            models_url: "https://host:8443/v1/models".into(),
            provider_id: " saved ".into(),
            is_full_url: Some(false),
            custom_headers: Some(proto::ProviderCustomHeaders {
                headers: vec![proto::ProviderCustomHeader {
                    name: "X-Org".into(),
                    value: "acme".into(),
                }],
            }),
            request_format: "openai-completions".into(),
            model: " gpt-test ".into(),
            check_only: false,
        })
        .expect("draft");
        assert_eq!(
            body,
            json!({
                "type": "codex",
                "api": "openai-completions",
                "baseUrl": "https://host:8443/v1",
                "apiKey": "sk-test",
                "modelsUrl": "https://host:8443/v1/models",
                "useSystemProxy": true,
                "requestFormat": "openai-completions",
                "providerId": "saved",
                "isFullUrl": false,
                "customHeaders": [{ "key": "X-Org", "value": "acme" }],
                "model": "gpt-test",
            })
        );
    }

    #[test]
    fn probe_body_leaves_unset_optional_fields_out() {
        let body = probe_request_body(&proto::ProviderProbeRequest {
            provider_type: "gemini".into(),
            base_url: "https://host".into(),
            ..Default::default()
        })
        .expect("draft");
        assert_eq!(body["api"], "google-generative-ai");
        for key in ["providerId", "isFullUrl", "customHeaders", "model"] {
            assert!(body.get(key).is_none(), "{key} must be absent");
        }
        assert!(probe_request_body(&proto::ProviderProbeRequest {
            provider_type: "unknown".into(),
            ..Default::default()
        })
        .is_err());
    }

    #[test]
    fn probe_answer_is_relayed_as_is_with_the_bearer_token() {
        let answer = r#"{"providerId":"saved","steps":[{"name":"tls","ok":false,"skipped":false}],"ok":false}"#;
        let (connection, handle) = kbrain_stub(vec![
            health(json!({"provider_probe": 1})),
            ("200 OK", answer.to_string()),
        ]);
        let body = json!({"type": "codex", "baseUrl": "https://host/v1", "model": "gpt-test"});
        let response =
            run_provider_probe(&connection, "saved id", Some(body.clone())).expect("relay");
        assert!(!response.unsupported);
        assert_eq!(response.probe_json, answer);
        let requests = handle.join().expect("stub");
        assert!(requests[0].starts_with("GET /v1/health "));
        assert!(requests[1].starts_with("POST /v1/settings/providers/saved%20id/probe "));
        assert!(requests[1]
            .to_ascii_lowercase()
            .contains(&format!("authorization: bearer {TOKEN}")));
        assert_eq!(request_json(&requests[1]), body);
    }

    #[test]
    fn unsaved_draft_probes_as_draft() {
        let (connection, handle) = kbrain_stub(vec![
            health(json!({"provider_probe": 1})),
            ("200 OK", r#"{"ok":true,"steps":[]}"#.to_string()),
        ]);
        run_provider_probe(&connection, "", Some(json!({"type": "codex"}))).expect("relay");
        let requests = handle.join().expect("stub");
        assert!(requests[1].starts_with("POST /v1/settings/providers/draft/probe "));
    }

    #[test]
    fn probe_on_an_older_backend_is_unsupported_and_not_sent() {
        let (connection, handle) = kbrain_stub(vec![health(json!({"usage_stats": 1}))]);
        let response =
            run_provider_probe(&connection, "saved", Some(json!({"type": "codex"}))).expect("relay");
        assert!(response.unsupported);
        assert!(response.probe_json.is_empty());
        assert_eq!(handle.join().expect("stub").len(), 1);

        for body in ["404 page not found", r#"{"error":"route not found"}"#] {
            let (connection, handle) = kbrain_stub(vec![
                health(json!({"provider_probe": 1})),
                ("404 Not Found", body.to_string()),
            ]);
            assert!(
                run_provider_probe(&connection, "saved", Some(json!({"type": "codex"})))
                    .expect("relay")
                    .unsupported,
                "{body} must read as a missing route"
            );
            handle.join().expect("stub");
        }
    }

    #[test]
    fn a_provider_the_backend_does_not_have_is_an_error_not_an_old_backend() {
        let (connection, handle) = kbrain_stub(vec![
            health(json!({"provider_probe": 1})),
            ("404 Not Found", r#"{"error":"provider not found"}"#.to_string()),
        ]);
        let error = run_provider_probe(&connection, "gone", Some(json!({"type": "codex"})))
            .expect_err("must fail");
        assert_eq!(error, "provider probe failed: provider not found");
        handle.join().expect("stub");
    }

    #[test]
    fn check_only_stops_after_the_capability_check() {
        let (connection, handle) = kbrain_stub(vec![health(json!({"provider_probe": 1}))]);
        let response = run_provider_probe(&connection, "", None).expect("relay");
        assert!(!response.unsupported && response.probe_json.is_empty());
        assert_eq!(handle.join().expect("stub").len(), 1);

        let (connection, handle) = kbrain_stub(vec![health(json!({}))]);
        assert!(run_provider_probe(&connection, "", None).expect("relay").unsupported);
        handle.join().expect("stub");
    }

    #[test]
    fn logs_are_relayed_as_is() {
        let answer = r#"{"files":[{"name":"k-brain.log","content":"line\n","truncated":false,"originalBytes":5}]}"#;
        let (connection, handle) = kbrain_stub(vec![
            health(json!({"diagnostics_logs": 1})),
            ("200 OK", answer.to_string()),
        ]);
        let response = fetch_diagnostics_logs(&connection).expect("relay");
        assert!(!response.unsupported);
        assert_eq!(response.logs_json, answer);
        let requests = handle.join().expect("stub");
        assert!(requests[1].starts_with("GET /v1/diagnostics/logs "));
        assert!(requests[1]
            .to_ascii_lowercase()
            .contains(&format!("authorization: bearer {TOKEN}")));
    }

    #[test]
    fn logs_on_an_older_backend_are_unsupported() {
        let (connection, handle) = kbrain_stub(vec![health(json!({"provider_probe": 1}))]);
        assert!(fetch_diagnostics_logs(&connection).expect("relay").unsupported);
        assert_eq!(handle.join().expect("stub").len(), 1);

        let (connection, handle) = kbrain_stub(vec![
            health(json!({"diagnostics_logs": 1})),
            ("404 Not Found", "404 page not found".to_string()),
        ]);
        assert!(fetch_diagnostics_logs(&connection).expect("relay").unsupported);
        handle.join().expect("stub");
    }

    #[test]
    fn kbrain_errors_are_passed_on_without_token_or_url() {
        let cases = [
            (
                "400 Bad Request",
                r#"{"error":"baseUrl is required"}"#,
                "provider probe failed: baseUrl is required",
            ),
            (
                "500 Internal Server Error",
                "not json",
                "provider probe failed: HTTP 500 Internal Server Error",
            ),
            (
                "200 OK",
                "[1,2]",
                "K-brain provider probe response is not a JSON object",
            ),
        ];
        for (status, body, expected) in cases {
            let (connection, handle) = kbrain_stub(vec![
                health(json!({"provider_probe": 1})),
                (status, body.to_string()),
            ]);
            let error = run_provider_probe(&connection, "saved", Some(json!({"type": "codex"})))
                .expect_err("must fail");
            assert_eq!(error, expected);
            assert!(!error.contains(TOKEN) && !error.contains(&connection.base_url));
            handle.join().expect("stub");
        }
    }
}
