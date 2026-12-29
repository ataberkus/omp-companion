//! The tray icon, the tray menu and the macOS app menu.

use super::*;

// The tray's update entry; development builds have none (they run the repo's files).
pub(crate) enum UpdateItem {
    Hidden,
    Update(update::TrayItem),
}

pub(crate) fn update_item(shell: &Shell) -> UpdateItem {
    if cfg!(debug_assertions) {
        UpdateItem::Hidden
    } else {
        UpdateItem::Update(update::tray_item(shell))
    }
}

// Start with Windows (macOS: Open at Login). The check mark is read from the login entry itself every time the menu is built.
pub(crate) fn autostart_item(app: &AppHandle, on: bool) -> tauri::Result<CheckMenuItem<Wry>> {
    CheckMenuItem::with_id(app, "autostart", autostart::LABEL, true, on, None::<&str>)
}

// While the companion starts: Open, what it is doing (or Retry after a failed start), Start with Windows and Quit.
pub(crate) fn starting_menu(app: &AppHandle, failed: bool, autostart: bool) -> tauri::Result<Menu<Wry>> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let status = if failed {
        MenuItem::with_id(app, "start_retry", "Could not start — Retry", true, None::<&str>)?
    } else {
        MenuItem::new(app, "Starting…", false, None::<&str>)?
    };
    let autostart_item = autostart_item(app, autostart)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    Menu::with_items(app, &[&open, &status, &autostart_item, &separator, &quit])
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_menu(app: &AppHandle, lan: bool, screen: bool, viewer: Option<&str>, links: &[(String, String)], update: &UpdateItem, autostart: bool) -> tauri::Result<Menu<Wry>> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let lan_item = CheckMenuItem::with_id(app, "lan", "Allow phones on my network", true, lan, None::<&str>)?;
    let screen_label = match viewer {
        Some(address) => format!("Allow screen sharing and control ({address} is viewing)"),
        None => "Allow screen sharing and control".to_owned(),
    };
    let screen_item = CheckMenuItem::with_id(app, "screen", screen_label, true, screen, None::<&str>)?;
    let autostart_item = autostart_item(app, autostart)?;
    let link_items: Vec<MenuItem<Wry>> = if links.is_empty() {
        vec![MenuItem::new(app, "No network address found", false, None::<&str>)?]
    } else {
        links
            .iter()
            .enumerate()
            .map(|(i, (label, _))| MenuItem::with_id(app, format!("link:{i}"), label, true, None::<&str>))
            .collect::<tauri::Result<_>>()?
    };
    let link_refs: Vec<&dyn IsMenuItem<Wry>> = link_items.iter().map(|i| i as &dyn IsMenuItem<Wry>).collect();
    let copy = Submenu::with_items(app, "Copy phone link", lan, &link_refs)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let update_item = match update {
        UpdateItem::Hidden => None,
        UpdateItem::Update(update::TrayItem::Check) => Some(MenuItem::with_id(app, "check_update", "Check for updates", true, None::<&str>)?),
        UpdateItem::Update(update::TrayItem::Downloading(percent)) => {
            let label = percent.map_or("Preparing update…".to_owned(), |p| format!("Downloading update {p} %…"));
            Some(MenuItem::with_id(app, "update_window", label, true, None::<&str>)?)
        }
        UpdateItem::Update(update::TrayItem::Install(version)) => Some(MenuItem::with_id(app, "update", format!("Install update {version}…"), true, None::<&str>)?),
        UpdateItem::Update(update::TrayItem::Ready(version)) => Some(MenuItem::with_id(app, "update", format!("Restart to update {version}…"), true, None::<&str>)?),
        UpdateItem::Update(update::TrayItem::Installing) => Some(MenuItem::with_id(app, "update_window", "Installing update…", true, None::<&str>)?),
    };
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let mut items: Vec<&dyn IsMenuItem<Wry>> = vec![&open, &lan_item, &copy];
    // The Screen page captures and drives the desktop through a Windows-only helper; elsewhere the companion refuses to turn it on.
    if cfg!(windows) {
        items.push(&screen_item);
    }
    items.push(&autostart_item);
    items.push(&separator);
    let channel;
    if let Some(item) = &update_item {
        let beta = update::beta(app);
        let stable_item = CheckMenuItem::with_id(app, "channel_stable", "Stable", true, !beta, None::<&str>)?;
        let beta_item = CheckMenuItem::with_id(app, "channel_beta", "Beta", true, beta, None::<&str>)?;
        let enabled = !matches!(update, UpdateItem::Update(update::TrayItem::Downloading(_) | update::TrayItem::Installing));
        channel = Submenu::with_items(app, "Update channel", enabled, &[&stable_item, &beta_item])?;
        items.push(&channel);
        items.push(item);
    }
    items.push(&quit);
    Menu::with_items(app, &items)
}

// What the tray shows: the companion's state once it runs, its startup before.
pub(crate) enum MenuState {
    Starting { failed: bool },
    Running { lan: bool, screen: bool, viewer: Option<String>, links: Vec<(String, String)>, update: UpdateItem },
}

pub(crate) fn menu_state(app: &AppHandle) -> MenuState {
    match app.try_state::<Shell>() {
        Some(shell) => MenuState::Running {
            lan: *shell.lan.lock(),
            screen: *shell.screen.lock(),
            viewer: shell.viewer.lock().clone(),
            links: shell.links.lock().clone(),
            update: update_item(&shell),
        },
        None => MenuState::Starting { failed: STARTUP.lock().as_ref().is_some_and(|s| s["state"] == "error") },
    }
}

pub(crate) fn tray_menu(app: &AppHandle, state: &MenuState, autostart: bool) -> tauri::Result<Menu<Wry>> {
    match state {
        MenuState::Starting { failed } => starting_menu(app, *failed, autostart),
        MenuState::Running { lan, screen, viewer, links, update } => build_menu(app, *lan, *screen, viewer.as_deref(), links, update, autostart),
    }
}

pub(crate) fn tray_tooltip(state: &MenuState) -> String {
    match state {
        MenuState::Starting { failed: false } => format!("{TITLE} — starting…"),
        MenuState::Starting { failed: true } => format!("{TITLE} — could not start"),
        MenuState::Running { viewer: Some(address), .. } => format!("{TITLE} — {address} is viewing this PC"),
        MenuState::Running { .. } => TITLE.to_owned(),
    }
}

pub(crate) fn refresh_menu(app: &AppHandle) {
    let state = menu_state(app);
    // Read here, off the event loop where it can be: a registry value (Windows) or a file (macOS).
    let autostart = autostart::is_enabled();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let (Some(tray), Ok(menu)) = (handle.tray_by_id("main"), tray_menu(&handle, &state, autostart)) {
            let _ = tray.set_menu(Some(menu));
            let _ = tray.set_tooltip(Some(tray_tooltip(&state)));
        }
    });
}

// The tray's Start with Windows / Open at Login: the login entry is written or removed at once, and that entry is the
// saved choice. The menu is rebuilt from what is really there, so a write that failed never shows as done.
pub(crate) fn toggle_autostart(app: &AppHandle) {
    let on = !autostart::is_enabled();
    match autostart::set(on) {
        Ok(()) if on => {
            // Said once, the first time it is turned on.
            let marker = app.path().app_config_dir().ok().map(|d| d.join("start-at-login-confirmed"));
            if marker.as_ref().is_some_and(|m| !m.exists()) {
                if let Some(m) = &marker {
                    let _ = m.parent().map(fs::create_dir_all);
                    let _ = fs::write(m, b"");
                }
                #[cfg(target_os = "macos")]
                let body = format!("{TITLE} will open when you log in, in the menu bar.");
                #[cfg(not(target_os = "macos"))]
                let body = format!("{TITLE} will start when you sign in to Windows.");
                let _ = app.notification().builder().title(TITLE).body(body).show();
            }
        }
        Ok(()) => {}
        Err(e) => {
            app.dialog()
                .message(format!("Could not change {}\n\n{e}", autostart::LABEL))
                .title(TITLE)
                .kind(MessageDialogKind::Error)
                .show(|_| {});
        }
    }
    refresh_menu(app);
}

pub(crate) fn toggle_lan(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let on = !*shell.lan.lock();
    match shell.host().request(json!({ "cmd": "lan", "on": on }), Duration::from_secs(15)) {
        Ok(reply) => *shell.lan.lock() = reply["lan"].as_bool().unwrap_or(false),
        Err(e) => {
            *shell.lan.lock() = false;
            app.dialog()
                .message(format!("Could not change network access\n\n{e}"))
                .title(TITLE)
                .kind(MessageDialogKind::Error)
                .show(|_| {});
        }
    }
    *shell.links.lock() = fetch_links(&shell.host());
    refresh_menu(app);
}

// Remembered across launches like network access (the host saves it). Turning it off ends a running view at once.
pub(crate) fn toggle_screen(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let on = !*shell.screen.lock();
    // Off goes into effect here, before the request: the host reports the dropped viewer ahead of its reply.
    if !on {
        *shell.screen.lock() = false;
    }
    match shell.host().request(json!({ "cmd": "screen", "on": on }), Duration::from_secs(15)) {
        Ok(reply) => *shell.screen.lock() = reply["screen"].as_bool().unwrap_or(false),
        Err(e) => {
            *shell.screen.lock() = false;
            app.dialog()
                .message(format!("Could not change screen sharing\n\n{e}"))
                .title(TITLE)
                .kind(MessageDialogKind::Error)
                .show(|_| {});
        }
    }
    refresh_menu(app);
}

pub(crate) fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref().to_owned();
    if id == "open" {
        return show_main(app);
    }
    // Off the event loop: requests and dialogs below block.
    let app = app.clone();
    thread::spawn(move || match id.as_str() {
        "autostart" => toggle_autostart(&app),
        "quit" => quit(&app, QuitReason::User),
        "start_retry" => startup_action(&app, "retry"),
        // Only in the running menu: the companion's own settings.
        _ if app.try_state::<Shell>().is_none() => {}
        "lan" => toggle_lan(&app),
        "screen" => toggle_screen(&app),
        "update" => install_update(&app),
        "check_update" => check_now(&app),
        "channel_stable" => update::select_channel(&app, false),
        "channel_beta" => update::select_channel(&app, true),
        "update_window" => update::focus(&app),
        _ => {
            let Some(i) = id.strip_prefix("link:").and_then(|i| i.parse::<usize>().ok()) else { return };
            let url = app.state::<Shell>().links.lock().get(i).map(|(_, url)| url.clone());
            if let Some(url) = url {
                let _ = app.clipboard().write_text(url);
            }
        }
    });
}

pub(crate) fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let state = menu_state(app);
    let menu = tray_menu(app, &state, autostart::is_enabled())?;
    let tray = TrayIconBuilder::with_id("main").tooltip(tray_tooltip(&state)).menu(&menu).on_menu_event(on_menu_event);
    // macOS: a monochrome template image that the menu bar tints for its light or dark look, and the menu on click like
    // every other menu bar item (Open is its first entry; the Dock icon opens the window too).
    #[cfg(target_os = "macos")]
    let tray = tray.icon(menu_bar_icon()).icon_as_template(true).show_menu_on_left_click(true);
    // Windows: the app icon; double-click opens the window, right-click the menu.
    #[cfg(not(target_os = "macos"))]
    let tray = tray
        .icon(app.default_window_icon().unwrap().clone())
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } = event {
                show_main(tray.app_handle());
            }
        });
    tray.build(app)?;
    Ok(())
}

// 36×36 px black-on-transparent mark (18 pt on Retina menu bars); decoded at compile time on every platform, so a broken
// file fails every build rather than only the macOS one.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn menu_bar_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-template.png")
}

// macOS gives every app a menu bar menu. Edit is what makes Cmd+C, Cmd+V, Cmd+X, Cmd+A and Cmd+Z work in the page.
// AppKit's own Quit item (terminate:) would end the app on the spot, without the question Quit asks while sessions are
// working, so Cmd+Q is a plain item handled by on_app_menu_event. Built on every platform, used on macOS only.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    use tauri::menu::{AboutMetadata, WINDOW_SUBMENU_ID};
    let about = AboutMetadata { name: Some(TITLE.into()), version: Some(app.package_info().version.to_string()), ..Default::default() };
    let app_items = Submenu::with_items(
        app,
        TITLE,
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(about))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "app_quit", format!("Quit {TITLE}"), true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(app, "View", true, &[&PredefinedMenuItem::fullscreen(app, None)?])?;
    // This id makes AppKit list the open windows in it.
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_items, &edit, &view, &window])
}

// Every menu event reaches this handler, the tray menu's included; it acts on the app menu's Quit only.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn on_app_menu_event(app: &AppHandle, event: MenuEvent) {
    if event.id().as_ref() != "app_quit" {
        return;
    }
    // Still starting: no session to save yet; boot stops the starting Bun and ends the app.
    if app.try_state::<Shell>().is_none() {
        return quit_starting(app);
    }
    // Off the event loop: quit() asks and waits for the companion.
    let app = app.clone();
    thread::spawn(move || quit(&app, QuitReason::User));
}
