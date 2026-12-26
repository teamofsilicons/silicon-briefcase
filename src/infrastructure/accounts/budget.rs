//! Budgets for calls to Silicon Accounts.
//!
//! Silicon Accounts allows each app 600 account lookups a minute, however many
//! copies of it run. Briefcase keeps inside that with one token bucket in its
//! database and answers from its own cache first; a lookup the bucket cannot afford fails with a precise error instead
//! of being sent and refused upstream.

use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

use sqlx::PgPool;

/// Silicon Accounts' per-app lookup allowance.
pub const LOOKUPS_PER_MINUTE: u32 = 600;

/// A token bucket of one process, refilled continuously at `capacity` tokens a
/// minute.
#[derive(Debug)]
pub struct TokenBucket {
    capacity: f64,
    per_second: f64,
    state: Mutex<(f64, Instant)>,
}

impl TokenBucket {
    /// A full bucket of `capacity` tokens refilled over one minute.
    #[must_use]
    pub fn per_minute(capacity: u32) -> Self {
        let capacity = f64::from(capacity.max(1));
        Self {
            capacity,
            per_second: capacity / 60.0,
            state: Mutex::new((capacity, Instant::now())),
        }
    }

    /// Takes one token, or returns how long until one is available.
    ///
    /// # Errors
    ///
    /// Returns the wait until the next token when the bucket is empty.
    pub fn try_take(&self) -> Result<(), Duration> {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let (tokens, refilled_at) = &mut *state;
        let now = Instant::now();
        *tokens = now
            .duration_since(*refilled_at)
            .as_secs_f64()
            .mul_add(self.per_second, *tokens)
            .min(self.capacity);
        *refilled_at = now;
        if *tokens >= 1.0 {
            *tokens -= 1.0;
            Ok(())
        } else {
            Err(Duration::from_secs_f64((1.0 - *tokens) / self.per_second))
        }
    }
}

/// The same bucket in the database: one for every copy of the API together.
#[derive(Clone, Debug)]
pub struct SharedBudget {
    pool: PgPool,
    name: &'static str,
    capacity: f64,
}

impl SharedBudget {
    /// The budget `name` of `per_minute` calls, shared through `pool`.
    #[must_use]
    pub fn new(pool: PgPool, name: &'static str, per_minute: u32) -> Self {
        Self {
            pool,
            name,
            capacity: f64::from(per_minute.max(1)),
        }
    }

    /// Takes one call, or returns how long until one is available.
    ///
    /// # Errors
    ///
    /// Returns a database error when the budget cannot be read.
    pub async fn try_take(&self) -> Result<Result<(), Duration>, sqlx::Error> {
        // One statement, so two copies never spend the same call.
        let taken = sqlx::query(
            "INSERT INTO briefcase.call_budgets AS budget (name, tokens, refilled_at) \
             VALUES ($1, $2::double precision - 1, clock_timestamp()) \
             ON CONFLICT (name) DO UPDATE \
                SET tokens = LEAST($2, budget.tokens + $2 / 60 * GREATEST(0, \
                        extract(epoch FROM EXCLUDED.refilled_at - budget.refilled_at)::double precision)) - 1, \
                    refilled_at = GREATEST(budget.refilled_at, EXCLUDED.refilled_at) \
              WHERE budget.tokens + $2 / 60 * GREATEST(0, \
                        extract(epoch FROM EXCLUDED.refilled_at - budget.refilled_at)::double precision) >= 1",
        )
        .bind(self.name)
        .bind(self.capacity)
        .execute(&self.pool)
        .await?
        .rows_affected();
        if taken == 1 {
            return Ok(Ok(()));
        }
        let missing: Option<f64> = sqlx::query_scalar(
            "SELECT 1 - tokens - $2::double precision / 60 \
                    * extract(epoch FROM clock_timestamp() - refilled_at)::double precision \
               FROM briefcase.call_budgets WHERE name = $1",
        )
        .bind(self.name)
        .bind(self.capacity)
        .fetch_optional(&self.pool)
        .await?;
        let seconds = missing.unwrap_or_default().clamp(0.0, 1.0) * 60.0 / self.capacity;
        Ok(Err(Duration::from_secs_f64(seconds)))
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{SharedBudget, TokenBucket};

    #[test]
    fn a_bucket_spends_its_capacity_then_names_the_wait() {
        let bucket = TokenBucket::per_minute(3);
        assert!(bucket.try_take().is_ok());
        assert!(bucket.try_take().is_ok());
        assert!(bucket.try_take().is_ok());
        let wait = bucket.try_take().err();
        assert!(
            wait.is_some_and(
                |wait| wait > Duration::from_secs(10) && wait <= Duration::from_secs(20)
            )
        );
    }

    #[tokio::test]
    async fn copies_spend_one_budget_together() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
            eprintln!("skipping: BRIEFCASE_TEST_DATABASE_URL is not set");
            return Ok(());
        };
        let first = sqlx::PgPool::connect(&url).await?;
        crate::infrastructure::postgres::migrate(&first).await?;
        let second = sqlx::PgPool::connect(&url).await?;
        let name: &'static str = Box::leak(format!("test-{}", uuid::Uuid::now_v7()).into());
        // One call in 12 seconds, so that no test run is slow enough to earn a sixth.
        let copies = [&first, &second].map(|pool| SharedBudget::new(pool.clone(), name, 5));
        let answers =
            futures::future::try_join_all((0..20).map(|call| copies[call % 2].try_take())).await?;
        assert_eq!(answers.iter().filter(|answer| answer.is_ok()).count(), 5);
        let wait = copies[0].try_take().await?.err().unwrap_or_default();
        assert!(
            wait > Duration::from_secs(1) && wait <= Duration::from_secs(12),
            "{wait:?}"
        );
        sqlx::query(
            "UPDATE briefcase.call_budgets SET refilled_at = refilled_at - interval '24 seconds' \
              WHERE name = $1",
        )
        .bind(name)
        .execute(&first)
        .await?;
        for copy in &copies {
            assert!(copy.try_take().await?.is_ok(), "two calls came back");
        }
        assert!(copies[1].try_take().await?.is_err());
        sqlx::query("DELETE FROM briefcase.call_budgets WHERE name = $1")
            .bind(name)
            .execute(&first)
            .await?;
        first.close().await;
        second.close().await;
        Ok(())
    }
}
