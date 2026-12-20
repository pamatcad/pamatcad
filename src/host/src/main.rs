use clap::{Parser, Subcommand};
#[cfg(not(unix))]
use std::io::{BufRead, Write};
use std::{
    env, io,
    net::SocketAddr,
    path::PathBuf,
    process::{Command as Process, Stdio},
};

const LONG_VERSION: &str = concat!(
    env!("CARGO_PKG_VERSION"), "\n",
    "Copyright 2026 PamatCAD contributors\n",
    "Licensed under the Apache License, Version 2.0.\n\n",
    "Full license: https://github.com/pamatcad/pamatcad/blob/main/LICENSE\n",
    "Third-party notices: https://github.com/pamatcad/pamatcad/blob/main/THIRD_PARTY_NOTICES.md",
);

#[derive(Parser)]
#[command(name = "pamatcad", version, long_version = LONG_VERSION, about = "PamatCAD modeling command line",
    arg_required_else_help = true, args_conflicts_with_subcommands = true)]
struct Arguments {
    /// Print the license and third-party notice links.
    #[arg(long)]
    license: bool,
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Link this CLI into /usr/local/bin for use from any directory.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    InstallCli,
    /// Run the native core over WebSocket JSON-RPC.
    Serve {
        #[arg(long, default_value = "ws", value_parser = ["ws"])]
        transport: String,
        #[arg(long, default_value = "127.0.0.1:8787")]
        listen: SocketAddr,
    },
    /// Serve PamatCAD tools over MCP stdio and open the desktop editor on demand.
    Mcp {
        /// Run the modeling engine without opening the desktop editor.
        #[arg(long)]
        headless: bool,
    },
    /// Evaluate a CAM request from stdin against a saved .pamatcad archive.
    Cam { document: PathBuf },
    /// Publish a configurable website in a directory, ZIP or standalone HTML file.
    ExportWeb {
        document: PathBuf,
        #[arg(long)]
        config: PathBuf,
        /// Replace index.html with this UTF-8 file.
        #[arg(long)]
        html: Option<PathBuf>,
        /// Use this UTF-8 stylesheet instead of any CSS in the config.
        #[arg(long)]
        css: Option<PathBuf>,
        /// How to combine custom CSS with the viewer stylesheet (default: append).
        #[arg(long, value_parser = ["append", "replace"])]
        css_mode: Option<String>,
        /// Embed the complete viewer in a single HTML file that opens offline.
        #[arg(long)]
        single_file: bool,
        #[arg(long)]
        output: PathBuf,
    },
    /// Generate the SDK's protocol types from the Rust contract.
    Bindings {
        #[arg(long)]
        output: PathBuf,
    },
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn install_cli(prompt: bool) -> Result<bool, Box<dyn std::error::Error>> {
    use pamatcad_host::cli_install;
    use std::io::{IsTerminal, Write};
    if prompt && (!io::stdin().is_terminal() || !io::stdout().is_terminal()
        || !io::stderr().is_terminal() || !cli_install::should_remind()) {
        return Ok(false);
    }
    let source = match cli_install::installation_status(false) {
        Ok(Some(path)) => path,
        _ if prompt => return Ok(false),
        Ok(None) => {
            println!("The pamatcad command is already installed.");
            return Ok(true);
        }
        Err(e) => return Err(e.into()),
    };
    let manual = cli_install::manual_install_command(&source);
    if prompt {
        eprintln!("Make pamatcad available from any directory? Keep the executable in a stable location.");
        eprintln!("Alternatively, run this command in your terminal:\n{manual}");
        eprint!("[i] Install, [Enter] Remind me later, [d] Don't remind me: ");
        io::stderr().flush()?;
        let mut answer = String::new();
        io::stdin().read_line(&mut answer)?;
        match answer.trim().to_ascii_lowercase().as_str() {
            "i" | "install" => (),
            "d" => {
                cli_install::disable_reminders()?;
                return Ok(false);
            }
            _ => return Ok(false),
        }
    }
    match cli_install::install_cli(false) {
        Ok(message) => println!("{message}"),
        Err(error) => {
            eprintln!("{error}\nAlternatively, run this command in your terminal:\n{manual}");
            std::process::exit(1);
        }
    }
    Ok(true)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if env::args_os().len() == 1 && install_cli(true)? {
        return Ok(());
    }
    let Some(command) = Arguments::parse().command else {
        for line in LONG_VERSION.lines().skip(1) {
            println!("{line}");
        }
        return Ok(());
    };
    match command {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        Command::InstallCli => { install_cli(false)?; }
        Command::Serve { listen, .. } => pamatcad_host::serve(listen).await?,
        Command::Mcp { headless: true } => {
            pamatcad_host::mcp::serve_stdio(pamatcad_host::Host::default(), |_| {}).await?;
        }
        Command::Mcp { headless: false } => bridge_editor()?,
        Command::Cam { document } => {
            use base64::{engine::general_purpose::STANDARD, Engine as _};
            use pamatcad_core::{Engine, protocol::{OpenScene, Request, Response}};
            let mut engine = Engine::default();
            let Response::SceneOpen(opened) = engine.execute(Request::SceneOpen(OpenScene {
                base64: STANDARD.encode(std::fs::read(document)?),
            }))? else { unreachable!() };
            let mut input: serde_json::Value = serde_json::from_reader(io::stdin().lock())?;
            if !matches!(input["method"].as_str(), Some("cam.state" | "cam.generate" | "cam.generateGcode")) {
                return Err("Expected cam.state, cam.generate or cam.generateGcode".into());
            }
            let params = input.get_mut("params").and_then(|v| v.as_object_mut())
                .ok_or("Expected request parameters")?;
            params.insert("sceneId".into(), opened.scene.id.into());
            let response = engine.execute(serde_json::from_value(input)?)?;
            serde_json::to_writer(io::stdout().lock(), &response)?;
        }
        Command::ExportWeb { document, config, output, html, css, css_mode, single_file } => {
            pamatcad_host::web_export::publish(&document, &config, &output,
                html.as_deref(), css.as_deref(), css_mode.as_deref(), single_file)?;
        }
        Command::Bindings { output } => {
            let bindings = pamatcad_core::protocol::typescript();
            if std::fs::read_to_string(&output).ok().as_deref() != Some(&bindings) {
                if let Some(parent) = output.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::write(output, bindings)?;
            }
        }
    }
    Ok(())
}

fn editor_binary() -> io::Result<PathBuf> {
    if let Some(path) = env::var_os("PAMATCAD_EDITOR_BIN") {
        return PathBuf::from(path).canonicalize();
    }
    let exe = env::current_exe()?;
    let directory = exe.parent().expect("executable has a parent");
    let name = format!("pamatcad-editor{}", env::consts::EXE_SUFFIX);
    let sibling = directory.join(&name);
    let candidates = [
        sibling,
        directory.join("PamatCAD.app/Contents/MacOS").join(&name),
    ];
    for path in candidates
        .into_iter()
        .chain(exe.ancestors().filter_map(|root| {
            if root.join("apps/editor/src-tauri/Cargo.toml").is_file() {
                let profile = directory
                    .file_name()
                    .unwrap_or_else(|| std::ffi::OsStr::new("debug"));
                Some(
                    root.join("apps/editor/src-tauri/target")
                        .join(profile)
                        .join(&name),
                )
            } else {
                None
            }
        }))
    {
        if path.is_file() {
            return Ok(path);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let installed =
            std::path::Path::new("/Applications/PamatCAD.app/Contents/MacOS").join(&name);
        if installed.is_file() {
            return Ok(installed);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::NotFound,
        "PamatCAD editor executable not found. Set PAMATCAD_EDITOR_BIN or use mcp --headless.",
    ))
}

#[cfg(unix)]
fn bridge_editor() -> io::Result<()> {
    use pamatcad_host::mcp::desktop;
    #[cfg(target_os = "macos")]
    use std::ffi::OsString;
    use std::os::unix::process::CommandExt;

    desktop::bridge_owned(|directory| {
        let editor = editor_binary()?;
        #[cfg(target_os = "macos")]
        if let Some(bundle) = editor
            .ancestors()
            .find(|path| path.extension().is_some_and(|ext| ext == "app"))
        {
            let mut env = OsString::from(format!("{}=", desktop::DIRECTORY_ENV));
            env.push(directory);
            let status = Process::new("/usr/bin/open")
                .arg("-a")
                .arg(bundle)
                .arg("--env")
                .arg(env)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .status()?;
            return if status.success() {
                Ok(None)
            } else {
                Err(io::Error::other(format!(
                    "Could not open PamatCAD: {status}"
                )))
            };
        }

        let token = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map_err(io::Error::other)?.as_nanos();
        let acknowledgement = directory.join(format!("bootstrap-{}-{token}", std::process::id()));
        let child = Process::new(editor)
            .env(desktop::DIRECTORY_ENV, directory)
            .env("PAMATCAD_MCP_BOOTSTRAP", "1")
            .env("PAMATCAD_MCP_BOOTSTRAP_ACK", &acknowledgement)
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        Ok(Some((child, acknowledgement)))
    })
}

#[cfg(not(unix))]
fn bridge_editor() -> io::Result<()> {
    let mut client_input = io::BufReader::new(io::stdin());
    let mut stdout = io::stdout().lock();
    let Some(startup) = pamatcad_host::mcp::wait_for_editor_call(&mut client_input, &mut stdout)? else {
        return Ok(());
    };
    let mut child = Process::new(editor_binary()?)
        .env("PAMATCAD_MCP_STDIO", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().expect("piped editor input");
    let mut output = io::BufReader::new(child.stdout.take().expect("piped editor output"));
    startup.forward(&mut input, &mut output)?;
    std::thread::spawn(move || {
        if let Err(error) = io::copy(&mut client_input, &mut input) {
            if error.kind() != io::ErrorKind::BrokenPipe {
                eprintln!("Could not forward MCP input to PamatCAD: {error}");
            }
        }
    });
    for line in output.lines() {
        let line = line?;
        if line == pamatcad_host::mcp::EDITOR_STDIO_END {
            // All queued replies were forwarded. The editor can remain open.
            return Ok(());
        }
        writeln!(stdout, "{line}")?;
        stdout.flush()?;
    }
    let status = child.wait()?;
    if !status.success() {
        return Err(io::Error::other(format!(
            "PamatCAD editor exited with {status}"
        )));
    }
    Ok(())
}
