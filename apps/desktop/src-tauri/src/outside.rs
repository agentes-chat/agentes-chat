//! What the app starts outside itself: the system's programs, and the runner and the server here, which start others.
//!
//! An AppImage's start script (`AppRun`) puts the folders packed in it before the system's in the app's environment:
//! its libraries (`LD_LIBRARY_PATH`), Python's (`PYTHONHOME`), GTK's modules and more. They may be older than what a
//! newer system's programs need, which then don't start at all ("libsystemd.so.0: version LIBSYSTEMD_254 not found"). So
//! nothing the app starts gets them. They stay in the app's own environment, where its web view's processes find their
//! libraries.

use std::process::Command;

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

/// Every program the app starts passes here: without the AppImage's folders, and without a console window of its own on
/// Windows (the runner, the server and the tools they call are console programs, and the app has no console to lend
/// them).
pub fn program(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(target_os = "linux")]
    for (key, value) in appimage::before() {
        match value {
            Some(value) => command.env(key, value),
            None => command.env_remove(key),
        };
    }
    command
}

/// A page, or a folder, in the person's own program for it.
pub fn open(app: &AppHandle, what: &str) -> Result<(), String> {
    // The opener's own start of `xdg-open` takes no environment. In a group of its own, as what it opens outlives the app.
    #[cfg(target_os = "linux")]
    if std::env::var_os("APPIMAGE").is_some() {
        use std::os::unix::process::CommandExt;
        if let Ok(mut opening) = program(Command::new("xdg-open").arg(what)).process_group(0).spawn() {
            std::thread::spawn(move || opening.wait());
            return Ok(());
        }
    }
    app.opener().open_url(what, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
pub mod appimage {
    use std::collections::HashMap;
    use std::env::{join_paths, split_paths, vars_os};
    use std::ffi::OsString;
    use std::path::{Path, PathBuf};

    /// The variables `AppRun` put its folders in, each as it was: what the person had there comes after them, and none
    /// is a variable that wasn't set.
    pub fn before() -> Vec<(OsString, Option<OsString>)> {
        std::env::var_os("APPDIR").map(|dir| without(Path::new(&dir), vars_os())).unwrap_or_default()
    }

    fn without(dir: &Path, vars: impl Iterator<Item = (OsString, OsString)>) -> Vec<(OsString, Option<OsString>)> {
        vars.filter_map(|(key, value)| {
            let parts: Vec<PathBuf> = split_paths(&value).collect();
            if !parts.iter().any(|part| part.starts_with(dir)) {
                return None;
            }
            // An empty part is `AppRun`'s too: it names no folder, and to the loader it is the one in use.
            let theirs: Vec<_> =
                parts.into_iter().filter(|p| !p.as_os_str().is_empty() && !p.starts_with(dir)).collect();
            Some((key, join_paths(theirs).ok().filter(|rest| !rest.is_empty())))
        })
        .collect()
    }

    /// The whole environment without them, for a program that can only be given one.
    pub fn whole() -> HashMap<OsString, OsString> {
        let mut vars: HashMap<_, _> = vars_os().collect();
        for (key, value) in before() {
            match value {
                Some(value) => vars.insert(key, value),
                None => vars.remove(&key),
            };
        }
        vars
    }

    /// The app's own, when it is about to open anew and nothing of it needs them any more.
    pub fn leave() {
        for (key, value) in before() {
            match value {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn what_the_start_script_put_goes_and_the_persons_own_stays() {
            let dir = "/tmp/.mount_agenteAbCdEf";
            // As the script writes them: its folders first, then what was there, or nothing.
            let vars = [
                ("LD_LIBRARY_PATH", format!("{dir}/usr/lib/:{dir}/lib64/:/opt/cuda/lib:/home/ana/lib")),
                ("QT_PLUGIN_PATH", format!("{dir}/usr/lib/qt5/plugins/:")),
                ("PYTHONHOME", format!("{dir}/usr/")),
                ("GIO_MODULE_DIR", format!("{dir}//usr/lib/gio/modules")),
                ("PATH", format!("{dir}/usr/bin/:{dir}/bin/:/usr/local/bin:/usr/bin")),
                ("APPDIR", dir.to_string()),
                ("APPIMAGE", "/home/ana/agentes_1.0.0_amd64.AppImage".to_string()),
                ("GTK_THEME", "Adwaita:dark".to_string()),
                ("PWD", "/tmp/.mount_agenteAbCdEfOther".to_string()),
            ];
            let was = without(Path::new(dir), vars.iter().map(|(k, v)| (k.into(), v.into())));
            let was: Vec<_> = was.iter().map(|(k, v)| (k.to_str().unwrap(), v.as_deref().and_then(|v| v.to_str()))).collect();
            assert_eq!(
                was,
                [
                    ("LD_LIBRARY_PATH", Some("/opt/cuda/lib:/home/ana/lib")),
                    ("QT_PLUGIN_PATH", None),
                    ("PYTHONHOME", None),
                    ("GIO_MODULE_DIR", None),
                    ("PATH", Some("/usr/local/bin:/usr/bin")),
                    ("APPDIR", None),
                ]
            );
        }
    }
}
