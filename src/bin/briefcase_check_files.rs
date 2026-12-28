//! Proves that every file in the database is in the bucket, unchanged.
//!
//! ```text
//! briefcase-check-files
//! ```
//!
//! For after files were copied to another bucket, before anything opens: with
//! the API and the worker stopped, and with the worker's own settings. It reads
//! every file once, changes nothing, and prints only numbers. It ends with 0
//! only when every file is there with the size and the SHA-256 that the
//! database holds. Objects that the database does not name are counted, but
//! they are no failure: the live bucket holds files from before Accounts.

use std::{
    collections::{HashMap, HashSet},
    process::ExitCode,
};

use anyhow::Context as _;
use aws_config::{BehaviorVersion, Region};
use aws_sdk_s3::Client;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use futures::StreamExt as _;
use sha2::{Digest as _, Sha256};
use silicon_briefcase::{
    config::{S3Settings, WorkerProcessSettings},
    domain::multipart::MultipartPlan,
    infrastructure::{postgres, s3::is_former_location},
};
use sqlx::{Connection as _, PgConnection};

const AT_ONCE: usize = 16;
const ATTEMPTS: u32 = 3;
const LIGHT_COPY: &str = ".light.ogg";

/// One stored version of a file, as the database describes it.
#[derive(sqlx::FromRow)]
struct FileRow {
    storage_backend: String,
    bucket_name: String,
    storage_prefix: String,
    object_key: String,
    object_version_id: Option<String>,
    size_bytes: i64,
    checksum_type: String,
    checksum_value: String,
    content_sha256: Option<String>,
    light_copy_bytes: Option<i64>,
}

/// Where the row's object has to be now.
#[derive(Debug, Eq, PartialEq)]
enum Place {
    Here {
        key: String,
        version: Option<String>,
    },
    OwnBucket,
    UnknownBucket,
}

/// A file to read, with everything the database says about its content.
struct Expected {
    key: String,
    version: Option<String>,
    size: u64,
    checksum: Checksum,
}

struct Checksum {
    whole_hex: Option<String>,
    composite: bool,
    value: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Verdict {
    Same,
    Missing,
    DifferentSize,
    DifferentContent,
    /// Its parts were cut in a way the database does not say.
    Unproven,
    Unreadable,
}

/// Everything that is counted. Only numbers leave this program.
#[derive(Debug, Default, Eq, PartialEq)]
struct Report {
    files: u64,
    file_bytes: u64,
    same: u64,
    missing: u64,
    different_size: u64,
    different_content: u64,
    unproven: u64,
    unreadable: u64,
    unknown_bucket: u64,
    own_bucket: u64,
    light_copies: u64,
    light_copies_missing: u64,
    light_copies_different_size: u64,
    objects: u64,
    object_bytes: u64,
    waiting_for_cleanup: u64,
    old_light_copies: u64,
    left_over: u64,
    left_over_outside_our_folder: u64,
    left_over_bytes: u64,
}

impl Report {
    fn count(&mut self, verdict: Verdict) {
        *match verdict {
            Verdict::Same => &mut self.same,
            Verdict::Missing => &mut self.missing,
            Verdict::DifferentSize => &mut self.different_size,
            Verdict::DifferentContent => &mut self.different_content,
            Verdict::Unproven => &mut self.unproven,
            Verdict::Unreadable => &mut self.unreadable,
        } += 1;
    }

    /// Whether every file was checked and is right. A check that found no file
    /// at all proves nothing.
    fn proves_everything(&self) -> bool {
        self.files > 0
            && self.same == self.files
            && self.light_copies_missing == 0
            && self.light_copies_different_size == 0
    }

    fn lines(&self) -> Vec<(&'static str, u64)> {
        vec![
            ("files in the database", self.files),
            ("  bytes", self.file_bytes),
            ("  same size and SHA-256", self.same),
            ("  missing", self.missing),
            ("  different size", self.different_size),
            ("  different content", self.different_content),
            ("  content not provable", self.unproven),
            ("  not readable", self.unreadable),
            ("  in a bucket we do not know", self.unknown_bucket),
            ("  in an account's own bucket, not checked", self.own_bucket),
            ("light copies of sound files", self.light_copies),
            ("  missing", self.light_copies_missing),
            ("  different size", self.light_copies_different_size),
            ("objects in the bucket", self.objects),
            ("  bytes", self.object_bytes),
            (
                "  of unfinished uploads or waiting to be deleted",
                self.waiting_for_cleanup,
            ),
            ("  light copies of older versions", self.old_light_copies),
            ("  left over in Briefcase's folder", self.left_over),
            ("  left over outside it", self.left_over_outside_our_folder),
            ("  bytes of all that is left over", self.left_over_bytes),
        ]
    }
}

/// Digests of one object while it streams by.
struct Digests {
    whole: Sha256,
    size: u64,
    part_size: Option<u64>,
    part: Sha256,
    in_part: u64,
    of_parts: Vec<u8>,
}

impl Digests {
    fn new(part_size: Option<u64>) -> Self {
        Self {
            whole: Sha256::new(),
            size: 0,
            part_size: part_size.filter(|size| *size > 0),
            part: Sha256::new(),
            in_part: 0,
            of_parts: Vec::new(),
        }
    }

    fn update(&mut self, mut bytes: &[u8]) {
        self.whole.update(bytes);
        self.size += bytes.len() as u64;
        let Some(part_size) = self.part_size else {
            return;
        };
        while !bytes.is_empty() {
            let room = usize::try_from(part_size - self.in_part).unwrap_or(usize::MAX);
            let (now, later) = bytes.split_at(room.min(bytes.len()));
            self.part.update(now);
            self.in_part += now.len() as u64;
            if self.in_part == part_size {
                self.end_part();
            }
            bytes = later;
        }
    }

    fn end_part(&mut self) {
        self.of_parts
            .extend_from_slice(&std::mem::take(&mut self.part).finalize());
        self.in_part = 0;
    }

    fn verdict(mut self, size: u64, checksum: &Checksum) -> Verdict {
        if self.size != size {
            return Verdict::DifferentSize;
        }
        if self.in_part > 0 {
            self.end_part();
        }
        let whole = self.whole.finalize();
        let mut proofs = Vec::new();
        if let Some(expected) = &checksum.whole_hex {
            proofs.push(hex::encode(whole) == *expected);
        }
        if !checksum.composite {
            proofs.push(STANDARD.encode(whole) == checksum.value);
        } else if self.part_size.is_some() {
            let parts = self.of_parts.len() / 32;
            let combined = STANDARD.encode(Sha256::digest(&self.of_parts));
            proofs.push(format!("{combined}-{parts}") == checksum.value);
        }
        // One SHA-256 that fits is proof of the content.
        if proofs.contains(&true) {
            Verdict::Same
        } else if proofs.is_empty() {
            Verdict::Unproven
        } else {
            Verdict::DifferentContent
        }
    }
}

/// How the object was cut into parts, when the number of parts fits our plan.
fn part_size(size: u64, checksum: &Checksum) -> Option<u64> {
    if !checksum.composite {
        return None;
    }
    let count: u32 = checksum.value.rsplit_once('-')?.1.parse().ok()?;
    let plan = MultipartPlan::for_file_size(size).ok()?;
    (plan.part_count() == count).then(|| plan.part_size())
}

fn full_key(prefix: &str, key: &str) -> String {
    match prefix.trim_matches('/') {
        "" => key.to_owned(),
        prefix => format!("{prefix}/{key}"),
    }
}

fn place(settings: &S3Settings, row: &FileRow) -> Place {
    let key = full_key(&row.storage_prefix, &row.object_key);
    if row.storage_backend != "platform" {
        Place::OwnBucket
    } else if is_former_location(settings, None, None, &row.bucket_name) {
        // The saved version number belongs to the former bucket.
        Place::Here { key, version: None }
    } else if row.bucket_name == settings.bucket {
        Place::Here {
            key,
            version: row.object_version_id.clone(),
        }
    } else {
        Place::UnknownBucket
    }
}

/// Names that objects may have besides the ones of files.
#[derive(Default)]
struct OtherNames {
    light_copies: HashMap<String, u64>,
    waiting: HashSet<String>,
}

fn compare_names(
    report: &mut Report,
    objects: &HashMap<String, u64>,
    files: &HashSet<String>,
    others: &OtherNames,
    our_folder: &str,
) {
    report.light_copies = others.light_copies.len() as u64;
    for (key, size) in &others.light_copies {
        match objects.get(key) {
            None => report.light_copies_missing += 1,
            Some(found) if found != size => report.light_copies_different_size += 1,
            Some(_) => {}
        }
    }
    for (key, size) in objects {
        report.objects += 1;
        report.object_bytes += size;
        if files.contains(key) || others.light_copies.contains_key(key) {
            continue;
        }
        if others.waiting.contains(key) {
            report.waiting_for_cleanup += 1;
        } else if key
            .strip_suffix(LIGHT_COPY)
            .is_some_and(|file| files.contains(file))
        {
            report.old_light_copies += 1;
        } else {
            report.left_over_bytes += size;
            if key.starts_with(our_folder) {
                report.left_over += 1;
            } else {
                report.left_over_outside_our_folder += 1;
            }
        }
    }
}

/// Fails for a user who would see only a part of the rows, or none.
async fn sees_every_row(connection: &mut PgConnection) -> anyhow::Result<()> {
    let sees_all: bool = sqlx::query_scalar(
        "SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user",
    )
    .fetch_one(connection)
    .await?;
    anyhow::ensure!(
        sees_all,
        "this database user does not see every row; use the worker's user"
    );
    Ok(())
}

async fn file_rows(connection: &mut PgConnection) -> sqlx::Result<Vec<FileRow>> {
    sqlx::query_as(
        "SELECT v.storage_backend, v.bucket_name, v.storage_prefix, v.object_key, \
                v.object_version_id, v.size_bytes, v.checksum_type, v.checksum_value, \
                v.content_sha256, p.audio_bytes AS light_copy_bytes \
           FROM briefcase.entry_versions v \
           LEFT JOIN briefcase.entry_previews p \
             ON p.org_id = v.org_id AND p.entry_id = v.entry_id AND p.version_id = v.version_id",
    )
    .fetch_all(connection)
    .await
}

/// Objects of uploads that never became a file, and objects still to be deleted.
async fn waiting_names(connection: &mut PgConnection) -> sqlx::Result<HashSet<String>> {
    let mut names: Vec<(String, String)> = sqlx::query_as(
        "SELECT storage_prefix, object_key FROM briefcase.multipart_uploads \
          UNION ALL SELECT storage_prefix, object_key FROM briefcase.delegated_uploads \
          UNION ALL SELECT storage_prefix, object_key FROM briefcase.object_cleanup_jobs",
    )
    .fetch_all(&mut *connection)
    .await?;
    let staged: bool =
        sqlx::query_scalar("SELECT to_regclass('briefcase.staged_uploads') IS NOT NULL")
            .fetch_one(&mut *connection)
            .await?;
    if staged {
        names.extend(
            sqlx::query_as::<_, (String, String)>(
                "SELECT storage_prefix, object_key FROM briefcase.staged_uploads",
            )
            .fetch_all(connection)
            .await?,
        );
    }
    Ok(names
        .iter()
        .flat_map(|(prefix, key)| {
            let key = full_key(prefix, key);
            [format!("{key}{LIGHT_COPY}"), key]
        })
        .collect())
}

async fn list(client: &Client, bucket: &str) -> anyhow::Result<HashMap<String, u64>> {
    let mut objects = HashMap::new();
    let mut pages = client
        .list_objects_v2()
        .bucket(bucket)
        .into_paginator()
        .send();
    while let Some(page) = pages.next().await {
        for object in page.context("cannot list the bucket")?.contents() {
            if let Some(key) = object.key() {
                let size = object.size().and_then(|size| u64::try_from(size).ok());
                objects.insert(key.to_owned(), size.unwrap_or_default());
            }
        }
    }
    Ok(objects)
}

async fn read(client: &Client, bucket: &str, file: &Expected) -> Verdict {
    for attempt in 1..=ATTEMPTS {
        let answer = client
            .get_object()
            .bucket(bucket)
            .key(&file.key)
            .set_version_id(file.version.clone())
            .send()
            .await;
        match answer {
            Ok(object) => {
                let mut body = object.body;
                let mut digests = Digests::new(part_size(file.size, &file.checksum));
                let complete = loop {
                    match body.next().await {
                        Some(Ok(bytes)) => digests.update(&bytes),
                        Some(Err(_)) => break false,
                        None => break true,
                    }
                };
                if complete {
                    return digests.verdict(file.size, &file.checksum);
                }
            }
            Err(error)
                if error
                    .raw_response()
                    .is_some_and(|response| response.status().as_u16() == 404) =>
            {
                return Verdict::Missing;
            }
            Err(_) => {}
        }
        tokio::time::sleep(std::time::Duration::from_secs(u64::from(attempt))).await;
    }
    Verdict::Unreadable
}

/// Sorts the rows: what to read, which light copies belong to them, and what is
/// not in this bucket.
fn expected(
    settings: &S3Settings,
    rows: Vec<FileRow>,
    report: &mut Report,
    others: &mut OtherNames,
) -> anyhow::Result<Vec<Expected>> {
    let mut files = Vec::with_capacity(rows.len());
    for row in rows {
        let size = u64::try_from(row.size_bytes)?;
        report.files += 1;
        report.file_bytes += size;
        match place(settings, &row) {
            Place::OwnBucket => report.own_bucket += 1,
            Place::UnknownBucket => report.unknown_bucket += 1,
            Place::Here { key, version } => {
                if let Some(bytes) = row.light_copy_bytes {
                    others
                        .light_copies
                        .insert(format!("{key}{LIGHT_COPY}"), u64::try_from(bytes)?);
                }
                files.push(Expected {
                    key,
                    version,
                    size,
                    checksum: Checksum {
                        whole_hex: row.content_sha256,
                        composite: row.checksum_type == "composite",
                        value: row.checksum_value,
                    },
                });
            }
        }
    }
    Ok(files)
}

async fn check(settings: &WorkerProcessSettings) -> anyhow::Result<Report> {
    let pool = postgres::connect(&settings.database, "briefcase-check-files").await?;
    let mut connection = pool.acquire().await?;
    sees_every_row(&mut connection).await?;
    let mut snapshot = connection.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *snapshot)
        .await?;
    let rows = file_rows(&mut snapshot).await?;
    let mut others = OtherNames {
        waiting: waiting_names(&mut snapshot).await?,
        ..OtherNames::default()
    };
    snapshot.rollback().await?;

    let config = aws_config::defaults(BehaviorVersion::latest())
        .region(Region::new(settings.s3.region.clone()))
        .load()
        .await;
    let mut builder =
        aws_sdk_s3::config::Builder::from(&config).force_path_style(settings.s3.force_path_style);
    if let Some(endpoint) = &settings.s3.endpoint_url {
        builder = builder.endpoint_url(endpoint.as_str());
    }
    let client = Client::from_conf(builder.build());
    let bucket = settings.s3.bucket.as_str();

    let mut report = Report::default();
    let files = expected(&settings.s3, rows, &mut report, &mut others)?;
    let objects = list(&client, bucket).await?;
    let names = files.iter().map(|file| file.key.clone()).collect();
    let folder = format!("{}/", settings.s3.key_prefix.trim_matches('/'));
    compare_names(&mut report, &objects, &names, &others, &folder);

    let mut verdicts = futures::stream::iter(&files)
        .map(|file| read(&client, bucket, file))
        .buffer_unordered(AT_ONCE);
    let mut done = 0_usize;
    while let Some(verdict) = verdicts.next().await {
        report.count(verdict);
        done += 1;
        if done.is_multiple_of(250) {
            eprintln!("read {done} of {}", files.len());
        }
    }
    Ok(report)
}

#[tokio::main]
async fn main() -> anyhow::Result<ExitCode> {
    if std::env::args().len() > 1 {
        eprintln!("briefcase-check-files takes no arguments; it uses the worker's settings.");
        return Ok(ExitCode::from(2));
    }
    let _ = rustls::crypto::ring::default_provider().install_default();
    let report = check(&WorkerProcessSettings::from_env()?).await?;
    for (name, number) in report.lines() {
        println!("{name}: {number}");
    }
    if report.proves_everything() {
        println!("result: every file is there and unchanged");
        if report.left_over + report.left_over_outside_our_folder > 0 {
            println!(
                "The bucket also has objects that the database does not name. Delete nothing."
            );
        }
        Ok(ExitCode::SUCCESS)
    } else {
        println!("result: NOT right");
        Ok(ExitCode::FAILURE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: usize = 1024 * 1024;

    fn read_in_chunks(content: &[u8], checksum: &Checksum) -> Verdict {
        let size = content.len() as u64;
        let mut digests = Digests::new(part_size(size, checksum));
        for chunk in content.chunks(777_777) {
            digests.update(chunk);
        }
        digests.verdict(size, checksum)
    }

    fn whole(content: &[u8]) -> Checksum {
        Checksum {
            whole_hex: None,
            composite: false,
            value: STANDARD.encode(Sha256::digest(content)),
        }
    }

    fn in_parts(content: &[u8], part: usize) -> Checksum {
        let digests: Vec<u8> = content.chunks(part).flat_map(Sha256::digest).collect();
        Checksum {
            whole_hex: None,
            composite: true,
            value: format!(
                "{}-{}",
                STANDARD.encode(Sha256::digest(&digests)),
                digests.len() / 32
            ),
        }
    }

    #[test]
    fn proves_files_stored_whole_and_in_parts() {
        let mut content = vec![7_u8; 20 * MIB + 5];
        assert_eq!(read_in_chunks(&content, &whole(&content)), Verdict::Same);
        let parts = in_parts(&content, 8 * MIB);
        assert_eq!(read_in_chunks(&content, &parts), Verdict::Same);
        assert_eq!(read_in_chunks(&[], &whole(&[])), Verdict::Same);

        let before = whole(&content);
        content[9 * MIB] = 8;
        assert_eq!(read_in_chunks(&content, &before), Verdict::DifferentContent);
        assert_eq!(read_in_chunks(&content, &parts), Verdict::DifferentContent);
    }

    #[test]
    fn says_when_the_parts_are_unknown_and_uses_the_whole_sum_then() {
        let content = vec![3_u8; 20 * MIB];
        let mut checksum = in_parts(&content, 5 * MIB);
        assert_eq!(read_in_chunks(&content, &checksum), Verdict::Unproven);
        checksum.whole_hex = Some(hex::encode(Sha256::digest(&content)));
        assert_eq!(read_in_chunks(&content, &checksum), Verdict::Same);
        checksum.whole_hex = Some(hex::encode(Sha256::digest(b"other")));
        assert_eq!(
            read_in_chunks(&content, &checksum),
            Verdict::DifferentContent
        );
    }

    #[test]
    fn a_shorter_object_is_different() {
        let content = vec![1_u8; 100];
        let checksum = whole(&content);
        let mut digests = Digests::new(None);
        digests.update(&content[..99]);
        assert_eq!(digests.verdict(100, &checksum), Verdict::DifferentSize);
    }

    #[test]
    fn counts_what_is_missing_and_what_is_left_over() {
        let objects: HashMap<String, u64> = [
            ("accounts/a/file", 10),
            ("accounts/a/file.light.ogg", 2),
            ("accounts/a/old", 10),
            ("accounts/a/old.light.ogg", 2),
            ("accounts/a/upload", 5),
            ("accounts/a/nobody", 1),
            ("organizations/x/file", 1),
        ]
        .into_iter()
        .map(|(key, size)| (key.to_owned(), size))
        .collect();
        let files = ["accounts/a/file", "accounts/a/old"]
            .map(str::to_owned)
            .into();
        let others = OtherNames {
            light_copies: [
                ("accounts/a/file.light.ogg".to_owned(), 3),
                ("accounts/a/gone.light.ogg".to_owned(), 3),
            ]
            .into(),
            waiting: ["accounts/a/upload".to_owned()].into(),
        };
        let mut report = Report {
            files: 2,
            same: 2,
            ..Report::default()
        };
        assert!(report.proves_everything());
        compare_names(&mut report, &objects, &files, &others, "accounts/");
        assert_eq!(
            report,
            Report {
                files: 2,
                same: 2,
                light_copies: 2,
                light_copies_missing: 1,
                light_copies_different_size: 1,
                objects: 7,
                object_bytes: 31,
                waiting_for_cleanup: 1,
                old_light_copies: 1,
                left_over: 1,
                left_over_outside_our_folder: 1,
                left_over_bytes: 2,
                ..Report::default()
            }
        );
        assert!(!report.proves_everything());
    }

    #[test]
    fn objects_without_a_file_do_not_make_the_files_wrong() {
        let report = Report {
            files: 2,
            same: 2,
            left_over: 1,
            left_over_outside_our_folder: 437,
            ..Report::default()
        };
        assert!(report.proves_everything());
    }

    #[test]
    fn no_files_and_unchecked_files_prove_nothing() {
        assert!(!Report::default().proves_everything());
        let report = Report {
            files: 2,
            same: 1,
            own_bucket: 1,
            ..Report::default()
        };
        assert!(!report.proves_everything());
    }
}
