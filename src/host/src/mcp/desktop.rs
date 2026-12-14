use super::{interactive, Editor, handle, next_session, tools, wait_for_editor_call, Change, Host, Lifecycle};
use std::{
    env,
    fs::{self, DirBuilder, File, OpenOptions, TryLockError},
    io,
    net::Shutdown,
    os::unix::{
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
        net::{UnixListener as StdListener, UnixStream as StdStream},
    },
    path::{Path, PathBuf},
    process::Child,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
};

pub const DIRECTORY_ENV: &str = "PAMATCAD_MCP_DIR";

fn directory() -> io::Result<PathBuf> {
    // The launcher and the GUI may have different temporary-directory environments.
    let uid = unsafe { libc::geteuid() };
    let directory = env::var_os(DIRECTORY_ENV)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(format!("/tmp/pamatcad-mcp-{uid}")));
    if !directory.is_absolute() {
        return Err(io::Error::other(
            "PAMATCAD_MCP_DIR must be an absolute path",
        ));
    }
    match DirBuilder::new().mode(0o700).create(&directory) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let metadata = fs::symlink_metadata(&directory)?;
    if !metadata.is_dir() || metadata.uid() != uid || metadata.mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "The PamatCAD MCP directory must be private and owned by the current user",
        ));
    }
    Ok(directory)
}

fn try_lock(path: &Path) -> io::Result<Option<File>> {
    let file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(error)) => Err(error),
    }
}

pub async fn serve(host: Host, changed: impl Fn(Change) + Send + Sync + 'static) -> io::Result<()> {
    serve_with_connection(host, changed, || {}).await
}

pub async fn serve_with_connection(host: Host, changed: impl Fn(Change) + Send + Sync + 'static, connected: impl Fn() + Send + Sync + 'static) -> io::Result<()> {
    let tools = Arc::new(tools());
    let changed = Arc::new(changed);
    listen(connected, move |stream| {
        let (host, tools, changed) = (host.clone(), tools.clone(), changed.clone());
        async move {
            let session = next_session();
            let result = serve_connection(stream, &host, session, &tools, changed.as_ref()).await;
            host.disconnect(session).await;
            result
        }
    }).await
}

pub async fn serve_editor(host: Host, editor: Editor, connected: impl Fn() + Send + Sync + 'static) -> io::Result<()> {
    let tools = Arc::new(interactive::tools());
    listen(connected, move |stream| {
        let (host, tools, editor) = (host.clone(), tools.clone(), editor.clone());
        async move {
            let (reader, writer) = stream.into_split();
            interactive::serve(reader, writer, &host, &editor, &tools).await
        }
    }).await
}

async fn listen<F>(connected: impl Fn(), serve: impl Fn(UnixStream) -> F) -> io::Result<()>
where F: std::future::Future<Output = io::Result<()>> + Send + 'static {
    let directory = directory()?;
    let Some(_owner) = try_lock(&directory.join("editor.lock"))? else {
        return Ok(());
    };
    let path = directory.join("mcp.sock");
    // Only the editor holding the lock can remove a socket left by a previous process.
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let listener = StdListener::bind(path)?;
    listener.set_nonblocking(true)?;
    let listener = UnixListener::from_std(listener)?;
    loop {
        let (stream, _) = listener.accept().await?;
        connected();
        let connection = serve(stream);
        tokio::spawn(async move {
            if let Err(error) = connection.await {
                if !matches!(
                    error.kind(),
                    io::ErrorKind::BrokenPipe | io::ErrorKind::ConnectionReset
                ) {
                    eprintln!("PamatCAD MCP connection closed: {error}");
                }
            }
        });
    }
}

async fn serve_connection(
    stream: UnixStream,
    host: &Host,
    session: u64,
    tools: &[super::Tool],
    changed: &impl Fn(Change),
) -> io::Result<()> {
    let (reader, mut writer) = stream.into_split();
    let mut lines = BufReader::new(reader).lines();
    let mut state = Lifecycle::New;
    while let Some(line) = lines.next_line().await? {
        if let Some(response) = handle(&line, host, session, tools, &mut state, changed).await {
            let mut data = serde_json::to_vec(&response)?;
            data.push(b'\n');
            writer.write_all(&data).await?;
        }
    }
    writer.shutdown().await
}

pub fn bridge(launch: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
    bridge_owned(|directory| { launch(directory)?; Ok(None) })
}

pub fn bridge_owned(launch: impl FnOnce(&Path) -> io::Result<Option<(Child, PathBuf)>>) -> io::Result<()> {
    let mut client_input = io::BufReader::new(io::stdin());
    let mut client_output = io::stdout().lock();
    let Some(startup) = wait_for_editor_call(&mut client_input, &mut client_output)? else {
        return Ok(());
    };
    let directory = directory()?;
    let path = directory.join("mcp.sock");
    let stream = connect_or_launch(&directory, &path, launch, Duration::from_secs(8))?;
    let mut input = stream.try_clone()?;
    let mut output = io::BufReader::new(stream);
    startup.forward(&mut input, &mut output)?;
    std::thread::spawn(move || {
        let _ = io::copy(&mut client_input, &mut input);
        let _ = input.shutdown(Shutdown::Write);
    });
    io::copy(&mut output, &mut client_output)?;
    Ok(())
}

fn connect_or_launch(
    directory: &Path,
    path: &Path,
    launch: impl FnOnce(&Path) -> io::Result<Option<(Child, PathBuf)>>,
    timeout: Duration,
) -> io::Result<StdStream> {
    let deadline = Instant::now() + timeout;
    let mut launch = Some(launch);
    let mut launch_lock = None;
    let mut launched: Option<(Child, PathBuf)> = None;
    loop {
        match StdStream::connect(path) {
            Ok(stream) => {
                if let Some((_, acknowledgement)) = launched.take() { let _ = fs::remove_file(acknowledgement); }
                return Ok(stream);
            },
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) => {}
            Err(error) => {
                if let Some((mut child, acknowledgement)) = launched {
                    if acknowledgement.exists() { let _ = child.kill(); let _ = child.wait(); }
                    let _ = fs::remove_file(acknowledgement);
                }
                return Err(error);
            }
        }
        if Instant::now() >= deadline {
            if let Some((mut child, acknowledgement)) = launched {
                if acknowledgement.exists() && child.try_wait()?.is_none() {
                    child.kill()?;
                    child.wait()?;
                }
                let _ = fs::remove_file(acknowledgement);
            }
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "PamatCAD editor did not open its MCP socket. Check that the editor build supports desktop MCP.",
            ));
        }
        if launch.is_some() && launch_lock.is_none() {
            launch_lock = try_lock(&directory.join("launch.lock"))?;
            if launch_lock.is_some() {
                // Another bridge may have completed startup before we got the lock.
                if let Ok(stream) = StdStream::connect(path) {
                    return Ok(stream);
                }
                launched = launch.take().unwrap()(directory)?;
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{process::Command, sync::{Arc, atomic::{AtomicU32, AtomicUsize, Ordering}}, thread};

    fn test_directory(label: &str) -> PathBuf {
        let path = env::temp_dir().join(format!("pamatcad-mcp-launch-{label}-{}", std::process::id()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn timeout_stops_and_reaps_only_launched_child() {
        let dir = test_directory("timeout");
        let pid = AtomicU32::new(0);
        let result = connect_or_launch(&dir, &dir.join("mcp.sock"), |_| {
            let child = Command::new("/bin/sleep").arg("30").spawn()?;
            pid.store(child.id(), Ordering::SeqCst);
            let acknowledgement = dir.join("bootstrap-test");
            fs::write(&acknowledgement, b"hidden")?;
            Ok(Some((child, acknowledgement)))
        }, Duration::from_millis(150));
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
        let id = pid.load(Ordering::SeqCst);
        assert_ne!(id, 0);
        assert_eq!(unsafe { libc::kill(id as i32, 0) }, -1);
        assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn timeout_does_not_stop_unacknowledged_legacy_editor() {
        let dir = test_directory("legacy");
        let pid = AtomicU32::new(0);
        let result = connect_or_launch(&dir, &dir.join("mcp.sock"), |_| {
            let child = Command::new("/bin/sleep").arg("30").spawn()?;
            pid.store(child.id(), Ordering::SeqCst);
            Ok(Some((child, dir.join("missing-acknowledgement"))))
        }, Duration::from_millis(150));
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
        let id = pid.load(Ordering::SeqCst) as i32;
        let alive = unsafe { libc::kill(id, 0) };
        unsafe { libc::kill(id, libc::SIGTERM); libc::waitpid(id, std::ptr::null_mut(), 0); }
        assert_eq!(alive, 0, "an unacknowledged editor must not be terminated");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn concurrent_connections_launch_once_and_reuse_running_editor() {
        let dir = test_directory("concurrent");
        let socket = dir.join("mcp.sock");
        let starts = Arc::new(AtomicUsize::new(0));
        let server_path = socket.clone();
        let server = thread::spawn(move || {
            thread::sleep(Duration::from_millis(200));
            let listener = StdListener::bind(server_path).unwrap();
            let _first = listener.accept().unwrap();
            let _second = listener.accept().unwrap();
        });
        let clients: Vec<_> = (0..2).map(|_| {
            let dir = dir.clone(); let socket = socket.clone(); let starts = starts.clone();
            thread::spawn(move || connect_or_launch(&dir, &socket, |_| {
                starts.fetch_add(1, Ordering::SeqCst);
                Ok(None)
            }, Duration::from_secs(2)).unwrap())
        }).collect();
        for client in clients { drop(client.join().unwrap()); }
        server.join().unwrap();
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
