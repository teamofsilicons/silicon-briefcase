/**
 * A failure shown where it happened, in plain words (lib/plain.ts), with a reference to quote when the fault is ours. Pages pass what tryApiFetch() returned, or an ApiError from a query or mutation.
 *
 *   <ErrorAlert error={error} title="Couldn’t load items" action={<Button onClick={refetch}>Try again</Button>} />
 */
import type { ReactNode } from "react";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import type { ApiErrorInit } from "@/lib/errors";
import { plainWords } from "@/lib/plain";
import styles from "./error-alert.module.css";

export function ErrorAlert({ error, title, action }: { error: Pick<ApiErrorInit, "message" | "status"> & Partial<ApiErrorInit>; title?: string; action?: ReactNode }) {
  return (
    <Alert tone="danger" title={title ?? "That didn’t work"}>
      <span className={styles.body}>
        {plainWords(error)}
        {error.requestId && error.status >= 500 ? <span className={styles.reference}>Reference: {error.requestId}</span> : null}
      </span>
      {action ? <span className={styles.action}>{action}</span> : null}
    </Alert>
  );
}
