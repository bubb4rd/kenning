mod learn;
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use url::Url;

const LOCAL_HTTP_MAX_BYTES: usize = 16 * 1024 * 1024;
const MIN_WINDOW_ZOOM: f64 = 0.85;
const MAX_WINDOW_ZOOM: f64 = 1.5;

const KEYCHAIN_SERVICE: &str = "app.kenning.desktop";
const DETECT_TIMEOUT: Duration = Duration::from_secs(10);
const RUN_TIMEOUT: Duration = Duration::from_secs(120);
#[cfg(unix)]
const SHELL_PATH_TIMEOUT: Duration = Duration::from_secs(3);
static SANDBOX_COUNTER: AtomicU64 = AtomicU64::new(0);
#[cfg(unix)]
static LOGIN_SHELL_PATHS: OnceLock<Vec<PathBuf>> = OnceLock::new();

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
struct DetectedModel {
    id: String,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    meta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    aliases: Option<Vec<String>>,
}

#[derive(Serialize)]
struct BridgeStatus {
    available: bool,
    detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    models: Option<Vec<String>>,
    #[serde(rename = "detectedModels", skip_serializing_if = "Option::is_none")]
    detected_models: Option<Vec<DetectedModel>>,
}

impl BridgeStatus {
    fn unavailable(detail: impl Into<String>) -> Self {
        Self {
            available: false,
            detail: detail.into(),
            models: None,
            detected_models: None,
        }
    }

    fn available_plain(detail: impl Into<String>) -> Self {
        Self {
            available: true,
            detail: detail.into(),
            models: None,
            detected_models: None,
        }
    }

    fn available_with_models(detail: impl Into<String>, detected: Vec<DetectedModel>) -> Self {
        if detected.is_empty() {
            return Self::available_plain(detail);
        }
        let ids = detected.iter().map(|m| m.id.clone()).collect();
        Self {
            available: true,
            detail: detail.into(),
            models: Some(ids),
            detected_models: Some(detected),
        }
    }
}

struct SandboxDir {
    path: PathBuf,
}

impl SandboxDir {
    fn new(prefix: &str) -> Result<Self, String> {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let pid = std::process::id();
        let seq = SANDBOX_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("{prefix}-{pid}-{stamp}-{seq}"));
        fs::create_dir_all(&path).map_err(|e| e.to_string())?;
        Ok(Self { path })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for SandboxDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[cfg(unix)]
const SHELL_PATH_START: &str = "__KENNING_PATH_START__";
#[cfg(unix)]
const SHELL_PATH_END: &str = "__KENNING_PATH_END__";

#[cfg(unix)]
fn extract_marked_path(stdout: &str) -> Option<Vec<PathBuf>> {
    let start = stdout.find(SHELL_PATH_START)? + SHELL_PATH_START.len();
    let rest = &stdout[start..];
    let end = rest.find(SHELL_PATH_END)?;
    let raw = rest[..end].trim();
    if raw.is_empty() {
        return None;
    }
    let paths: Vec<PathBuf> = std::env::split_paths(raw)
        .filter(|p| !p.as_os_str().is_empty())
        .collect();
    if paths.is_empty() {
        None
    } else {
        Some(paths)
    }
}

#[cfg(unix)]
fn probe_login_shell_path() -> Vec<PathBuf> {
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".to_string()
            } else {
                "/bin/sh".to_string()
            }
        });
    let script = format!("printf '{SHELL_PATH_START}%s{SHELL_PATH_END}' \"$PATH\"");

    for args in [
        &["-l", "-i", "-c"][..],
        &["-l", "-c"][..],
    ] {
        let mut cmd = Command::new(&shell);
        cmd.stdin(Stdio::null()).args(args).arg(&script);
        if let Ok(out) = run_command_with_timeout(cmd, SHELL_PATH_TIMEOUT) {
            if let Some(paths) = extract_marked_path(&String::from_utf8_lossy(&out.stdout)) {
                return paths;
            }
        }
    }
    Vec::new()
}

#[cfg(unix)]
fn cached_login_shell_paths() -> &'static [PathBuf] {
    LOGIN_SHELL_PATHS
        .get_or_init(probe_login_shell_path)
        .as_slice()
}

#[cfg(unix)]
fn parse_semver_dir(name: &str) -> Option<(u64, u64, u64)> {
    let trimmed = name.trim().trim_start_matches('v');
    if trimmed.is_empty() {
        return None;
    }
    let mut parts = trimmed.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts
        .next()
        .map(|s| s.parse::<u64>())
        .transpose()
        .ok()?
        .unwrap_or(0);
    let patch = parts
        .next()
        .map(|s| s.parse::<u64>())
        .transpose()
        .ok()?
        .unwrap_or(0);
    Some((major, minor, patch))
}

#[cfg(unix)]
fn resolve_nvm_alias_target(nvm_dir: &Path, alias: &str) -> Option<String> {
    let mut current = alias.trim().to_string();
    for _ in 0..4 {
        if current.is_empty() {
            return None;
        }
        let alias_path = nvm_dir.join("alias").join(&current);
        if alias_path.is_file() {
            if let Ok(next) = fs::read_to_string(alias_path) {
                let next = next.trim().to_string();
                if !next.is_empty() && next != current {
                    current = next;
                    continue;
                }
            }
        }
        return Some(current);
    }
    Some(current)
}

#[cfg(unix)]
fn nvm_alias_matches_version(alias: &str, dir_name: &str) -> bool {
    let norm_alias = alias.trim().trim_start_matches('v');
    let norm_dir = dir_name.trim().trim_start_matches('v');
    if norm_alias.is_empty() || norm_dir.is_empty() {
        return false;
    }
    if norm_dir == norm_alias {
        return true;
    }
    norm_dir
        .strip_prefix(norm_alias)
        .map(|rest| rest.starts_with('.'))
        .unwrap_or(false)
}

#[cfg(unix)]
fn nvm_node_bin_dirs(nvm_dir: &Path) -> Vec<PathBuf> {
    let versions_dir = nvm_dir.join("versions").join("node");
    let Ok(entries) = fs::read_dir(&versions_dir) else {
        return Vec::new();
    };
    let mut versions: Vec<(String, (u64, u64, u64), PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let bin_dir = path.join("bin");
        if !bin_dir.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let key = parse_semver_dir(name).unwrap_or((0, 0, 0));
        versions.push((name.to_string(), key, bin_dir));
    }
    versions.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));

    if let Ok(default_raw) = fs::read_to_string(nvm_dir.join("alias").join("default")) {
        if let Some(target) = resolve_nvm_alias_target(nvm_dir, &default_raw) {
            if let Some(pos) = versions
                .iter()
                .position(|(name, _, _)| nvm_alias_matches_version(&target, name))
            {
                let preferred = versions.remove(pos);
                versions.insert(0, preferred);
            }
        }
    }

    versions.into_iter().map(|(_, _, bin)| bin).collect()
}

#[cfg(unix)]
fn build_augmented_paths(
    existing: Option<&std::ffi::OsStr>,
    shell_paths: &[PathBuf],
    home: Option<&Path>,
    nvm_dir: Option<&Path>,
) -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if !p.as_os_str().is_empty() && !paths.iter().any(|existing| existing == &p) {
            paths.push(p);
        }
    };

    if let Some(raw) = existing {
        for p in std::env::split_paths(raw) {
            push_unique(p);
        }
    }
    for p in shell_paths {
        push_unique(p.clone());
    }

    push_unique(PathBuf::from("/opt/homebrew/bin"));
    push_unique(PathBuf::from("/opt/homebrew/sbin"));
    push_unique(PathBuf::from("/usr/local/bin"));

    if let Some(home_path) = home {
        for rel in [
            ".local/bin",
            ".cargo/bin",
            ".volta/bin",
            ".bun/bin",
            ".local/share/mise/shims",
            ".asdf/shims",
            ".nodenv/shims",
            ".npm-global/bin",
            ".yarn/bin",
            ".local/share/pnpm",
            "Library/pnpm",
            ".local/share/fnm/aliases/default/bin",
            "Library/Application Support/fnm/aliases/default/bin",
        ] {
            push_unique(home_path.join(rel));
        }

        let effective_nvm = nvm_dir
            .map(PathBuf::from)
            .unwrap_or_else(|| home_path.join(".nvm"));
        for bin_dir in nvm_node_bin_dirs(&effective_nvm) {
            push_unique(bin_dir);
        }
    } else if let Some(explicit_nvm) = nvm_dir {
        for bin_dir in nvm_node_bin_dirs(explicit_nvm) {
            push_unique(bin_dir);
        }
    }

    paths
}

/// Builds an augmented PATH string so GUI-launched apps on macOS/Linux still find
/// CLI tools installed via Homebrew, Cargo, ~/.local/bin, nvm, fnm, volta, mise, or login shell.
fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
        .map(PathBuf::from)
}

fn augmented_path() -> Option<std::ffi::OsString> {
    #[cfg(unix)]
    {
        let existing = std::env::var_os("PATH");
        let home = user_home_dir();
        let nvm_dir = std::env::var_os("NVM_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let paths = build_augmented_paths(
            existing.as_deref(),
            cached_login_shell_paths(),
            home.as_deref(),
            nvm_dir.as_deref(),
        );
        std::env::join_paths(paths).ok()
    }
    #[cfg(not(unix))]
    {
        let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|p| std::env::split_paths(&p).collect())
            .unwrap_or_default();
        let mut extras = Vec::new();
        if let Some(appdata) = std::env::var_os("APPDATA").filter(|v| !v.is_empty()) {
            extras.push(PathBuf::from(appdata).join("npm"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
            extras.push(PathBuf::from(&local).join("Programs"));
            extras.push(PathBuf::from(local).join("Microsoft").join("WinGet").join("Links"));
        }
        if let Some(home) = user_home_dir() {
            extras.push(home.join(".cargo").join("bin"));
            extras.push(home.join(".local").join("bin"));
        }
        for dir in extras {
            if !dirs.iter().any(|d| d == &dir) && dir.is_dir() {
                dirs.push(dir);
            }
        }
        std::env::join_paths(dirs).ok()
    }
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn resolve_binary_on_path(bin: &str) -> Option<PathBuf> {
    let bin_path = Path::new(bin);
    if bin_path.components().count() > 1 {
        return is_executable_file(bin_path).then(|| bin_path.to_path_buf());
    }
    let path_var = augmented_path()?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            for ext in ["exe", "cmd", "bat"] {
                let win_candidate = dir.join(format!("{bin}.{ext}"));
                if is_executable_file(&win_candidate) {
                    return Some(win_candidate);
                }
            }
        }
    }
    None
}

fn command_with_path(bin: &str) -> Command {
    let resolved = resolve_binary_on_path(bin);
    let mut cmd = match resolved.as_deref() {
        Some(exe) => Command::new(exe),
        None => Command::new(bin),
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if let Some(path) = augmented_path() {
        // Put the resolved binary's directory first so `#!/usr/bin/env node` scripts
        // (such as nvm-installed CLIs) pick the matching sibling runtime.
        if let Some(parent) = resolved.as_deref().and_then(Path::parent) {
            let mut dirs: Vec<PathBuf> = vec![parent.to_path_buf()];
            for d in std::env::split_paths(&path) {
                if d != parent {
                    dirs.push(d);
                }
            }
            if let Ok(joined) = std::env::join_paths(dirs) {
                cmd.env("PATH", joined);
                return cmd;
            }
        }
        cmd.env("PATH", path);
    }
    cmd
}

const MAX_CMD_STDOUT_BYTES: usize = 16 * 1024 * 1024;
const MAX_CMD_STDERR_BYTES: usize = 64 * 1024;

fn read_pipe_capped(mut pipe: impl Read, max_bytes: usize) -> Vec<u8> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    while let Ok(n) = pipe.read(&mut chunk) {
        if n == 0 {
            break;
        }
        if buf.len() < max_bytes {
            let keep = (max_bytes - buf.len()).min(n);
            buf.extend_from_slice(&chunk[..keep]);
        }
    }
    buf
}

fn isolate_process_group(cmd: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(not(unix))]
    {
        let _ = cmd;
    }
}

fn kill_child_tree(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        let pgid = format!("-{}", child.id());
        let _ = Command::new("/bin/kill")
            .args(["-9", &pgid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

struct CommandOutput {
    status: ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

fn run_command_with_timeout(mut cmd: Command, timeout: Duration) -> Result<CommandOutput, String> {
    isolate_process_group(&mut cmd);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;

    let stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture stdout".to_string())?;
    let stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to capture stderr".to_string())?;

    let stdout_handle = thread::spawn(move || read_pipe_capped(stdout_pipe, MAX_CMD_STDOUT_BYTES));
    let stderr_handle = thread::spawn(move || read_pipe_capped(stderr_pipe, MAX_CMD_STDERR_BYTES));

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    kill_child_tree(&mut child);
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(format!(
                        "Command timed out after {} seconds",
                        timeout.as_secs()
                    ));
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                kill_child_tree(&mut child);
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(e.to_string());
            }
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();
    Ok(CommandOutput {
        status,
        stdout,
        stderr,
    })
}

fn validate_secret_key(provider_id: &str) -> Result<(), String> {
    if provider_id.is_empty()
        || !provider_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("invalid provider id".into());
    }
    Ok(())
}

#[tauri::command]
fn store_api_key(provider_id: String, secret: String) -> Result<(), String> {
    validate_secret_key(&provider_id)?;
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &provider_id).map_err(|e| e.to_string())?;
    entry.set_password(&secret).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_api_key(provider_id: String) -> Result<Option<String>, String> {
    validate_secret_key(&provider_id)?;
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &provider_id).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(val) => Ok(Some(val)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn delete_api_key(provider_id: String) -> Result<(), String> {
    validate_secret_key(&provider_id)?;
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &provider_id).map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

fn binary_on_path(bin: &str) -> bool {
    resolve_binary_on_path(bin).is_some()
}

fn resolve_antigravity_bin() -> &'static str {
    if binary_on_path("agy") {
        "agy"
    } else if binary_on_path("antigravity") {
        "antigravity"
    } else {
        "agy"
    }
}

fn parse_claude_model_catalog(
    raw_json: &str,
    configured_default: Option<&str>,
) -> Vec<DetectedModel> {
    let Ok(root) = serde_json::from_str::<Value>(raw_json) else {
        return Vec::new();
    };
    let Some(models) = root
        .pointer("/catalog/config/models")
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };

    let main_entries: Vec<&Value> = models
        .iter()
        .filter(|m| m.get("section").and_then(|v| v.as_str()) == Some("main"))
        .collect();
    let selected: Vec<&Value> = if main_entries.is_empty() {
        models.iter().collect()
    } else {
        main_entries
    };

    let default_lower = configured_default
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let mut out = Vec::new();
    let mut matched_default = false;
    for item in selected {
        let Some(id) = item.get("id").and_then(|v| v.as_str()).map(str::trim) else {
            continue;
        };
        if id.is_empty() {
            continue;
        }
        let raw_name = item
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id);
        let label = if raw_name.to_lowercase().starts_with("claude") {
            raw_name.to_string()
        } else {
            format!("Claude {raw_name}")
        };
        let family = item
            .pointer("/runtime/family")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty());

        let meta = match family.as_deref() {
            Some("sonnet") => Some("Anthropic, Balanced".to_string()),
            Some("opus") => Some("Anthropic, Reasoning".to_string()),
            Some("haiku") => Some("Anthropic, Fast".to_string()),
            Some("fable") => Some("Anthropic, Frontier".to_string()),
            _ => Some("Anthropic".to_string()),
        };

        let mut aliases: Vec<String> = Vec::new();
        if let Some(ref fam) = family {
            aliases.push(fam.clone());
        }
        if let Some(ref def) = default_lower {
            if id.eq_ignore_ascii_case(def) || family.as_deref() == Some(def.as_str()) {
                aliases.push("default".to_string());
                matched_default = true;
            }
        }

        out.push(DetectedModel {
            id: id.to_string(),
            label,
            meta,
            aliases: if aliases.is_empty() {
                None
            } else {
                Some(aliases)
            },
        });
    }

    if !matched_default && !out.is_empty() {
        let target_idx = out
            .iter()
            .position(|m| {
                m.aliases
                    .as_ref()
                    .map(|a| a.iter().any(|x| x == "sonnet"))
                    .unwrap_or(false)
            })
            .unwrap_or(0);
        out[target_idx]
            .aliases
            .get_or_insert_with(Vec::new)
            .push("default".to_string());
    }

    out
}

fn detect_claude_cli_models() -> Vec<DetectedModel> {
    let Some(home) = user_home_dir() else {
        return Vec::new();
    };
    let claude_dir = home.join(".claude");
    let configured_default = fs::read_to_string(claude_dir.join("settings.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.get("model").and_then(|m| m.as_str()).map(str::to_string));

    let catalog_dir = claude_dir.join("cache").join("model-catalog");
    let Ok(entries) = fs::read_dir(&catalog_dir) else {
        return Vec::new();
    };
    let mut newest: Option<(SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.ends_with("-cc.json") || name.ends_with(".badges.json") {
            continue;
        }
        let mtime = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(UNIX_EPOCH);
        if newest.as_ref().map(|(t, _)| mtime >= *t).unwrap_or(true) {
            newest = Some((mtime, path));
        }
    }
    let Some((_, catalog_path)) = newest else {
        return Vec::new();
    };
    let Ok(raw) = fs::read_to_string(catalog_path) else {
        return Vec::new();
    };
    parse_claude_model_catalog(&raw, configured_default.as_deref())
}

fn parse_codex_config_model(raw_toml: &str) -> Option<String> {
    for line in raw_toml.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        // Only inspect top-level keys before the first [section] table.
        if trimmed.starts_with('[') {
            break;
        }
        if let Some(rest) = trimmed.strip_prefix("model") {
            let rest = rest.trim_start();
            if let Some(val) = rest.strip_prefix('=') {
                let val = val.trim();
                let cleaned = val
                    .trim_matches('"')
                    .trim_matches('\'')
                    .trim();
                if !cleaned.is_empty() {
                    return Some(cleaned.to_string());
                }
            }
        }
    }
    None
}

fn parse_codex_models_cache(
    raw_json: &str,
    configured_default: Option<&str>,
) -> Vec<DetectedModel> {
    let Ok(root) = serde_json::from_str::<Value>(raw_json) else {
        return Vec::new();
    };
    let Some(models) = root.get("models").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    let mut listed: Vec<(u64, &Value)> = models
        .iter()
        .filter(|m| m.get("visibility").and_then(|v| v.as_str()) == Some("list"))
        .map(|m| {
            let prio = m.get("priority").and_then(|v| v.as_u64()).unwrap_or(u64::MAX);
            (prio, m)
        })
        .collect();
    if listed.is_empty() {
        listed = models
            .iter()
            .filter(|m| {
                m.get("supported_in_api")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
            })
            .map(|m| {
                let prio = m.get("priority").and_then(|v| v.as_u64()).unwrap_or(u64::MAX);
                (prio, m)
            })
            .collect();
    }
    listed.sort_by_key(|(prio, _)| *prio);

    let default_lower = configured_default
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let mut out = Vec::new();
    let mut matched_default = false;
    for (idx, (_, item)) in listed.into_iter().enumerate() {
        let Some(slug) = item.get("slug").and_then(|v| v.as_str()).map(str::trim) else {
            continue;
        };
        if slug.is_empty() {
            continue;
        }
        let label = item
            .get("display_name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(slug)
            .to_string();
        let meta = match idx {
            0 => Some("OpenAI, Reasoning".to_string()),
            1 => Some("OpenAI, Balanced".to_string()),
            _ => Some("OpenAI, Codex".to_string()),
        };
        let is_default = default_lower
            .as_deref()
            .map(|d| slug.eq_ignore_ascii_case(d))
            .unwrap_or(false);
        if is_default {
            matched_default = true;
        }
        out.push(DetectedModel {
            id: slug.to_string(),
            label,
            meta,
            aliases: if is_default {
                Some(vec!["default".to_string()])
            } else {
                None
            },
        });
    }

    if !matched_default && !out.is_empty() {
        out[0].aliases = Some(vec!["default".to_string()]);
    }
    out
}

fn detect_codex_cli_models() -> Vec<DetectedModel> {
    let Some(home) = user_home_dir() else {
        return Vec::new();
    };
    let codex_dir = home.join(".codex");
    let configured_default = fs::read_to_string(codex_dir.join("config.toml"))
        .ok()
        .and_then(|raw| parse_codex_config_model(&raw));
    let Ok(raw) = fs::read_to_string(codex_dir.join("models_cache.json")) else {
        return Vec::new();
    };
    parse_codex_models_cache(&raw, configured_default.as_deref())
}

fn parse_antigravity_models(stdout: &str) -> Vec<DetectedModel> {
    let mut out = Vec::new();
    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with("Fetching") {
            continue;
        }
        let split_pair: Option<(&str, &str)> = if let Some((left, right)) = line.split_once('\t') {
            Some((left.trim(), right.trim()))
        } else if let Some(idx) = line.find("  ") {
            let (left, right) = line.split_at(idx);
            Some((left.trim(), right.trim()))
        } else {
            None
        };
        let Some((id, label)) = split_pair else {
            continue;
        };
        if sanitize_cli_model(Some(id)).ok().flatten().is_none() {
            continue;
        }
        let display = if label.is_empty() { id } else { label };
        let lower_id = id.to_lowercase();
        let lower_label = display.to_lowercase();
        let meta = if lower_id.starts_with("gemini") {
            if lower_label.contains("(xhigh)") || lower_label.contains("(high)") {
                "Google, Reasoning"
            } else if lower_label.contains("(medium)") {
                "Google, Balanced"
            } else if lower_label.contains("(low)") {
                "Google, Fast"
            } else {
                "Google, Antigravity"
            }
        } else if lower_id.starts_with("claude") {
            "Anthropic, via Antigravity"
        } else {
            "Google, Antigravity"
        };

        out.push(DetectedModel {
            id: id.to_string(),
            label: display.to_string(),
            meta: Some(meta.to_string()),
            aliases: None,
        });
    }

    if !out.is_empty() {
        let default_idx = out
            .iter()
            .position(|m| m.id.to_lowercase().starts_with("gemini"))
            .unwrap_or(0);
        out[default_idx].aliases = Some(vec!["default".to_string()]);
    }
    out
}

fn detect_antigravity_cli_models(bin: &str) -> Vec<DetectedModel> {
    let mut cmd = command_with_path(bin);
    cmd.stdin(Stdio::null()).arg("models");
    match run_command_with_timeout(cmd, DETECT_TIMEOUT) {
        Ok(out) if out.status.success() => {
            parse_antigravity_models(&String::from_utf8_lossy(&out.stdout))
        }
        _ => Vec::new(),
    }
}

/// Checks only whether the user's own official CLI binary is installed. Never touches tokens.
#[tauri::command]
async fn detect_cli_bridge(provider: String) -> BridgeStatus {
    tauri::async_runtime::spawn_blocking(move || detect_cli_bridge_sync(&provider))
        .await
        .unwrap_or_else(|e| BridgeStatus::unavailable(format!("CLI detection task failed: {e}")))
}

fn detect_cli_bridge_sync(provider: &str) -> BridgeStatus {
    let bin = match provider {
        "claude-cli" => "claude",
        "codex-cli" => "codex",
        "antigravity-cli" => resolve_antigravity_bin(),
        _ => return BridgeStatus::unavailable("Unsupported CLI bridge provider"),
    };

    let mut cmd = command_with_path(bin);
    cmd.stdin(Stdio::null()).arg("--version");
    match run_command_with_timeout(cmd, DETECT_TIMEOUT) {
        Ok(out) if out.status.success() => {
            let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let version_label = if ver.is_empty() {
                format!("{bin} installed")
            } else if ver.to_lowercase().contains(bin) {
                ver
            } else {
                format!("{bin} {ver}")
            };
            let detected_models = match provider {
                "claude-cli" => detect_claude_cli_models(),
                "codex-cli" => detect_codex_cli_models(),
                "antigravity-cli" => detect_antigravity_cli_models(bin),
                _ => Vec::new(),
            };
            BridgeStatus::available_with_models(version_label, detected_models)
        }
        Ok(_) => BridgeStatus::unavailable(format!("{bin} found but returned non-zero status")),
        Err(err) if err.contains("timed out") => {
            BridgeStatus::unavailable(format!("{bin} --version timed out"))
        }
        Err(_) => BridgeStatus::unavailable(format!("{bin} CLI not found on PATH")),
    }
}

fn sanitize_cli_model(model: Option<&str>) -> Result<Option<&str>, String> {
    let Some(raw) = model else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("default") {
        return Ok(None);
    }
    if trimmed.starts_with('-')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '/'))
    {
        return Err("Invalid CLI model identifier".into());
    }
    Ok(Some(trimmed))
}

/// Runs the user's own CLI in an empty temp directory with tools disabled (plan §10a).
#[tauri::command]
async fn run_cli_bridge(
    provider: String,
    prompt: String,
    json_schema: String,
    model: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_cli_bridge_sync(&provider, &prompt, &json_schema, model.as_deref())
    })
    .await
    .map_err(|e| format!("CLI task failed: {e}"))?
}

fn run_cli_bridge_sync(
    provider: &str,
    prompt: &str,
    json_schema: &str,
    model: Option<&str>,
) -> Result<String, String> {
    let resolved_model = sanitize_cli_model(model)?;
    let sandbox = SandboxDir::new("kenning-bridge")?;

    let cmd = match provider {
        "claude-cli" => {
            let mut c = command_with_path("claude");
            c.current_dir(sandbox.path())
                .stdin(Stdio::null())
                .args([
                    "-p",
                    prompt,
                    "--output-format",
                    "json",
                    "--json-schema",
                    json_schema,
                    "--tools",
                    "",
                ]);
            if let Some(m) = resolved_model {
                c.args(["--model", m]);
            }
            c
        }
        "codex-cli" => {
            let mut c = command_with_path("codex");
            c.current_dir(sandbox.path())
                .stdin(Stdio::null())
                .args([
                    "exec",
                    "--skip-git-repo-check",
                    "--sandbox",
                    "read-only",
                ]);
            if !json_schema.trim().is_empty() {
                let schema_path = sandbox.path().join("schema.json");
                fs::write(&schema_path, json_schema).map_err(|e| e.to_string())?;
                c.arg("--output-schema").arg(&schema_path);
            }
            if let Some(m) = resolved_model {
                c.args(["--model", m]);
            }
            c.arg("--").arg(prompt);
            c
        }
        "antigravity-cli" => {
            let bin = resolve_antigravity_bin();
            let mut c = command_with_path(bin);
            c.current_dir(sandbox.path())
                .stdin(Stdio::null())
                .args([
                    "-p",
                    prompt,
                    "--output-format",
                    "json",
                    "--json-schema",
                    json_schema,
                    "--disable-slash-commands",
                    "--sandbox",
                ]);
            if let Some(m) = resolved_model {
                c.args(["--model", m]);
            }
            c
        }
        _ => {
            return Err(
                "Only claude-cli, codex-cli, and antigravity-cli bridges are permitted".into(),
            )
        }
    };

    let out = run_command_with_timeout(cmd, RUN_TIMEOUT)
        .map_err(|e| format!("Failed to run CLI: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("CLI exited with status {}", out.status)
        } else {
            format_cli_stderr(provider, &stderr)
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn format_cli_stderr(provider: &str, stderr: &str) -> String {
    if provider == "codex-cli" {
        if let Some(err_line) = stderr
            .lines()
            .rev()
            .map(str::trim)
            .find(|line| line.starts_with("ERROR:"))
        {
            let payload = err_line.trim_start_matches("ERROR:").trim();
            if let Ok(parsed) = serde_json::from_str::<Value>(payload) {
                if let Some(msg) = parsed
                    .pointer("/error/message")
                    .or_else(|| parsed.get("message"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return format!("Codex CLI error: {msg}");
                }
            }
            if !payload.is_empty() {
                return format!("Codex CLI error: {payload}");
            }
        }
    }
    stderr.to_string()
}

fn parse_and_validate_acp_command(command: &str) -> Result<(String, Vec<String>), String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("Enter an ACP agent command (for example: opencode acp)".into());
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, ';' | '|' | '&' | '`' | '$' | '>' | '<' | '\n' | '\r'))
    {
        return Err("ACP command cannot contain shell metacharacters".into());
    }
    let parts: Vec<String> = trimmed.split_whitespace().map(|s| s.to_string()).collect();
    let bin = parts[0].clone();
    let args = parts[1..].to_vec();

    let base = Path::new(&bin)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&bin)
        .to_lowercase();
    let stripped = base
        .trim_end_matches(".exe")
        .trim_end_matches(".cmd")
        .trim_end_matches(".bat");

    if stripped == "gemini"
        || stripped == "gemini-cli"
        || args
            .iter()
            .any(|a| a.to_lowercase().contains("gemini-cli"))
    {
        return Err(
            "Gemini CLI over ACP is excluded by Kenning policy. Use Google Gemini (API Key) instead."
                .into(),
        );
    }
    Ok((bin, args))
}

fn write_jsonrpc_line(stdin: &mut impl Write, payload: &Value) -> Result<(), String> {
    let line = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    stdin
        .write_all(format!("{line}\n").as_bytes())
        .map_err(|e| format!("Failed writing to ACP agent stdin: {e}"))?;
    stdin
        .flush()
        .map_err(|e| format!("Failed flushing ACP agent stdin: {e}"))
}

fn extract_acp_text(value: &Value) -> String {
    let mut out = String::new();
    if let Some(s) = value.as_str() {
        out.push_str(s);
        return out;
    }
    if let Some(obj) = value.as_object() {
        if let Some(text) = obj.get("text").and_then(|v| v.as_str()) {
            out.push_str(text);
        }
        if let Some(delta) = obj.get("delta").and_then(|v| v.as_str()) {
            out.push_str(delta);
        }
        if let Some(content) = obj.get("content") {
            out.push_str(&extract_acp_text(content));
        }
    } else if let Some(arr) = value.as_array() {
        for item in arr {
            out.push_str(&extract_acp_text(item));
        }
    }
    out
}

fn reject_acp_server_request(stdin: &mut impl Write, msg: &Value) -> Result<(), String> {
    let Some(id) = msg.get("id") else {
        return Ok(());
    };
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let response = if method == "session/request_permission" {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "outcome": { "outcome": "cancelled" } }
        })
    } else {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": "Kenning ACP client advertises zero filesystem and terminal capabilities"
            }
        })
    };
    write_jsonrpc_line(stdin, &response)
}

fn read_acp_response(
    rx: &mpsc::Receiver<Result<String, String>>,
    stdin: &mut impl Write,
    expected_id: u64,
    collected_text: &mut String,
    deadline: Instant,
) -> Result<Value, String> {
    loop {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or_else(|| {
                format!(
                    "ACP agent timed out after {} seconds waiting for response {expected_id}",
                    RUN_TIMEOUT.as_secs()
                )
            })?;

        let line = match rx.recv_timeout(remaining) {
            Ok(Ok(line)) => line,
            Ok(Err(e)) => return Err(e),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                return Err(format!(
                    "ACP agent timed out after {} seconds waiting for response {expected_id}",
                    RUN_TIMEOUT.as_secs()
                ))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(format!(
                    "ACP agent closed stdout before responding to request {expected_id}"
                ))
            }
        };

        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };

        // Handle agent -> client notifications (collect streamed text chunks)
        if msg.get("id").is_none() {
            if msg.get("method").and_then(|m| m.as_str()) == Some("session/update") {
                if let Some(update) = msg.pointer("/params/update") {
                    let kind = update
                        .get("sessionUpdate")
                        .and_then(|v| v.as_str())
                        .unwrap_or("agent_message_chunk");
                    if !kind.contains("thought")
                        && !kind.contains("reasoning")
                        && (kind.contains("agent_message") || kind.contains("chunk"))
                    {
                        collected_text.push_str(&extract_acp_text(update));
                    }
                }
            }
            continue;
        }

        // Reject any agent -> client tool/permission request (zero capabilities advertised)
        if msg.get("method").is_some() {
            reject_acp_server_request(stdin, &msg)?;
            continue;
        }

        if msg.get("id").and_then(|v| v.as_u64()) == Some(expected_id) {
            if let Some(err) = msg.get("error") {
                return Err(format!("ACP agent returned error: {err}"));
            }
            return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
        }
    }
}

/// Checks whether the configured ACP agent binary is present without spawning an ACP session.
#[tauri::command]
async fn detect_acp_agent(command: String) -> BridgeStatus {
    tauri::async_runtime::spawn_blocking(move || detect_acp_agent_sync(&command))
        .await
        .unwrap_or_else(|e| BridgeStatus::unavailable(format!("ACP detection task failed: {e}")))
}

fn detect_acp_agent_sync(command: &str) -> BridgeStatus {
    let (bin, _args) = match parse_and_validate_acp_command(command) {
        Ok(parsed) => parsed,
        Err(detail) => return BridgeStatus::unavailable(detail),
    };

    let mut cmd = command_with_path(&bin);
    cmd.stdin(Stdio::null()).arg("--version");
    match run_command_with_timeout(cmd, DETECT_TIMEOUT) {
        Ok(out) if out.status.success() => {
            let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
            BridgeStatus::available_plain(if ver.is_empty() {
                format!("{bin} installed")
            } else {
                ver
            })
        }
        Ok(_) => BridgeStatus::available_plain(format!("{bin} found on PATH")),
        Err(err) if err.contains("timed out") => {
            BridgeStatus::available_plain(format!("{bin} found on PATH (--version timed out)"))
        }
        Err(_) => BridgeStatus::unavailable(format!("{bin} not found on PATH")),
    }
}

/// Runs a single locked-down ACP prompt over stdio in an empty temp dir (plan §10a).
/// Advertises zero filesystem/terminal capabilities and cancels any permission requests.
#[tauri::command]
async fn run_acp_agent(command: String, prompt: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || run_acp_agent_sync(&command, &prompt))
        .await
        .map_err(|e| format!("ACP task failed: {e}"))?
}

fn run_acp_agent_sync(command: &str, prompt: &str) -> Result<String, String> {
    let (bin, args) = parse_and_validate_acp_command(command)?;
    let sandbox = SandboxDir::new("kenning-acp")?;

    let mut cmd = command_with_path(&bin);
    isolate_process_group(&mut cmd);
    cmd.args(&args)
        .current_dir(sandbox.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch ACP agent `{bin}`: {e}"))?;

    // Drain stderr concurrently so verbose agents cannot deadlock on a full pipe buffer.
    let stderr_handle = child.stderr.take().map(|mut stderr_pipe| {
        thread::spawn(move || {
            let mut captured = Vec::new();
            let mut chunk = [0u8; 2048];
            while let Ok(n) = stderr_pipe.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                if captured.len() < 8192 {
                    let keep = (8192 - captured.len()).min(n);
                    captured.extend_from_slice(&chunk[..keep]);
                }
            }
            String::from_utf8_lossy(&captured).trim().to_string()
        })
    });

    // Read stdout lines on a dedicated thread so read_acp_response can enforce deadlines.
    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    let stdout_handle = child.stdout.take().map(|stdout_pipe| {
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout_pipe);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => break,
                    Ok(_) => {
                        if tx.send(Ok(line.clone())).is_err() {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(format!("Failed reading ACP agent stdout: {e}")));
                        break;
                    }
                }
            }
        })
    });

    let deadline = Instant::now() + RUN_TIMEOUT;
    let outcome = (|| -> Result<String, String> {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to open ACP agent stdin".to_string())?;
        let mut collected = String::new();

        // 1. initialize with empty clientCapabilities (no fs, no terminal)
        write_jsonrpc_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": 1,
                    "clientCapabilities": {},
                    "clientInfo": { "name": "kenning", "version": env!("CARGO_PKG_VERSION") }
                }
            }),
        )?;
        let _init = read_acp_response(&rx, &mut stdin, 1, &mut collected, deadline)?;

        // 2. session/new inside empty temp sandbox with no MCP servers
        write_jsonrpc_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "session/new",
                "params": {
                    "cwd": sandbox.path().to_string_lossy(),
                    "mcpServers": []
                }
            }),
        )?;
        let session_res = read_acp_response(&rx, &mut stdin, 2, &mut collected, deadline)?;
        let session_id = session_res
            .get("sessionId")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "ACP agent did not return sessionId".to_string())?;

        // 3. session/prompt
        write_jsonrpc_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "session/prompt",
                "params": {
                    "sessionId": session_id,
                    "prompt": [{ "type": "text", "text": prompt }]
                }
            }),
        )?;
        let prompt_res = read_acp_response(&rx, &mut stdin, 3, &mut collected, deadline)?;
        if collected.trim().is_empty() {
            collected.push_str(&extract_acp_text(&prompt_res));
        }
        Ok(collected)
    })();

    drop(rx);
    kill_child_tree(&mut child);
    if let Some(h) = stdout_handle {
        let _ = h.join();
    }
    let stderr_tail = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    match outcome {
        Ok(text) => Ok(text),
        Err(err) if !stderr_tail.is_empty() => Err(format!("{err} (stderr: {stderr_tail})")),
        Err(err) => Err(err),
    }
}

#[derive(Serialize)]
struct LocalHttpResponse {
    status: u16,
    body: String,
}

fn is_allowed_local_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    // Loopback (127.0.0.0/8), RFC 1918 private, Link-local (169.254.0.0/16),
    // and Carrier-Grade NAT / Tailscale (100.64.0.0/10: 100.64.0.0 - 100.127.255.255).
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || (octets[0] == 100 && (64..=127).contains(&octets[1]))
}

fn is_allowed_local_ipv6(ip: Ipv6Addr) -> bool {
    let seg0 = ip.segments()[0];
    // Loopback (::1), Unique Local (fc00::/7 — includes Tailscale fd7a:115c:a1e0::/48),
    // and Link-local (fe80::/10).
    ip.is_loopback()
        || (seg0 & 0xfe00) == 0xfc00
        || (seg0 & 0xffc0) == 0xfe80
        || ip.to_ipv4_mapped().is_some_and(is_allowed_local_ipv4)
}

fn is_allowed_local_hostname(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    if h.is_empty() {
        return false;
    }
    if h == "localhost"
        || h.ends_with(".localhost")
        || h.ends_with(".ts.net")
        || h.ends_with(".local")
        || h.ends_with(".lan")
        || h.ends_with(".home")
        || h.ends_with(".home.arpa")
        || h.ends_with(".internal")
    {
        return true;
    }
    // Single-label hostnames (e.g., Tailscale MagicDNS short names like `gpu-box` or LAN hostnames)
    !h.contains('.')
        && h.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn validate_local_ai_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed).map_err(|_| format!("Invalid server URL: {trimmed}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("Unsupported URL scheme '{other}'. Use http:// or https://.")),
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Server URL cannot embed credentials.".into());
    }
    let host = parsed
        .host()
        .ok_or_else(|| "Server URL is missing a hostname or IP address.".to_string())?;
    let allowed = match host {
        url::Host::Ipv4(ip) => is_allowed_local_ipv4(ip),
        url::Host::Ipv6(ip) => is_allowed_local_ipv6(ip),
        url::Host::Domain(domain) => {
            if let Ok(ip) = domain.parse::<IpAddr>() {
                match ip {
                    IpAddr::V4(v4) => is_allowed_local_ipv4(v4),
                    IpAddr::V6(v6) => is_allowed_local_ipv6(v6),
                }
            } else {
                is_allowed_local_hostname(domain)
            }
        }
    };
    if !allowed {
        return Err(
            "Local AI server URLs must target localhost, a private LAN IP, or a Tailscale host (100.64.0.0/10, *.ts.net, or MagicDNS hostname)."
                .into(),
        );
    }
    Ok(parsed)
}

fn build_local_ai_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))
}

#[tauri::command]
async fn local_ai_fetch(
    url: String,
    method: Option<String>,
    body: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<LocalHttpResponse, String> {
    let parsed = validate_local_ai_url(&url)?;
    let verb = method
        .as_deref()
        .unwrap_or("GET")
        .trim()
        .to_ascii_uppercase();
    let http_method = match verb.as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        other => return Err(format!("Unsupported HTTP method for local AI server: {other}")),
    };
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(30_000).clamp(500, 180_000));
    let client = build_local_ai_client(timeout)?;

    let mut req = client.request(http_method, parsed);
    if let Some(payload) = body {
        req = req
            .header("content-type", "application/json")
            .body(payload);
    }

    let res = req
        .send()
        .await
        .map_err(|e| format!("Could not reach local AI server: {e}"))?;
    let status = res.status().as_u16();
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("Failed reading local AI response: {e}"))?;
    if bytes.len() > LOCAL_HTTP_MAX_BYTES {
        return Err("Local AI server response exceeded the 16 MB limit.".into());
    }
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Ok(LocalHttpResponse { status, body: text })
}

fn clamp_window_zoom(scale: f64) -> f64 {
    if !scale.is_finite() {
        return 1.0;
    }
    scale.clamp(MIN_WINDOW_ZOOM, MAX_WINDOW_ZOOM)
}

#[tauri::command]
fn set_window_zoom(window: tauri::WebviewWindow, scale: f64) -> Result<f64, String> {
    let clamped = clamp_window_zoom(scale);
    window
        .set_zoom(clamped)
        .map_err(|e| format!("Could not update interface zoom: {e}"))?;
    Ok(clamped)
}

#[cfg(any(all(debug_assertions, not(target_os = "macos")), test))]
const MAX_DEV_ICON_EDGE: u32 = 1024;
#[cfg(any(all(debug_assertions, target_os = "macos"), test))]
const MAX_DEV_ICON_PNG_BYTES: usize = 4 * 1024 * 1024;

#[cfg(any(all(debug_assertions, not(target_os = "macos")), test))]
fn validate_dev_icon_rgba(rgba: &[u8], width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height == 0 || width > MAX_DEV_ICON_EDGE || height > MAX_DEV_ICON_EDGE {
        return Err(format!(
            "Icon dimensions must be between 1x1 and {MAX_DEV_ICON_EDGE}x{MAX_DEV_ICON_EDGE}."
        ));
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or_else(|| "Icon dimensions overflowed.".to_string())?;
    if rgba.len() != expected {
        return Err(format!(
            "Icon RGBA buffer length ({}) does not match {}x{} ({expected} bytes).",
            rgba.len(),
            width,
            height
        ));
    }
    Ok(())
}

#[cfg(any(all(debug_assertions, target_os = "macos"), test))]
fn validate_dev_icon_png(png_bytes: &[u8]) -> Result<(), String> {
    const PNG_SIG: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];
    if png_bytes.len() < PNG_SIG.len() || png_bytes.len() > MAX_DEV_ICON_PNG_BYTES {
        return Err("Icon PNG payload is empty or exceeds size limit.".to_string());
    }
    if !png_bytes.starts_with(&PNG_SIG) {
        return Err("Icon payload is not a valid PNG image.".to_string());
    }
    Ok(())
}

#[cfg(any(debug_assertions, test))]
fn sanitize_dev_window_title(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(80)
        .collect();
    if cleaned.is_empty() {
        "Kenning".to_string()
    } else {
        cleaned
    }
}

#[cfg(all(debug_assertions, target_os = "macos"))]
fn apply_macos_dock_icon(app: &tauri::AppHandle, png_bytes: Option<Vec<u8>>) -> Result<(), String> {
    use objc2::AnyThread;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::{MainThreadMarker, NSData};

    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    app.run_on_main_thread(move || {
        let res = (|| -> Result<(), String> {
            let mtm = MainThreadMarker::new()
                .ok_or_else(|| "Dock icon update must run on the main thread.".to_string())?;
            let ns_app = NSApplication::sharedApplication(mtm);
            match png_bytes {
                Some(bytes) => {
                    let data = NSData::with_bytes(&bytes);
                    let image = NSImage::initWithData(NSImage::alloc(), &data)
                        .ok_or_else(|| "macOS could not decode icon PNG data.".to_string())?;
                    unsafe {
                        ns_app.setApplicationIconImage(Some(&image));
                    }
                }
                None => unsafe {
                    ns_app.setApplicationIconImage(None);
                },
            }
            Ok(())
        })();
        let _ = tx.send(res);
    })
    .map_err(|e| format!("Could not dispatch Dock icon update: {e}"))?;

    rx.recv_timeout(Duration::from_secs(3))
        .map_err(|_| "Timed out updating macOS Dock icon.".to_string())?
}

#[cfg(debug_assertions)]
#[tauri::command]
fn set_dev_app_icon(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    rgba: Option<Vec<u8>>,
    width: Option<u32>,
    height: Option<u32>,
    png_bytes: Option<Vec<u8>>,
    reset: Option<bool>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = (&window, &rgba, width, height);
        if reset.unwrap_or(false) && png_bytes.is_none() {
            return apply_macos_dock_icon(&app, None);
        }
        let bytes = png_bytes.ok_or_else(|| "PNG bytes are required to set the macOS Dock icon.".to_string())?;
        validate_dev_icon_png(&bytes)?;
        apply_macos_dock_icon(&app, Some(bytes))
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, &png_bytes);
        if reset.unwrap_or(false) && rgba.is_none() {
            if let Some(default_icon) = app.default_window_icon() {
                window
                    .set_icon(default_icon.clone())
                    .map_err(|e| format!("Could not restore default window icon: {e}"))?;
            }
            return Ok(());
        }
        let pixels = rgba.ok_or_else(|| "RGBA icon pixels are required.".to_string())?;
        let w = width.ok_or_else(|| "Icon width is required.".to_string())?;
        let h = height.ok_or_else(|| "Icon height is required.".to_string())?;
        validate_dev_icon_rgba(&pixels, w, h)?;
        let image = tauri::image::Image::new_owned(pixels, w, h);
        window
            .set_icon(image)
            .map_err(|e| format!("Could not update window icon: {e}"))?;
        Ok(())
    }
}

#[cfg(debug_assertions)]
#[tauri::command]
fn set_dev_window_title(window: tauri::WebviewWindow, title: String) -> Result<String, String> {
    let sanitized = sanitize_dev_window_title(&title);
    window
        .set_title(&sanitized)
        .map_err(|e| format!("Could not update window title: {e}"))?;
    Ok(sanitized)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    if cfg!(target_os = "windows") {
        if let Some(main) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|w| w.label == "main")
        {
            main.decorations = false;
        }
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                learn::dispose_player(None);
            }
        });

    #[cfg(debug_assertions)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        store_api_key,
        get_api_key,
        delete_api_key,
        detect_cli_bridge,
        run_cli_bridge,
        detect_acp_agent,
        run_acp_agent,
        local_ai_fetch,
        set_window_zoom,
        set_dev_app_icon,
        set_dev_window_title,
        learn::open_learn_link,
        learn::show_lesson_player,
        learn::close_lesson_player
    ]);

    #[cfg(not(debug_assertions))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        store_api_key,
        get_api_key,
        delete_api_key,
        detect_cli_bridge,
        run_cli_bridge,
        detect_acp_agent,
        run_acp_agent,
        local_ai_fetch,
        set_window_zoom,
        learn::open_learn_link,
        learn::show_lesson_player,
        learn::close_lesson_player
    ]);

    builder
        .run(context)
        .expect("error while running Kenning");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_ai_url_allows_loopback_lan_and_tailscale_and_rejects_public_hosts() {
        assert!(validate_local_ai_url("http://localhost:11434/api/tags").is_ok());
        assert!(validate_local_ai_url("http://127.0.0.1:1234/v1/models").is_ok());
        assert!(validate_local_ai_url("http://[::1]:11434/api/tags").is_ok());
        assert!(validate_local_ai_url("http://100.88.42.7:11434/api/tags").is_ok());
        assert!(validate_local_ai_url("https://gpu-box.tail9c1a.ts.net/api/chat").is_ok());
        assert!(validate_local_ai_url("http://mac-studio:11434/api/tags").is_ok());
        assert!(validate_local_ai_url("http://192.168.1.50:11434/api/tags").is_ok());
        assert!(validate_local_ai_url("http://[fd7a:115c:a1e0::42]:11434/api/tags").is_ok());

        assert!(validate_local_ai_url("https://example.com/api/tags").is_err());
        assert!(validate_local_ai_url("http://8.8.8.8:11434/api/tags").is_err());
        assert!(validate_local_ai_url("http://100.128.0.1:11434/api/tags").is_err());
        assert!(validate_local_ai_url("file:///etc/passwd").is_err());
        assert!(validate_local_ai_url("http://user:pass@localhost:11434/api/tags").is_err());
    }

    #[test]
    fn local_ai_http_client_builds_without_panicking() {
        assert!(build_local_ai_client(Duration::from_secs(5)).is_ok());
        // Exercise both http:// and https:// paths end-to-end inside Tauri's async runtime
        // to ensure TLS / rustls crypto provider initialization never panics.
        let http_res = tauri::async_runtime::block_on(local_ai_fetch(
            "http://127.0.0.1:1/api/tags".into(),
            Some("GET".into()),
            None,
            Some(500),
        ));
        assert!(http_res.is_err());

        // Bind a live loopback listener (when permitted by the test environment) so HTTPS
        // reaches TLS ClientHello/handshake and verifies no rustls CryptoProvider panic.
        if let Ok(listener) = std::net::TcpListener::bind("127.0.0.1:0") {
            let port = listener.local_addr().unwrap().port();
            let _ = listener.set_nonblocking(true);
            let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let done_bg = done.clone();
            let accept_thread = std::thread::spawn(move || {
                let deadline = std::time::Instant::now() + Duration::from_secs(2);
                while !done_bg.load(std::sync::atomic::Ordering::Relaxed)
                    && std::time::Instant::now() < deadline
                {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            drop(stream);
                            break;
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            std::thread::sleep(Duration::from_millis(10));
                        }
                        Err(_) => break,
                    }
                }
            });
            let https_res = tauri::async_runtime::block_on(local_ai_fetch(
                format!("https://127.0.0.1:{port}/api/tags"),
                Some("GET".into()),
                None,
                Some(1_000),
            ));
            done.store(true, std::sync::atomic::Ordering::Relaxed);
            let _ = accept_thread.join();
            assert!(https_res.is_err());
        }
    }

    #[test]
    fn cli_model_sanitization_allows_aliases_and_rejects_flags() {
        assert_eq!(sanitize_cli_model(None).unwrap(), None);
        assert_eq!(sanitize_cli_model(Some("")).unwrap(), None);
        assert_eq!(sanitize_cli_model(Some("default")).unwrap(), None);
        assert_eq!(sanitize_cli_model(Some("sonnet")).unwrap(), Some("sonnet"));
        assert_eq!(
            sanitize_cli_model(Some("claude-sonnet-4-6")).unwrap(),
            Some("claude-sonnet-4-6")
        );
        assert!(sanitize_cli_model(Some("--dangerously-skip-permissions")).is_err());
        assert!(sanitize_cli_model(Some("sonnet; rm -rf /")).is_err());
    }

    #[test]
    fn acp_command_validation_blocks_gemini_and_shell_metachars() {
        assert!(parse_and_validate_acp_command("").is_err());
        assert!(parse_and_validate_acp_command("gemini --acp").is_err());
        assert!(parse_and_validate_acp_command("/opt/bin/gemini-cli acp").is_err());
        assert!(parse_and_validate_acp_command("npx @google/gemini-cli --acp").is_err());
        assert!(parse_and_validate_acp_command("opencode acp; id").is_err());

        let (bin, args) = parse_and_validate_acp_command("opencode acp").unwrap();
        assert_eq!(bin, "opencode");
        assert_eq!(args, vec!["acp"]);
    }

    #[test]
    fn acp_server_requests_are_rejected_without_capabilities() {
        let mut buf: Vec<u8> = Vec::new();
        reject_acp_server_request(
            &mut buf,
            &json!({"jsonrpc": "2.0", "id": 9, "method": "session/request_permission"}),
        )
        .unwrap();
        let line = String::from_utf8(buf).unwrap();
        let v: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(v["result"]["outcome"]["outcome"], "cancelled");

        let mut buf2: Vec<u8> = Vec::new();
        reject_acp_server_request(
            &mut buf2,
            &json!({"jsonrpc": "2.0", "id": 10, "method": "fs/read_text_file"}),
        )
        .unwrap();
        let v2: Value = serde_json::from_str(String::from_utf8(buf2).unwrap().trim()).unwrap();
        assert_eq!(v2["error"]["code"], -32601);
    }

    #[test]
    fn sandbox_dir_cleans_up_on_drop_and_creates_unique_paths() {
        let p1 = {
            let s1 = SandboxDir::new("kenning-test").unwrap();
            let s2 = SandboxDir::new("kenning-test").unwrap();
            assert_ne!(s1.path(), s2.path());
            assert!(s1.path().exists());
            assert!(s2.path().exists());
            s1.path().to_path_buf()
        };
        assert!(!p1.exists(), "SandboxDir must remove directory on drop");
    }

    #[cfg(unix)]
    #[test]
    fn augmented_path_includes_homebrew_and_timeout_kills_hung_command() {
        let path = augmented_path().unwrap();
        let parts: Vec<PathBuf> = std::env::split_paths(&path).collect();
        assert!(parts.iter().any(|p| p == Path::new("/opt/homebrew/bin")));
        assert!(parts.iter().any(|p| p == Path::new("/usr/local/bin")));

        let mut cmd = Command::new("sleep");
        cmd.arg("5");
        let err = run_command_with_timeout(cmd, Duration::from_millis(80))
            .err()
            .expect("sleep 5 should time out");
        assert!(err.contains("timed out"));
    }

    #[test]
    fn tauri_config_updater_and_version_are_valid() {
        let raw: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            raw["version"].as_str(),
            Some(env!("CARGO_PKG_VERSION")),
            "tauri.conf.json version must match Cargo.toml"
        );
        let updater_cfg: tauri_plugin_updater::Config =
            serde_json::from_value(raw["plugins"]["updater"].clone())
                .expect("plugins.updater must deserialize cleanly for plugin startup");
        assert!(!updater_cfg.endpoints.is_empty());
        assert_eq!(updater_cfg.endpoints[0].scheme(), "https");
        assert_eq!(
            raw["bundle"]["windows"]["timestampUrl"].as_str(),
            Some("https://timestamp.digicert.com")
        );
    }

    #[test]
    fn tauri_capabilities_allow_sqlite_writes() {
        let cap: Value = serde_json::from_str(include_str!("../capabilities/default.json"))
            .expect("capabilities/default.json must be valid JSON");
        let perms: Vec<&str> = cap["permissions"]
            .as_array()
            .expect("permissions must be an array")
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(
            perms.contains(&"sql:default"),
            "default capability must include sql:default"
        );
        assert!(
            perms.contains(&"sql:allow-execute"),
            "default capability must include sql:allow-execute so SQLite migrations and writes work"
        );
    }

    #[test]
    fn parses_claude_model_catalog_with_versions_and_aliases() {
        let raw = r#"{
            "catalog": {
                "config": {
                    "models": [
                        { "id": "claude-opus-5-5", "name": "Opus 5.5", "section": "main", "runtime": { "family": "opus" } },
                        { "id": "claude-sonnet-5-5", "name": "Sonnet 5.5", "section": "main", "runtime": { "family": "sonnet" } },
                        { "id": "claude-sonnet-4-6", "name": "Sonnet 4.6", "section": "overflow", "runtime": { "family": "sonnet" } }
                    ]
                }
            }
        }"#;
        let models = parse_claude_model_catalog(raw, Some("opus"));
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "claude-opus-5-5");
        assert_eq!(models[0].label, "Claude Opus 5.5");
        assert_eq!(
            models[0].aliases.as_deref(),
            Some(&["opus".to_string(), "default".to_string()][..])
        );
        assert_eq!(models[1].id, "claude-sonnet-5-5");
        assert_eq!(models[1].label, "Claude Sonnet 5.5");
        assert_eq!(models[1].aliases.as_deref(), Some(&["sonnet".to_string()][..]));
    }

    #[test]
    fn parses_codex_models_cache_and_config_default() {
        let toml = "model = \"gpt-5.6-luna\"\n\n[mcp_servers.foo]\nmodel = \"ignored\"\n";
        assert_eq!(
            parse_codex_config_model(toml).as_deref(),
            Some("gpt-5.6-luna")
        );

        let raw = r#"{
            "models": [
                { "slug": "gpt-reserve", "display_name": "GPT-Reserve", "visibility": "hide", "priority": 1 },
                { "slug": "gpt-5.6-luna", "display_name": "GPT-5.6-Luna", "visibility": "list", "priority": 4 },
                { "slug": "gpt-6-luna", "display_name": "GPT-6-Luna", "visibility": "list", "priority": 2 }
            ]
        }"#;
        let models = parse_codex_models_cache(raw, Some("gpt-5.6-luna"));
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "gpt-6-luna");
        assert_eq!(models[0].label, "GPT-6-Luna");
        assert_eq!(models[0].aliases, None);
        assert_eq!(models[1].id, "gpt-5.6-luna");
        assert_eq!(models[1].label, "GPT-5.6-Luna");
        assert_eq!(models[1].aliases.as_deref(), Some(&["default".to_string()][..]));
    }

    #[test]
    fn parses_antigravity_models_output() {
        let stdout = "\
Fetching available models...\n\
gemini-4-neon-high\tGemini 4 Neon (High)\n\
gemini-4-carbon-medium\tGemini 4 Carbon (Medium)\n\
claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)\n\
";
        let models = parse_antigravity_models(stdout);
        assert_eq!(models.len(), 3);
        assert_eq!(models[0].id, "gemini-4-neon-high");
        assert_eq!(models[0].label, "Gemini 4 Neon (High)");
        assert_eq!(models[0].meta.as_deref(), Some("Google, Reasoning"));
        assert_eq!(models[0].aliases.as_deref(), Some(&["default".to_string()][..]));
        assert_eq!(models[1].meta.as_deref(), Some("Google, Balanced"));
        assert_eq!(models[2].id, "claude-sonnet-5-5-medium");
        assert_eq!(models[2].label, "Claude Sonnet 5.5 (Medium)");
        assert_eq!(models[2].meta.as_deref(), Some("Anthropic, via Antigravity"));
    }

    #[test]
    fn formats_codex_cli_stderr_by_extracting_error_message() {
        let verbose = "\
OpenAI Codex v0.170.0\n\
--------\n\
model: gpt-6-luna\n\
--------\n\
user\n\
Very long echoed prompt\n\
ERROR: {\"type\":\"error\",\"error\":{\"message\":\"Invalid schema for response_format\",\"type\":\"invalid_request_error\"},\"status\":400}\n";
        assert_eq!(
            format_cli_stderr("codex-cli", verbose),
            "Codex CLI error: Invalid schema for response_format"
        );
        assert_eq!(
            format_cli_stderr("codex-cli", "plain failure"),
            "plain failure"
        );
        assert_eq!(
            format_cli_stderr("claude-cli", verbose),
            verbose
        );
    }

    #[cfg(unix)]
    #[test]
    fn extracts_marked_login_shell_path_ignoring_shell_noise() {
        let noisy = "Welcome to zsh!\n__KENNING_PATH_START__/Users/dev/.nvm/versions/node/v20.19.0/bin:/opt/homebrew/bin__KENNING_PATH_END__\nbye";
        let paths = extract_marked_path(noisy).expect("marked path should parse");
        assert_eq!(
            paths,
            vec![
                PathBuf::from("/Users/dev/.nvm/versions/node/v20.19.0/bin"),
                PathBuf::from("/opt/homebrew/bin"),
            ]
        );
        assert!(extract_marked_path("no markers here").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn discovers_nvm_bin_dirs_prioritizing_default_alias_and_semver_order() {
        let sandbox = SandboxDir::new("kenning-nvm-test").unwrap();
        let home = sandbox.path();
        let nvm_dir = home.join(".nvm");
        for ver in ["v20.19.0", "v22.23.3", "v24.22.3"] {
            fs::create_dir_all(nvm_dir.join("versions/node").join(ver).join("bin")).unwrap();
        }
        fs::create_dir_all(nvm_dir.join("alias")).unwrap();
        fs::write(nvm_dir.join("alias/default"), "20.19.0\n").unwrap();

        let nvm_bins = nvm_node_bin_dirs(&nvm_dir);
        assert_eq!(
            nvm_bins,
            vec![
                nvm_dir.join("versions/node/v20.19.0/bin"),
                nvm_dir.join("versions/node/v24.22.3/bin"),
                nvm_dir.join("versions/node/v22.23.3/bin"),
            ]
        );

        let built = build_augmented_paths(
            Some(std::ffi::OsStr::new("/usr/bin:/bin")),
            &[PathBuf::from("/custom/shell/bin")],
            Some(home),
            None,
        );
        assert_eq!(built[0], PathBuf::from("/usr/bin"));
        assert!(built.contains(&PathBuf::from("/custom/shell/bin")));
        assert!(built.contains(&home.join(".volta/bin")));
        assert!(built.contains(&nvm_dir.join("versions/node/v20.19.0/bin")));
        let pos_default = built
            .iter()
            .position(|p| p == &nvm_dir.join("versions/node/v20.19.0/bin"))
            .unwrap();
        let pos_v24 = built
            .iter()
            .position(|p| p == &nvm_dir.join("versions/node/v24.22.3/bin"))
            .unwrap();
        assert!(pos_default < pos_v24, "nvm default alias should precede other node versions");
    }

    #[test]
    fn clamps_window_zoom_within_safe_bounds() {
        assert_eq!(clamp_window_zoom(1.0), 1.0);
        assert_eq!(clamp_window_zoom(1.25), 1.25);
        assert_eq!(clamp_window_zoom(0.2), MIN_WINDOW_ZOOM);
        assert_eq!(clamp_window_zoom(4.0), MAX_WINDOW_ZOOM);
        assert_eq!(clamp_window_zoom(f64::NAN), 1.0);
        assert_eq!(clamp_window_zoom(f64::INFINITY), 1.0);
    }

    #[test]
    fn validates_dev_icon_payloads_and_sanitizes_titles() {
        assert!(validate_dev_icon_rgba(&vec![0u8; 4 * 4 * 4], 4, 4).is_ok());
        assert!(validate_dev_icon_rgba(&[], 0, 4).is_err());
        assert!(validate_dev_icon_rgba(&vec![0u8; 16], 4, 4).is_err());
        assert!(validate_dev_icon_rgba(&vec![0u8; 4], 2048, 2048).is_err());

        let valid_png = [137u8, 80, 78, 71, 13, 10, 26, 10, 0, 0];
        assert!(validate_dev_icon_png(&valid_png).is_ok());
        assert!(validate_dev_icon_png(b"not a png").is_err());
        assert!(validate_dev_icon_png(&[]).is_err());

        assert_eq!(sanitize_dev_window_title("  Kenning [DEV]\n\t "), "Kenning [DEV]");
        assert_eq!(sanitize_dev_window_title("   "), "Kenning");
    }
}


