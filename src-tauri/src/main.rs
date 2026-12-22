// No console window behind the app in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

/// Asks where to save an export and writes it. Returns false if the person cancelled.
/// Async so the save dialog does not block the window.
#[tauri::command]
async fn save_csv(app: tauri::AppHandle, name: String, text: String) -> Result<bool, String> {
    let picked = app.dialog().file().set_file_name(name).add_filter("CSV spreadsheet", &["csv"]).blocking_save_file();
    let Some(picked) = picked else { return Ok(false) };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    Ok(true)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![save_csv])
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                window.set_title(&format!("Snowmark {}", app.package_info().version))?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("could not start Snowmark");
}
