//! Manual, networked smoke check. Creates an invisible, empty host, loads a
//! real lesson, inspects isolation and closes it. Never opens the study database.
#[allow(dead_code)]
mod learn {
    include!("../src/learn.rs");

    pub fn inspect_for_smoke_test() {
        PLAYER.with(|slot| {
            let guard = slot.borrow();
            let player = guard.as_ref().unwrap();
            player.view.evaluate_script_with_callback(
                r#"JSON.stringify([document.title.slice(0,100),!!document.querySelector('video'),typeof window.__TAURI_INTERNALS__ === 'undefined' && typeof window.__TAURI__ === 'undefined', document.body.innerText.slice(0,150)])"#,
                |raw| {
                    println!("Player probe {raw}");
                    let good = raw.contains("SNMP") && raw.contains("true,true");
                    std::process::exit(if good {0} else {1});
                },
            ).unwrap();
        });
    }
}
use tauri::Manager;

fn main() {
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    tauri::Builder::default()
        .setup(|app| {
            let window = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::External("about:blank".parse().unwrap()),
            )
            .visible(false)
            .inner_size(900.0, 600.0)
            .build()?;
            let handle = app.handle().clone();
            learn::show_lesson_player(
                window,
                "test".into(),
                "We5MkaEJOs0".into(),
                None,
                None,
                [0.1, 0.2, 0.8, 0.675],
            )?;
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(12));
                let on_main = handle.clone();
                handle
                    .run_on_main_thread(move || {
                        let window = on_main.get_webview_window("main").unwrap();
                        learn::show_lesson_player(
                            window,
                            "test".into(),
                            "We5MkaEJOs0".into(),
                            None,
                            None,
                            [0.12, 0.2, 0.7, 0.59],
                        )
                        .unwrap();
                        learn::inspect_for_smoke_test();
                    })
                    .unwrap();
                std::thread::sleep(std::time::Duration::from_secs(8));
                handle.exit(2);
            });
            Ok(())
        })
        .run(context)
        .expect("test host failed");
}
