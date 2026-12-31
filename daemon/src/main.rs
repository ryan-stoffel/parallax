use std::io::{self, Write as _};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use clap::{Args, Parser, Subcommand, ValueEnum};
use parallax_protocol::{AccountProof, CONNECT_PORT, ClientInfo, RunId};
use plxd::attach::{
    self, DEFAULT_CONNECT_TIMEOUT, EXIT_UNAVAILABLE, MAX_CONNECT_TIMEOUT, Options, report,
};
use plxd::attempt::Attempt;
use plxd::launch_agent::LaunchAgent;
use plxd::logging::{self, DEFAULT_LOG_LEVEL, LOG_LEVEL_ENV, LogFilter};
use plxd::paths::{DATA_DIR_ENV, DataDir};
use plxd::remote;
use plxd::self_update::Handover;
use plxd::server::{
    self, Config, EXIT_ALREADY_RUNNING, EXIT_WITH_ENV, Server, Shutdown, StartError,
};
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
use plxd::service::{self, DEFAULT_LABEL, SERVICE_LABEL_ENV};
use tracing::{error, info, warn};

#[derive(Debug, Parser)]
#[command(name = "plxd", version = plxd::version(), about = "The Parallax host daemon.")]
#[command(arg_required_else_help = true)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Serve the editor on this user's socket or pipe until SIGTERM or SIGINT (Ctrl-C or
    /// Ctrl-Break on Windows).
    Serve(ServeArgs),
    /// Connect stdin and stdout to plxd's socket or pipe, starting plxd if it isn't running.
    Attach(AttachArgs),
    /// Connect stdin and stdout to another device's plxd over Tailscale, for Parallax Connect, or
    /// to a computer paired over HTTPS with `--remote`; pair with one with `--pair`, or find
    /// them with `--discover`.
    Dial(DialArgs),
    /// Turn Parallax Connect on or off. A running plxd follows within 10 seconds.
    Connect(ConnectArgs),
    /// Use Parallax in this terminal: the same threads, Projects, and Orchestrators as the app, live.
    /// Starts plxd if it isn't running.
    Tui(TuiArgs),
    /// Manage the per-user service that keeps plxd running: a `LaunchAgent` on macOS, a systemd
    /// user unit on Linux, a scheduled task that starts at logon on Windows.
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    Service(ServiceArgs),
    /// Serve a thread's Parallax tools over MCP on stdin and stdout. plxd
    /// starts it.
    #[command(hide = true)]
    Mcp(McpArgs),
    /// Sign in to an ACP agent with one of its own sign-in methods. The app's sign-in terminal
    /// runs it.
    #[command(hide = true)]
    AcpLogin(AcpLoginArgs),
    /// Supervise an SDK's CLI using plxd's process-group / Job Object cleanup.
    #[command(hide = true)]
    SdkProcess(SdkProcessArgs),
}

#[derive(Debug, Args)]
struct SdkProcessArgs {
    #[arg(last = true, required = true, value_name = "COMMAND")]
    command: Vec<std::ffi::OsString>,
}

#[derive(Debug, Args)]
struct AcpLoginArgs {
    /// The agent's sign-in method, from its `initialize` answer
    #[arg(long, value_name = "ID")]
    method: String,

    /// The agent's command and its arguments
    #[arg(last = true, required = true, value_name = "COMMAND")]
    command: Vec<std::ffi::OsString>,
}

#[derive(Debug, Args)]
struct McpArgs {
    /// The data folder [default: ~/.parallax]
    #[arg(long, value_name = "DIR", env = DATA_DIR_ENV)]
    data_dir: Option<PathBuf>,

    /// The thread whose Parallax tools to serve, an orchestrator included: the caller of
    /// every tool (0041)
    #[arg(long, value_name = "RUN_ID")]
    thread: RunId,
}

#[derive(Debug, Args)]
struct ServeArgs {
    /// The data folder [default: ~/.parallax]
    #[arg(long, value_name = "DIR", env = DATA_DIR_ENV)]
    data_dir: Option<PathBuf>,

    /// off, error, warn, info, debug, or trace, or a list such as plxd=debug,warn
    #[arg(long, value_name = "LEVEL", env = LOG_LEVEL_ENV, default_value = DEFAULT_LOG_LEVEL)]
    log_level: LogFilter,
}

#[derive(Debug, Args)]
struct AttachArgs {
    /// The data folder [default: ~/.parallax]
    #[arg(long, value_name = "DIR", env = DATA_DIR_ENV)]
    data_dir: Option<PathBuf>,

    /// How long to wait for plxd to accept a connection, including starting it [default: 10]
    #[arg(long, value_name = "SECONDS", value_parser = parse_seconds)]
    connect_timeout: Option<Duration>,
}

#[derive(Debug, Args)]
struct TuiArgs {
    /// The data folder [default: ~/.parallax]
    #[arg(long, value_name = "DIR", env = DATA_DIR_ENV)]
    data_dir: Option<PathBuf>,
}

#[derive(Debug, Args)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "dial's mode flags, as clap reads them"
)]
struct DialArgs {
    /// The device's Tailscale IP, with port 7340 unless one is given, such as `100.87.92.42` or
    /// `[fd7a:115c:a1e0::1]:7340`. With `--remote`, the paired computer's routes, tried in order,
    /// each an IP or host name with port 7341 unless one is given
    #[arg(value_name = "ADDR", required_unless_present_any = ["discover", "device_key", "new_device_key"])]
    addresses: Vec<String>,

    /// Reach a computer paired over HTTPS, whose certificate fingerprint this is (PLX-641)
    #[arg(long, value_name = "FINGERPRINT", conflicts_with_all = ["pair", "discover"])]
    remote: Option<String>,

    /// Reach a computer of this account, whose relay id this is, over HTTPS to a certificate whose
    /// key has that JWK thumbprint (0091). With `--pair`, the code read is its setup code
    #[arg(long, value_name = "HOST_ID", conflicts_with_all = ["remote", "discover"])]
    account: Option<String>,

    /// With `--account`, sign in with the Clerk token on the first line of stdin, print where the
    /// sign-in stands as JSON, and while a request waits for approval, print it once approved, and
    /// exit
    #[arg(long, requires = "account", conflicts_with = "pair")]
    sign_in: bool,

    /// With `--sign-in`, reads what names this device's key on the account from stdin's second
    /// line, as JSON (0116). A computer that takes it needs no code.
    #[arg(long, requires = "sign_in")]
    proof: bool,

    /// With `--sign-in`, for a new computer whose code the user compares: after printing the
    /// request, read stdin's next line, where `allow` allows it and anything else denies it
    #[arg(long, requires = "sign_in")]
    compare: bool,

    /// Print this computer's `DPoP` key thumbprint, which `plx connect --device` names, and exit
    #[arg(long, conflicts_with_all = ["account", "remote", "discover", "pair"])]
    device_key: bool,

    /// Replace this computer's `DPoP` key with a new one, delete the sessions and waiting requests
    /// the old one held, print the new key's thumbprint, and exit. Nothing approves the new key
    #[arg(long, conflicts_with_all = ["account", "remote", "discover", "pair", "device_key"])]
    new_device_key: bool,

    /// Pair with the computer at the first ADDR that answers, with the code it shows, read from
    /// the first line of stdin so no other user sees it; print its fingerprint, name, and routes
    /// as JSON, and exit
    #[arg(long, conflicts_with = "discover")]
    pair: bool,

    /// List the computers on this network waiting for a pairing, by name, as JSON, and exit
    #[arg(long, conflicts_with = "addresses")]
    discover: bool,

    /// With `--remote` or `--account`, send no credential: print the first ADDR that presents
    /// the pinned certificate, raced as a dial races them, as JSON `{"route": ...}`, and exit, 4
    /// when none did. For the app's re-checks of direct routes while it's on the relay (0091)
    #[arg(long, conflicts_with_all = ["pair", "sign_in", "discover"])]
    probe: bool,

    /// With `--account`, try the ADDRs in the user's order: each starts 200 ms after the one
    /// before it, or as soon as those before it failed, instead of the direct ones together and
    /// the relay 200 ms later (0091). Either way, on macOS and Linux a LAN address off this
    /// computer's networks holds nothing back (PLX-1553). Windows still waits the 200 ms
    #[arg(long, requires = "account", conflicts_with_all = ["pair", "sign_in", "discover"])]
    in_order: bool,

    /// This computer's name, sent with `--pair`
    #[arg(long, value_name = "NAME")]
    name: Option<String>,

    /// The data folder, which holds this computer's credentials for paired computers
    /// [default: ~/.parallax]
    #[arg(long, value_name = "DIR", env = DATA_DIR_ENV)]
    data_dir: Option<PathBuf>,
}

/// `dial`'s address: an IP and port, or an IP, in brackets or not, with [`CONNECT_PORT`].
fn parse_dial_address(text: &str) -> Result<SocketAddr, String> {
    if let Ok(address) = text.parse::<SocketAddr>() {
        return Ok(address);
    }
    let bare = text
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(text);
    bare.parse::<IpAddr>()
        .map(|ip| SocketAddr::new(ip, CONNECT_PORT))
        .map_err(|_| format!("{text:?} is not an IP address, or an IP address and port"))
}

#[derive(Debug, Args)]
struct ConnectArgs {
    /// Whether plxd listens for this user's other devices on its Tailscale address
    #[arg(value_enum)]
    state: OnOff,

    /// The data folder [default: ~/.parallax]
    #[arg(long, value_name = "DIR", env = DATA_DIR_ENV)]
    data_dir: Option<PathBuf>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
enum OnOff {
    On,
    Off,
}

fn parse_seconds(text: &str) -> Result<Duration, String> {
    text.parse::<f64>()
        .ok()
        .filter(|seconds| *seconds > 0.0)
        .and_then(|seconds| Duration::try_from_secs_f64(seconds).ok())
        .filter(|duration| *duration <= MAX_CONNECT_TIMEOUT)
        .ok_or_else(|| {
            format!(
                "{text:?} is not a number of seconds greater than 0 and at most {}",
                MAX_CONNECT_TIMEOUT.as_secs()
            )
        })
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
#[derive(Debug, Args)]
struct ServiceArgs {
    #[command(subcommand)]
    command: ServiceCommand,
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
#[derive(Debug, Subcommand)]
enum ServiceCommand {
    /// Install or update the service, then start or restart it.
    Install(InstallOptions),
    /// Stop the service if it is running, and remove it.
    Uninstall(ServiceOptions),
    /// Report whether the service is installed, loaded, and running.
    Status(ServiceOptions),
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
#[derive(Debug, Args)]
struct ServiceOptions {
    /// The data folder [default: ~/.parallax]
    #[arg(long, value_name = "DIR", env = DATA_DIR_ENV)]
    data_dir: Option<PathBuf>,

    /// Override the service's label. For tests, and Parallax (Dev)'s own service (0103).
    #[arg(long, value_name = "LABEL", env = SERVICE_LABEL_ENV, default_value = DEFAULT_LABEL, hide = true)]
    label: String,
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
#[derive(Debug, Args)]
struct InstallOptions {
    #[command(flatten)]
    service: ServiceOptions,

    /// Stop a plxd already serving the data folder outside the service, and hand it over to the
    /// service, instead of refusing.
    #[arg(long)]
    replace: bool,
}

fn main() -> ExitCode {
    plxd::connect_timing::mark("main");
    // Run as the `gh` shim on an agent's `PATH` (PLX-1023), before anything slower.
    let mut args = std::env::args_os();
    if plxd::gh_shim::invoked(args.next().as_deref()) {
        plxd::gh_shim::main(&args.collect::<Vec<_>>());
    }
    // Before anything else, so the version is the one this process started as (see `version`).
    plxd::version();
    let invoked_as = std::env::var_os(INVOKED_AS_ENV);
    let cli = Cli::parse_from(as_parallax(std::env::args_os().collect(), invoked_as));
    match cli.command {
        Command::Serve(args) => serve(&args),
        Command::Attach(args) => attach(&args),
        Command::Dial(args) => dial(&args),
        Command::Connect(args) => connect(&args),
        Command::Tui(args) => tui(&args),
        #[cfg(any(target_os = "macos", target_os = "linux", windows))]
        Command::Service(args) => service_command(args.command),
        Command::Mcp(args) => mcp(&args),
        Command::SdkProcess(args) => sdk_process(&args),
        Command::AcpLogin(args) => {
            let (program, rest) = args.command.split_first().expect("clap requires a command");
            match plxd::backend::acp::authenticate(program, rest, &args.method) {
                Ok(()) => {
                    println!("Signed in.");
                    ExitCode::SUCCESS
                }
                Err(error) => {
                    eprintln!("plxd acp-login: {error}");
                    ExitCode::FAILURE
                }
            }
        }
    }
}

fn sdk_process(args: &SdkProcessArgs) -> ! {
    let runtime = current_thread_runtime().expect("SDK process runtime");
    let (program, rest) = args.command.split_first().expect("clap requires a command");
    let result = runtime.block_on(plxd::backend::process::sdk_process(program, rest));
    if let Err(error) = result {
        eprintln!("plxd sdk-process: {error}");
        std::process::exit(1);
    }
    // The stdin reader may still be blocked, as in attach.
    std::process::exit(0)
}

/// Runs `mcp` and exits with `std::process::exit`, for the same reason as [`attach`].
fn mcp(args: &McpArgs) -> ! {
    let report = reporter("mcp");
    let dir = DataDir::resolve(args.data_dir.as_deref());
    let (socket, data_dir) = match dir.and_then(|dir| Ok((dir.socket_path()?, dir))) {
        Ok((socket, dir)) => (socket.path, dir),
        Err(error) => {
            report(&format!("could not find plxd's socket: {error}"));
            std::process::exit(EXIT_UNAVAILABLE.into());
        }
    };
    let runtime = current_thread_runtime().unwrap_or_else(|error| {
        report(&format!("could not start the runtime: {error}"));
        std::process::exit(1)
    });
    let (stdin, stdout) = (tokio::io::stdin(), tokio::io::stdout());
    let binding = plxd::mcp::thread::Binding {
        plxd: plxd::peer::Plxd::local(socket),
        run: args.thread,
        temp: data_dir.temp_dir(),
        data_dir,
    };
    let served = runtime.block_on(plxd::mcp::thread::run(&binding, stdin, stdout));
    if let Err(error) = served {
        report(&error);
        std::process::exit(1);
    }
    std::process::exit(0)
}

/// Runs `tui` and exits with `std::process::exit`, since the thread reading keys never returns.
/// It starts plxd as `attach` does, then its client opens connections of its own.
fn tui(args: &TuiArgs) -> ! {
    let report = reporter("tui");
    let exit = |message: &dyn std::fmt::Display, code: u8| -> ! {
        report(message);
        std::process::exit(code.into())
    };
    let data_dir = DataDir::resolve(args.data_dir.as_deref()).unwrap_or_else(|error| {
        exit(
            &format!("could not find the data folder: {error}"),
            EXIT_UNAVAILABLE,
        )
    });
    let socket = data_dir.socket_path().unwrap_or_else(|error| {
        exit(
            &format!("could not find plxd's socket: {error}"),
            EXIT_UNAVAILABLE,
        )
    });
    let program = plxd::executable().unwrap_or_else(|error| {
        exit(
            &format!("could not find plxd's own executable: {error}"),
            EXIT_UNAVAILABLE,
        )
    });
    let options = Options {
        program,
        connect_timeout: DEFAULT_CONNECT_TIMEOUT,
        launch_agent: LaunchAgent::installed_for(&data_dir),
    };
    let runtime = current_thread_runtime()
        .unwrap_or_else(|error| exit(&format!("could not start the runtime: {error}"), 1));
    // Windows' pipe client connects inside the runtime, as in `attach`.
    let entered = runtime.enter();
    let first =
        attach::connect(&data_dir, &options).unwrap_or_else(|error| exit(&error, EXIT_UNAVAILABLE));
    // The client's first connection is that one; later ones, after a drop, are new.
    let first = std::sync::Mutex::new(Some(first));
    let plxd = plxd::peer::Plxd::new(move || {
        let first = first.lock().ok().and_then(|mut first| first.take());
        let socket = socket.path.clone();
        async move {
            let stream = match first {
                #[cfg(unix)]
                Some(stream) => stream
                    .set_nonblocking(true)
                    .and_then(|()| tokio::net::UnixStream::from_std(stream)),
                #[cfg(windows)]
                Some(stream) => Ok(stream),
                None => plxd::transport::connect(&socket).await,
            }
            .map_err(|error| format!("could not reach plxd at {}: {error}", socket.display()))?;
            let client = ClientInfo {
                name: "plxd tui".to_owned(),
                version: plxd::version().to_owned(),
                machine_id: None,
            };
            Ok((stream, client))
        }
    });
    drop(entered);
    match runtime.block_on(plxd::tui::run(plxd)) {
        Ok(()) => std::process::exit(0),
        Err(error) => exit(&error, 1),
    }
}

/// Runs `attach` and exits, with `std::process::exit`: the thread that reads stdin blocks until
/// input arrives, and would keep the runtime from shutting down (0007).
fn attach(args: &AttachArgs) -> ! {
    #[cfg(windows)]
    plxd::windows::stop_inheriting_handles();
    let data_dir = match DataDir::resolve(args.data_dir.as_deref()) {
        Ok(data_dir) => data_dir,
        Err(error) => unavailable(&format!("could not find the data folder: {error}")),
    };
    let program = match plxd::executable() {
        Ok(program) => program,
        Err(error) => unavailable(&format!("could not find plxd's own executable: {error}")),
    };
    let options = Options {
        program,
        connect_timeout: args.connect_timeout.unwrap_or(DEFAULT_CONNECT_TIMEOUT),
        launch_agent: LaunchAgent::installed_for(&data_dir),
    };
    let runtime = || {
        current_thread_runtime()
            .unwrap_or_else(|error| failed(&format!("could not start the runtime: {error}")))
    };
    // On Unix, starting plxd happens here, before the runtime exists (0023). Windows' pipe
    // client needs the runtime to connect.
    #[cfg(windows)]
    let runtime = runtime();
    #[cfg(windows)]
    let entered = runtime.enter();
    let stream = match attach::connect(&data_dir, &options) {
        Ok(stream) => stream,
        Err(error) => unavailable(&error),
    };
    #[cfg(windows)]
    drop(entered);
    #[cfg(unix)]
    let runtime = runtime();
    let code = runtime.block_on(async {
        let bridged = async {
            #[cfg(unix)]
            let stream = match stream
                .set_nonblocking(true)
                .and_then(|()| tokio::net::UnixStream::from_std(stream))
            {
                Ok(stream) => stream,
                Err(error) => failed(&format!("could not use the connection: {error}")),
            };
            match attach::bridge(tokio::io::stdin(), tokio::io::stdout(), stream).await {
                Ok(()) => 0,
                Err(error) => {
                    report(format_args!("the connection failed: {error}"));
                    1
                }
            }
        };
        // Handling SIGHUP, rather than leaving its default, also overrides an ignored SIGHUP
        // inherited from a parent such as nohup, so a dropped SSH session always ends attach.
        // On Windows, the session's end closes stdin and stdout, or kills attach with its job.
        #[cfg(unix)]
        {
            use tokio::signal::unix::{SignalKind, signal};

            let mut hangup = match signal(SignalKind::hangup()) {
                Ok(hangup) => hangup,
                Err(error) => failed(&format!("could not catch SIGHUP: {error}")),
            };
            tokio::select! {
                code = bridged => code,
                _ = hangup.recv() => 0,
            }
        }
        #[cfg(windows)]
        bridged.await
    });
    std::process::exit(code)
}

/// How long `dial --discover` listens for mDNS advertisements.
const DISCOVER_WAIT: Duration = Duration::from_secs(3);

/// How long `dial` waits for the device to accept the connection.
const DIAL_TIMEOUT: Duration = Duration::from_secs(10);

/// Runs `dial` and exits with `std::process::exit`, for the same reason as [`attach`].
fn dial(args: &DialArgs) -> ! {
    plxd::connect_timing::mark("dial_start");
    let report = reporter("dial");
    let runtime = current_thread_runtime().unwrap_or_else(|error| {
        report(&format!("could not start the runtime: {error}"));
        std::process::exit(1)
    });
    if args.remote.is_some()
        || args.account.is_some()
        || args.pair
        || args.discover
        || args.device_key
        || args.new_device_key
    {
        std::process::exit(runtime.block_on(dial_remote(args, &report)));
    }
    let parsed = match args.addresses.as_slice() {
        [one] => parse_dial_address(one),
        _ => Err("takes one address without --remote".to_owned()),
    };
    let address = parsed.unwrap_or_else(|error| {
        report(&error);
        std::process::exit(2)
    });
    let code = runtime.block_on(async {
        let connecting = tokio::net::TcpStream::connect(address);
        let stream = match tokio::time::timeout(DIAL_TIMEOUT, connecting).await {
            Ok(Ok(stream)) => stream,
            Ok(Err(error)) => {
                report(&format!("could not connect to {address}: {error}"));
                return EXIT_UNAVAILABLE.into();
            }
            Err(_) => {
                report(&format!(
                    "nothing accepted a connection at {address} within {DIAL_TIMEOUT:?}"
                ));
                return EXIT_UNAVAILABLE.into();
            }
        };
        let _ = stream.set_nodelay(true);
        match attach::bridge_socket(tokio::io::stdin(), tokio::io::stdout(), stream).await {
            Ok(()) => 0,
            Err(error) => {
                report(&format!("the connection failed: {error}"));
                1
            }
        }
    });
    std::process::exit(code)
}

/// `dial --discover`, `dial --pair`, and `dial --remote` (PLX-641), and `dial --account` (0091).
/// Exits 4 when no route answered, and [`remote::EXIT_REFUSED`] when the computer refused this one.
async fn dial_remote(args: &DialArgs, report: &dyn Fn(&dyn std::fmt::Display)) -> i32 {
    let data_dir = match DataDir::resolve(args.data_dir.as_deref()) {
        Ok(dir) => dir,
        Err(error) => {
            report(&format!("could not find the data folder: {error}"));
            return 1;
        }
    };
    // A `relay:` route signs in to the relay with the app's Clerk session (PLX-652).
    if let Ok(token) = std::env::var("PLXD_RELAY_TOKEN") {
        plxd::relay::sign_in(plxd::relay::url(), token);
    }
    let exit = plxd::local_dial::exit_code;
    if args.discover {
        let found = tokio::task::spawn_blocking(|| remote::discover(DISCOVER_WAIT))
            .await
            .map_err(|error| error.to_string())
            .and_then(|found| found.map_err(|error| error.to_string()));
        return match found {
            Ok(found) => {
                print_json(&found);
                0
            }
            Err(error) => {
                report(&format!("could not look for computers: {error}"));
                1
            }
        };
    }
    if args.device_key || args.new_device_key {
        return print_key(args.new_device_key, data_dir.root(), report);
    }
    let name = args.name.as_deref().unwrap_or_default();
    if let (Some(host_id), true) = (&args.account, args.sign_in) {
        let routes = &args.addresses;
        let ways = (args.compare, args.proof);
        let attempt = Attempt::from_env(true);
        let signing_in = dial_sign_in(routes, host_id, name, ways, data_dir.root());
        let signed_in = Box::pin(attempt.run(signing_in)).await;
        // Not one that never started, for want of a token.
        if !matches!(signed_in, Err(None)) {
            let error = signed_in.as_ref().err().and_then(Option::as_ref);
            attempt.end(data_dir.root(), host_id, error);
        }
        return match signed_in {
            Ok(()) => 0,
            Err(Some(error)) => {
                report(&format!("could not sign in: {error}"));
                exit(&error)
            }
            Err(None) => {
                report(&"--sign-in reads the token from stdin, and --proof the proof after it");
                2
            }
        };
    }
    if args.pair {
        let mut code = String::new();
        if io::stdin().read_line(&mut code).is_err() || code.trim().is_empty() {
            report(&"--pair reads the code from stdin");
            return 2;
        }
        let paired = match &args.account {
            Some(host_id) => {
                remote::pair_account(&args.addresses, host_id, code.trim(), name, data_dir.root())
                    .await
            }
            None => remote::pair(&args.addresses, code.trim(), name, data_dir.root()).await,
        };
        return match paired {
            Ok(paired) => {
                print_json(&paired);
                0
            }
            Err(error) => {
                report(&format!("could not pair: {error}"));
                exit(&error)
            }
        };
    }
    if args.probe {
        return dial_probe(args, &data_dir, report).await;
    }
    dial_session(args, &data_dir, report).await
}

/// `dial --remote` and `dial --account`'s session: hands it to this data folder's plxd, or dials
/// itself, then bridges stdio to it.
async fn dial_session(
    args: &DialArgs,
    data_dir: &DataDir,
    report: &dyn Fn(&dyn std::fmt::Display),
) -> i32 {
    // Read from the start, so the lines the app wrote as it started this can go behind the upgrade.
    let mut input = remote::Input::new(tokio::io::stdin());
    // The plxd running in this data folder dials, so its TLS sessions outlive this process and a
    // later dial resumes one with 0-RTT (PLX-1585). Without one, this dials itself.
    let attempt = Attempt::from_env(false);
    let dial = plxd::local_dial::Dial {
        routes: &args.addresses,
        account: args.account.as_deref(),
        remote: args.remote.as_deref(),
        in_order: args.in_order,
        attempt: Some(&attempt),
    };
    if let Some(exit) = plxd::local_dial::hand_off(data_dir, &dial, &mut input, report).await {
        return exit;
    }
    let dialed = match dial.here(data_dir.root(), &mut input).await {
        Ok(dialed) => dialed,
        Err((error, stopped)) => {
            report(&format!("could not reach the paired computer: {error}"));
            // The app reads this line (attempt.ts).
            if let Some(stopped) = stopped {
                report(&stopped);
            }
            return plxd::local_dial::exit_code(&error);
        }
    };
    bridge_dialed(dialed, input, report).await
}

/// Bridges stdio to a dialed connection until it ends, and reports its route and how it ended.
async fn bridge_dialed(
    dialed: remote::Dialed,
    input: remote::Input<tokio::io::Stdin>,
    report: &dyn Fn(&dyn std::fmt::Display),
) -> i32 {
    // The app reads this line to know when it's on the relay, and so re-checks direct routes.
    plxd::connect_timing::mark("connected");
    // The relay probe reads this to tell a dial with the early connection from one without
    // (PLX-1549). The app reads only the next line.
    if dialed.route.starts_with(remote::RELAY_ROUTE) && plxd::relay::warm::took() {
        report(&"opened the relay's connection during the head start");
    }
    report(&format!("connected over {}", dialed.route));
    let bridged = remote::bridge(dialed.socket, input, tokio::io::stdout()).await;
    // The app logs this with the disconnect (connection.ts).
    if dialed.route.starts_with(remote::RELAY_ROUTE)
        && let Some(end) = plxd::relay::client_stream_end()
    {
        report(&format!("relay stream ended {end}"));
    }
    match bridged {
        Ok(()) => 0,
        Err(error) => {
            report(&format!("the connection failed: {error}"));
            1
        }
    }
}

/// `dial --device-key` and `--new-device-key` (0091): this computer's key, as `plx connect --device`
/// names it.
fn print_key(new: bool, data_dir: &Path, report: &dyn Fn(&dyn std::fmt::Display)) -> i32 {
    let key = if new {
        remote::new_device_key(data_dir)
    } else {
        remote::device_key(data_dir)
    };
    match key {
        Ok(key) => {
            print_json(&serde_json::json!({ "thumbprint": key.thumbprint() }));
            0
        }
        Err(error) => {
            report(&format!("could not read this computer's key: {error}"));
            1
        }
    }
}

/// `dial --probe` (0091): the first route that presents the pinned certificate, with nothing sent.
/// The plxd running in this data folder probes, as it would dial the session, since macOS may block
/// the app's own processes from the LAN and not plxd (PLX-1942). Without one, this probes itself.
async fn dial_probe(
    args: &DialArgs,
    data_dir: &DataDir,
    report: &dyn Fn(&dyn std::fmt::Display),
) -> i32 {
    let pin = match (&args.account, &args.remote) {
        (Some(host_id), _) => remote::Pin::HostId(host_id.clone()),
        (None, Some(fingerprint)) => remote::Pin::Fingerprint(fingerprint.clone()),
        (None, None) => {
            report(&"--probe needs --remote or --account");
            return 2;
        }
    };
    let dial = plxd::local_dial::Dial {
        routes: &args.addresses,
        account: args.account.as_deref(),
        remote: args.remote.as_deref(),
        in_order: args.in_order,
        attempt: None,
    };
    let probed = match plxd::local_dial::hand_off_probe(data_dir, &dial).await {
        Some(probed) => probed,
        None => remote::probe(&args.addresses, args.in_order, &pin)
            .await
            .map_err(|error| error.to_string()),
    };
    match probed {
        Ok(route) => {
            print_json(&serde_json::json!({ "route": route }));
            0
        }
        Err(error) => {
            report(&format!("no route answered: {error}"));
            EXIT_UNAVAILABLE.into()
        }
    }
}

/// `dial --account --sign-in` (0091): signs in to the `account:` host `host_id` with the Clerk token
/// on stdin's first line and prints where it stands, then, while a request waits, waits for its
/// approval and prints that. With `proof`, stdin's second line is this device's [`AccountProof`],
/// which may do without all that. With `compare`, it first waits for the user's answer on stdin. Only
/// `allow` tells the host, and anything else, the end of input included, withdraws the request,
/// as it does while the host then waits to confirm. `Err(None)` when stdin lacks the token or proof.
async fn dial_sign_in(
    routes: &[String],
    host_id: &str,
    name: &str,
    (compare, proof): (bool, bool),
    data_dir: &Path,
) -> Result<(), Option<remote::Error>> {
    let mut token = String::new();
    if io::stdin().read_line(&mut token).is_err() || token.trim().is_empty() {
        return Err(None);
    }
    let token = token.trim();
    let (route, signed_in) = if proof {
        let mut line = String::new();
        let read = io::stdin().read_line(&mut line).ok();
        let proof = read.and_then(|_| serde_json::from_str::<AccountProof>(&line).ok());
        let proof = proof.ok_or(None)?;
        remote::join(routes, host_id, token, name, &proof, data_dir).await?
    } else {
        remote::sign_in(routes, host_id, token, name, compare, data_dir).await?
    };
    print_json(&signed_in);
    if let remote::SignIn::Pending { request, .. } = &signed_in {
        if !compare {
            let approved = remote::await_approval(&route, host_id, request, data_dir).await?;
            print_json(&approved);
            return Ok(());
        }
        if next_line().await.as_deref().map(str::trim) != Some("allow") {
            remote::withdraw(&route, host_id, request, data_dir).await;
            return Err(Some(remote::Error::Refused));
        }
        let allowed = remote::allow(&route, host_id, request, data_dir).await?;
        print_json(&allowed);
        if allowed != remote::SignIn::Confirm {
            return Ok(());
        }
        tokio::select! {
            approved = remote::await_approval(&route, host_id, request, data_dir) => {
                print_json(&approved?);
            }
            _ = next_line() => {
                remote::withdraw(&route, host_id, request, data_dir).await;
                return Err(Some(remote::Error::Refused));
            }
        }
    }
    Ok(())
}

/// Stdin's next line, or `None` at its end. On a thread of its own, since a blocking task would
/// hold up this process's exit until stdin closed.
async fn next_line() -> Option<String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let read = io::stdin().read_line(&mut line);
        let _ = send.send(read.ok().filter(|read| *read > 0).map(|_| line));
    });
    receive.await.ok().flatten()
}

/// Prints `value` as one line of JSON on stdout.
fn print_json(value: &impl serde::Serialize) {
    let json = serde_json::to_string(value).expect("plain JSON");
    let _ = writeln!(io::stdout(), "{json}");
}

/// Stores the `connect` setting in the data folder's store, for an install script (0056).
fn connect(args: &ConnectArgs) -> ExitCode {
    let data_dir = match DataDir::resolve(args.data_dir.as_deref()) {
        Ok(data_dir) => data_dir,
        Err(error) => return fail(&format!("could not find the data folder: {error}")),
    };
    if let Err(error) = server::prepare_data_dir(data_dir.root()) {
        return fail(&error.to_string());
    }
    let on = args.state == OnOff::On;
    let stored =
        parallax_store::Store::open(data_dir.store_file()).and_then(|store| store.set_connect(on));
    if let Err(error) = stored {
        return fail(&format!("could not change the setting: {error}"));
    }
    println!("Parallax Connect is {}.", if on { "on" } else { "off" });
    ExitCode::SUCCESS
}

fn unavailable(message: &dyn std::fmt::Display) -> ! {
    report(message);
    std::process::exit(EXIT_UNAVAILABLE.into())
}

fn failed(message: &str) -> ! {
    report(message);
    std::process::exit(1)
}

fn serve(args: &ServeArgs) -> ExitCode {
    // So agent CLIs don't inherit the log, or whatever else started `serve` (0023).
    #[cfg(windows)]
    plxd::windows::stop_inheriting_handles();
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => return fail(&format!("could not start the runtime: {error}")),
    };
    runtime.block_on(async {
        // Signals are caught before the socket exists, so a SIGTERM during startup still ends
        // in a clean shutdown.
        let shutdown = Shutdown::new();
        if let Err(error) = catch_signals(shutdown.clone()) {
            return fail(&format!("could not catch signals: {error}"));
        }
        let data_dir = match DataDir::resolve(args.data_dir.as_deref()) {
            Ok(data_dir) => data_dir,
            Err(error) => return fail(&format!("could not find the data folder: {error}")),
        };
        #[cfg(unix)]
        let (older, moved) = (data_dir.clone(), plxd::paths::move_to_default(&data_dir));
        #[cfg(unix)]
        let data_dir = moved.as_ref().map_or(data_dir, Clone::clone);
        if let Err(error) = server::prepare_data_dir(data_dir.root()) {
            return fail(&error.to_string());
        }
        if let Err(error) = logging::init(&data_dir.log_file(), &args.log_level) {
            return fail(&format!(
                "could not log to {}: {error}",
                data_dir.log_file().display()
            ));
        }
        info!(log_level = %args.log_level, "starting");
        #[cfg(unix)]
        match &moved {
            Ok(to) if *to != older => info!(
                from = %older.root().display(),
                to = %to.root().display(),
                "the data folder moved"
            ),
            Ok(_) => {}
            Err(error) => warn!(%error, "couldn't move the older data folder, so it stays in use"),
        }
        stop_with_app(shutdown.clone());
        // Every path plxd uses is absolute by now. Leaving the directory it was started in
        // keeps a folder, or the volume it is on, from staying busy for as long as plxd runs.
        if let Err(error) = std::env::set_current_dir("/") {
            warn!(%error, "could not change to the root folder");
        }
        let server = match Server::start(Config::new(data_dir.clone())) {
            Ok(server) => server,
            Err(error @ StartError::AlreadyRunning { .. }) => {
                warn!(%error, "not starting");
                eprintln!("plxd: {error}");
                return ExitCode::from(EXIT_ALREADY_RUNNING);
            }
            Err(error) => {
                error!(%error, "could not start");
                return fail(&error.to_string());
            }
        };
        // The plxd a Windows update replaced, renamed aside while it ran (PLX-825).
        #[cfg(windows)]
        if let Ok(exe) = plxd::executable() {
            tokio::spawn(plxd::self_update::remove_aside(exe));
        }
        match server.run(shutdown).await {
            Ok(()) => hand_over(&data_dir),
            Err(error) => {
                error!(%error, "stopped with an error");
                fail(&error.to_string())
            }
        }
    })
}

/// What `serve` exits with once its server stopped cleanly. `host/update` may have shut it down
/// to hand over to the plxd it installed (PLX-700).
fn hand_over(data_dir: &DataDir) -> ExitCode {
    match plxd::self_update::take_handover() {
        Some(Handover::Spawn(program)) => {
            match plxd::self_update::start_serve(&program, data_dir) {
                Ok(()) => info!(program = %program.display(), "started the updated plxd"),
                Err(error) => error!(%error, "could not start the updated plxd"),
            }
            ExitCode::SUCCESS
        }
        // The service manager restarts it, from the path the update replaced.
        Some(Handover::Exit) => {
            info!("exiting for the service manager to start the updated plxd");
            ExitCode::from(plxd::self_update::EXIT_RESTART)
        }
        None => ExitCode::SUCCESS,
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
fn service_command(command: ServiceCommand) -> ExitCode {
    match command {
        ServiceCommand::Install(options) => service_install(&options),
        ServiceCommand::Uninstall(options) => service_uninstall(&options),
        ServiceCommand::Status(options) => service_status(&options),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
fn service_install(options: &InstallOptions) -> ExitCode {
    let InstallOptions {
        service: options,
        replace,
    } = options;
    let data_dir = match resolve_data_dir(options) {
        Ok(data_dir) => data_dir,
        Err(code) => return code,
    };
    match service::install(&options.label, &data_dir, *replace) {
        Ok(service::InstallOutcome::Installed) => {
            println!("installed and started {}", options.label);
            ExitCode::SUCCESS
        }
        Ok(service::InstallOutcome::Reinstalled) => {
            println!("updated and restarted {}", options.label);
            ExitCode::SUCCESS
        }
        Err(error) => fail(&error.to_string()),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
fn service_uninstall(options: &ServiceOptions) -> ExitCode {
    match service::uninstall(&options.label) {
        Ok(service::UninstallOutcome::Removed) => {
            println!("uninstalled {}", options.label);
            ExitCode::SUCCESS
        }
        Ok(service::UninstallOutcome::NotInstalled) => {
            println!("{} was not installed", options.label);
            ExitCode::SUCCESS
        }
        Err(error) => fail(&error.to_string()),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
fn service_status(options: &ServiceOptions) -> ExitCode {
    let data_dir = match resolve_data_dir(options) {
        Ok(data_dir) => data_dir,
        Err(code) => return code,
    };
    match service::status(&options.label, &data_dir) {
        Ok(status) => {
            println!("label: {}", status.label);
            println!("file: {}", status.path.display());
            println!(
                "program: {}",
                status
                    .program
                    .as_ref()
                    .map_or_else(|| "-".to_owned(), |program| program.display().to_string())
            );
            println!("installed: {}", status.installed);
            println!("loaded: {}", status.state.loaded());
            println!("running: {}", status.state.running());
            println!(
                "pid: {}",
                status
                    .state
                    .pid()
                    .map_or_else(|| "-".to_owned(), |pid| pid.to_string())
            );
            println!("answers initialize: {}", status.answers_initialize);
            ExitCode::SUCCESS
        }
        Err(error) => fail(&error.to_string()),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
fn resolve_data_dir(options: &ServiceOptions) -> Result<DataDir, ExitCode> {
    DataDir::resolve(options.data_dir.as_deref())
        .map_err(|error| fail(&format!("could not find the data folder: {error}")))
}

#[cfg(unix)]
fn catch_signals(shutdown: Shutdown) -> io::Result<()> {
    use tokio::signal::unix::{SignalKind, signal};

    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    tokio::spawn(async move {
        loop {
            let name = tokio::select! {
                _ = terminate.recv() => "SIGTERM",
                _ = interrupt.recv() => "SIGINT",
            };
            info!(signal = name, "received a signal to stop");
            shutdown.trigger();
        }
    });
    Ok(())
}

/// Windows' equivalents of SIGTERM and SIGINT (0023). A detached `serve` has no console, so
/// only a `serve` run in one receives them.
#[cfg(windows)]
fn catch_signals(shutdown: Shutdown) -> io::Result<()> {
    use tokio::signal::windows::{ctrl_break, ctrl_c, ctrl_close, ctrl_logoff, ctrl_shutdown};

    let mut c = ctrl_c()?;
    let mut r#break = ctrl_break()?;
    let mut close = ctrl_close()?;
    let mut logoff = ctrl_logoff()?;
    let mut shutdown_event = ctrl_shutdown()?;
    tokio::spawn(async move {
        loop {
            let name = tokio::select! {
                _ = c.recv() => "Ctrl-C",
                _ = r#break.recv() => "Ctrl-Break",
                _ = close.recv() => "console close",
                _ = logoff.recv() => "logoff",
                _ = shutdown_event.recv() => "shutdown",
            };
            info!(signal = name, "received a signal to stop");
            shutdown.trigger();
        }
    });
    Ok(())
}

/// Under [`EXIT_WITH_ENV`], stops `serve` as SIGTERM does once that process is gone, killed or
/// not. Shutting down cancels every run, which kills its process group. A plain thread, not a
/// blocking task, so a `serve` stopped another way never waits on it.
fn stop_with_app(shutdown: Shutdown) {
    let Ok(value) = std::env::var(EXIT_WITH_ENV) else {
        return;
    };
    if value.is_empty() {
        return;
    }
    let Ok(pid) = value.parse::<u32>() else {
        warn!(%value, "{EXIT_WITH_ENV} is not a pid; not watching it");
        return;
    };
    info!(pid, "will stop when the app that started plxd exits");
    std::thread::spawn(move || {
        wait_for_exit(pid);
        info!(pid, "the app that started plxd exited");
        shutdown.trigger();
    });
}

/// Returns once process `pid` is gone, or right away if it can't be watched.
// ponytail: polls once a second, so a pid reused within that second is missed; a kqueue or pidfd
// watch would close it.
#[cfg(unix)]
fn wait_for_exit(pid: u32) {
    use rustix::io::Errno;
    use rustix::process::{Pid, test_kill_process};

    let Some(pid) = i32::try_from(pid).ok().and_then(Pid::from_raw) else {
        return;
    };
    while test_kill_process(pid) != Err(Errno::SRCH) {
        std::thread::sleep(Duration::from_secs(1));
    }
}

#[cfg(windows)]
fn wait_for_exit(pid: u32) {
    if let Err(error) = plxd::windows::wait_for_exit(pid) {
        warn!(pid, %error, "could not watch the app that started plxd; taking it as exited");
    }
}

fn fail(message: &str) -> ExitCode {
    eprintln!("plxd: {message}");
    ExitCode::FAILURE
}

/// A runtime on this thread, for a command that serves one connection.
fn current_thread_runtime() -> io::Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
}

/// Writes `plxd <command>: <message>` to stderr, as [`report`] does for `attach`.
fn reporter(command: &'static str) -> impl Fn(&dyn std::fmt::Display) {
    move |message| {
        let _ = writeln!(io::stderr(), "plxd {command}: {message}");
    }
}

/// Names the command plxd runs as, for a launcher that can't name the program itself: the
/// app's `parallax.cmd` on Windows (PLX-750) sets it to `parallax`.
const INVOKED_AS_ENV: &str = "PLXD_INVOKED_AS";

/// `args` with `tui` put first when plxd runs as `parallax` with no subcommand, so `parallax`
/// opens Parallax in the terminal, as `claude` and `codex` open theirs. That's plxd linked or
/// copied under that name, or with [`INVOKED_AS_ENV`] set to it. Under that name, plxd is still
/// every other command: `parallax attach` is `plxd attach`.
fn as_parallax(
    mut args: Vec<std::ffi::OsString>,
    invoked_as: Option<std::ffi::OsString>,
) -> Vec<std::ffi::OsString> {
    let parallax = invoked_as.is_some_and(|name| name == "parallax")
        || args
            .first()
            .and_then(|program| std::path::Path::new(program).file_stem())
            .is_some_and(|name| name == "parallax");
    // A subcommand, or plxd's own help and version, which `tui` doesn't take.
    let own = args.get(1).is_some_and(|arg| {
        let arg = arg.to_string_lossy();
        !arg.starts_with('-') || ["-h", "--help", "-V", "--version"].contains(&arg.as_ref())
    });
    if parallax && !own {
        args.insert(1, "tui".into());
    }
    args
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    #[test]
    fn waits_for_the_app_to_exit() {
        let mut command = if cfg!(windows) {
            let mut command = std::process::Command::new("cmd");
            command.args(["/c", "ping", "-n", "30", "127.0.0.1"]);
            command
        } else {
            let mut command = std::process::Command::new("sleep");
            command.arg("30");
            command
        };
        let mut app = command.stdout(std::process::Stdio::null()).spawn().unwrap();
        let pid = app.id();
        let (exited, waited) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            super::wait_for_exit(pid);
            exited.send(()).unwrap();
        });
        assert!(waited.recv_timeout(Duration::from_millis(300)).is_err());
        app.kill().unwrap();
        app.wait().unwrap();
        waited.recv_timeout(Duration::from_secs(5)).unwrap();
    }
}
