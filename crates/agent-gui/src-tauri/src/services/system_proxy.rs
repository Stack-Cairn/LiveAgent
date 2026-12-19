//! 系统代理单一真源：设置保存/启动初始化时写入，shell env 注入与
//! 各 reqwest 出网点（本地反代、图片反代、更新检查、技能下载、
//! MCP http/sse transport、Hook / Cron HTTP、网络自检、Image.url 读取）按需读取。
//! reqwest 侧与 shell env 共用 NO_PROXY_DEFAULT：环回地址永不走代理。
//! 凭据绝不进入日志与错误信息（只输出 host:port）。
//! 例外：GitHub 更新链路在应用代理未启用时不做 no_proxy() 收口，而是回退
//! reqwest 默认代理探测（OS 代理环境变量/系统代理设置），见
//! `client_builder_with_os_proxy_fallback()`。

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::Value;
use std::net::Ipv6Addr;
use std::sync::{OnceLock, RwLock};

const SYSTEM_PROXY_TYPE_HTTP: &str = "http";
pub const SYSTEM_PROXY_TYPE_SOCKS5: &str = "socks5";
const NO_PROXY_DEFAULT: &str = "localhost,127.0.0.1,::1";

#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SystemProxyConfig {
    pub enabled: bool,
    #[serde(rename = "type")]
    pub proxy_type: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

impl SystemProxyConfig {
    fn scheme(&self) -> &'static str {
        if self.proxy_type == SYSTEM_PROXY_TYPE_SOCKS5 {
            "socks5h"
        } else {
            "http"
        }
    }

    fn proxy_url(&self) -> String {
        let credentials = if self.username.is_empty() && self.password.is_empty() {
            String::new()
        } else {
            format!(
                "{}:{}@",
                utf8_percent_encode(&self.username, NON_ALPHANUMERIC),
                utf8_percent_encode(&self.password, NON_ALPHANUMERIC)
            )
        };
        format!(
            "{}://{}{}:{}",
            self.scheme(),
            credentials,
            self.url_host(),
            self.port
        )
    }

    fn display_target(&self) -> String {
        format!("{}:{}", self.url_host(), self.port)
    }

    fn url_host(&self) -> String {
        let host = self.host.trim();
        if host.starts_with('[') && host.ends_with(']') {
            return host.to_string();
        }
        if host.parse::<Ipv6Addr>().is_ok() {
            return format!("[{host}]");
        }
        host.to_string()
    }
}

fn host_is_valid(host: &str) -> bool {
    let host = host.trim();
    if host.is_empty()
        || host
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '/' | '\\' | '@' | '#' | '?' | '%'))
    {
        return false;
    }
    if host.starts_with('[') || host.ends_with(']') {
        return host
            .strip_prefix('[')
            .and_then(|value| value.strip_suffix(']'))
            .is_some_and(|value| value.parse::<Ipv6Addr>().is_ok());
    }
    !host.contains(':') || host.parse::<Ipv6Addr>().is_ok()
}

#[derive(Clone, Debug, PartialEq)]
enum ProxyMode {
    Disabled,
    Enabled(SystemProxyConfig),
    Invalid(String),
}

#[derive(Clone, Debug)]
struct ProxySnapshot {
    revision: u64,
    mode: ProxyMode,
}

#[derive(Clone)]
struct CachedAsyncClient {
    revision: u64,
    client: reqwest::Client,
}

struct SystemProxyState {
    snapshot: RwLock<ProxySnapshot>,
    async_client: RwLock<Option<CachedAsyncClient>>,
}

fn state() -> &'static SystemProxyState {
    static STATE: OnceLock<SystemProxyState> = OnceLock::new();
    STATE.get_or_init(|| SystemProxyState {
        snapshot: RwLock::new(ProxySnapshot {
            revision: 0,
            mode: ProxyMode::Disabled,
        }),
        async_client: RwLock::new(None),
    })
}

fn parse_proxy_mode(raw: Option<&Value>) -> ProxyMode {
    let Some(raw) = raw else {
        return ProxyMode::Disabled;
    };
    let mut config = match serde_json::from_value::<SystemProxyConfig>(raw.clone()) {
        Ok(config) => config,
        Err(_) => return ProxyMode::Invalid("应用代理配置格式无效".to_string()),
    };
    if !config.enabled {
        return ProxyMode::Disabled;
    }
    config.host = config.host.trim().to_string();
    config.username = config.username.trim().to_string();
    if !matches!(
        config.proxy_type.as_str(),
        SYSTEM_PROXY_TYPE_HTTP | SYSTEM_PROXY_TYPE_SOCKS5
    ) || config.port == 0
        || !host_is_valid(&config.host)
    {
        return ProxyMode::Invalid("应用代理已启用，但地址、端口或类型无效".to_string());
    }
    match build_proxy(&config) {
        Ok(_) => ProxyMode::Enabled(config),
        Err(error) => ProxyMode::Invalid(error),
    }
}

pub fn set_config(raw: Option<&Value>) {
    let mode = parse_proxy_mode(raw);
    let mut snapshot = state()
        .snapshot
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    // 设置保存每次都会刷新代理状态；只有配置真实变化才 bump revision，
    // 否则按 revision 重建的消费方（client 缓存、MCP 运行时）会被无关保存误伤。
    if snapshot.mode == mode {
        return;
    }
    snapshot.revision = snapshot.revision.wrapping_add(1);
    snapshot.mode = mode;
    drop(snapshot);
    *state()
        .async_client
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
}

/// 当前代理配置的变更计数。长驻连接（如 MCP client）在建立时记录，
/// 复用前与当前值比较即可感知代理配置变更并重建。
/// 直接在读锁下拷贝 u64，不克隆整个快照（本函数在 MCP 命令路径上高频调用）。
pub fn revision() -> u64 {
    state()
        .snapshot
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .revision
}

fn current_snapshot() -> ProxySnapshot {
    state()
        .snapshot
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

fn shell_proxy_envs_for_mode(mode: &ProxyMode) -> Result<Vec<(String, String)>, String> {
    let config = match mode {
        ProxyMode::Disabled => return Ok(Vec::new()),
        ProxyMode::Invalid(error) => return Err(error.clone()),
        ProxyMode::Enabled(config) => config,
    };
    let proxy_url = config.proxy_url();
    let mut envs = Vec::with_capacity(8);
    for key in [
        "HTTP_PROXY",
        "http_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
    ] {
        envs.push((key.to_string(), proxy_url.clone()));
    }
    for key in ["NO_PROXY", "no_proxy"] {
        envs.push((key.to_string(), NO_PROXY_DEFAULT.to_string()));
    }
    Ok(envs)
}

pub fn shell_proxy_envs() -> Result<Vec<(String, String)>, String> {
    shell_proxy_envs_for_mode(&current_snapshot().mode)
}

pub(crate) fn build_proxy(config: &SystemProxyConfig) -> Result<reqwest::Proxy, String> {
    reqwest::Proxy::all(config.proxy_url())
        // 环回地址豁免须与 shell env 注入的 NO_PROXY 一致，
        // 否则本地上游（如 127.0.0.1 的 MCP server）会被错误送进代理。
        .map(|proxy| proxy.no_proxy(reqwest::NoProxy::from_string(NO_PROXY_DEFAULT)))
        .map_err(|_| format!("应用代理地址无效：{}", config.display_target()))
}

fn async_client_builder_for_mode(mode: &ProxyMode) -> Result<reqwest::ClientBuilder, String> {
    let builder = reqwest::Client::builder().no_proxy();
    match mode {
        ProxyMode::Disabled => Ok(builder),
        ProxyMode::Invalid(error) => Err(error.clone()),
        ProxyMode::Enabled(config) => Ok(builder.proxy(build_proxy(config)?)),
    }
}

fn blocking_client_builder_for_mode(
    mode: &ProxyMode,
) -> Result<reqwest::blocking::ClientBuilder, String> {
    let builder = reqwest::blocking::Client::builder().no_proxy();
    match mode {
        ProxyMode::Disabled => Ok(builder),
        ProxyMode::Invalid(error) => Err(error.clone()),
        ProxyMode::Enabled(config) => Ok(builder.proxy(build_proxy(config)?)),
    }
}

pub fn cached_client() -> Result<reqwest::Client, String> {
    let snapshot = current_snapshot();
    {
        let cached = state()
            .async_client
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(cached) = cached
            .as_ref()
            .filter(|client| client.revision == snapshot.revision)
        {
            return Ok(cached.client.clone());
        }
    }
    let client = async_client_builder_for_mode(&snapshot.mode)?
        .build()
        .map_err(|_| "创建应用代理 HTTP 客户端失败".to_string())?;
    let current_revision = current_snapshot().revision;
    if current_revision == snapshot.revision {
        *state()
            .async_client
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(CachedAsyncClient {
            revision: snapshot.revision,
            client: client.clone(),
        });
    }
    Ok(client)
}

fn os_proxy_fallback_builder_for_mode(mode: &ProxyMode) -> Result<reqwest::ClientBuilder, String> {
    match mode {
        // 不调 no_proxy()：保留 reqwest 默认代理探测（OS 代理环境变量与
        // macOS/Windows 系统代理设置，system-proxy 默认特性），无系统代理即直连。
        ProxyMode::Disabled => Ok(reqwest::Client::builder()),
        mode => async_client_builder_for_mode(mode),
    }
}

/// GitHub 更新链路专用：应用代理启用时与其他出网点一致走应用代理（配置无效
/// 同样 fail fast）；未启用时回退 OS 系统代理探测而不是强制直连，尽可能保证
/// GitHub 更新地址可达。其余出网点仍用 `cached_client()`/
/// `blocking_client_builder()` 的显式 no_proxy 语义。
pub fn client_builder_with_os_proxy_fallback() -> Result<reqwest::ClientBuilder, String> {
    os_proxy_fallback_builder_for_mode(&current_snapshot().mode)
}

pub fn blocking_client_builder() -> Result<reqwest::blocking::ClientBuilder, String> {
    blocking_client_builder_for_mode(&current_snapshot().mode)
}

/// 供自建 TCP 隧道（如 SSH 传输）复用应用代理：`Ok(None)` 表示未启用（直连），
/// `Err` 表示已启用但配置无效（调用方 fail fast），`Ok(Some)` 返回配置副本。
pub fn current_config() -> Result<Option<SystemProxyConfig>, String> {
    match current_snapshot().mode {
        ProxyMode::Disabled => Ok(None),
        ProxyMode::Invalid(error) => Err(error),
        ProxyMode::Enabled(config) => Ok(Some(config)),
    }
}

/// 异步版 `blocking_client_builder()`：显式 no_proxy 语义,供需要自定义
/// 超时/重定向等选项、无法直接复用 `cached_client()` 的出网点使用。
pub fn async_client_builder() -> Result<reqwest::ClientBuilder, String> {
    async_client_builder_for_mode(&current_snapshot().mode)
}

/// Resolved proxy URL for consumers that configure their own HTTP client rather
/// than using `cached_client()`/`blocking_client_builder()` (e.g.
/// `tauri-plugin-updater`, which only accepts a `Url` on its builder).
/// `Ok(None)` means the app proxy is
/// disabled — the GitHub update path deliberately leaves its client on reqwest's
/// default proxy detection then (OS proxy env vars / system proxy settings),
/// mirroring `client_builder_with_os_proxy_fallback()`.
pub fn current_proxy_url() -> Result<Option<reqwest::Url>, String> {
    match current_snapshot().mode {
        ProxyMode::Disabled => Ok(None),
        ProxyMode::Invalid(error) => Err(error),
        ProxyMode::Enabled(config) => reqwest::Url::parse(&config.proxy_url())
            .map(Some)
            .map_err(|_| format!("应用代理地址无效：{}", config.display_target())),
    }
}

/// 传给 K-brain 的代理取值（启动 env `LIVEAGENT_KBRAIN_PROXY` 与
/// `PUT /v1/network/proxy` 共用）：未启用 → `direct`，已启用但配置无效 →
/// `invalid`（K-brain 侧走代理的请求 fail fast），否则为代理 URL（socks5 为 `socks5h://`）。
pub fn kbrain_proxy_value() -> String {
    match current_snapshot().mode {
        ProxyMode::Disabled => "direct".to_string(),
        ProxyMode::Invalid(_) => "invalid".to_string(),
        ProxyMode::Enabled(config) => config.proxy_url(),
    }
}

/// 诊断导出用的代理状态：类型、`host:port` 与“是否配置了凭据”。
/// 绝不含用户名、密码或代理 URL（`kbrain_proxy_value()` 的取值带 `user:pass@`，不能用于展示）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyDiagnosticsStatus {
    /// `disabled` | `enabled` | `invalid`
    pub state: &'static str,
    /// `http` | `socks5`
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<&'static str>,
    /// `host:port`
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_configured: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

fn diagnostics_status_for_mode(mode: &ProxyMode) -> ProxyDiagnosticsStatus {
    match mode {
        ProxyMode::Disabled => ProxyDiagnosticsStatus {
            state: "disabled",
            kind: None,
            target: None,
            auth_configured: None,
            reason: None,
        },
        // Invalid 的原因文本由本模块生成，只可能带 `host:port`。
        ProxyMode::Invalid(reason) => ProxyDiagnosticsStatus {
            state: "invalid",
            kind: None,
            target: None,
            auth_configured: None,
            reason: Some(reason.clone()),
        },
        ProxyMode::Enabled(config) => ProxyDiagnosticsStatus {
            state: "enabled",
            kind: Some(if config.proxy_type == SYSTEM_PROXY_TYPE_SOCKS5 {
                SYSTEM_PROXY_TYPE_SOCKS5
            } else {
                SYSTEM_PROXY_TYPE_HTTP
            }),
            target: Some(config.display_target()),
            auth_configured: Some(!config.username.is_empty() || !config.password.is_empty()),
            reason: None,
        },
    }
}

/// 当前生效的应用代理状态（不含凭据），供诊断导出展示。
pub fn diagnostics_status() -> ProxyDiagnosticsStatus {
    diagnostics_status_for_mode(&current_snapshot().mode)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn config(value: Value) -> SystemProxyConfig {
        match parse_proxy_mode(Some(&value)) {
            ProxyMode::Enabled(config) => config,
            mode => panic!("expected enabled proxy config, got {mode:?}"),
        }
    }

    #[test]
    fn proxy_url_http_without_credentials() {
        let parsed = config(json!({
            "enabled": true, "type": "http", "host": "proxy.local", "port": 8080,
            "username": "", "password": ""
        }));
        assert_eq!(parsed.proxy_url(), "http://proxy.local:8080");
    }

    #[test]
    fn proxy_url_socks5_uses_socks5h_and_percent_encodes_credentials() {
        let parsed = config(json!({
            "enabled": true, "type": "socks5", "host": "10.0.0.1", "port": 1080,
            "username": "user@corp", "password": "p@ss:w0rd"
        }));
        assert_eq!(
            parsed.proxy_url(),
            "socks5h://user%40corp:p%40ss%3Aw0rd@10.0.0.1:1080"
        );
    }

    #[test]
    fn proxy_url_brackets_ipv6_hosts() {
        let parsed = config(json!({
            "enabled": true, "type": "http", "host": "::1", "port": 8080
        }));
        assert_eq!(parsed.proxy_url(), "http://[::1]:8080");
    }

    #[test]
    fn invalid_enabled_configs_fail_instead_of_becoming_disabled() {
        assert!(matches!(
            parse_proxy_mode(Some(&json!({
                "enabled": false, "type": "http", "host": "proxy.local", "port": 8080
            }))),
            ProxyMode::Disabled
        ));
        for value in [
            json!({
            "enabled": true, "type": "http", "host": "", "port": 8080
            }),
            json!({
            "enabled": true, "type": "http", "host": "proxy.local", "port": 0
            }),
            json!({
            "enabled": true, "type": "http", "host": "bad host/@", "port": 8080
            }),
            json!({
                "enabled": true, "type": "https", "host": "proxy.local", "port": 8080
            }),
        ] {
            let mode = parse_proxy_mode(Some(&value));
            assert!(matches!(mode, ProxyMode::Invalid(_)));
            assert!(async_client_builder_for_mode(&mode).is_err());
            assert!(blocking_client_builder_for_mode(&mode).is_err());
            // 更新链路的回退 builder 同样不许把 Invalid 静默降级为直连/系统代理。
            assert!(os_proxy_fallback_builder_for_mode(&mode).is_err());
            assert!(shell_proxy_envs_for_mode(&mode).is_err());
        }
    }

    #[test]
    fn os_proxy_fallback_builder_accepts_disabled_and_enabled_modes() {
        assert!(os_proxy_fallback_builder_for_mode(&ProxyMode::Disabled).is_ok());
        let enabled = parse_proxy_mode(Some(&json!({
            "enabled": true, "type": "http", "host": "proxy.local", "port": 8080
        })));
        assert!(matches!(enabled, ProxyMode::Enabled(_)));
        assert!(os_proxy_fallback_builder_for_mode(&enabled).is_ok());
    }

    #[test]
    fn proxy_mode_equality_drives_set_config_dedupe() {
        let config = json!({
            "enabled": true, "type": "http", "host": "proxy.local", "port": 8080
        });
        // set_config 以 ProxyMode 相等与否决定是否 bump revision：
        // 同配置重复保存必须判等，任一字段变化必须判不等。
        assert_eq!(
            parse_proxy_mode(Some(&config)),
            parse_proxy_mode(Some(&config))
        );
        let changed_port = json!({
            "enabled": true, "type": "http", "host": "proxy.local", "port": 8081
        });
        assert_ne!(
            parse_proxy_mode(Some(&config)),
            parse_proxy_mode(Some(&changed_port))
        );
        assert_eq!(parse_proxy_mode(None), ProxyMode::Disabled);
    }

    #[test]
    fn shell_proxy_envs_cover_all_variables() {
        let mode = parse_proxy_mode(Some(&json!({
            "enabled": true, "type": "socks5", "host": "127.0.0.2", "port": 1080,
            "username": "", "password": ""
        })));
        let envs = shell_proxy_envs_for_mode(&mode).expect("proxy envs");
        let map: std::collections::HashMap<_, _> = envs.iter().cloned().collect();
        assert_eq!(envs.len(), 8);
        for key in [
            "HTTP_PROXY",
            "http_proxy",
            "HTTPS_PROXY",
            "https_proxy",
            "ALL_PROXY",
            "all_proxy",
        ] {
            assert_eq!(
                map.get(key).map(String::as_str),
                Some("socks5h://127.0.0.2:1080")
            );
        }
        for key in ["NO_PROXY", "no_proxy"] {
            assert_eq!(map.get(key).map(String::as_str), Some(NO_PROXY_DEFAULT));
        }
        assert!(shell_proxy_envs_for_mode(&ProxyMode::Disabled)
            .expect("disabled proxy envs")
            .is_empty());
    }

    #[test]
    fn diagnostics_status_never_carries_credentials() {
        let enabled = parse_proxy_mode(Some(&json!({
            "enabled": true, "type": "socks5", "host": "10.0.0.1", "port": 1080,
            "username": "proxy-user-fixture", "password": "proxy-pass-fixture"
        })));
        let status = diagnostics_status_for_mode(&enabled);
        assert_eq!(status.state, "enabled");
        assert_eq!(status.kind, Some("socks5"));
        assert_eq!(status.target.as_deref(), Some("10.0.0.1:1080"));
        assert_eq!(status.auth_configured, Some(true));
        let serialized = serde_json::to_string(&status).expect("serialize status");
        assert_eq!(
            serialized,
            r#"{"state":"enabled","kind":"socks5","target":"10.0.0.1:1080","authConfigured":true}"#
        );
        assert!(!serialized.contains("proxy-user-fixture"), "{serialized}");
        assert!(!serialized.contains("proxy-pass-fixture"), "{serialized}");

        let anonymous = parse_proxy_mode(Some(&json!({
            "enabled": true, "type": "http", "host": "::1", "port": 8080
        })));
        let status = diagnostics_status_for_mode(&anonymous);
        assert_eq!(status.kind, Some("http"));
        assert_eq!(status.target.as_deref(), Some("[::1]:8080"));
        assert_eq!(status.auth_configured, Some(false));

        assert_eq!(
            serde_json::to_string(&diagnostics_status_for_mode(&ProxyMode::Disabled))
                .expect("serialize disabled"),
            r#"{"state":"disabled"}"#
        );

        // 无效配置即使带凭据，状态里也只有原因文本。
        let invalid = parse_proxy_mode(Some(&json!({
            "enabled": true, "type": "http", "host": "bad host/@", "port": 8080,
            "username": "proxy-user-fixture", "password": "proxy-pass-fixture"
        })));
        let status = diagnostics_status_for_mode(&invalid);
        assert_eq!(status.state, "invalid");
        assert!(status.reason.as_deref().is_some_and(|reason| !reason.is_empty()));
        let serialized = serde_json::to_string(&status).expect("serialize invalid");
        assert!(!serialized.contains("proxy-user-fixture"), "{serialized}");
        assert!(!serialized.contains("proxy-pass-fixture"), "{serialized}");
        assert!(!serialized.contains("target"), "{serialized}");
    }

    #[test]
    fn current_proxy_url_reflects_mode() {
        set_config(None);
        assert_eq!(current_proxy_url().expect("disabled proxy url"), None);

        set_config(Some(&json!({
            "enabled": true, "type": "http", "host": "proxy.local", "port": 8080
        })));
        assert_eq!(
            current_proxy_url()
                .expect("enabled proxy url")
                .map(|url| url.to_string()),
            Some("http://proxy.local:8080/".to_string())
        );

        set_config(Some(&json!({
            "enabled": true, "type": "http", "host": "bad host/@", "port": 8080
        })));
        assert!(current_proxy_url().is_err());

        set_config(None);
        // K-brain 取值与上面共用同一全局状态，放在同一个测试里避免并行测试互相覆盖。
        assert_eq!(kbrain_proxy_value(), "direct");

        set_config(Some(&json!({
            "enabled": false, "type": "http", "host": "proxy.local", "port": 8080
        })));
        assert_eq!(kbrain_proxy_value(), "direct");

        set_config(Some(&json!({
            "enabled": true, "type": "socks5", "host": "proxy.local", "port": 1080,
            "username": "u@x", "password": "p:w"
        })));
        assert_eq!(
            kbrain_proxy_value(),
            "socks5h://u%40x:p%3Aw@proxy.local:1080"
        );

        set_config(Some(&json!({
            "enabled": true, "type": "http", "host": "bad host/@", "port": 8080
        })));
        assert_eq!(kbrain_proxy_value(), "invalid");

        // reset so other tests in this module observe the default disabled state
        set_config(None);
    }
}
