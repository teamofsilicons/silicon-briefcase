//! Cross-platform process shutdown coordination.

use std::sync::Arc;

use tokio::sync::watch;

/// How far a copy of the API is in stopping.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum Stage {
    Serving,
    Draining,
    UploadsOver,
}

/// Tells the requests of this copy that it has been told to stop.
#[derive(Clone, Debug)]
pub struct Stopping(Arc<watch::Sender<Stage>>);

impl Default for Stopping {
    fn default() -> Self {
        Self(Arc::new(watch::Sender::new(Stage::Serving)))
    }
}

impl Stopping {
    /// It still answers, but wants no more requests: `/readyz` says 503, and
    /// kept connections are given back.
    pub fn begin(&self) {
        self.0.send_replace(Stage::Draining);
    }

    /// Whether [`Self::begin`] was called.
    #[must_use]
    pub fn has_begun(&self) -> bool {
        *self.0.borrow() >= Stage::Draining
    }

    /// Bodies that are still arriving will not be complete in time.
    pub fn end_uploads(&self) {
        self.0.send_replace(Stage::UploadsOver);
    }

    /// Whether [`Self::end_uploads`] was called.
    #[must_use]
    pub fn uploads_are_over(&self) -> bool {
        *self.0.borrow() == Stage::UploadsOver
    }

    /// Resolves once [`Self::end_uploads`] is called.
    pub async fn uploads_over(&self) {
        let mut stage = self.0.subscribe();
        if stage
            .wait_for(|stage| *stage == Stage::UploadsOver)
            .await
            .is_err()
        {
            std::future::pending::<()>().await;
        }
    }
}

/// Waits for `SIGINT` or `SIGTERM`, logs the signal, and then resolves.
///
/// On non-Unix platforms only `SIGINT` is observed. A failed signal-handler
/// installation is logged and does not cause a production process to stop
/// immediately.
pub async fn signal() {
    let ctrl_c = async {
        match tokio::signal::ctrl_c().await {
            Ok(()) => tracing::info!(signal = "SIGINT", "shutdown signal received"),
            Err(error) => {
                tracing::error!(?error, "failed to install SIGINT handler");
                std::future::pending::<()>().await;
            }
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
                tracing::info!(signal = "SIGTERM", "shutdown signal received");
            }
            Err(error) => {
                tracing::error!(?error, "failed to install SIGTERM handler");
                std::future::pending::<()>().await;
            }
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
}
