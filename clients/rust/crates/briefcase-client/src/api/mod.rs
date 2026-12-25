//! The contracted operations, grouped by what they are for.
//!
//! Every operation is a method on [`Client`](crate::Client); these modules
//! only decide which file each one lives in.

mod access;
mod content;
pub mod delegated;
mod direct;
mod drives;
mod entries;
mod organizations;

pub use content::ContentStream;
pub use direct::FileHashes;

mod sharing;
pub use sharing::*;

mod reports;
pub use reports::{BugReport, ReportReceipt};

mod people;
pub use people::{RecipientIndex, RecipientProfile, SharedFilters};
