use crate::rpc::HostHandle;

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
