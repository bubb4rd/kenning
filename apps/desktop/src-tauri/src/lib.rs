use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const KEYCHAIN_SERVICE: &str = "app.kenning.desktop";
const DETECT_TIMEOUT: Duration = Duration::from_secs(10);
const RUN_TIMEOUT: Duration = Duration::from_secs(120);
static SANDBOX_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
struct BridgeStatus {
    available: bool,
    detail: String,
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

/// Builds an augmented PATH string so GUI-launched apps on macOS/Linux still find
/// CLI tools installed via Homebrew, Cargo, or ~/.local/bin.
fn augmented_path() -> Option<std::ffi::OsString> {
    #[cfg(unix)]
    {
        let existing = std::env::var_os("PATH").unwrap_or_default();
        let mut paths: Vec<PathBuf> = std::env::split_paths(&existing).collect();
        let mut extras = vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ];
        if let Some(home) = std::env::var_os("HOME") {
            let home_path = PathBuf::from(home);
            extras.push(home_path.join(".local/bin"));
            extras.push(home_path.join(".cargo/bin"));
        }
        for extra in extras {
            if !paths.iter().any(|p| p == &extra) {
                paths.push(extra);
            }
        }
        std::env::join_paths(paths).ok()
    }
    #[cfg(not(unix))]
    {
        std::env::var_os("PATH")
    }
}

fn command_with_path(bin: &str) -> Command {
    let mut cmd = Command::new(bin);
    if let Some(path) = augmented_path() {
        cmd.env("PATH", path);
    }
    cmd
}

struct CommandOutput {
    status: ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

fn run_command_with_timeout(mut cmd: Command, timeout: Duration) -> Result<CommandOutput, String> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;

    let mut stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture stdout".to_string())?;
    let mut stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to capture stderr".to_string())?;

    let stdout_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout_pipe.read_to_end(&mut buf);
        buf
    });
    let stderr_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr_pipe.read_to_end(&mut buf);
        buf
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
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
                let _ = child.kill();
                let _ = child.wait();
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

/// Checks only whether the user's own official CLI binary is installed. Never touches tokens.
#[tauri::command]
async fn detect_cli_bridge(provider: String) -> BridgeStatus {
    tauri::async_runtime::spawn_blocking(move || detect_cli_bridge_sync(&provider))
        .await
        .unwrap_or_else(|e| BridgeStatus {
            available: false,
            detail: format!("CLI detection task failed: {e}"),
        })
}

fn detect_cli_bridge_sync(provider: &str) -> BridgeStatus {
    let bin = match provider {
        "claude-cli" => "claude",
        "codex-cli" => "codex",
        _ => {
            return BridgeStatus {
                available: false,
                detail: "Unsupported CLI bridge provider".into(),
            }
        }
    };

    let mut cmd = command_with_path(bin);
    cmd.stdin(Stdio::null()).arg("--version");
    match run_command_with_timeout(cmd, DETECT_TIMEOUT) {
        Ok(out) if out.status.success() => {
            let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
            BridgeStatus {
                available: true,
                detail: if ver.is_empty() {
                    format!("{bin} installed")
                } else {
                    ver
                },
            }
        }
        Ok(_) => BridgeStatus {
            available: false,
            detail: format!("{bin} found but returned non-zero status"),
        },
        Err(err) if err.contains("timed out") => BridgeStatus {
            available: false,
            detail: format!("{bin} --version timed out"),
        },
        Err(_) => BridgeStatus {
            available: false,
            detail: format!("{bin} CLI not found on PATH"),
        },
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
            let schema_path = sandbox.path().join("schema.json");
            fs::write(&schema_path, json_schema).map_err(|e| e.to_string())?;
            let mut c = command_with_path("codex");
            c.current_dir(sandbox.path())
                .stdin(Stdio::null())
                .args([
                    "exec",
                    "--skip-git-repo-check",
                    "--sandbox",
                    "read-only",
                    "--output-schema",
                ])
                .arg(&schema_path);
            if let Some(m) = resolved_model {
                c.args(["--model", m]);
            }
            c.arg(prompt);
            c
        }
        _ => return Err("Only claude-cli and codex-cli bridges are permitted".into()),
    };

    let out = run_command_with_timeout(cmd, RUN_TIMEOUT)
        .map_err(|e| format!("Failed to run CLI: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("CLI exited with status {}", out.status)
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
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
                    if kind.contains("agent_message") || kind.contains("chunk") {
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
        .unwrap_or_else(|e| BridgeStatus {
            available: false,
            detail: format!("ACP detection task failed: {e}"),
        })
}

fn detect_acp_agent_sync(command: &str) -> BridgeStatus {
    let (bin, _args) = match parse_and_validate_acp_command(command) {
        Ok(parsed) => parsed,
        Err(detail) => {
            return BridgeStatus {
                available: false,
                detail,
            }
        }
    };

    let mut cmd = command_with_path(&bin);
    cmd.stdin(Stdio::null()).arg("--version");
    match run_command_with_timeout(cmd, DETECT_TIMEOUT) {
        Ok(out) if out.status.success() => {
            let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
            BridgeStatus {
                available: true,
                detail: if ver.is_empty() {
                    format!("{bin} installed")
                } else {
                    ver
                },
            }
        }
        Ok(_) => BridgeStatus {
            available: true,
            detail: format!("{bin} found on PATH"),
        },
        Err(err) if err.contains("timed out") => BridgeStatus {
            available: true,
            detail: format!("{bin} found on PATH (--version timed out)"),
        },
        Err(_) => BridgeStatus {
            available: false,
            detail: format!("{bin} not found on PATH"),
        },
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

    let _ = child.kill();
    let _ = child.wait();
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            store_api_key,
            get_api_key,
            delete_api_key,
            detect_cli_bridge,
            run_cli_bridge,
            detect_acp_agent,
            run_acp_agent
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kenning");
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
