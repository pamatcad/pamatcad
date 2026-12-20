//! Shared by the desktop installer and the standalone CLI.
use std::{
    env, fs,
    io::{self, Read, Seek, Write},
    os::unix::fs::{symlink, PermissionsExt},
    path::{Path, PathBuf},
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

const LINK: &str = "/usr/local/bin/pamatcad";
const DAY: u64 = 24 * 60 * 60;

fn executable(path: &Path) -> bool {
    path.metadata()
        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

// Never execute a candidate from PATH to check whether the command exists.
fn installed(link: &Path, dirs: impl Iterator<Item = PathBuf>) -> Result<bool, String> {
    if executable(link)
        || dirs
            .filter(|p| p.is_absolute())
            .any(|p| executable(&p.join("pamatcad")))
    {
        return Ok(true);
    }
    if link.symlink_metadata().is_ok() {
        return Err(format!(
            "{} already exists. Check it before installing the CLI. Nothing was replaced.",
            link.display()
        ));
    }
    Ok(false)
}

/// Return the source to link, or None if a global command already exists.
pub fn installation_status(desktop: bool) -> Result<Option<PathBuf>, String> {
    let path = env::var_os("PATH").unwrap_or_default();
    if installed(
        Path::new(LINK),
        env::split_paths(&path).chain([PathBuf::from("/usr/bin")]),
    )? {
        return Ok(None);
    }
    let source = if desktop {
        #[cfg(target_os = "linux")]
        let cli = env::current_exe()
            .map_err(|e| e.to_string())?
            .with_file_name("pamatcad");
        #[cfg(target_os = "macos")]
        let cli = PathBuf::from("/Applications/PamatCAD.app/Contents/MacOS/pamatcad");
        cli
    } else {
        env::current_exe().map_err(|e| e.to_string())?
    };
    if !executable(&source) {
        return Err(if cfg!(target_os = "macos") {
            "Move PamatCAD.app from the release DMG to Applications first."
        } else {
            "Keep pamatcad and pamatcad-editor together in the extracted directory."
        }
        .into());
    }
    if source
        .to_str()
        .is_none_or(|s| s.chars().any(char::is_control))
    {
        return Err("Move PamatCAD to a directory with a printable UTF-8 path first.".into());
    }
    Ok(Some(source))
}

#[cfg(target_os = "linux")]
const FLAGS: &str = "-sT";
#[cfg(target_os = "macos")]
const FLAGS: &str = "-sh";

pub fn manual_install_command(source: &Path) -> String {
    let quoted = source.to_string_lossy().replace('\'', "'\\''");
    let mkdir = if Path::new("/usr/local/bin").is_dir() {
        ""
    } else {
        "sudo mkdir -p /usr/local/bin && "
    };
    format!("{mkdir}sudo ln {FLAGS} '{quoted}' {LINK}")
}

fn create_link(source: &Path, link: &Path, desktop: bool) -> io::Result<()> {
    match symlink(source, link) {
        Ok(()) => return Ok(()),
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::PermissionDenied | io::ErrorKind::NotFound
            ) =>
        {
            ()
        }
        Err(e) => return Err(e),
    }
    // Only the fixed system destination may require authorization.
    if link != Path::new(LINK) {
        return Err(io::Error::other("Cannot create the link"));
    }
    #[cfg(target_os = "macos")]
    if desktop {
        // Both paths are fixed. Never interpolate a path into AppleScript.
        let script = r#"do shell script "/bin/mkdir -p /usr/local/bin && /bin/ln -sh /Applications/PamatCAD.app/Contents/MacOS/pamatcad /usr/local/bin/pamatcad" with administrator privileges"#;
        return if Command::new("/usr/bin/osascript")
            .args(["-e", script])
            .status()?
            .success()
        {
            Ok(())
        } else {
            Err(io::Error::other(
                "Administrator authorization or installation failed",
            ))
        };
    }
    let helper = if desktop {
        "/usr/bin/pkexec"
    } else {
        "/usr/bin/sudo"
    };
    let run = |program: &str, args: &[&std::ffi::OsStr]| -> io::Result<()> {
        let status = Command::new(helper)
            .arg(program)
            .args(args)
            .status()
            .map_err(|e| io::Error::new(e.kind(), format!("{helper}: {e}")))?;
        if status.success() {
            Ok(())
        } else {
            Err(io::Error::other(
                "Administrator authorization or installation failed",
            ))
        }
    };
    if !Path::new("/usr/local/bin").is_dir() {
        run("/bin/mkdir", &["-p".as_ref(), "/usr/local/bin".as_ref()])?;
    }
    run(
        "/bin/ln",
        &[FLAGS.as_ref(), source.as_os_str(), link.as_os_str()],
    )
}

pub fn install_cli(desktop: bool) -> Result<String, String> {
    let Some(source) = installation_status(desktop)? else {
        return Ok("The pamatcad command is already installed.".into());
    };
    let link = Path::new(LINK);
    create_link(&source, link, desktop).map_err(|e| format!("Could not install {LINK}. {e}"))?;
    if link.read_link().as_deref().ok() != Some(source.as_path()) || !executable(link) {
        return Err(format!("Could not verify {LINK}."));
    }
    Ok(format!("Installed {LINK}. Try pamatcad -V in a terminal."))
}

fn reminder_file() -> io::Result<PathBuf> {
    let home = env::home_dir().ok_or_else(|| io::Error::other("No home directory"))?;
    #[cfg(target_os = "macos")]
    let dir = home.join("Library/Application Support/org.pamatcad.editor");
    #[cfg(target_os = "linux")]
    let dir = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| home.join(".config"))
        .join("pamatcad");
    fs::create_dir_all(&dir)?;
    Ok(dir.join("cli-reminder"))
}

// Claim a daily check under a lock so simultaneous launches share one reminder.
fn update_reminder(path: &Path, now: u64, disable: bool) -> io::Result<bool> {
    let mut file = fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(path)?;
    file.lock()?;
    let mut last = String::new();
    file.read_to_string(&mut last)?;
    if last == "never" || (!disable && last.parse::<u64>().is_ok_and(|t| t <= now && now - t < DAY))
    {
        return Ok(false);
    }
    file.rewind()?;
    file.set_len(0)?;
    if disable {
        file.write_all(b"never")?;
    } else {
        write!(file, "{now}")?;
    }
    Ok(!disable)
}

pub fn should_remind() -> bool {
    if cfg!(debug_assertions)
        || env::var_os("PAMATCAD_MCP_BOOTSTRAP").is_some()
        || env::var_os("PAMATCAD_MCP_DIR").is_some()
        || env::var_os("PAMATCAD_EDITOR_TEST").is_some()
    {
        return false;
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    reminder_file()
        .and_then(|path| update_reminder(&path, now, false))
        .unwrap_or(false)
}

pub fn disable_reminders() -> io::Result<()> {
    update_reminder(&reminder_file()?, 0, true).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> PathBuf {
        let path = env::temp_dir().join(format!("pamatcad-cli-{name}-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        path
    }

    #[test]
    fn checks_once_per_day_and_respects_permanent_opt_out() {
        let dir = fixture("reminder");
        let file = dir.join("cli-reminder");
        assert!(update_reminder(&file, 100, false).unwrap());
        assert!(!update_reminder(&file, 100 + DAY - 1, false).unwrap());
        assert!(update_reminder(&file, 100 + DAY, false).unwrap());
        update_reminder(&file, 0, true).unwrap();
        assert!(!update_reminder(&file, 100 + 300 * DAY, false).unwrap());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn detects_path_installations_and_links_without_copying() {
        let dir = fixture("link");
        let source = dir.join("pamatcad");
        let link = dir.join("global");
        let search = || installed(&link, std::iter::once(dir.clone())).unwrap();
        fs::write(&source, b"").unwrap();
        assert!(!search());
        fs::set_permissions(&source, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(search());
        create_link(&source, &link, false).unwrap();
        assert_eq!(link.read_link().unwrap(), source);
        assert!(installed(&link, std::iter::empty()).unwrap());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn preserves_conflicting_files_directories_and_dangling_links() {
        let dir = fixture("conflict");
        let file = dir.join("file");
        let broken = dir.join("broken");
        fs::write(&file, "keep me").unwrap();
        symlink("missing", &broken).unwrap();
        for dest in [&file, &broken, &dir] {
            assert!(installed(dest, std::iter::empty()).is_err());
            assert!(create_link(&file, dest, true).is_err());
        }
        assert_eq!(fs::read_to_string(&file).unwrap(), "keep me");
        assert_eq!(broken.read_link().unwrap(), Path::new("missing"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn terminal_command_preserves_spaces_quotes_and_shell_characters() {
        let path = Path::new("/opt/Andrej's CAD $HOME/pamatcad");
        let command = manual_install_command(path);
        // Print the arguments instead of running sudo.
        let output = Command::new("/bin/sh")
            .arg("-c")
            .arg(format!(
                "sudo() {{ printf '%s' \"$3\"; }}; {}",
                &command[command.find("sudo ln").unwrap()..]
            ))
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, path.as_os_str().as_encoded_bytes());
    }
}
