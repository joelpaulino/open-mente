//! OpenMente desktop shell.
//!
//! The shell is deliberately thin: it starts the gateway sidecar (a Bun-compiled
//! binary), waits for its `OPENMENTE_READY {"port":N}` line, and points the main
//! window at the gateway's web UI. Closing the window hides it; the app keeps
//! running in the tray so the gateway (and later, the scheduler) stays alive.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Deserialize;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    webview::NewWindowResponse,
    AppHandle, Manager, RunEvent, Url, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_notification::NotificationExt as _;
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

const READY_PREFIX: &str = "OPENMENTE_READY ";
/// A reminder from the gateway, e.g. `OPENMENTE_NOTIFY {"title":"Study session at 7:00 PM","body":"..."}`.
const NOTIFY_PREFIX: &str = "OPENMENTE_NOTIFY ";
/// Passed by the login item so a login launch starts quietly in the tray.
const HIDDEN_ARG: &str = "--hidden";
const AUTOSTART_MARKER: &str = "autostart-initialized";

#[derive(Default)]
struct GatewayState {
    child: Mutex<Option<CommandChild>>,
    quitting: AtomicBool,
}

#[derive(Deserialize)]
struct Ready {
    port: u16,
}

/// Parses the gateway's ready line, e.g. `OPENMENTE_READY {"port":51234,"version":"0.1.0"}`.
pub fn parse_ready_line(line: &str) -> Option<u16> {
    let json = line.trim().strip_prefix(READY_PREFIX)?;
    serde_json::from_str::<Ready>(json).ok().map(|r| r.port)
}

#[derive(Deserialize, Debug, PartialEq)]
pub struct Notify {
    pub title: String,
    pub body: String,
}

/// Parses a reminder line from the gateway (P3: desktop notifications).
pub fn parse_notify_line(line: &str) -> Option<Notify> {
    let json = line.trim().strip_prefix(NOTIFY_PREFIX)?;
    serde_json::from_str::<Notify>(json).ok()
}

/// A link the app hands to the learner's browser: a web address that isn't the app's own page.
/// (The app's page is served from this computer; anything else `http(s)` is somewhere else.)
pub fn is_external(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]") | None)
}

/// The main window, made here (not from the config alone) so that a link meant for a new window
/// ("Open the original", a resource's page, where to get an API key) opens in the learner's
/// browser. The web view opens no windows of its own, so without this such a link does nothing.
fn build_main_window(app: &AppHandle) -> tauri::Result<()> {
    let config = app.config().app.windows.iter().find(|w| w.label == "main").expect("the main window is configured");
    let opener = app.clone();
    WebviewWindowBuilder::from_config(app, config)?
        .on_new_window(move |url, _features| {
            if is_external(&url) {
                #[allow(deprecated)] // the shell plugin's opener; it's the plugin this app already ships
                if let Err(err) = opener.shell().open(url.as_str(), None) {
                    eprintln!("[desktop] could not open {url} in the browser: {err}");
                }
            }
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn spawn_gateway(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let resources = app.path().resource_dir()?;
    let web_dir = resources.join("web");
    // Python + SymPy for the math checker, shipped with the app so it works offline.
    let pyodide_dir = resources.join("pyodide");
    // The search model and its runtime, shipped with the app: search by meaning runs on this computer.
    let embed_dir = resources.join("embeddings");
    let (mut events, child) = app
        .shell()
        .sidecar("openmente-gateway")?
        .env("OPENMENTE_PORT", "0")
        .env("OPENMENTE_WEB_DIR", web_dir)
        .env("OPENMENTE_PYODIDE_DIR", format!("{}/", pyodide_dir.display()))
        .env("OPENMENTE_PYODIDE_CACHE", &pyodide_dir)
        .env("OPENMENTE_EMBED_DIR", &embed_dir)
        // The gateway exits when our end of its stdin closes, so it never outlives the app.
        .env("OPENMENTE_EXIT_ON_STDIN_CLOSE", "1")
        .spawn()?;
    *app.state::<GatewayState>().child.lock().unwrap() = Some(child);

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stdout(bytes) => {
                    // A chunk can hold several lines.
                    for line in String::from_utf8_lossy(&bytes).lines() {
                        if let Some(port) = parse_ready_line(line) {
                            let url = Url::parse(&format!("http://127.0.0.1:{port}/")).expect("valid URL");
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.navigate(url);
                            }
                        } else if let Some(n) = parse_notify_line(line) {
                            if let Err(err) = app.notification().builder().title(&n.title).body(&n.body).show() {
                                eprintln!("[desktop] could not show a notification: {err}");
                            }
                        }
                    }
                }
                CommandEvent::Stderr(bytes) => eprint!("{}", String::from_utf8_lossy(&bytes)),
                CommandEvent::Error(err) => eprintln!("[desktop] gateway error: {err}"),
                CommandEvent::Terminated(status) => {
                    let state = app.state::<GatewayState>();
                    state.child.lock().unwrap().take();
                    if state.quitting.load(Ordering::SeqCst) {
                        break;
                    }
                    eprintln!(
                        "[desktop] gateway exited unexpectedly: code={:?} signal={:?}",
                        status.code, status.signal
                    );
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.eval(
                            "document.body.innerHTML = '<p style=\"font-family:system-ui;padding:2rem\">\
                             OpenMente stopped unexpectedly. Quit it from the menu bar icon and open it again.</p>'",
                        );
                    }
                }
                _ => {}
            }
        }
    });
    Ok(())
}

fn stop_gateway(app: &AppHandle) {
    let state = app.state::<GatewayState>();
    state.quitting.store(true, Ordering::SeqCst);
    let child = state.child.lock().unwrap().take();
    if let Some(child) = child {
        let _ = child.kill();
    }
}

/// Launch at login is on by default (the tutor needs to be running to prepare sessions
/// and send reminders), but only set once so a user who turns it off stays off.
fn init_autostart_once(app: &AppHandle) {
    let Ok(dir) = app.path().app_config_dir() else { return };
    let marker = dir.join(AUTOSTART_MARKER);
    if marker.exists() {
        return;
    }
    if let Err(err) = app.autolaunch().enable() {
        eprintln!("[desktop] could not enable launch at login: {err}");
        return;
    }
    let _ = std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&marker, b"1"));
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
    let open = MenuItem::with_id(app, "open", "Open OpenMente", true, None::<&str>)?;
    let login = CheckMenuItem::with_id(app, "login", "Launch at Login", true, autostart_enabled, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit OpenMente", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &PredefinedMenuItem::separator(app)?,
            &login,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let login_item = login.clone();
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("OpenMente")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "login" => {
                let autolaunch = app.autolaunch();
                let result = if autolaunch.is_enabled().unwrap_or(false) {
                    autolaunch.disable()
                } else {
                    autolaunch.enable()
                };
                if let Err(err) = result {
                    eprintln!("[desktop] could not change launch at login: {err}");
                }
                let _ = login_item.set_checked(autolaunch.is_enabled().unwrap_or(false));
            }
            "quit" => app.exit(0),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // Must be registered first: a second launch just focuses the running app.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| show_main(app)))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![HIDDEN_ARG])))
        .manage(GatewayState::default())
        .setup(|app| {
            let handle = app.handle().clone();
            init_autostart_once(&handle);
            build_main_window(&handle)?;
            build_tray(&handle)?;
            spawn_gateway(&handle)?;
            if !std::env::args().any(|arg| arg == HIDDEN_ARG) {
                show_main(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build OpenMente");

    app.run(|app, event| match event {
        RunEvent::Exit => stop_gateway(app),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(app),
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::{is_external, parse_notify_line, parse_ready_line, Notify};
    use tauri::Url;

    #[test]
    fn only_web_addresses_elsewhere_go_to_the_browser() {
        let external = |s: &str| is_external(&Url::parse(s).unwrap());
        assert!(external("https://arxiv.org/abs/1706.03762"));
        assert!(external("http://example.com/page"));
        // The app's own page, and anything that isn't a web address, stays put.
        assert!(!external("http://127.0.0.1:51234/"));
        assert!(!external("http://localhost:5173/x"));
        assert!(!external("file:///etc/passwd"));
        assert!(!external("javascript:alert(1)"));
        assert!(!external("mailto:someone@example.com"));
    }

    #[test]
    fn parses_notify_line() {
        assert_eq!(
            parse_notify_line("OPENMENTE_NOTIFY {\"title\":\"Study session at 7:00 PM\",\"body\":\"Up next: Limits.\"}\n"),
            Some(Notify { title: "Study session at 7:00 PM".into(), body: "Up next: Limits.".into() })
        );
        assert_eq!(parse_notify_line("OPENMENTE_NOTIFY {\"title\":1}"), None);
        assert_eq!(parse_notify_line("OPENMENTE_READY {\"port\":1}"), None);
    }

    #[test]
    fn parses_ready_line() {
        assert_eq!(parse_ready_line("OPENMENTE_READY {\"port\":51234,\"version\":\"0.1.0\"}\n"), Some(51234));
    }

    #[test]
    fn ignores_other_output() {
        assert_eq!(parse_ready_line("[gateway] listening"), None);
        assert_eq!(parse_ready_line("OPENMENTE_READY not-json"), None);
        assert_eq!(parse_ready_line("OPENMENTE_READY {\"port\":99999}"), None);
    }
}
