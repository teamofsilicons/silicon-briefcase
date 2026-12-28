"use client";

/**
 * Something that could not load. One problem is said once: `LoadFailed` when there is nothing else to show, under the page's
 * title in place of its tools and list, and `LoadNote`, one quiet line, when the rest of the page is fine. An action that
 * failed is an <ErrorAlert> next to it.
 */
import { useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@teamofsilicons/silicon-ui/button";
import searchArt from "@/components/briefcase/art/search.webp";
import unpluggedArt from "@/components/briefcase/art/unplugged.webp";
import { Start } from "@/components/foundation/page/start";
import type { ApiErrorInit } from "@/lib/errors";
import { plainWords } from "@/lib/plain";
import styles from "./load-failed.module.css";

type Failure = Pick<ApiErrorInit, "message" | "status"> & Partial<Pick<ApiErrorInit, "code" | "hint" | "requestId" | "retryAfter">>;
interface Props {
  error: Failure;
  /** What didn't load, to follow "We can’t open": "your files". */
  what: string;
  /** Asks again. Without it, the page is asked for again. */
  retry?: () => unknown;
}

const offline = (error: Failure) => error.code === "network_error";
/** It may well work in a minute: the service or the connection is down. */
const passing = (error: Failure) => offline(error) || error.status >= 500;

function useRetry(retry: Props["retry"]) {
  const router = useRouter();
  const [trying, startTrying] = useTransition();
  return { trying, again: () => startTrying(async () => { if (retry) await retry(); else router.refresh(); }) };
}

export function LoadFailed({ error, what, retry, safe, children }: Props & {
  /** What is missing is files, so say they are safe. */
  safe?: boolean;
  /** Another way on, beside Try Again. */
  children?: ReactNode;
}) {
  const { trying, again } = useRetry(retry);
  return (
    <Start
      alert
      image={error.status === 404 ? searchArt : unpluggedArt}
      title={`We can’t open ${what}${passing(error) ? " right now" : ""}`}
      description={offline(error) ? "Check your internet and try again."
        : passing(error) ? `${safe ? "Your files are safe. " : ""}Please try again in a minute.` : plainWords(error)}
      note={error.status === 500 && error.requestId ? <>Reference: {error.requestId}</> : undefined}
    >
      <Button size="sm" loading={trying} onClick={again}>Try Again</Button>
      {children}
    </Start>
  );
}

export function LoadNote({ error, what, retry, row }: Props & {
  /** In a group of settings, in place of its rows. */
  row?: boolean;
}) {
  const { trying, again } = useRetry(retry);
  return (
    <p role="status" className={styles.note} data-row={row || undefined}>
      <span>{passing(error) ? `We can’t load ${what} right now.` : plainWords(error)}</span>
      <Button variant="ghost" size="xs" loading={trying} onClick={again}>Try Again</Button>
    </p>
  );
}
