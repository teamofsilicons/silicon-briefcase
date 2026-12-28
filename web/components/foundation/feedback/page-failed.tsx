"use client";

/**
 * A page that could not open (app/error.tsx, and app/(workspace)/error.tsx inside the shell). Most often nothing in it is
 * broken: Silicon Accounts or Briefcase's service isn't answering, which the error's digest says (lib/errors.ts), because
 * production hides the message. Try Again asks the server again.
 */
import { useEffect, useTransition } from "react";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { ButtonLink } from "@teamofsilicons/silicon-ui/button-link";
import unplugged from "@/components/briefcase/art/unplugged.webp";
import { Start } from "@/components/foundation/page/start";
import { outageOf } from "@/lib/errors";

export function PageFailed({ error, retry, home }: { error: Error & { digest?: string }; retry: () => void; home: { href: string; label: string } }) {
  const [trying, startTrying] = useTransition();
  useEffect(() => {
    console.error(error);
  }, [error]);
  const outage = outageOf(error);
  return (
    <Start
      as="page"
      image={unplugged}
      title={outage ? "We can’t open your files right now" : "This page didn’t open"}
      description={outage ? "Your files are safe. Please try again in a minute." : "Please try again. If it keeps happening, tell us."}
      note={outage || !error.digest ? undefined : <>Reference: {error.digest}</>}
    >
      <Button size="sm" loading={trying} onClick={() => startTrying(retry)}>Try Again</Button>
      {/* A plain link, so a full load: the page that failed may have broken the client router. */}
      {outage === "accounts" ? null : <ButtonLink href={home.href} variant="ghost" size="sm">{home.label}</ButtonLink>}
    </Start>
  );
}
