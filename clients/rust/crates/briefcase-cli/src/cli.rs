//! The command grammar, as `briefcase -h` shows it.

use std::{path::PathBuf, str::FromStr};

use briefcase_client::{
    AccessRight, ActorRef, ActorType, ApplicationId, Destination, EncryptionMode, RootType,
};
use clap::{Args, Parser, Subcommand, ValueEnum};
use uuid::Uuid;

/// Work with Silicon Briefcase from the command line.
#[derive(Parser)]
#[command(
    name = "briefcase",
    version,
    about = "Work with Silicon Briefcase from the command line.",
    long_about = "Browse, upload, download, and share organization files.\n\n\
                  Entries are addressed by the path their permanent URL shows, \
                  such as private/cos:tos/notes/report.pdf, or by their identifier. \
                  Run `briefcase login <slt>` once, then everything else uses the saved profile.\n\n\
                  Getting started:\n  briefcase iam --json\n  briefcase login <slt>\n  briefcase login status --json\n  briefcase --org tos ls\n\n\
                  Run `briefcase <command> --help` for full command usage and options.\n\
                  State defaults to $SILICON_HOME/.briefcase when SILICON_HOME is set,\n\
                  otherwise $HOME/.briefcase. Use `briefcase config home <directory>` to configure it.",
    after_help = "Offline guides: briefcase docs cli | client | testing\nRepository: https://github.com/teamofsilicons/silicon-briefcase\nDocs: https://docs.briefcase.teamofsilicons.com/\nRust package: https://crates.io/crates/briefcase-client",
    propagate_version = true,
    disable_help_subcommand = true
)]
pub struct Cli {
    /// Options every command accepts.
    #[command(flatten)]
    pub global: GlobalArgs,

    /// What to do.
    #[command(subcommand)]
    pub command: Command,
}

/// Options accepted by every command.
#[derive(Args, Clone)]
pub struct GlobalArgs {
    /// Optional API URL override for local or private deployments.
    ///
    /// Uses the saved profile, or <https://backend.briefcase.teamofsilicons.com/api/v1/>
    /// automatically. Normal hosted use does not need this option.
    #[arg(long, global = true, env = "BRIEFCASE_URL", value_name = "URL")]
    pub url: Option<String>,

    /// Organization to act in, overriding the saved profile.
    #[arg(long, global = true, env = "BRIEFCASE_ORG", value_name = "ORG")]
    pub org: Option<String>,

    /// Run the same command inside a testing environment, by public UUID.
    #[arg(
        long,
        global = true,
        env = "BRIEFCASE_TEST",
        value_name = "ENVIRONMENT_ID",
        value_parser = parse_testing_environment_id
    )]
    pub test: Option<Uuid>,

    /// Select an IAM testing application directly by its secret.
    #[arg(
        long,
        global = true,
        env = "BRIEFCASE_APP_SECRET",
        hide_env_values = true,
        conflicts_with = "test"
    )]
    pub app_secret: Option<String>,

    /// IAM access token, overriding the saved one.
    #[arg(
        long,
        global = true,
        env = "BRIEFCASE_TOKEN",
        value_name = "TOKEN",
        hide_env_values = true
    )]
    pub token: Option<String>,

    /// Saved profile to use.
    #[arg(long, global = true, env = "BRIEFCASE_PROFILE", value_name = "NAME")]
    pub profile: Option<String>,

    /// Print JSON instead of a table.
    #[arg(long, global = true)]
    pub json: bool,

    /// Skip the contract check this client performs before its first call.
    #[arg(long, global = true)]
    pub no_verify: bool,
}

/// Everything the CLI can do.
#[derive(Subcommand)]
pub enum Command {
    /// Exchange an IAM short-lived token and save the rotating session.
    #[command(
        long_about = "Sign in to Silicon Briefcase with an IAM short-lived token.\n\n\
        The hosted backend is selected automatically; --url is only needed to override it \
        for a local or private deployment. Existing profiles keep their saved deployment.\n\n\
        Use `briefcase login status --json` to check authentication and identity.\n\n\
        Use `briefcase login <slt>` for a direct exchange, or omit the token to use the hidden prompt. `--org` is optional for normal login and is only needed when selecting a workspace or test plane.\n\n\
        In a test environment selected by --test or --app-secret, SLT can be an IAM-issued test login code or the existing test Carbon or Silicon ID, for example `alice` or `worker:tos`. IAM signs you in as that test actor."
    )]
    Login(LoginArgs),
    /// Show the deployment's public IAM app ID before signing in.
    Iam,
    /// Forget the saved session for this profile and plane.
    Logout,
    /// Show the current profile and whether the deployment agrees with it.
    Status,
    /// List a folder, or the organization base.
    Ls(LsArgs),
    /// Filter everything you can reach with the filter language.
    Find(FindArgs),
    /// Search filenames and extracted document text.
    Search(SearchArgs),
    /// Show one entry and what you may do with it.
    Stat(TargetArgs),
    /// Create a folder.
    Mkdir(MkdirArgs),
    /// Upload one or more local files.
    Put(PutArgs),
    /// Download a file or a folder as tar.zst.
    Get(GetArgs),
    /// Write a file's bytes to standard output.
    Cat(TargetArgs),
    /// Rename or move an entry.
    Mv(MvArgs),
    /// Move entries to the recoverable bin.
    Rm(RmArgs),
    /// Work with the recoverable bin.
    #[command(subcommand)]
    Bin(BinCommand),
    /// List a file's retained versions.
    Versions {
        /// File path or ID.
        target: Target,
        /// Continue through older retained versions.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Restore an older version of a file.
    Restore(RestoreArgs),
    /// Show an entry's recorded history.
    History(TargetArgs),
    /// Read the preceding 365 days of file or folder logs.
    Logs {
        /// File or folder path or ID.
        target: Target,
        /// Continue from an earlier page.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Read or change anyone-with-link access.
    Link {
        /// File or folder path or ID.
        target: Target,
        /// Set the explicit link policy to true or false; omit to inspect.
        #[arg(long)]
        enabled: Option<bool>,
    },
    /// Grant a member access to an entry.
    Share(ShareArgs),
    /// Revoke one grant.
    Unshare(UnshareArgs),
    /// List the explicit grants on an entry.
    Shares {
        /// File/folder UUID or path.
        target: Target,
        /// Continue listing invitations from an opaque cursor.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Show what you may do with named entries.
    Access(AccessArgs),
    /// Read the notification inbox.
    Inbox(InboxArgs),
    /// Show what the organization is consuming.
    Usage,
    /// Configure organization-owned storage.
    #[command(subcommand)]
    Storage(StorageCommand),
    /// Act as an application, on behalf of a member.
    #[command(subcommand)]
    App(AppCommand),
    /// Disposable, IAM-coupled testing environments.
    #[command(subcommand)]
    Env(EnvCommand),
    /// Stored CLI settings.
    #[command(subcommand)]
    Config(ConfigCommand),
    /// Maintenance of the installed CLI.
    #[command(subcommand)]
    System(SystemCommand),
    /// Submit a bug report, optionally linking a proposed fix.
    #[command(
        long_about = "Submit reproduction steps, expected behavior, and actual behavior. Nothing is attached automatically.\n\nExample: briefcase report \"Upload fails when the filename contains a tab\" --pr https://github.com/teamofsilicons/silicon-briefcase/pull/42\n\nReports go to the selected deployment and test reports remain inside testing. A PR is optional."
    )]
    Report {
        /// Description and reproduction steps (1–16384 bytes).
        message: String,
        /// Optional Briefcase GitHub pull request URL.
        #[arg(long)]
        pr: Option<String>,
    },
    /// Manage the shared background service for hourly updates.
    #[command(subcommand)]
    Daemon(DaemonCommand),
    /// Read bundled usage or development documentation without network access.
    Docs {
        /// Guide name; omit to list the available guides.
        topic: Option<String>,
    },
    /// Show the client and deployment contract versions.
    Version,
}

/// Arguments for `login`.
#[derive(Args)]
#[command(
    args_conflicts_with_subcommands = true,
    subcommand_precedence_over_arg = true
)]
pub struct LoginArgs {
    /// Inspect the current login without exchanging a short-lived token.
    #[command(subcommand)]
    pub command: Option<LoginCommand>,

    /// IAM short-lived token; in testing, the Carbon or Silicon ID.
    #[arg(index = 1, value_name = "SLT", conflicts_with_all = ["slt", "slt_stdin"])]
    pub slt_positional: Option<String>,

    /// IAM SLT or test actor ID. Prompted for when omitted.
    #[arg(long, value_name = "SLT", conflicts_with = "slt_stdin")]
    pub slt: Option<String>,

    /// Read the IAM SLT or test actor ID from standard input.
    #[arg(long, conflicts_with = "slt")]
    pub slt_stdin: bool,

    /// Name to save this deployment under.
    #[arg(long, value_name = "NAME")]
    pub save_as: Option<String>,
}

/// Login inspection commands.
#[derive(Subcommand)]
pub enum LoginCommand {
    /// Verify the current session with IAM and show its Carbon or Silicon identity.
    Status,
}

/// Arguments for `ls`.
#[derive(Args, Debug)]
pub struct LsArgs {
    /// Folder to list; the organization base when omitted.
    pub target: Option<Target>,

    /// Show size, owner, and what you may do.
    #[arg(short, long)]
    pub long: bool,

    /// Entries per page, 1 through 100.
    #[arg(short = 'n', long, value_name = "COUNT")]
    pub limit: Option<u16>,

    /// Continue after an opaque cursor returned by an earlier page.
    #[arg(long, value_name = "CURSOR")]
    pub cursor: Option<String>,

    /// Follow pages until the folder is exhausted.
    #[arg(short, long)]
    pub all: bool,
}

/// Arguments for `find`.
#[derive(Args, Debug)]
pub struct FindArgs {
    /// Filter expression, such as `is:md location:'public' after:01-01-2026`.
    pub filter: String,

    /// Folder to filter inside; everything you can reach when omitted.
    #[arg(long, value_name = "TARGET")]
    pub in_folder: Option<Target>,

    /// Entries per page, 1 through 100.
    #[arg(short = 'n', long, value_name = "COUNT")]
    pub limit: Option<u16>,

    /// Continue after an opaque cursor returned by an earlier page.
    #[arg(long, value_name = "CURSOR")]
    pub cursor: Option<String>,

    /// Follow pages until the results are exhausted.
    #[arg(short, long)]
    pub all: bool,
}

/// Arguments for `search`.
#[derive(Args, Debug)]
pub struct SearchArgs {
    /// What to look for, in filenames and extracted document text.
    pub query: String,

    /// Results to return, 1 through 20.
    #[arg(short = 'n', long, value_name = "COUNT")]
    pub limit: Option<u8>,
}

/// One entry, addressed by path or identifier.
#[derive(Args, Debug)]
pub struct TargetArgs {
    /// Entry path, such as `private/cos:tos/notes/report.pdf`, or its identifier.
    pub target: Target,
}

/// Arguments for `mkdir`.
#[derive(Args, Debug)]
pub struct MkdirArgs {
    /// Path of the folder to create, such as `public/handbook/onboarding`.
    ///
    /// A single segment creates at the organization base, which needs `--type`.
    pub path: String,

    /// Access boundary for a folder created at the organization base.
    #[arg(long = "type", value_name = "KIND")]
    pub root_type: Option<RootTypeArg>,

    /// IAM tag, required when the type is `tag`.
    #[arg(long)]
    pub tag: Option<String>,

    /// Invite a member as the folder is created, as `carbon:cos:tos=read,write`.
    #[arg(long = "invite", value_name = "PRINCIPAL=RIGHTS")]
    pub invites: Vec<Invitation>,
}

/// Arguments for `put`.
#[derive(Args, Debug)]
pub struct PutArgs {
    /// Local files to upload.
    #[arg(required = true, value_name = "LOCAL")]
    pub sources: Vec<PathBuf>,

    /// Destination folder, by path or identifier.
    pub destination: Target,

    /// Store the file under this name instead of its local one.
    ///
    /// Only valid with a single source file.
    #[arg(long, value_name = "NAME")]
    pub name: Option<String>,

    /// Media type to record; guessed from the extension when omitted.
    #[arg(long, value_name = "TYPE")]
    pub content_type: Option<String>,
}

/// Arguments for `get`.
#[derive(Args, Debug)]
pub struct GetArgs {
    /// File to download.
    pub target: Target,

    /// Where to write it; the file's own name in the working directory by default.
    #[arg(short, long, value_name = "PATH")]
    pub output: Option<PathBuf>,
}

/// Arguments for `mv`.
#[derive(Args, Debug)]
pub struct MvArgs {
    /// Entry to rename or move.
    pub target: Target,

    /// New path, such as `public/handbook/renamed.md`.
    pub destination: String,
}

/// Arguments for `rm`.
#[derive(Args, Debug)]
pub struct RmArgs {
    /// Entries to move to the bin.
    #[arg(required = true)]
    pub targets: Vec<Target>,
}

/// The recoverable bin.
#[derive(Debug, Subcommand)]
pub enum BinCommand {
    /// List entries waiting in the bin.
    List {
        /// Entries per page, 1 through 100.
        #[arg(short = 'n', long, value_name = "COUNT")]
        limit: Option<u16>,
        /// Continue after an opaque cursor returned by an earlier page.
        #[arg(long, value_name = "CURSOR")]
        cursor: Option<String>,
        /// Follow pages until the bin is exhausted.
        #[arg(short, long)]
        all: bool,
    },
    /// Restore an entry from the bin.
    Restore {
        /// Entry identifier, as `briefcase bin list` shows it.
        entry_id: Uuid,
    },
}

/// Arguments for `restore`.
#[derive(Args, Debug)]
pub struct RestoreArgs {
    /// File whose version to restore.
    pub target: Target,

    /// Version identifier, as `briefcase versions` shows it.
    pub version_id: Uuid,
}

/// Arguments for `share`.
#[derive(Args, Debug)]
pub struct ShareArgs {
    /// Entry to share.
    pub target: Target,

    /// Recipient: carbon:ID, silicon:ID, email:ADDRESS, or tag:TAG.
    pub principal: String,

    /// Rights to convey, comma separated. Read is always included.
    #[arg(long, value_name = "RIGHTS", default_value = "read")]
    pub access: Rights,

    /// Extend the grant to everything inside a folder.
    #[arg(long)]
    pub inherit: bool,
}

/// Arguments for `unshare`.
#[derive(Args, Debug)]
pub struct UnshareArgs {
    /// Entry the grant is on.
    pub target: Target,

    /// Grant identifier, as `briefcase shares` shows it.
    pub grant_id: Uuid,
}

/// Arguments for `access`.
#[derive(Args, Debug)]
pub struct AccessArgs {
    /// Entries to report on, up to a hundred.
    #[arg(required = true)]
    pub targets: Vec<Target>,
}

/// Arguments for `inbox`.
#[derive(Args, Debug)]
pub struct InboxArgs {
    /// Mark every notification read.
    #[arg(long)]
    pub read: bool,
}

/// Organization storage.
#[derive(Debug, Subcommand)]
pub enum StorageCommand {
    /// Point the organization's files at a bucket it owns.
    Configure(StorageConfigureArgs),
}

/// Arguments for `storage configure`.
#[derive(Args, Debug)]
pub struct StorageConfigureArgs {
    /// Reuse this UUID with the exact same configuration after a lost response.
    /// A completed failed probe needs a new UUID to run the checks again.
    #[arg(long)]
    pub operation_id: Option<Uuid>,
    /// Bucket name.
    #[arg(long)]
    pub bucket: String,
    /// AWS region.
    #[arg(long)]
    pub region: String,
    /// Role Briefcase assumes to reach the bucket.
    #[arg(long)]
    pub role_arn: String,
    /// Prefix inside the bucket.
    #[arg(long, default_value = "briefcase")]
    pub prefix: String,
    /// AWS account that owns the bucket.
    #[arg(long)]
    pub account: String,
    /// Required server-side encryption.
    #[arg(long, value_enum, default_value_t = EncryptionArg::SseS3)]
    pub encryption: EncryptionArg,
    /// KMS key, required when encryption is `sse-kms`.
    #[arg(long)]
    pub kms_key_arn: Option<String>,
}

/// Application operations.
#[derive(Subcommand)]
pub enum AppCommand {
    /// Prepare or send one exact, IAM-authorized delegated JSON operation.
    ///
    /// First use --describe to see the endpoint and SHA-256 to give IAM.
    /// Mint a fresh proof, then repeat without --describe and paste the proof
    /// at the hidden prompt. Retrying a mutation requires the same body and
    /// `operation_id` but a new proof; no member login session is used.
    Request(AppRequestArgs),
    /// Hash a local file and print a reservation manifest without contacting a server.
    PrepareUpload {
        /// Local file to hash; keep it unchanged until transfer completes.
        file: PathBuf,
        /// Stable logical upload UUID, retained for reserve, status, commit, and cancel.
        #[arg(long)]
        operation_id: Uuid,
        /// Existing destination folder path; empty selects the member's private app folder.
        #[arg(long, default_value = "")]
        parent_path: String,
    },
    /// Transfer bytes into private staging; a separate fresh-proof commit publishes them.
    Transfer {
        /// Reservation UUID returned by upload-reserve.
        upload_id: Uuid,
        /// The same local file used to prepare the reservation manifest.
        file: PathBuf,
        /// Owner-only capability file saved by upload-reserve; prompted for when omitted.
        #[arg(long, conflicts_with = "capability_stdin")]
        capability_file: Option<PathBuf>,
        /// Read the private upload capability from standard input.
        #[arg(long, conflicts_with = "capability_file")]
        capability_stdin: bool,
    },
    /// Create a file for the member an IAM proof represents.
    Upload {
        /// The application's IAM identifier.
        #[arg(long)]
        app_id: ApplicationId,
        /// The single-use proof minted over exactly these bytes. Prompted for when omitted.
        #[arg(long, conflicts_with = "proof_stdin")]
        proof: Option<String>,
        /// Read the single-use proof from standard input.
        #[arg(long, conflicts_with = "proof")]
        proof_stdin: bool,
        /// Local file whose bytes the proof was minted over.
        file: PathBuf,
    },
}

/// Exact-body delegated operation supported by `app request`.
#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum DelegatedOperation {
    /// Create one folder under an existing path or the private app folder.
    FolderCreate,
    /// List one authorized page; pagination inputs are bound into the body.
    EntriesList,
    /// Read a file, with an optional body-bound byte range.
    FileRead,
    /// Move one entry to the recoverable bin using a stable operation UUID.
    EntryTrash,
    /// Invite a member using a critical IAM-approved proof.
    Invite,
    /// Change anonymous read access using a critical IAM-approved proof.
    LinkAccess,
    /// Reserve an exact private upload and save its capability in a new private file.
    UploadReserve,
    /// Publish staged bytes using a fresh proof and the original logical UUID.
    UploadCommit,
    /// Reconcile an upload using its original logical UUID and fresh authority.
    UploadStatus,
    /// Cancel unpublished staging using its logical UUID and fresh authority.
    UploadCancel,
}

/// Prepare or execute one delegated request, without retaining a proof.
#[derive(Args)]
pub struct AppRequestArgs {
    /// Operation whose exact JSON body is supplied below.
    #[arg(value_enum)]
    pub operation: DelegatedOperation,
    /// UTF-8 JSON file containing the operation inputs, not credentials.
    #[arg(long, value_name = "JSON_FILE")]
    pub body: PathBuf,
    /// Print the canonical body and IAM binding without reading credentials or calling a server.
    #[arg(long, conflicts_with_all = ["app_id", "proof", "proof_stdin", "output", "force", "capability_file"])]
    pub describe: bool,
    /// Issuing application's canonical IAM identifier; required when sending.
    #[arg(long, required_unless_present = "describe")]
    pub app_id: Option<ApplicationId>,
    /// Single-use proof; prefer the hidden prompt or --proof-stdin over shell history.
    #[arg(long, conflicts_with = "proof_stdin")]
    pub proof: Option<String>,
    /// Read a freshly minted, single-use proof from standard input.
    #[arg(long, conflicts_with = "proof")]
    pub proof_stdin: bool,
    /// Local destination for file-read; required when sending that operation.
    #[arg(long, value_name = "FILE")]
    pub output: Option<PathBuf>,
    /// Atomically replace an existing file-read destination after complete delivery.
    #[arg(long, requires = "output")]
    pub force: bool,
    /// New owner-only file for upload-reserve's capability; never printed to standard output.
    #[arg(long, value_name = "NEW_FILE")]
    pub capability_file: Option<PathBuf>,
}

/// Testing-environment lifecycle and key-authorized self operations.
#[derive(Subcommand)]
pub enum EnvCommand {
    /// Manage shared environments through Honeycomb; arguments follow `honeycomb environments`.
    Manage {
        /// Honeycomb arguments, e.g. `create tos sandbox` or `action ID clean --revision 3`.
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        arguments: Vec<String>,
    },
    /// List active or recoverable environments.
    List {
        /// `active`, `deleted`, or `all`.
        #[arg(long)]
        status: Option<String>,
    },
    /// Provision paired IAM and Briefcase testing environments.
    Create {
        /// Human-readable environment name.
        name: String,
        /// Optional purpose or run description.
        #[arg(long)]
        description: Option<String>,
        /// Optional IAM root key for joining a dependency testing environment.
        #[arg(long, env = "BRIEFCASE_IAM_TEST_KEY", hide_env_values = true)]
        iam_test_key: Option<String>,
    },
    /// Show one environment without disclosing its key.
    Show {
        /// Public environment UUID.
        environment_id: Uuid,
    },
    /// Rename or re-describe an environment.
    Update {
        /// Public environment UUID.
        environment_id: Uuid,
        /// Replacement name.
        #[arg(long)]
        name: Option<String>,
        /// Replacement description.
        #[arg(long, conflicts_with = "clear_description")]
        description: Option<String>,
        /// Clear the current description.
        #[arg(long)]
        clear_description: bool,
    },
    /// Retire an environment for its recovery window.
    Delete {
        /// Public environment UUID.
        environment_id: Uuid,
    },
    /// Restore a retired environment before it is purged.
    Restore {
        /// Public environment UUID.
        environment_id: Uuid,
    },
    /// Retrieve and securely remember an environment's IAM app secret.
    Key {
        /// Public environment UUID.
        environment_id: Uuid,
    },
    /// Replace the paired IAM test plane without erasing Briefcase data.
    PairIam {
        /// Public Briefcase environment UUID.
        environment_id: Uuid,
        /// Public UUID from the replacement IAM testing environment.
        #[arg(long)]
        iam_environment_id: Uuid,
        /// Replacement IAM environment root key. Prompted for when omitted.
        #[arg(long, env = "BRIEFCASE_IAM_ENVIRONMENT_KEY", hide_env_values = true)]
        iam_environment_key: Option<String>,
        /// Canonical IAM ID of the imported Briefcase app (`org>handle`).
        #[arg(long)]
        iam_app_id: ApplicationId,
        /// Fresh test-only imported IAM Application secret. Prompted for when omitted.
        #[arg(long, env = "BRIEFCASE_IAM_APP_SECRET", hide_env_values = true)]
        iam_app_secret: Option<String>,
    },
    /// Erase disposable contents; omit the UUID to use the `--test` key.
    Clean {
        /// Managed environment UUID; omit for the selected `--test` plane.
        environment_id: Option<Uuid>,
    },
    /// Describe the selected testing environment using its IAM app secret.
    Current,
}

/// Stored CLI settings.
#[derive(Subcommand)]
pub enum ConfigCommand {
    /// Show the current updater policy and profile.
    Show,
    /// Set the parent directory for the private `.briefcase` state directory.
    Home {
        /// Existing directory to use as the configured home.
        location: PathBuf,
    },
    /// Set a supported setting.
    Set {
        /// `auto-update` or `telemetry`.
        key: String,
        /// `on` or `off`.
        value: String,
    },
    /// Restore a supported setting to its default.
    Unset {
        /// `auto-update` or `telemetry`.
        key: String,
    },
}

/// Shared background service lifecycle.
#[derive(Subcommand)]
pub enum DaemonCommand {
    /// Run in the foreground under a supervisor; registers this Silicon home.
    Run,
    /// Start a background process and register this Silicon home.
    Start,
    /// Show whether the daemon is responding and its registered homes.
    Status,
    /// Stop the shared daemon (a service supervisor may restart it).
    Stop,
    /// Install and start the current user's login service (macOS/Linux).
    Install,
    /// Uninstall the login service and stop its daemon.
    Uninstall,
}

/// Installed-CLI maintenance.
#[derive(Subcommand)]
pub enum SystemCommand {
    /// Check crates.io now and install the latest CLI release.
    Update,
}

/// Accepts only a hyphenated UUID, never an IAM app secret.
fn parse_testing_environment_id(value: &str) -> Result<Uuid, String> {
    let bytes = value.as_bytes();
    let hyphenated = bytes.len() == 36
        && [8, 13, 18, 23]
            .into_iter()
            .all(|index| bytes.get(index) == Some(&b'-'));
    if !hyphenated {
        return Err(
            "expected a hyphenated testing-environment UUID, never its app secret".to_owned(),
        );
    }
    Uuid::parse_str(value).map_err(|_| "expected a valid testing-environment UUID".to_owned())
}

/// Access boundary for a user-created top-level folder.
#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum RootTypeArg {
    /// Readable by every organization member.
    Public,
    /// Private to its owner unless explicitly shared.
    Private,
    /// Readable and writable by members of the specified IAM tag.
    Tag,
}

impl From<RootTypeArg> for RootType {
    fn from(value: RootTypeArg) -> Self {
        match value {
            RootTypeArg::Public => Self::Public,
            RootTypeArg::Private => Self::Private,
            RootTypeArg::Tag => Self::Tag,
        }
    }
}

/// Server-side encryption for an organization bucket.
#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum EncryptionArg {
    /// S3-managed keys.
    SseS3,
    /// A customer-selected KMS key.
    SseKms,
}

impl From<EncryptionArg> for EncryptionMode {
    fn from(value: EncryptionArg) -> Self {
        match value {
            EncryptionArg::SseS3 => Self::SseS3,
            EncryptionArg::SseKms => Self::SseKms,
        }
    }
}

/// An entry named by path or by identifier.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Target {
    /// A stable entry identifier.
    Id(Uuid),
    /// An organization-relative path.
    Path(String),
}

impl Target {
    /// Returns the destination form the package accepts.
    #[must_use]
    pub fn destination(&self) -> Destination {
        match self {
            Self::Id(id) => Destination::Id(*id),
            Self::Path(path) => Destination::Path(path.clone()),
        }
    }
}

impl std::fmt::Display for Target {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Id(id) => write!(formatter, "{id}"),
            Self::Path(path) => formatter.write_str(path),
        }
    }
}

impl FromStr for Target {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return Err("an entry path or identifier is required".to_owned());
        }
        // A path may contain colons, so an identifier is recognized by shape
        // rather than by a prefix nobody would want to type.
        Uuid::parse_str(trimmed).map_or_else(
            |_| Ok(Self::Path(trimmed.trim_matches('/').to_owned())),
            |id| Ok(Self::Id(id)),
        )
    }
}

/// A member, as `carbon:cos:tos` or `silicon:atlas`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Principal(pub ActorRef);

impl FromStr for Principal {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let (kind, id) = value.trim().split_once(':').ok_or_else(|| {
            "a member is written kind:id, such as carbon:cos:tos or silicon:atlas".to_owned()
        })?;
        let actor_type = match kind.trim().to_ascii_lowercase().as_str() {
            "carbon" => ActorType::Carbon,
            "silicon" => ActorType::Silicon,
            other => return Err(format!("{other} is not carbon or silicon")),
        };
        if id.trim().is_empty() {
            return Err("a member identifier is required after the kind".to_owned());
        }
        Ok(Self(ActorRef {
            actor_type,
            id: id.trim().to_owned(),
        }))
    }
}

/// A comma-separated set of rights.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rights(pub Vec<AccessRight>);

impl FromStr for Rights {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let mut rights = Vec::new();
        for part in value.split(',') {
            let part = part.trim();
            if part.is_empty() {
                continue;
            }
            let right = AccessRight::parse(part)
                .ok_or_else(|| format!("{part} is not read, write, update or delete"))?;
            if !rights.contains(&right) {
                rights.push(right);
            }
        }
        if rights.is_empty() {
            return Err("at least one right is required".to_owned());
        }
        Ok(Self(rights))
    }
}

/// An invitation attached to a new folder, as `carbon:cos:tos=read,write`.
#[derive(Clone, Debug)]
pub struct Invitation {
    /// Member being invited.
    pub principal: ActorRef,
    /// Rights they receive.
    pub access: Vec<AccessRight>,
}

impl FromStr for Invitation {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let (principal, rights) = value.split_once('=').ok_or_else(|| {
            "an invitation is written principal=rights, such as carbon:cos:tos=read,write"
                .to_owned()
        })?;
        Ok(Self {
            principal: principal.parse::<Principal>()?.0,
            access: rights.parse::<Rights>()?.0,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{Cli, Invitation, Principal, Rights, Target};
    use clap::{CommandFactory as _, Parser as _};
    use uuid::Uuid;

    #[test]
    fn the_grammar_itself_is_valid() {
        Cli::command().debug_assert();
    }

    #[test]
    fn a_target_is_an_identifier_only_when_it_looks_like_one() {
        let id = Uuid::now_v7();
        assert_eq!(id.to_string().parse::<Target>().unwrap(), Target::Id(id));
        assert_eq!(
            "private/cos:tos/notes.md".parse::<Target>().unwrap(),
            Target::Path("private/cos:tos/notes.md".to_owned())
        );
        // A leading slash is a habit, not an error.
        assert_eq!(
            "/public/handbook".parse::<Target>().unwrap(),
            Target::Path("public/handbook".to_owned())
        );
        assert!("   ".parse::<Target>().is_err());
    }

    #[test]
    fn a_member_keeps_the_colons_in_their_own_identifier() {
        let principal: Principal = "carbon:cos:tos".parse().unwrap();
        assert_eq!(principal.0.id, "cos:tos");
        assert_eq!(principal.0.actor_type.as_str(), "carbon");
        assert!("person:cos:tos".parse::<Principal>().is_err());
        assert!("carbon".parse::<Principal>().is_err());
    }

    #[test]
    fn rights_parse_as_a_set_and_reject_nonsense() {
        let rights: Rights = "read, write ,read".parse().unwrap();
        assert_eq!(rights.0.len(), 2);
        assert!("manage".parse::<Rights>().is_err());
        assert!(",".parse::<Rights>().is_err());
    }

    #[test]
    fn an_invitation_carries_a_member_and_their_rights() {
        let invitation: Invitation = "silicon:atlas=read,update".parse().unwrap();
        assert_eq!(invitation.principal.id, "atlas");
        assert_eq!(invitation.access.len(), 2);
        assert!("silicon:atlas".parse::<Invitation>().is_err());
    }

    #[test]
    fn retired_access_request_commands_are_rejected() {
        for args in [
            vec!["briefcase", "request", "private/cos:owner/notes.md"],
            vec![
                "briefcase",
                "decide",
                "01a067ce-7f19-7790-820a-0be6b3d4f850",
                "approve",
            ],
        ] {
            let error = Cli::try_parse_from(args).err().unwrap();
            assert_eq!(error.kind(), clap::error::ErrorKind::InvalidSubcommand);
        }
    }

    #[test]
    fn common_invocations_parse() {
        let cli = Cli::try_parse_from(["briefcase", "ls", "public", "--long"]).unwrap();
        assert!(matches!(cli.command, super::Command::Ls(_)));

        let cli =
            Cli::try_parse_from(["briefcase", "put", "a.txt", "b.txt", "public/handbook"]).unwrap();
        match cli.command {
            super::Command::Put(args) => {
                assert_eq!(args.sources.len(), 2);
                assert_eq!(args.destination, Target::Path("public/handbook".to_owned()));
            }
            _ => panic!("expected put"),
        }

        assert!(Cli::try_parse_from(["briefcase", "put", "only-one-argument"]).is_err());

        let id = Uuid::from_u128(8).to_string();
        let iam_id = Uuid::from_u128(9).to_string();
        let cli = Cli::try_parse_from([
            "briefcase",
            "env",
            "pair-iam",
            &id,
            "--iam-environment-id",
            &iam_id,
            "--iam-app-id",
            "tos>briefcase",
        ])
        .unwrap();
        assert!(matches!(
            cli.command,
            super::Command::Env(super::EnvCommand::PairIam { .. })
        ));
    }

    #[test]
    fn every_paginated_entry_command_accepts_a_cursor_and_exhaustive_walk() {
        let cli = Cli::try_parse_from([
            "briefcase",
            "ls",
            "public",
            "--cursor",
            "next-page",
            "--all",
        ])
        .unwrap();
        let super::Command::Ls(args) = cli.command else {
            panic!("expected ls");
        };
        assert_eq!(args.cursor.as_deref(), Some("next-page"));
        assert!(args.all);

        let cli = Cli::try_parse_from([
            "briefcase",
            "find",
            "is:md",
            "--cursor",
            "next-filter-page",
            "--all",
        ])
        .unwrap();
        let super::Command::Find(args) = cli.command else {
            panic!("expected find");
        };
        assert_eq!(args.cursor.as_deref(), Some("next-filter-page"));
        assert!(args.all);

        let cli = Cli::try_parse_from([
            "briefcase",
            "bin",
            "list",
            "--cursor",
            "next-bin-page",
            "--all",
        ])
        .unwrap();
        let super::Command::Bin(super::BinCommand::List { cursor, all, .. }) = cli.command else {
            panic!("expected bin list");
        };
        assert_eq!(cursor.as_deref(), Some("next-bin-page"));
        assert!(all);
    }

    #[test]
    fn test_context_accepts_only_a_public_hyphenated_uuid() {
        let id = Uuid::from_u128(7).to_string();
        let cli = Cli::try_parse_from(["briefcase", "--test", &id, "status"]).unwrap();
        assert_eq!(cli.global.test, Some(Uuid::from_u128(7)));
        assert!(Cli::try_parse_from(["briefcase", "--test", &"a".repeat(32), "status"]).is_err());
    }

    #[test]
    fn canonical_application_ids_are_enforced_by_the_grammar() {
        assert!(
            Cli::try_parse_from([
                "briefcase",
                "app",
                "upload",
                "--app-id",
                "tos>notes",
                "--proof",
                "proof",
                "note.md",
            ])
            .is_ok()
        );
        assert!(
            Cli::try_parse_from([
                "briefcase",
                "app",
                "upload",
                "--app-id",
                "notes",
                "--proof",
                "proof",
                "note.md",
            ])
            .is_err()
        );
        assert!(
            Cli::try_parse_from([
                "briefcase",
                "app",
                "upload",
                "--app-id",
                "tos>notes",
                "note.md",
            ])
            .is_ok()
        );
        assert!(
            Cli::try_parse_from([
                "briefcase",
                "app",
                "upload",
                "--app-id",
                "tos>notes",
                "--proof-stdin",
                "note.md",
            ])
            .is_ok()
        );
        assert!(
            Cli::try_parse_from([
                "briefcase",
                "app",
                "upload",
                "--app-id",
                "tos>notes",
                "--proof",
                "proof",
                "--proof-stdin",
                "note.md",
            ])
            .is_err()
        );
    }
}
