use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

const KEYCHAIN_SERVICE: &str = "app.kenning.desktop";

#[derive(Serialize)]
struct BridgeStatus {
    available: bool,
    detail: String,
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
fn detect_cli_bridge(provider: String) -> BridgeStatus {
    let bin = match provider.as_str() {
        "claude-cli" => "claude",
        "codex-cli" => "codex",
        _ => {
            return BridgeStatus {
                available: false,
                detail: "Unsupported CLI bridge provider".into(),
            }
        }
    };

    match Command::new(bin).arg("--version").output() {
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
        Err(_) => BridgeStatus {
            available: false,
            detail: format!("{bin} CLI not found on PATH"),
        },
    }
}

/// Runs the user's own CLI in an empty temp directory with tools disabled (plan §10a).
#[tauri::command]
fn run_cli_bridge(provider: String, prompt: String, json_schema: String) -> Result<String, String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let sandbox = std::env::temp_dir().join(format!("kenning-bridge-{stamp}"));
    fs::create_dir_all(&sandbox).map_err(|e| e.to_string())?;

    let result = match provider.as_str() {
        "claude-cli" => Command::new("claude")
            .current_dir(&sandbox)
            .stdin(Stdio::null())
            .args([
                "-p",
                &prompt,
                "--output-format",
                "json",
                "--json-schema",
                &json_schema,
                "--tools",
                "",
            ])
            .output(),
        "codex-cli" => {
            let schema_path = sandbox.join("schema.json");
            if let Err(e) = fs::write(&schema_path, &json_schema) {
                let _ = fs::remove_dir_all(&sandbox);
                return Err(e.to_string());
            }
            Command::new("codex")
                .current_dir(&sandbox)
                .args([
                    "exec",
                    "--skip-git-repo-check",
                    "--sandbox",
                    "read-only",
                    "--output-schema",
                ])
                .arg(&schema_path)
                .arg(&prompt)
                .output()
        }
        _ => {
            let _ = fs::remove_dir_all(&sandbox);
            return Err("Only claude-cli and codex-cli bridges are permitted".into());
        }
    };

    let _ = fs::remove_dir_all(&sandbox);

    let out = result.map_err(|e| format!("Failed to launch CLI: {e}"))?;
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
    reader: &mut BufReader<impl std::io::Read>,
    stdin: &mut impl Write,
    expected_id: u64,
    collected_text: &mut String,
) -> Result<Value, String> {
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader
            .read_line(&mut line)
            .map_err(|e| format!("Failed reading ACP agent stdout: {e}"))?;
        if n == 0 {
            return Err(format!(
                "ACP agent closed stdout before responding to request {expected_id}"
            ));
        }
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
fn detect_acp_agent(command: String) -> BridgeStatus {
    let (bin, _args) = match parse_and_validate_acp_command(&command) {
        Ok(parsed) => parsed,
        Err(detail) => {
            return BridgeStatus {
                available: false,
                detail,
            }
        }
    };

    match Command::new(&bin).arg("--version").output() {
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
        Err(_) => BridgeStatus {
            available: false,
            detail: format!("{bin} not found on PATH"),
        },
    }
}

/// Runs a single locked-down ACP prompt over stdio in an empty temp dir (plan §10a).
/// Advertises zero filesystem/terminal capabilities and cancels any permission requests.
#[tauri::command]
fn run_acp_agent(command: String, prompt: String) -> Result<String, String> {
    let (bin, args) = parse_and_validate_acp_command(&command)?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let sandbox = std::env::temp_dir().join(format!("kenning-acp-{stamp}"));
    fs::create_dir_all(&sandbox).map_err(|e| e.to_string())?;

    let spawn_res = Command::new(&bin)
        .args(&args)
        .current_dir(&sandbox)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();

    let mut child = match spawn_res {
        Ok(c) => c,
        Err(e) => {
            let _ = fs::remove_dir_all(&sandbox);
            return Err(format!("Failed to launch ACP agent `{bin}`: {e}"));
        }
    };

    let outcome = (|| -> Result<String, String> {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to open ACP agent stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to open ACP agent stdout".to_string())?;
        let mut reader = BufReader::new(stdout);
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
        let _init = read_acp_response(&mut reader, &mut stdin, 1, &mut collected)?;

        // 2. session/new inside empty temp sandbox with no MCP servers
        write_jsonrpc_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "session/new",
                "params": {
                    "cwd": sandbox.to_string_lossy(),
                    "mcpServers": []
                }
            }),
        )?;
        let session_res = read_acp_response(&mut reader, &mut stdin, 2, &mut collected)?;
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
        let prompt_res = read_acp_response(&mut reader, &mut stdin, 3, &mut collected)?;
        if collected.trim().is_empty() {
            collected.push_str(&extract_acp_text(&prompt_res));
        }
        Ok(collected)
    })();

    let _ = child.kill();
    let _ = child.wait();
    let _ = fs::remove_dir_all(&sandbox);
    outcome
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
    }
}
