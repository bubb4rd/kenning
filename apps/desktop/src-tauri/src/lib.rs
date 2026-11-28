use serde::Serialize;
use std::fs;
use std::process::Command;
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            store_api_key,
            get_api_key,
            delete_api_key,
            detect_cli_bridge,
            run_cli_bridge
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kenning");
}
