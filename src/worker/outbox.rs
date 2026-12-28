//! Cross-tenant outbox leasing and failure-honest dispatch.

use sqlx::PgPool;
use thiserror::Error;
use tracing::{info, warn};
use uuid::Uuid;

use crate::config::WorkerSettings;

use super::policy::{classify_topic, retry_delay, should_dead_letter};

/// The one topic that leaves Briefcase, and that a person waits for.
const INVITATION_EMAIL_TOPIC: &str = "briefcase.invitation-email.v1";

#[derive(Debug, sqlx::FromRow)]
struct ClaimedEvent {
    org_id: String,
    event_id: Uuid,
    topic: String,
    payload: serde_json::Value,
    attempt_count: i32,
    last_error: Option<String>,
}

#[derive(Debug, Error)]
pub(super) enum BatchError {
    #[error("outbox database operation failed")]
    Database(#[from] sqlx::Error),
    #[error("outbox retry delay cannot be represented by PostgreSQL")]
    RetryDelayNotRepresentable,
}

impl BatchError {
    pub(super) const fn code(&self) -> &'static str {
        match self {
            Self::Database(_) => "outbox_database_error",
            Self::RetryDelayNotRepresentable => "outbox_retry_delay_invalid",
        }
    }
}

pub(super) async fn process_batch(
    pool: &PgPool,
    email: &super::email::Sender,
    settings: &WorkerSettings,
    batch_size: i64,
    lease_duration_millis: i64,
) -> Result<(), BatchError> {
    let lease_token = Uuid::now_v7();
    // Claim only as many events as can begin delivery immediately. Renewing
    // each lease while dispatching prevents duplicate sends during slow I/O.
    let events = claim(pool, batch_size.min(4), lease_token, lease_duration_millis).await?;
    let results=futures::future::join_all(events.iter().map(|event| async move {
        let dispatch=process_event(pool,email,settings,lease_token,event);
        tokio::pin!(dispatch);
        let interval=std::time::Duration::from_millis(u64::try_from((lease_duration_millis/3).max(1)).unwrap_or(1));
        loop {
            tokio::select! {
                result=&mut dispatch=>break result,
                ()=tokio::time::sleep(interval)=>{
                    let renewed=sqlx::query("UPDATE briefcase.outbox_events SET lease_expires_at=clock_timestamp()+($4::bigint*interval '1 millisecond') WHERE org_id=$1 AND event_id=$2 AND lease_token=$3 AND status='processing' AND lease_expires_at>clock_timestamp()")
                        .bind(&event.org_id).bind(event.event_id).bind(lease_token).bind(lease_duration_millis).execute(pool).await?;
                    if renewed.rows_affected()!=1 {break Ok(());}
                }
            }
        }
    })).await;
    for result in results {
        result?;
    }

    Ok(())
}

async fn claim(
    pool: &PgPool,
    batch_size: i64,
    lease_token: Uuid,
    lease_duration_millis: i64,
) -> Result<Vec<ClaimedEvent>, sqlx::Error> {
    let mut transaction = pool.begin().await?;
    // Emails first. Every change of a file also leaves an event that nobody takes yet and that is
    // tried many times; after a thousand uploads an email would wait minutes behind those.
    let events = sqlx::query_as::<_, ClaimedEvent>(
        "WITH candidates AS ( \
             SELECT org_id, event_id \
               FROM briefcase.outbox_events \
              WHERE (status = 'pending' AND available_at <= clock_timestamp()) \
                 OR (status = 'processing' AND lease_expires_at <= clock_timestamp()) \
              ORDER BY (topic = $4) DESC, available_at, created_at, org_id, event_id \
              FOR UPDATE SKIP LOCKED \
              LIMIT $1 \
         ) \
         UPDATE briefcase.outbox_events AS event \
            SET status = 'processing', \
                attempt_count = event.attempt_count + 1, \
                lease_token = $2, \
                lease_expires_at = clock_timestamp() \
                    + ($3::bigint * interval '1 millisecond') \
           FROM candidates \
          WHERE event.org_id = candidates.org_id \
            AND event.event_id = candidates.event_id \
         RETURNING event.org_id, event.event_id, event.topic, event.attempt_count, event.payload, \
                   event.last_error",
    )
    .bind(batch_size)
    .bind(lease_token)
    .bind(lease_duration_millis)
    .bind(INVITATION_EMAIL_TOPIC)
    .fetch_all(&mut *transaction)
    .await?;
    transaction.commit().await?;
    Ok(events)
}

async fn process_event(
    pool: &PgPool,
    email: &super::email::Sender,
    settings: &WorkerSettings,
    lease_token: Uuid,
    event: &ClaimedEvent,
) -> Result<(), BatchError> {
    let failure = if event.topic == INVITATION_EMAIL_TOPIC {
        // Without an address there is one try. Nobody wants mail about an old share on the day
        // Briefcase learns the address.
        let sent = if event.last_error.as_deref() == Some(super::email::NO_ADDRESS) {
            Err(super::email::NO_ADDRESS)
        } else {
            email
                .send(pool, &event.org_id, event.event_id, &event.payload)
                .await
        };
        match sent {
            Ok(()) => {
                sqlx::query("UPDATE briefcase.outbox_events SET status='delivered',delivered_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL,last_error=NULL WHERE org_id=$1 AND event_id=$2 AND lease_token=$3")
                    .bind(&event.org_id).bind(event.event_id).bind(lease_token).execute(pool).await?;
                return Ok(());
            }
            Err(code) => code,
        }
    } else {
        classify_topic(&event.topic).code()
    };
    let attempt = match u16::try_from(event.attempt_count) {
        Ok(attempt) => attempt,
        Err(_) => settings.max_attempts,
    };
    let waits = super::email::waits_for_key(failure);
    let terminal = failure == super::email::NO_ADDRESS
        || (!waits && should_dead_letter(attempt, settings.max_attempts));
    let delay = retry_delay(
        settings.poll_interval,
        settings.max_retry_delay,
        attempt,
        event.event_id,
    );
    let retry_delay_millis = retry_delay_millis(delay)?;

    let released = release_failure(
        pool,
        event,
        lease_token,
        retry_delay_millis,
        failure,
        if waits {
            Verdict::Waits
        } else if terminal {
            Verdict::GivenUp
        } else {
            Verdict::TriedAgain
        },
    )
    .await?;

    if !released {
        warn!(
            event = "outbox_lease_lost",
            event_id = %event.event_id,
            "outbox result ignored after lease loss"
        );
    } else if terminal {
        warn!(
            event = "outbox_event_dead_lettered",
            event_id = %event.event_id,
            attempt,
            error_code = failure,
            "outbox event reached its terminal attempt"
        );
    } else {
        info!(
            event = "outbox_event_retry_scheduled",
            event_id = %event.event_id,
            attempt,
            error_code = failure,
            "outbox event scheduled for retry"
        );
    }
    Ok(())
}

fn retry_delay_millis(delay: std::time::Duration) -> Result<i64, BatchError> {
    let has_submillisecond_remainder = !delay.subsec_nanos().is_multiple_of(1_000_000);
    let rounded = delay
        .as_millis()
        .saturating_add(u128::from(has_submillisecond_remainder))
        .max(1);
    i64::try_from(rounded).map_err(|_| BatchError::RetryDelayNotRepresentable)
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Verdict {
    /// Our own settings are at fault: it is as if it had not been tried.
    Waits,
    TriedAgain,
    GivenUp,
}

async fn release_failure(
    pool: &PgPool,
    event: &ClaimedEvent,
    lease_token: Uuid,
    retry_delay_millis: i64,
    error_code: &'static str,
    verdict: Verdict,
) -> Result<bool, sqlx::Error> {
    let status = if verdict == Verdict::GivenUp {
        "dead_letter"
    } else {
        "pending"
    };
    let mut transaction = pool.begin().await?;
    let result = sqlx::query(
        "UPDATE briefcase.outbox_events \
            SET status = $4, \
                available_at = CASE \
                    WHEN $4 = 'pending' THEN clock_timestamp() \
                        + ($5::bigint * interval '1 millisecond') \
                    ELSE available_at \
                END, \
                lease_token = NULL, \
                lease_expires_at = NULL, \
                last_error = $6, \
                attempt_count = greatest(attempt_count - $7, 0) \
          WHERE org_id = $1 \
            AND event_id = $2 \
            AND status = 'processing' \
            AND lease_token = $3",
    )
    .bind(&event.org_id)
    .bind(event.event_id)
    .bind(lease_token)
    .bind(status)
    .bind(retry_delay_millis)
    .bind(error_code)
    .bind(i32::from(verdict == Verdict::Waits))
    .execute(&mut *transaction)
    .await?;
    transaction.commit().await?;
    Ok(result.rows_affected() == 1)
}

#[cfg(test)]
mod tests {
    use std::{num::NonZeroUsize, time::Duration};

    use uuid::Uuid;
    use wiremock::{Mock, MockServer, ResponseTemplate, matchers::method};

    use super::{
        super::{email, policy::retry_delay},
        ClaimedEvent, INVITATION_EMAIL_TOPIC, process_event, retry_delay_millis,
    };
    use crate::config::WorkerSettings;

    /// An email this worker has just taken, with what its last try ended with.
    async fn taken(
        pool: &sqlx::PgPool,
        drive: &str,
        person: &str,
        lease: Uuid,
        last_error: Option<&str>,
    ) -> Result<ClaimedEvent, sqlx::Error> {
        sqlx::query_as(
            "INSERT INTO briefcase.outbox_events \
                 (org_id, event_id, topic, aggregate_type, aggregate_id, payload, status, \
                  attempt_count, lease_token, lease_expires_at, last_error) \
             VALUES ($1, $2, $3, 'notification', 'test', $4, 'processing', 1, $5, \
                  clock_timestamp() + interval '1 hour', $6) \
             RETURNING org_id, event_id, topic, payload, attempt_count, last_error",
        )
        .bind(drive)
        .bind(Uuid::now_v7())
        .bind(INVITATION_EMAIL_TOPIC)
        .bind(serde_json::json!({
            "recipient_type": "carbon", "recipient_id": person,
            "details": { "drive": drive, "path": "plan.md", "name": "plan.md" },
        }))
        .bind(lease)
        .bind(last_error)
        .fetch_one(pool)
        .await
    }

    #[tokio::test]
    async fn only_shares_after_the_address_is_known_are_mailed() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
            eprintln!("skipping: BRIEFCASE_TEST_DATABASE_URL is not set");
            return Ok(());
        };
        let pool = crate::infrastructure::postgres::test_pool(&url).await?;
        let postmark = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(serde_json::json!({ "ErrorCode": 0 })),
            )
            .expect(1)
            .mount(&postmark)
            .await;
        let sender = email::Sender::to(&postmark.uri())?;
        let settings = WorkerSettings {
            batch_size: NonZeroUsize::MIN,
            cleanup_concurrency: NonZeroUsize::MIN,
            poll_interval: Duration::from_secs(1),
            lease_duration: Duration::from_secs(60),
            max_attempts: 20,
            max_retry_delay: Duration::from_secs(300),
            maintenance_interval: Duration::from_secs(60),
        };
        let drive = Uuid::new_v4().to_string();
        let person = Uuid::new_v4().simple().to_string();
        let lease = Uuid::now_v7();
        sqlx::query("INSERT INTO briefcase.organizations (org_id) VALUES ($1)")
            .bind(&drive)
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO briefcase.accounts (account_uuid, kind) VALUES ($1, 'carbon')")
            .bind(&person)
            .execute(&pool)
            .await?;

        // Nobody knows the address yet: one try, and no more.
        let early = taken(&pool, &drive, &person, lease, None).await?;
        process_event(&pool, &sender, &settings, lease, &early).await?;
        // Tried by the version before, which tried up to 20 times.
        let waiting = taken(&pool, &drive, &person, lease, Some(email::NO_ADDRESS)).await?;
        sqlx::query(
            "UPDATE briefcase.accounts SET email = 'ada@people.example' WHERE account_uuid = $1",
        )
        .bind(&person)
        .execute(&pool)
        .await?;
        process_event(&pool, &sender, &settings, lease, &waiting).await?;
        let late = taken(&pool, &drive, &person, lease, None).await?;
        process_event(&pool, &sender, &settings, lease, &late).await?;

        let mut ends = Vec::new();
        for event in [&early, &waiting, &late] {
            ends.push(
                sqlx::query_as::<_, (String, Option<String>)>(
                    "SELECT status, last_error FROM briefcase.outbox_events \
                      WHERE org_id = $1 AND event_id = $2",
                )
                .bind(&event.org_id)
                .bind(event.event_id)
                .fetch_one(&pool)
                .await?,
            );
        }
        sqlx::query("DELETE FROM briefcase.organizations WHERE org_id = $1")
            .bind(&drive)
            .execute(&pool)
            .await?;
        sqlx::query("DELETE FROM briefcase.accounts WHERE account_uuid = $1")
            .bind(&person)
            .execute(&pool)
            .await?;
        pool.close().await;
        let given_up = ("dead_letter".to_owned(), Some(email::NO_ADDRESS.to_owned()));
        assert_eq!(
            ends,
            [given_up.clone(), given_up, ("delivered".to_owned(), None)]
        );
        postmark.verify().await;
        Ok(())
    }

    #[test]
    fn retry_delay_remains_positive_for_valid_worker_settings() {
        let delay = retry_delay(
            Duration::from_millis(500),
            Duration::from_secs(300),
            1,
            Uuid::from_u128(7),
        );
        assert!(delay > Duration::ZERO);
    }

    #[test]
    fn database_retry_delay_rounds_up_to_a_positive_millisecond() {
        assert!(matches!(retry_delay_millis(Duration::from_nanos(1)), Ok(1)));
        assert!(matches!(
            retry_delay_millis(Duration::from_millis(250)),
            Ok(250)
        ));
    }
}
