fn destination(target: &str, start: Option<u32>) -> Result<String, String> {
    match target {
        "terms" => Ok("https://www.youtube.com/t/terms".into()),
        "privacy" => Ok("https://policies.google.com/privacy".into()),
        id if valid_id(id) => {
            let mut url = format!("https://www.youtube.com/watch?v={id}");
            if let Some(t) = start {
                url.push_str(&format!("&t={t}s"));
            }
            Ok(url)
        }
        _ => Err("Invalid video destination".into()),
    }
}

// Never accept a URL or expose a generic opener to content in a pack.
#[tauri::command]
pub fn open_learn_link(target: String, start: Option<u32>) -> Result<(), String> {
    tauri_plugin_opener::open_url(destination(&target, start)?, None::<&str>)
        .map_err(|_| "Could not open the default browser".into())
}

#[test]
fn only_known_destinations() {
    assert_eq!(
        destination("abc-def_123", Some(43)).unwrap(),
        "https://www.youtube.com/watch?v=abc-def_123&t=43s"
    );
    for target in [
        "javascript:",
        "https://x.y",
        "abc?def=123",
        "abc\ndef_123",
        "file:///tmp",
        "abc",
    ] {
        assert!(destination(target, None).is_err());
    }
}

use std::cell::RefCell;
use wry::{
    dpi::{LogicalPosition, LogicalSize},
    http::{header::REFERER, HeaderMap, HeaderValue},
    NewWindowResponse, PermissionResponse, Rect, WebView, WebViewBuilder,
};

// A bare child WebView has no Tauri initialization script, IPC, keychain or SQL access.
// Wry UI objects are confined to the window thread. No remote HTML enters the app view.
struct Player {
    session: String,
    view: WebView,
}
thread_local! {
    static PLAYER: RefCell<Option<Player>> = const { RefCell::new(None) };
}

fn valid_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn embed_url(id: &str, start: Option<u32>, end: Option<u32>) -> Result<String, String> {
    if !valid_id(id) || end.is_some_and(|e| e <= start.unwrap_or(0)) {
        return Err("Invalid lesson video".into());
    }
    let mut url = format!("https://www.youtube.com/embed/{id}?autoplay=0");
    if let Some(t) = start {
        url.push_str(&format!("&start={t}"));
    }
    if let Some(t) = end {
        url.push_str(&format!("&end={t}"));
    }
    Ok(url)
}

pub fn dispose_player(session: Option<&str>) {
    PLAYER.with(|slot| {
        let mut current = slot.borrow_mut();
        if current
            .as_ref()
            .is_some_and(|p| session.is_none_or(|s| s == p.session))
        {
            if let Some(p) = current.take() {
                let _ = p.view.set_visible(false);
                let _ = p.view.load_url("about:blank");
            }
        }
    });
}

#[tauri::command]
pub fn close_lesson_player(session: String) {
    dispose_player(Some(&session));
}

// Relative coordinates account for WebView zoom independently of display scale.
#[tauri::command]
pub fn show_lesson_player(
    window: tauri::WebviewWindow,
    session: String,
    video_id: String,
    start: Option<u32>,
    end: Option<u32>,
    bounds: [f64; 4],
) -> Result<(), String> {
    if window.label() != "main" || session.is_empty() || session.len() > 64 {
        return Err("Invalid video session".into());
    }
    let url = embed_url(&video_id, start, end)?;
    let [x, y, w, h] = bounds;
    if !bounds.iter().all(|v| (0.0..=1.0).contains(v)) || x + w > 1.001 || y + h > 1.001 {
        return Err("Player outside the window".into());
    }
    let size = window
        .inner_size()
        .map_err(|e| e.to_string())?
        .to_logical::<f64>(window.scale_factor().map_err(|e| e.to_string())?);
    let (width, height) = (size.width * w, size.height * h);
    if width < 200.0 || height < 200.0 {
        return Err("Player too small".into());
    }
    let rect = Rect {
        position: LogicalPosition::new(x * size.width, y * size.height).into(),
        size: LogicalSize::new(width, height).into(),
    };
    PLAYER.with(|slot| {
        if let Some(p) = slot.borrow().as_ref().filter(|p| p.session == session) {
            return p.view.set_bounds(rect).map_err(|e| e.to_string());
        }
        dispose_player(None);
        let mut headers = HeaderMap::new();
        headers.insert(
            REFERER,
            HeaderValue::from_static("https://app.kenning.desktop/"),
        );
        let view = WebViewBuilder::new()
            .with_bounds(rect)
            .with_incognito(true)
            .with_autoplay(false)
            .with_devtools(false)
            .with_back_forward_navigation_gestures(false)
            .with_url_and_headers(url.clone(), headers)
            .with_navigation_handler(move |to| to == url || to == "about:blank")
            .with_download_started_handler(|_, _| false)
            .with_permission_handler(|_| PermissionResponse::Deny)
            .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
            .build_as_child(&window)
            .map_err(|e| e.to_string())?;
        slot.replace(Some(Player { session, view }));
        Ok(())
    })
}

#[test]
fn no_arbitrary_embed_urls_or_invalid_times() {
    assert!(embed_url("https://x.y", None, None).is_err());
    assert!(embed_url("abc-def_123", Some(5), Some(4)).is_err());
    assert_eq!(
        embed_url("abc-def_123", Some(10), Some(60)).unwrap(),
        "https://www.youtube.com/embed/abc-def_123?autoplay=0&start=10&end=60"
    );
}
