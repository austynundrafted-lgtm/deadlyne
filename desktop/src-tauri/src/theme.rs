//! Light or dark, for the parts the system draws: the window behind the page, file dialogs, and on
//! iPad the status bar and Files sheets. The interface owns the choice (`../../src/lib/theme.ts`)
//! and sends it here. A copy on disk lets the next launch open in the right color, before the page
//! has loaded.

use std::path::PathBuf;
use tauri::{window::Color, AppHandle, Manager, Theme};

fn file(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app.path().app_data_dir()?.join("theme"))
}

#[tauri::command]
pub fn set_theme(app: AppHandle, theme: Theme) -> Result<(), String> {
    show(&app, theme);
    let file = file(&app).map_err(|error| error.to_string())?;
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    std::fs::write(file, theme.to_string()).map_err(|error| error.to_string())
}

/// At launch. The window already exists, in the dark color from `tauri.conf.json`, but isn't drawn yet.
pub fn restore(app: &AppHandle) {
    let light = file(app).and_then(|file| Ok(std::fs::read_to_string(file)?)).is_ok_and(|theme| theme == "light");
    show(app, if light { Theme::Light } else { Theme::Dark });
}

fn show(app: &AppHandle, theme: Theme) {
    #[cfg(desktop)]
    app.set_theme(Some(theme));
    // The same colors as --background in `../../src/index.css`.
    let canvas = if theme == Theme::Light { Color(0xe6, 0xe6, 0xe6, 0xff) } else { Color(0x1b, 0x1b, 0x1b, 0xff) };
    for window in app.webview_windows().into_values() {
        let _ = window.set_background_color(Some(canvas));
        // Files, Quick Look and sharing take their style from the window they open over. It's
        // missing during launch; the page sends the theme again once it has loaded.
        #[cfg(target_os = "ios")]
        let _ = window.with_webview(move |webview| unsafe {
            use objc2::{msg_send, runtime::AnyObject};
            let controller = webview.view_controller() as *mut AnyObject;
            let view: *mut AnyObject = msg_send![controller, view];
            let window: *mut AnyObject = msg_send![view, window];
            if !window.is_null() {
                let style: isize = if theme == Theme::Light { 1 } else { 2 }; // UIUserInterfaceStyle
                let _: () = msg_send![window, setOverrideUserInterfaceStyle: style];
            }
        });
    }
}
