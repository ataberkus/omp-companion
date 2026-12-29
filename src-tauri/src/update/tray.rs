//! The update in the tray menu.

use super::*;

pub enum TrayItem {
    Check,
    Downloading(Option<u8>),
    Install(String),
    Ready(String),
    Installing,
}

pub fn tray_item(shell: &Shell) -> TrayItem {
    let flow = FLOW.lock();
    if flow.applying || shell.updating.load(Ordering::SeqCst) {
        TrayItem::Installing
    } else if let Some(ready) = &flow.ready {
        TrayItem::Ready(ready.version.clone())
    } else if flow.job.is_some() {
        TrayItem::Downloading(flow.percent)
    } else {
        shell.update.lock().as_ref().map_or(TrayItem::Check, |u| TrayItem::Install(u.version.clone()))
    }
}

pub(super) fn set_tray_percent(app: &AppHandle, percent: Option<u8>) {
    let changed = {
        let mut flow = FLOW.lock();
        let step = |p: Option<u8>| p.map(|p| p / 5);
        let changed = step(flow.percent) != step(percent);
        flow.percent = percent;
        changed
    };
    if changed {
        refresh_menu(app);
    }
}
