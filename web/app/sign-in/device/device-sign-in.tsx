"use client";

import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { CopyButton } from "@teamofsilicons/silicon-ui/copy-button";
import { Action } from "@/components/site/action";
import styles from "../sign-in.module.css";

const failures: Record<string, string> = {
  access_denied: "You said no to this sign-in. Get a new code to try again.",
  expired_token: "This code no longer works. Get a new one.",
  unauthorized_client: "Device sign-in is disabled for Briefcase. Enable it in the app’s Silicon Accounts settings.",
  rate_limited: "That was too many tries. Wait a few minutes, then get a new code.",
  cross_site_request: "Open Briefcase at its configured local address and try again.",
  exchange_failed: "Something went wrong. Get a new code and try again.",
  start_failed: "We can’t get a code right now. Please try again in a minute.",
};

export function DeviceSignIn({ accountsUrl, back }: { accountsUrl: string; back: string }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let current = "start";
    let expires = 0;

    async function check() {
      if (expires && Date.now() >= expires) {
        setError(failures.expired_token);
        return;
      }
      try {
        const response = await fetch("/auth/device", {
          method: "POST",
          headers: { "X-Briefcase-Device": current },
          credentials: "same-origin", cache: "no-store", signal: controller.signal,
        });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setError(failures[result.error] ?? "We can’t sign you in right now. Check your internet and try again.");
          return;
        }
        if (result.signedIn) {
          // A full load starts a new workspace with the signed-in account's cookies.
          window.location.replace(back);
          return;
        }
        if (result.code) {
          current = result.code;
          expires = result.expires;
          setCode(current);
        }
        timer = setTimeout(check, Math.min(result.waitMs, expires - Date.now()));
      } catch {
        if (!controller.signal.aborted) setError("We can’t reach Briefcase on this computer. Check that it’s running and try again.");
      }
    }

    // Defer the initial POST so React's development effect replay issues a single code.
    timer = setTimeout(check, 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [back]);

  if (error) return <>
    <p className={styles.notice} data-sq="surface" data-tone="danger" role="alert">{error}</p>
    <Action href={`/auth/sign-in?return_to=${encodeURIComponent(back)}`} size="lg" className={styles.cta}>Get a New Code</Action>
    <Action href="/" variant="ghost">Back to Briefcase</Action>
  </>;

  if (!code) return <p className={styles.lede} role="status">Getting your code…</p>;
  return <>
    <p className={styles.lede}>Open Silicon Accounts and check that it shows this code. Then approve “Briefcase on localhost”.</p>
    <div className={styles.deviceCode} data-sq="surface">
      <code>{code}</code>
      <CopyButton value={code} iconOnly variant="plain" label="Copy device code" />
    </div>
    <Action href={`${accountsUrl}/device?code=${encodeURIComponent(code)}`} target="_blank" rel="noopener noreferrer" size="lg" className={styles.cta}>
      Open Silicon Accounts<ArrowUpRight size={16} aria-hidden="true" />
    </Action>
    <p role="status" className={styles.fine}>Keep this tab open. Your files will open once you approve.</p>
    <Action href="/" variant="ghost">Cancel</Action>
  </>;
}
