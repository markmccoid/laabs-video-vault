use std::sync::Mutex;

use tauri::{Emitter, Manager, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

/// Release builds serve the app from `http://localhost:PORT` instead of
/// `tauri://localhost`. YouTube's embed won't play without a `Referer`
/// (error 153), and WebKit sends none from the `tauri://` scheme. Dev builds
/// already load from Vite's `http://localhost:1420`.
///
/// Keep this port the same from release to release: the sign-in is kept in
/// localStorage, which belongs to the origin, so a new port signs everyone out.
/// It must also match `remote.urls` in `capabilities/default.json`.
#[cfg(not(debug_assertions))]
const PORT: u16 = 41420;
#[cfg(debug_assertions)]
use tauri_plugin_localhost as _;

// ─── Folder Files (.vfolder, docs/folder-files-plan.md) ──────────────────────

/// `.vfolder` files Finder asked us to open before the page was ready to hear
/// about them. The page takes them with `take_opened_folder_files` on start.
#[derive(Default)]
struct OpenedFiles(Mutex<Vec<String>>);

/// Longest file read, in bytes (core's MAX_FOLDER_FILE_CHARS, with room for UTF-8).
const MAX_FOLDER_FILE_BYTES: u64 = 64 * 1024 * 1024;

fn is_folder_file(path: &std::path::Path) -> bool {
    path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("vfolder")).unwrap_or(false)
}

/// Read a `.vfolder` file the user opened, dropped, or picked. Nothing else.
#[tauri::command]
fn read_folder_file(path: String) -> Result<String, String> {
    let path = std::path::PathBuf::from(path);
    if !is_folder_file(&path) {
        return Err("That isn't a .vfolder file.".into());
    }
    let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
    if size > MAX_FOLDER_FILE_BYTES {
        return Err("This folder file is too large.".into());
    }
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Ask where to save a Folder File, then write it. Returns false if cancelled.
#[tauri::command]
async fn save_folder_file(app: tauri::AppHandle, file_name: String, contents: String) -> Result<bool, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_file_name(&file_name)
        .add_filter("LAABS Video Vault Folder", &["vfolder"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let mut path = picked.into_path().map_err(|e| e.to_string())?;
    if !is_folder_file(&path) {
        path.set_extension("vfolder");
    }
    std::fs::write(&path, contents).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn take_opened_folder_files(state: tauri::State<OpenedFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_localhost::Builder::new(PORT).build());

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(OpenedFiles::default())
        .invoke_handler(tauri::generate_handler![read_folder_file, save_folder_file, take_opened_folder_files])
        // The main window is `"create": false` in tauri.conf.json so it can be
        // pointed at the localhost server here in release builds.
        .setup(|app| {
            #[allow(unused_mut)]
            let mut config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .cloned()
                .expect("tauri.conf.json has no main window");
            #[cfg(not(debug_assertions))]
            {
                config.url = tauri::WebviewUrl::External(
                    format!("http://localhost:{PORT}").parse().expect("valid localhost URL"),
                );
            }
            WebviewWindowBuilder::from_config(app.handle(), &config)?.build()?;
            Ok(())
        })
        // On the Mac, closing the window (⌘W or the red button) hides it and the
        // app keeps running in the Dock, so the capture hotkeys keep working. ⌘Q quits.
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);
        })
        .build(tauri::generate_context!())
        .expect("error while building LAABS Video Vault");

    app.run(|_app, _event| {
        // Finder opened a .vfolder file (double-click, Open With). Queue it for
        // the page and tell it; a page that's still loading reads the queue.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &_event {
            let paths: Vec<String> = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .filter(|p| is_folder_file(p))
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            if !paths.is_empty() {
                _app.state::<OpenedFiles>().0.lock().unwrap().extend(paths);
                let _ = _app.emit("folder-files-opened", ());
                if let Some(window) = _app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        }

        // Clicking the Dock icon brings the hidden window back.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = _event {
            if let Some(window) = _app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    });
}
