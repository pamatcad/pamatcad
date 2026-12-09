use super::{handle, next_session, tools, Change, Host, Lifecycle};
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
    let tools = Arc::new(tools());
    let changed = Arc::new(changed);
    loop {
        let (stream, _) = listener.accept().await?;
        let (host, tools, changed) = (host.clone(), tools.clone(), changed.clone());
        tokio::spawn(async move {
            let session = next_session();
            let result = serve_connection(stream, &host, session, &tools, changed.as_ref()).await;
            host.disconnect(session).await;
            if let Err(error) = result {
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
    let directory = directory()?;
    let path = directory.join("mcp.sock");
    let stream = connect_or_launch(&directory, &path, launch)?;
    let mut input = stream.try_clone()?;
    std::thread::spawn(move || {
        let _ = io::copy(&mut io::stdin().lock(), &mut input);
        let _ = input.shutdown(Shutdown::Write);
    });
    io::copy(&mut &stream, &mut io::stdout().lock())?;
    Ok(())
}

fn connect_or_launch(
    directory: &Path,
    path: &Path,
    launch: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<StdStream> {
    let deadline = Instant::now() + Duration::from_secs(8);
    let mut launch = Some(launch);
    let mut launch_lock = None;
    loop {
        match StdStream::connect(path) {
            Ok(stream) => return Ok(stream),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) => {}
            Err(error) => return Err(error),
        }
        if Instant::now() >= deadline {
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
                launch.take().unwrap()(directory)?;
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}
