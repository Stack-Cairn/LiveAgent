fn load_system(conn: &Connection) -> Result<Option<Value>, String> {
    let mut stmt = conn
        .prepare(SYSTEM_SETTINGS_SELECT_SQL)
        .map_err(|e| format!("准备读取 {SYSTEM_SETTINGS_TABLE} 失败：{e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("读取 {SYSTEM_SETTINGS_TABLE} 失败：{e}"))?;

    let mut system = Map::new();
    for row in rows {
        let (setting_key, payload_json) =
            row.map_err(|e| format!("读取 {SYSTEM_SETTINGS_TABLE} 行失败：{e}"))?;
        system.insert(
            setting_key,
            parse_json(&payload_json, SYSTEM_SETTINGS_TABLE)?,
        );
    }

    if system.is_empty() {
        Ok(None)
    } else {
        Ok(Some(Value::Object(system)))
    }
}

fn positive_number_value(value: Option<&Value>) -> Option<Value> {
    match value {
        Some(Value::Number(number)) if number.as_f64().is_some_and(|value| value > 0.0) => {
            Some(Value::Number(number.clone()))
        }
        _ => None,
    }
}

fn default_workspace_project_value(
    default_workdir: &str,
    existing_default_project: Option<&Map<String, Value>>,
) -> Value {
    let mut project = Map::new();
    project.insert(
        "id".to_string(),
        Value::String(DEFAULT_WORKSPACE_PROJECT_ID.to_string()),
    );
    project.insert(
        "name".to_string(),
        Value::String(DEFAULT_WORKSPACE_PROJECT_NAME.to_string()),
    );
    project.insert(
        "path".to_string(),
        Value::String(default_workdir.to_string()),
    );
    project.insert("kind".to_string(), Value::String("managed".to_string()));
    project.insert("createdAt".to_string(), json!(1));
    project.insert("updatedAt".to_string(), json!(1));

    if existing_default_project
        .and_then(|project| project.get("isPinned"))
        .and_then(Value::as_bool)
        == Some(true)
    {
        project.insert("isPinned".to_string(), Value::Bool(true));
        project.insert(
            "pinnedAt".to_string(),
            existing_default_project
                .and_then(|project| positive_number_value(project.get("pinnedAt")))
                .or_else(|| {
                    existing_default_project
                        .and_then(|project| positive_number_value(project.get("updatedAt")))
                })
                .unwrap_or_else(|| json!(1)),
        );
    }

    Value::Object(project)
}

fn normalize_workspace_projects_value(raw: Option<&Value>, default_workdir: &str) -> Value {
    let default_path = default_workdir.trim();
    let existing_default_project = match raw {
        Some(Value::Array(existing)) => existing.iter().find_map(|item| {
            let obj = item.as_object()?;
            let id = obj
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default();
            let path = obj
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default();
            if id == DEFAULT_WORKSPACE_PROJECT_ID || path == default_path {
                Some(obj)
            } else {
                None
            }
        }),
        _ => None,
    };
    let mut projects = vec![default_workspace_project_value(
        default_workdir,
        existing_default_project,
    )];
    if let Some(Value::Array(existing)) = raw {
        let mut seen_paths = HashSet::new();
        seen_paths.insert(default_path.to_string());
        for item in existing {
            let Some(obj) = item.as_object() else {
                continue;
            };
            let id = obj
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default();
            let path = obj
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default();
            if path.is_empty() || id == DEFAULT_WORKSPACE_PROJECT_ID || path == default_path {
                continue;
            }
            if !seen_paths.insert(path.to_string()) {
                continue;
            }
            projects.push(Value::Object(obj.clone()));
        }
    }
    Value::Array(projects)
}

fn normalize_hidden_workspace_project_paths(raw: Option<&Value>, default_workdir: &str) -> Value {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Some(Value::Array(items)) = raw {
        for item in items {
            let Some(path) = item.as_str().map(str::trim).filter(|path| !path.is_empty()) else {
                continue;
            };
            if path == default_workdir || !seen.insert(path.to_string()) {
                continue;
            }
            out.push(Value::String(path.to_string()));
        }
    }
    Value::Array(out)
}

fn normalize_missing_workspace_project_paths(raw: Option<&Value>) -> Value {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Some(Value::Array(items)) = raw {
        for item in items {
            let Some(path) = item.as_str().map(str::trim).filter(|path| !path.is_empty()) else {
                continue;
            };
            if !seen.insert(path.to_string()) {
                continue;
            }
            out.push(Value::String(path.to_string()));
        }
    }
    Value::Array(out)
}

fn normalize_archived_workspace_project_paths(raw: Option<&Value>) -> Value {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Some(Value::Array(items)) = raw {
        for item in items {
            let Some(path) = item.as_str().map(str::trim).filter(|path| !path.is_empty()) else {
                continue;
            };
            if !seen.insert(path.to_string()) {
                continue;
            }
            out.push(Value::String(path.to_string()));
        }
    }
    Value::Array(out)
}

fn normalize_workspace_resource_ids(raw: Option<&Value>) -> Value {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Some(Value::Array(items)) = raw {
        for item in items {
            let Some(id) = item.as_str().map(str::trim).filter(|id| !id.is_empty()) else {
                continue;
            };
            if seen.insert(id.to_string()) {
                out.push(Value::String(id.to_string()));
            }
            if out.len() >= 256 {
                break;
            }
        }
    }
    Value::Array(out)
}

const WORKSPACE_RESOURCE_TOMBSTONE_TTL_MS: u64 = 90 * 24 * 60 * 60 * 1000;
const MAX_WORKSPACE_RESOURCE_SETTINGS: usize = 256;

fn normalize_workspace_resource_settings(raw: Option<&Value>) -> Value {
    let Some(Value::Object(items)) = raw else {
        return Value::Object(Map::new());
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    let mut normalized_by_path = Map::new();
    for (raw_path_key, raw_entry) in items {
        let path_key = normalize_project_path_key(raw_path_key);
        if path_key.is_empty() {
            continue;
        }
        let Some(entry) = raw_entry.as_object() else {
            continue;
        };
        let mode = match entry.get("mode").and_then(Value::as_str) {
            Some("custom") => "custom",
            Some("off") => "off",
            _ => "inherit",
        };
        let state_version = entry
            .get("stateVersion")
            .and_then(Value::as_u64)
            .filter(|value| *value > 0)
            .unwrap_or(1);
        let writer_id = entry
            .get("writerId")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default()
            .chars()
            .take(64)
            .collect::<String>();
        let updated_at = entry
            .get("updatedAt")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let project_prompt = entry
            .get("projectPrompt")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default();
        let project_prompt_strategy = match entry
            .get("projectPromptStrategy")
            .and_then(Value::as_str)
        {
            Some("replace") => "replace",
            _ => "append",
        };
        if mode == "inherit"
            && project_prompt.is_empty()
            && updated_at > 0
            && now.saturating_sub(updated_at) > WORKSPACE_RESOURCE_TOMBSTONE_TTL_MS
        {
            continue;
        }
        normalized_by_path.insert(
            path_key,
            json!({
                "mode": mode,
                "skillNames": if mode == "custom" {
                    normalize_workspace_resource_ids(entry.get("skillNames"))
                } else {
                    Value::Array(Vec::new())
                },
                "mcpServerIds": if mode == "custom" {
                    normalize_workspace_resource_ids(entry.get("mcpServerIds"))
                } else {
                    Value::Array(Vec::new())
                },
                "projectPrompt": project_prompt,
                "projectPromptStrategy": project_prompt_strategy,
                "stateVersion": state_version,
                "writerId": writer_id,
                "updatedAt": updated_at,
            }),
        );
    }
    let mut normalized_entries = normalized_by_path.into_iter().collect::<Vec<_>>();
    normalized_entries.sort_by(|(path_a, entry_a), (path_b, entry_b)| {
        let entry_active = |entry: &Value| {
            entry["mode"] != "inherit"
                || entry["projectPrompt"]
                    .as_str()
                    .is_some_and(|prompt| !prompt.is_empty())
        };
        let active_a = entry_active(entry_a);
        let active_b = entry_active(entry_b);
        active_b
            .cmp(&active_a)
            .then_with(|| {
                entry_b["updatedAt"]
                    .as_u64()
                    .unwrap_or(0)
                    .cmp(&entry_a["updatedAt"].as_u64().unwrap_or(0))
            })
            .then_with(|| {
                entry_b["stateVersion"]
                    .as_u64()
                    .unwrap_or(0)
                    .cmp(&entry_a["stateVersion"].as_u64().unwrap_or(0))
            })
            .then_with(|| path_a.chars().cmp(path_b.chars()))
    });
    normalized_entries.truncate(MAX_WORKSPACE_RESOURCE_SETTINGS);
    let mut out = Map::new();
    for (path_key, entry) in normalized_entries {
        out.insert(path_key, entry);
    }
    Value::Object(out)
}

fn normalize_system_proxy_value(raw: Option<&Value>) -> Value {
    let obj = match raw {
        Some(Value::Object(map)) => map.clone(),
        _ => Map::new(),
    };
    let proxy_type = match obj.get("type").and_then(Value::as_str) {
        Some("socks5") => "socks5",
        _ => "http",
    };
    let host = obj
        .get("host")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let port = obj
        .get("port")
        .and_then(Value::as_u64)
        .filter(|port| (1..=65535).contains(port))
        .unwrap_or(0);
    let username = obj
        .get("username")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    let password = obj.get("password").and_then(Value::as_str).unwrap_or_default();
    let password_configured = !password.trim().is_empty()
        || obj
            .get("passwordConfigured")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    json!({
        "enabled": obj.get("enabled").and_then(Value::as_bool).unwrap_or(false),
        "type": proxy_type,
        "host": host,
        "port": port,
        "username": username,
        "password": password,
        "passwordConfigured": password_configured,
    })
}

fn system_value_with_defaults(raw: Option<Value>, default_workdir: &str) -> Value {
    let mut system = match raw {
        Some(Value::Object(system)) => system,
        _ => Map::new(),
    };
    // No stored system settings at all means a fresh install.
    let fresh_install = system.is_empty();

    let execution_mode = system
        .get(SYSTEM_EXECUTION_MODE_KEY)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if execution_mode.is_empty() {
        system.insert(
            SYSTEM_EXECUTION_MODE_KEY.to_string(),
            Value::String("tools".to_string()),
        );
    }

    let workdir = system
        .get(SYSTEM_WORKDIR_KEY)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if workdir.is_empty() {
        system.insert(
            SYSTEM_WORKDIR_KEY.to_string(),
            Value::String(default_workdir.to_string()),
        );
    }

    system.insert(
        SYSTEM_WORKSPACE_PROJECTS_KEY.to_string(),
        normalize_workspace_projects_value(
            system.get(SYSTEM_WORKSPACE_PROJECTS_KEY),
            default_workdir,
        ),
    );
    let requested_active_project_id = system
        .get(SYSTEM_ACTIVE_WORKSPACE_PROJECT_ID_KEY)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_WORKSPACE_PROJECT_ID)
        .to_string();
    let active_exists = system
        .get(SYSTEM_WORKSPACE_PROJECTS_KEY)
        .and_then(Value::as_array)
        .is_some_and(|projects| {
            projects.iter().any(|project| {
                project
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| id == requested_active_project_id)
            })
        });
    let active_project_id = if active_exists {
        requested_active_project_id
    } else {
        DEFAULT_WORKSPACE_PROJECT_ID.to_string()
    };
    let active_project_workdir = system
        .get(SYSTEM_WORKSPACE_PROJECTS_KEY)
        .and_then(Value::as_array)
        .and_then(|projects| {
            projects.iter().find_map(|project| {
                let id = project.get("id").and_then(Value::as_str)?;
                if id != active_project_id {
                    return None;
                }
                project
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|path| !path.is_empty())
                    .map(ToString::to_string)
            })
        })
        .unwrap_or_else(|| default_workdir.to_string());
    system.insert(
        SYSTEM_ACTIVE_WORKSPACE_PROJECT_ID_KEY.to_string(),
        Value::String(active_project_id),
    );
    let execution_mode = system
        .get(SYSTEM_EXECUTION_MODE_KEY)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("tools");
    if execution_mode != "text" {
        system.insert(
            SYSTEM_WORKDIR_KEY.to_string(),
            Value::String(active_project_workdir),
        );
    }
    system.insert(
        SYSTEM_HIDDEN_WORKSPACE_PROJECT_PATHS_KEY.to_string(),
        normalize_hidden_workspace_project_paths(
            system.get(SYSTEM_HIDDEN_WORKSPACE_PROJECT_PATHS_KEY),
            default_workdir,
        ),
    );
    system.insert(
        SYSTEM_MISSING_WORKSPACE_PROJECT_PATHS_KEY.to_string(),
        normalize_missing_workspace_project_paths(
            system.get(SYSTEM_MISSING_WORKSPACE_PROJECT_PATHS_KEY),
        ),
    );
    system.insert(
        SYSTEM_ARCHIVED_WORKSPACE_PROJECT_PATHS_KEY.to_string(),
        normalize_archived_workspace_project_paths(
            system.get(SYSTEM_ARCHIVED_WORKSPACE_PROJECT_PATHS_KEY),
        ),
    );
    system.insert(
        SYSTEM_WORKSPACE_RESOURCE_SETTINGS_KEY.to_string(),
        normalize_workspace_resource_settings(system.get(SYSTEM_WORKSPACE_RESOURCE_SETTINGS_KEY)),
    );
    system.insert(
        SYSTEM_SYSTEM_PROXY_KEY.to_string(),
        normalize_system_proxy_value(system.get(SYSTEM_SYSTEM_PROXY_KEY)),
    );
    let command_safety_mode = match system.get(SYSTEM_COMMAND_SAFETY_MODE_KEY) {
        None if fresh_install => Value::String(COMMAND_SAFETY_MODE_NEW_INSTALL_DEFAULT.to_string()),
        raw => normalize_command_safety_mode_value(raw),
    };
    system.insert(SYSTEM_COMMAND_SAFETY_MODE_KEY.to_string(), command_safety_mode);
    // 缺省 false：安全侧的开关，任何非 true 的值（缺失、null、字符串）
    // 都收敛成「不允许自指」。
    system.insert(
        SYSTEM_CUA_ALLOW_SELF_TARGETING_KEY.to_string(),
        Value::Bool(
            system
                .get(SYSTEM_CUA_ALLOW_SELF_TARGETING_KEY)
                .and_then(Value::as_bool)
                .unwrap_or(false),
        ),
    );
    system.insert(
        SYSTEM_BROWSER_AUTOMATION_MODE_KEY.to_string(),
        normalize_browser_automation_mode_value(system.get(SYSTEM_BROWSER_AUTOMATION_MODE_KEY)),
    );
    system.insert(
        SYSTEM_DEFAULT_TIME_ZONE_KEY.to_string(),
        normalize_default_time_zone_value(system.get(SYSTEM_DEFAULT_TIME_ZONE_KEY)),
    );
    // Optional: stored only once the user changed it; the frontend defaults to 5.
    if let Some(limit) = system.get(SYSTEM_CHILD_SESSION_LIMIT_KEY) {
        let limit = normalize_child_session_limit_value(Some(limit));
        system.insert(SYSTEM_CHILD_SESSION_LIMIT_KEY.to_string(), limit);
    }
    // 派生只读键:无论调用方传入什么都不采信,由 load_system_with_defaults 重新注入。
    system.remove(SYSTEM_RESOLVED_TIME_ZONE_KEY);

    Value::Object(system)
}

/// Child session limit: a positive integer (number or numeric string) clamped to 1..=20; anything
/// else is the default 5. Same rule as the frontend normalizeChildSessionLimit.
fn normalize_child_session_limit_value(raw: Option<&Value>) -> Value {
    let numeric = match raw {
        Some(Value::Number(number)) => number.as_f64(),
        Some(Value::String(text)) => text.trim().parse::<f64>().ok(),
        _ => None,
    };
    let limit = numeric
        .filter(|value| value.is_finite() && value.floor() > 0.0)
        .map(|value| value.floor().min(20.0) as i64)
        .unwrap_or(5);
    Value::from(limit.max(1))
}

/// 默认时区:非字符串 / 空串 / chrono_tz 无法解析的名字一律收敛为 ""(自动)。
fn normalize_default_time_zone_value(raw: Option<&Value>) -> Value {
    let text = raw
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if !text.is_empty() && text.parse::<chrono_tz::Tz>().is_ok() {
        Value::String(text.to_string())
    } else {
        Value::String(String::new())
    }
}

/// 桌面端 OS 时区(IANA 名);取不到或 chrono_tz 无法解析时回退 "UTC"。
pub(crate) fn os_time_zone() -> String {
    match iana_time_zone::get_timezone() {
        Ok(name) if name.parse::<chrono_tz::Tz>().is_ok() => name,
        Ok(name) => {
            eprintln!("[settings] OS time zone {name:?} is not a known IANA zone; using UTC");
            "UTC".to_string()
        }
        Err(_) => "UTC".to_string(),
    }
}

/// 全局有效时区的唯一权威来源:设置值合法 → 设置值;否则 OS 时区;否则 "UTC"。
/// 配置库打不开时同样回退 OS 时区,不阻断调用方。
pub(crate) fn load_runtime_default_time_zone() -> String {
    let configured = open_db()
        .and_then(|conn| load_system(&conn))
        .ok()
        .flatten()
        .and_then(|value| {
            value
                .get(SYSTEM_DEFAULT_TIME_ZONE_KEY)
                .and_then(Value::as_str)
                .map(str::to_string)
        });
    resolve_default_time_zone(configured.as_deref())
}

/// 纯函数:按「设置值 → OS → UTC」的优先级得出有效时区名。
fn resolve_default_time_zone(configured: Option<&str>) -> String {
    match normalize_default_time_zone_value(
        configured.map(|v| Value::String(v.to_string())).as_ref(),
    ) {
        Value::String(zone) if !zone.is_empty() => zone,
        _ => os_time_zone(),
    }
}

/// 有效时区的 chrono_tz 形态;解析失败(理论上不会发生)回退 UTC。
/// 高频调用方(记忆索引逐文件计算日期锚点等)使用的短时缓存,避免每次都读配置库。
/// 保存系统设置时调用 `invalidate_default_tz_cache` 立即失效。
static DEFAULT_TZ_CACHE: std::sync::Mutex<Option<(std::time::Instant, chrono_tz::Tz)>> =
    std::sync::Mutex::new(None);
const DEFAULT_TZ_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(5);

pub(crate) fn runtime_default_tz() -> chrono_tz::Tz {
    if let Ok(cache) = DEFAULT_TZ_CACHE.lock() {
        if let Some((at, tz)) = *cache {
            if at.elapsed() < DEFAULT_TZ_CACHE_TTL {
                return tz;
            }
        }
    }
    let tz = load_runtime_default_time_zone()
        .parse::<chrono_tz::Tz>()
        .unwrap_or(chrono_tz::Tz::UTC);
    if let Ok(mut cache) = DEFAULT_TZ_CACHE.lock() {
        *cache = Some((std::time::Instant::now(), tz));
    }
    tz
}

pub(crate) fn invalidate_default_tz_cache() {
    if let Ok(mut cache) = DEFAULT_TZ_CACHE.lock() {
        *cache = None;
    }
}

/// 浏览器接入模式的合法取值,与前端 BROWSER_AUTOMATION_MODES 一致。
const BROWSER_AUTOMATION_MODES: [&str; 3] = ["auto", "userProfile", "isolated"];

/// "auto" | "userProfile" | "isolated";缺失/空串/未知值一律回 "auto"。
/// 该设置是行为选择而非安全约束(登录态使用与否由 group:browser 审批把关),
/// 未知值无需 fail-closed,与前端 normalizeBrowserAutomationMode 同语义。
fn normalize_browser_automation_mode_value(raw: Option<&Value>) -> Value {
    let text = raw
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if BROWSER_AUTOMATION_MODES.contains(&text) {
        Value::String(text.to_string())
    } else {
        Value::String("auto".to_string())
    }
}

/// 命令安全模式的合法取值,与前端 COMMAND_SAFETY_MODES 一致。
const COMMAND_SAFETY_MODES: [&str; 7] = [
    "ask", "auto", "autoEdit", "always", "autoReview", "sandbox", "sandboxOffline",
];
/// 已有快照缺少该键时的默认值:保持旧版本的有效行为,不改变老用户的选择。
const COMMAND_SAFETY_MODE_DEFAULT: &str = "always";
/// 全新安装(尚无任何 system 设置)时的默认值:逐次询问,与前端 getDefaultSettings 一致。
const COMMAND_SAFETY_MODE_NEW_INSTALL_DEFAULT: &str = "ask";
/// 已下线的"完全访问"旧值,读取时迁移为"始终允许"。
const COMMAND_SAFETY_MODE_RETIRED_AUTO: &str = "auto";
/// 存在但无法识别时收敛到的最严格值(逐次人工放行)。
const COMMAND_SAFETY_MODE_FAIL_CLOSED: &str = "ask";

/// 保留受支持的权限模式，未知值收敛到 "ask"。
///
/// - 键缺失 / null / 空串:默认 "always"(旧快照的正常形态);全新安装由
///   `system_value_with_defaults` / `load_runtime_command_safety_mode` 改用 "ask"。
/// - 旧值 "auto"(已下线的"完全访问")迁移为 "always"(始终允许),随下次保存持久化。
/// - **存在但无法识别:收敛到最严格的 "ask"**(P2#6)。该设置全部意义在于约束,而
///   `save_system` 会先删除全部 system key 再按白名单重插,故此处的默认值不只是读取
///   期兜底,而是会被破坏性地持久化。未来新增的模式值、回退到旧版本、手改配置的
///   笔误若静默降级成最宽松的非 ask 值,等于悄悄放宽用户的约束选择;与 sandbox.rs
///   自述的 fail-closed 原则一致,一律向严格侧收敛并留下告警。
///
/// 与前端 normalizeCommandSafetyMode 保持同一套语义。
fn normalize_command_safety_mode_value(raw: Option<&Value>) -> Value {
    let Some(value) = raw.filter(|value| !value.is_null()) else {
        return Value::String(COMMAND_SAFETY_MODE_DEFAULT.to_string());
    };
    let Some(text) = value.as_str().map(str::trim) else {
        // 非字符串(类型损坏)同样是"存在但无法识别"。
        eprintln!(
            "[settings] non-string commandSafetyMode {value}; failing closed to \
\"{COMMAND_SAFETY_MODE_FAIL_CLOSED}\""
        );
        return Value::String(COMMAND_SAFETY_MODE_FAIL_CLOSED.to_string());
    };
    if text.is_empty() || text == COMMAND_SAFETY_MODE_RETIRED_AUTO {
        return Value::String(COMMAND_SAFETY_MODE_DEFAULT.to_string());
    }
    if COMMAND_SAFETY_MODES.contains(&text) {
        return Value::String(text.to_string());
    }
    eprintln!(
        "[settings] unrecognized commandSafetyMode {value}; failing closed to \
\"{COMMAND_SAFETY_MODE_FAIL_CLOSED}\""
    );
    Value::String(COMMAND_SAFETY_MODE_FAIL_CLOSED.to_string())
}

/// 沙箱下限的唯一权威来源(P2#3):后端自行回查持久化的 commandSafetyMode,不采信
/// 调用方(渲染进程 / 网关 / Cron 调度器)声明的布尔。与 `load_runtime_ssh_host`
/// 同一范式——服务端重新解析持久化配置,而不是信任请求参数。
///
/// 读取失败时返回 Err:调用方据此 fail-closed(报错),绝不静默降级成无沙箱执行。
pub(crate) fn load_runtime_command_safety_mode() -> Result<String, String> {
    let conn = open_db()?;
    let Some(system) = load_system(&conn)? else {
        return Ok(COMMAND_SAFETY_MODE_NEW_INSTALL_DEFAULT.to_string());
    };
    match normalize_command_safety_mode_value(system.get(SYSTEM_COMMAND_SAFETY_MODE_KEY)) {
        Value::String(mode) => Ok(mode),
        _ => Ok(COMMAND_SAFETY_MODE_FAIL_CLOSED.to_string()),
    }
}

/// Browser 工具运行期的浏览器接入模式。与 `load_runtime_command_safety_mode`
/// 同范式:后端回查持久化设置,不信任调用方参数;WebUI/网关调用自动同语义。
/// 读取失败回缺省 "auto"(该设置非安全约束,无需 fail-closed 阻断)。
pub(crate) fn load_runtime_browser_automation_mode() -> String {
    let mode = open_db()
        .and_then(|conn| load_system(&conn))
        .ok()
        .flatten()
        .and_then(|value| {
            value
                .get(SYSTEM_BROWSER_AUTOMATION_MODE_KEY)
                .and_then(Value::as_str)
                .map(str::to_string)
        });
    match normalize_browser_automation_mode_value(mode.map(Value::String).as_ref()) {
        Value::String(mode) => mode,
        _ => "auto".to_string(),
    }
}

fn load_system_with_defaults(conn: &Connection, default_workdir: &str) -> Result<Value, String> {
    let mut system = system_value_with_defaults(load_system(conn)?, default_workdir);
    if let Value::Object(map) = &mut system {
        // 注入「自动」档实际解析到的时区(桌面 OS 时区)。刻意不注入含设置值的有效
        // 时区:前端切回「自动」时若沿用旧快照,展示的会是上一次的手选值;有效时区
        // 由前端按 defaultTimeZone || resolvedTimeZone 自行得出,语义一致。
        map.insert(
            SYSTEM_RESOLVED_TIME_ZONE_KEY.to_string(),
            Value::String(os_time_zone()),
        );
    }
    Ok(system)
}
fn save_system(conn: &mut Connection, payload: Value) -> Result<(), String> {
    let default_workdir = default_project_workdir()?;
    save_system_with_default_workdir(conn, payload, &default_workdir)
}

fn save_system_with_default_workdir(
    conn: &mut Connection,
    payload: Value,
    default_workdir: &str,
) -> Result<(), String> {
    let system = match system_value_with_defaults(
        Some(Value::Object(expect_object(
            payload,
            "settings_save_system payload",
        )?)),
        default_workdir,
    ) {
        Value::Object(system) => system,
        _ => unreachable!(),
    };
    let updated_at = now_ms();
    let tx = conn
        .transaction()
        .map_err(|e| format!("开启 {SYSTEM_SETTINGS_TABLE} 事务失败：{e}"))?;
    tx.execute(SYSTEM_SETTINGS_DELETE_SQL, [])
        .map_err(|e| format!("清空 {SYSTEM_SETTINGS_TABLE} 失败：{e}"))?;

    for key in [
        SYSTEM_EXECUTION_MODE_KEY,
        SYSTEM_WORKDIR_KEY,
        SYSTEM_TOOL_POLICIES_KEY,
        SYSTEM_COMMAND_SAFETY_MODE_KEY,
        SYSTEM_BROWSER_AUTOMATION_MODE_KEY,
        SYSTEM_WORKSPACE_PROJECTS_KEY,
        SYSTEM_WORKSPACE_PROJECT_GROUPS_KEY,
        SYSTEM_ACTIVE_WORKSPACE_PROJECT_ID_KEY,
        SYSTEM_HIDDEN_WORKSPACE_PROJECT_PATHS_KEY,
        SYSTEM_MISSING_WORKSPACE_PROJECT_PATHS_KEY,
        SYSTEM_ARCHIVED_WORKSPACE_PROJECT_PATHS_KEY,
        SYSTEM_WORKSPACE_RESOURCE_SETTINGS_KEY,
        SYSTEM_SYSTEM_PROXY_KEY,
        SYSTEM_CUA_ALLOW_SELF_TARGETING_KEY,
        SYSTEM_DEFAULT_TIME_ZONE_KEY,
    ]
    .into_iter()
    .chain(
        [
            SYSTEM_WORKSPACE_PROJECT_ORDER_KEY,
            SYSTEM_SIDEBAR_PINNED_ORDER_KEY,
            SYSTEM_CHILD_SESSION_LIMIT_KEY,
        ]
        .into_iter()
        .filter(|key| system.contains_key(*key)),
    ) {
        let value = system.get(key).cloned().unwrap_or(Value::Null);
        tx.execute(
            SYSTEM_SETTINGS_INSERT_SQL,
            params![
                key,
                serialize_json(&value, SYSTEM_SETTINGS_TABLE)?,
                updated_at
            ],
        )
        .map_err(|e| format!("写入 {SYSTEM_SETTINGS_TABLE}.{key} 失败：{e}"))?;
    }

    tx.commit()
        .map_err(|e| format!("提交 {SYSTEM_SETTINGS_TABLE} 事务失败：{e}"))?;
    crate::services::webdav_auto_sync::mark_dirty();
    Ok(())
}

/// 把 DB 中的 systemProxy 配置刷进全局代理状态（shell env 注入与 reqwest 出网共用）。
fn refresh_system_proxy_state(conn: &Connection) -> Result<(), String> {
    let system = load_system(conn)?;
    crate::services::system_proxy::set_config(
        system
            .as_ref()
            .and_then(|value| value.get(SYSTEM_SYSTEM_PROXY_KEY)),
    );
    Ok(())
}

/// 启动时初始化系统代理状态；失败不阻断启动（调用方仅记录日志）。
pub fn initialize_system_proxy_from_db() -> Result<(), String> {
    let conn = open_db()?;
    refresh_system_proxy_state(&conn)
}

#[cfg(test)]
mod child_session_limit_tests {
    use super::*;

    fn open_memory_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory sqlite");
        initialize_schema(&conn).expect("initialize schema");
        conn
    }

    #[test]
    fn child_session_limit_is_clamped_with_default_five() {
        let read = |raw: Option<Value>| normalize_child_session_limit_value(raw.as_ref());
        assert_eq!(read(None), Value::from(5));
        assert_eq!(read(Some(Value::from(3))), Value::from(3));
        assert_eq!(read(Some(Value::from("12"))), Value::from(12));
        assert_eq!(read(Some(Value::from(99))), Value::from(20));
        assert_eq!(read(Some(Value::from(0))), Value::from(5));
        assert_eq!(read(Some(Value::from(-2))), Value::from(5));
        assert_eq!(read(Some(Value::from(2.7))), Value::from(2));
        assert_eq!(read(Some(Value::from("many"))), Value::from(5));
        assert_eq!(read(Some(Value::Bool(true))), Value::from(5));
    }

    #[test]
    fn child_session_limit_is_saved_only_when_set() {
        let mut conn = open_memory_db();
        save_system_with_default_workdir(&mut conn, json!({ "executionMode": "tools" }), "/tmp/p")
            .expect("save without a limit");
        let loaded = load_system(&conn).expect("load").expect("system");
        assert!(loaded.get(SYSTEM_CHILD_SESSION_LIMIT_KEY).is_none());
        let payload = json!({ "executionMode": "tools", "childSessionLimit": 40 });
        save_system_with_default_workdir(&mut conn, payload, "/tmp/p").expect("save with a limit");
        let loaded = load_system(&conn).expect("load").expect("system");
        assert_eq!(loaded.get(SYSTEM_CHILD_SESSION_LIMIT_KEY), Some(&Value::from(20)));
    }
}
