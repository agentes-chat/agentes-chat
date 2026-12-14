//! EducUp OS shipped as `io.educup.chat.desktop` before it became `io.educup.os.desktop`. Tauri and the system's web
//! view keep everything per identifier: the config, data, local data and cache folders (servers, setup, window,
//! Compatibility mode, crash marker, the site's offline cache, logs), and the web view's storage and cookies (under
//! the local data folder on Linux and Windows, in `~/Library/WebKit` and `~/Library/HTTPStorages` on a Mac).
//!
//! Before anything else starts, each of those entries the new identifier is missing is copied once from the former
//! one. The former entries stay where they are, so an older build still opens with them. The upstream
//! `chat.agentes.desktop` folders belong to another app; only the Compatibility mode switch comes from there
//! (graphics.rs `read_early_compat`).

use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The identifier EducUp OS used before `servers::EDUCUP_IDENTIFIER`.
pub const FORMER_EDUCUP_IDENTIFIER: &str = "io.educup.chat.desktop";

/// The folders that hold one entry (or a few, such as `<id>.binarycookies`) per identifier, as Tauri's `dirs` and the
/// system web view resolve them.
fn bases() -> Vec<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let mut bases: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        if let Some(home) = home {
            let library = home.join("Library");
            for name in ["Application Support", "Caches", "WebKit", "HTTPStorages"] {
                bases.push(library.join(name));
            }
        }
    } else if cfg!(windows) {
        for var in ["APPDATA", "LOCALAPPDATA"] {
            if let Some(dir) = std::env::var_os(var).map(PathBuf::from).filter(|p| p.is_absolute()) {
                bases.push(dir);
            }
        }
    } else {
        let xdg = |var: &str, fallback: &str| {
            std::env::var_os(var)
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .or_else(|| home.as_ref().map(|home| home.join(fallback)))
        };
        bases.extend(xdg("XDG_CONFIG_HOME", ".config"));
        bases.extend(xdg("XDG_DATA_HOME", ".local/share"));
        bases.extend(xdg("XDG_CACHE_HOME", ".cache"));
    }
    bases.dedup();
    bases
}

/// At the app's start (lib.rs `run`), for the EducUp build only.
pub fn migrate(identifier: &str) {
    if identifier != crate::servers::EDUCUP_IDENTIFIER {
        return;
    }
    for base in bases() {
        migrate_base(&base, FORMER_EDUCUP_IDENTIFIER, identifier);
    }
}

/// In `base`, every entry named `former` or `former.<suffix>` is copied to `current` or `current.<suffix>` when that
/// name is free. Each copy lands under a temporary name first and takes its own only when complete: an interrupted
/// one is tried again at the next opening, and a target that exists (even half made by the app) is never touched.
pub(crate) fn migrate_base(base: &Path, former: &str, current: &str) -> Vec<PathBuf> {
    let mut copied = Vec::new();
    let Ok(entries) = fs::read_dir(base) else { return copied };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(suffix) = name.to_str().and_then(|n| n.strip_prefix(former)) else { continue };
        if !(suffix.is_empty() || suffix.starts_with('.')) {
            continue;
        }
        let target = base.join(format!("{current}{suffix}"));
        if fs::symlink_metadata(&target).is_ok() {
            continue;
        }
        if copy_whole(&entry.path(), &target).is_ok() {
            copied.push(target);
        }
    }
    copied
}

fn copy_whole(from: &Path, to: &Path) -> io::Result<()> {
    let mut temp: OsString = to.as_os_str().to_owned();
    temp.push(format!(".migrating-{}", std::process::id()));
    let temp = PathBuf::from(temp);
    let _ = remove(&temp);
    let result = copy_tree(from, &temp).and_then(|()| {
        if fs::symlink_metadata(to).is_ok() {
            return Err(io::Error::from(io::ErrorKind::AlreadyExists));
        }
        fs::rename(&temp, to)
    });
    if result.is_err() {
        let _ = remove(&temp);
    }
    result
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(e) => Err(e),
    }
}

/// Files, folders and (on Unix) links as they are. Anything else, such as a socket, is skipped.
fn copy_tree(from: &Path, to: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(from)?;
    let kind = meta.file_type();
    if kind.is_dir() {
        fs::create_dir(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            copy_tree(&entry.path(), &to.join(entry.file_name()))?;
        }
        Ok(())
    } else if kind.is_file() {
        fs::copy(from, to).map(|_| ())
    } else if kind.is_symlink() {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(fs::read_link(from)?, to)
        }
        #[cfg(not(unix))]
        {
            Ok(())
        }
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("agentes-identity-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    const CURRENT: &str = crate::servers::EDUCUP_IDENTIFIER;

    #[test]
    fn the_former_educup_folders_are_copied_once_and_kept() {
        let base = scratch("copy");
        let former = base.join(FORMER_EDUCUP_IDENTIFIER);
        fs::create_dir_all(former.join("EBWebView/Default")).unwrap();
        fs::write(former.join("servers.json"), r#"{"current":"https://os.educup.io","servers":[]}"#).unwrap();
        fs::write(former.join("EBWebView/Default/Cookies"), "cookies").unwrap();
        fs::write(base.join(format!("{FORMER_EDUCUP_IDENTIFIER}.binarycookies")), "mac cookies").unwrap();
        // Neither another app's folder nor a longer name that only starts like the former one.
        fs::create_dir_all(base.join("chat.agentes.desktop")).unwrap();
        fs::create_dir_all(base.join(format!("{FORMER_EDUCUP_IDENTIFIER}x"))).unwrap();

        let mut copied = migrate_base(&base, FORMER_EDUCUP_IDENTIFIER, CURRENT);
        copied.sort();
        assert_eq!(copied, vec![base.join(CURRENT), base.join(format!("{CURRENT}.binarycookies"))]);
        let current = base.join(CURRENT);
        assert_eq!(
            fs::read_to_string(current.join("servers.json")).unwrap(),
            r#"{"current":"https://os.educup.io","servers":[]}"#
        );
        assert_eq!(fs::read_to_string(current.join("EBWebView/Default/Cookies")).unwrap(), "cookies");
        assert_eq!(fs::read_to_string(base.join(format!("{CURRENT}.binarycookies"))).unwrap(), "mac cookies");
        // The originals stay for an older build.
        assert!(former.join("servers.json").is_file());
        assert!(base.join(format!("{FORMER_EDUCUP_IDENTIFIER}.binarycookies")).is_file());
        assert!(!base.join(format!("{CURRENT}x")).exists());
        // No temporary copy is left behind.
        let left: Vec<_> = fs::read_dir(&base)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".migrating-"))
            .collect();
        assert!(left.is_empty());

        // Later openings keep what the new build changed, even a file it removed.
        fs::write(current.join("servers.json"), "new").unwrap();
        fs::remove_file(current.join("EBWebView/Default/Cookies")).unwrap();
        assert!(migrate_base(&base, FORMER_EDUCUP_IDENTIFIER, CURRENT).is_empty());
        assert_eq!(fs::read_to_string(current.join("servers.json")).unwrap(), "new");
        assert!(!current.join("EBWebView/Default/Cookies").exists());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_folder_the_new_build_already_has_is_left_alone() {
        let base = scratch("kept");
        fs::create_dir_all(base.join(FORMER_EDUCUP_IDENTIFIER)).unwrap();
        fs::write(base.join(FORMER_EDUCUP_IDENTIFIER).join("servers.json"), "old").unwrap();
        fs::create_dir_all(base.join(CURRENT)).unwrap();
        fs::write(base.join(CURRENT).join("window.json"), "new").unwrap();

        assert!(migrate_base(&base, FORMER_EDUCUP_IDENTIFIER, CURRENT).is_empty());
        assert!(!base.join(CURRENT).join("servers.json").exists());
        assert_eq!(fs::read_to_string(base.join(CURRENT).join("window.json")).unwrap(), "new");
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn nothing_to_copy_without_a_former_folder() {
        let base = scratch("none");
        assert!(migrate_base(&base, FORMER_EDUCUP_IDENTIFIER, CURRENT).is_empty());
        assert!(!base.join(CURRENT).exists());
        assert!(migrate_base(&base.join("missing"), FORMER_EDUCUP_IDENTIFIER, CURRENT).is_empty());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn the_upstream_build_migrates_nothing() {
        // `migrate` acts only for the EducUp identifier; the upstream one keeps its own folders.
        let legacy: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_ne!(legacy["identifier"], CURRENT);
        let educup: serde_json::Value = serde_json::from_str(include_str!("../tauri.educup.conf.json")).unwrap();
        assert_eq!(educup["identifier"], CURRENT);
        assert_ne!(FORMER_EDUCUP_IDENTIFIER, CURRENT);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_bases_follow_xdg() {
        let bases = bases();
        assert!((1..=3).contains(&bases.len()), "{bases:?}");
        assert!(bases.iter().all(|b| b.is_absolute()));
    }
}
