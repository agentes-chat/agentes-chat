//! WebKitGTK can omit all files from a paste, even when GTK offers a screenshot or file list.
//! No site-callable command and no paths from the page. Only the isolated top frame can ask.
use base64::{engine::general_purpose::STANDARD, Engine};
use gtk::{gdk, gio, glib, prelude::*, Clipboard};
use std::{fs::OpenOptions, io::Read, os::unix::fs::OpenOptionsExt};
use webkit2gtk::{
    UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime, WebView,
    WebViewExt,
};

const WORLD: &str = "chatPaste";
const MAX_BYTES: usize = 256 * 1024 * 1024; // DRIVE_FILE_BYTES
const MAX_FILES: usize = 10; // MAX_MESSAGE_ATTACHMENTS

pub fn install(view: &WebView, app: tauri::AppHandle) {
    let Some(manager) = view.user_content_manager() else {
        return;
    };
    let weak = view.downgrade();
    manager.connect_script_message_received(Some(WORLD), move |_, message| {
        let Some(view) = weak.upgrade() else { return };
        let Some(site) = crate::main_window::site(&app) else {
            return;
        };
        let Some(url) = view.uri().and_then(|s| tauri::Url::parse(&s).ok()) else {
            return;
        };
        if !view.has_focus() || url.origin() != site.origin() {
            return;
        }
        let Some(id) = message.js_value().map(|v| v.to_string()) else {
            return;
        };
        if id.is_empty() || id.len() > 48 || !id.bytes().all(|b| b.is_ascii_digit() || b == b'-') {
            return;
        }
        read_clipboard(view, id);
    });
    if manager.register_script_message_handler_in_world(WORLD, WORLD) {
        manager.add_script(&UserScript::for_world(
            include_str!("paste.js"),
            UserContentInjectedFrames::TopFrame,
            UserScriptInjectionTime::Start,
            WORLD,
            &[],
            &[],
        ));
    }
}

struct Attachment {
    name: String,
    mime: String,
    bytes: Vec<u8>,
}

fn local_file(uri: &str) -> Option<Attachment> {
    let (path, host) = glib::filename_from_uri(uri).ok()?;
    if host.is_some() || !path.is_absolute() {
        return None;
    }
    if !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() != meta.len() as usize {
        return None;
    }
    let name = path.file_name()?.to_str()?.to_owned();
    let mime = gio::content_type_guess(Some(&path), None).0.to_string();
    Some(Attachment { name, mime, bytes })
}

fn read_clipboard(view: WebView, id: String) {
    let clipboard = Clipboard::get(&gdk::SELECTION_CLIPBOARD);
    clipboard.request_contents(
        &gdk::Atom::intern("text/uri-list"),
        move |clipboard, data| {
            let uris = data.uris();
            if !uris.is_empty() {
                glib::spawn_future_local(async move {
                    for uri in uris.into_iter().take(MAX_FILES) {
                        if let Ok(Some(file)) = gio::spawn_blocking(move || local_file(&uri)).await
                        {
                            if !send(&view, &id, file).await {
                                return;
                            }
                        }
                    }
                    reply(&view, &id, "").await;
                });
                return;
            }
            clipboard.request_image(move |_, image| {
                let bytes = image
                    .filter(|p| p.byte_length() <= MAX_BYTES)
                    .and_then(|p| p.save_to_bufferv("png", &[]).ok());
                glib::spawn_future_local(async move {
                    if let Some(bytes) = bytes.filter(|b| b.len() <= MAX_BYTES) {
                        send(
                            &view,
                            &id,
                            Attachment {
                                name: "image.png".into(),
                                mime: "image/png".into(),
                                bytes,
                            },
                        )
                        .await;
                    }
                    reply(&view, &id, "").await;
                });
            });
        },
    );
}

// Bound each trip through WebKit, including for a large file copied from the file manager.
async fn send(view: &WebView, id: &str, file: Attachment) -> bool {
    for chunk in file.bytes.chunks(384 * 1024) {
        if !reply(view, id, &STANDARD.encode(chunk)).await {
            return false;
        }
    }
    reply(
        view,
        id,
        &serde_json::json!([file.name, file.mime]).to_string(),
    )
    .await
}

async fn reply(view: &WebView, id: &str, value: &str) -> bool {
    let script = format!("receivePaste('{id}', {})", serde_json::json!(value));
    view.evaluate_javascript_future(&script, Some(WORLD), None)
        .await
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_regular_files_within_the_upload_limit() {
        let folder = std::env::temp_dir().join(format!("chat-paste-{}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        let path = folder.join("sample file.csv");
        std::fs::write(&path, b"a,b").unwrap();
        let uri = glib::filename_to_uri(&path, None).unwrap();
        let file = local_file(&uri).unwrap();
        assert_eq!(file.name, "sample file.csv");
        assert_eq!(file.bytes, b"a,b");
        assert!(local_file(path.to_str().unwrap()).is_none());
        assert!(local_file(&uri.replace("file://", "file://example.com")).is_none());
        assert!(local_file("https://example.com/sample.csv").is_none());
        assert!(local_file(&glib::filename_to_uri(&folder, None).unwrap()).is_none());
        let link = folder.join("link");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(local_file(&glib::filename_to_uri(&link, None).unwrap()).is_none());
        std::fs::File::create(&path)
            .unwrap()
            .set_len(MAX_BYTES as u64 + 1)
            .unwrap();
        assert!(local_file(&uri).is_none());
        std::fs::remove_dir_all(folder).unwrap();
    }
}
