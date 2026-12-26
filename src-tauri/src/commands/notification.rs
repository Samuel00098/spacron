use crate::rpc::HostHandle;

// Never accept an arbitrary Windows app ID from an RPC caller. Keep these
// identities in sync with electron/native/windowsNotificationIdentity.ts.
#[spacron_rpc_macro::spacron_command(async)]
pub fn notification_clear_history(packaged: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::UI::Notifications::ToastNotificationManager;
        let id = if packaged { "com.samue.spacron" } else { "com.samue.spacron.dev" };
        ToastNotificationManager::History()
            .and_then(|history| history.ClearWithId(&windows::core::HSTRING::from(id)))
            .map_err(|error| error.to_string())?;
    }
    #[cfg(not(windows))]
    let _ = packaged;
    Ok(())
}

#[derive(serde::Deserialize)]
pub struct NotificationPayload {
    title: String,
    body: String,
}

#[spacron_rpc_macro::spacron_command]
pub async fn notification_show(app: HostHandle, payload: NotificationPayload) -> Result<(), String> {
    let _ = app
        .call_shell(
            "notification.show",
            serde_json::json!({ "title": payload.title, "body": payload.body }),
        )
        .await?;
    Ok(())
}
