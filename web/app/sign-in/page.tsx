/**
 * /sign-in: the front door, and where a sign-in that did not finish lands (/auth/callback sends ?error=<code>). Each
 * code shows fixed words: the address's own error_description is never shown (anyone could put words in a link). A
 * Carbon who cancelled (error=access_denied) gets a friendly page, not an error. "Continue with Silicon Accounts" is a
 * plain link to /auth/sign-in (a full navigation, never prefetched: starting a sign-in sets a cookie).
 */
import type { Metadata } from "next";
import { ArrowRight, CircleAlert, DoorOpen, LogOut, RefreshCw } from "lucide-react";
import { BRAND_NAME, Wordmark } from "@/components/foundation/brand/app-mark";
import { Action } from "@/components/site/action";
import { appConfig } from "@/lib/app.config";
import { ForgetPreviews } from "@/lib/client/kept-previews";
import { getSession } from "@/lib/server/rsc";
import { safeReturnPath } from "@/lib/server/session";
import { accountsOrigin } from "@/lib/server/site";
import styles from "./sign-in.module.css";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: true } };

const ERRORS: Record<string, string> = {
  state_mismatch: "That took too long, or was started in another tab. Please sign in again.",
  missing_code: "Something went wrong. Please sign in again.",
  exchange_failed: `Something went wrong. Please sign in again.`,
  accounts_unreachable: "We can’t sign you in right now. Please try again in a minute.",
  login_required: "Please sign in again.",
  interaction_required: "Please sign in again.",
  consent_required: "Please sign in again and allow ${appConfig.name} to use your account.",
  server_error: "We can’t sign you in right now. Please try again in a minute.",
  temporarily_unavailable: "We can’t sign you in right now. Please try again in a minute.",
  invalid_scope: `Sign-in isn’t working. This is a problem with ${appConfig.name}, not with your account.`,
  unauthorized_client: `Sign-in isn’t working. This is a problem with ${appConfig.name}, not with your account.`,
  invalid_request: `Something went wrong. Please sign in again.`,
};

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const query = await searchParams;
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;
  const error = one(query.error);
  const reason = one(query.reason);
  const signedOut = one(query.signed_out) === "1";
  const back = safeReturnPath(one(query.return_to) ?? appConfig.home);
  const session = await getSession();
  const start = `/auth/sign-in${back !== "/" ? `?return_to=${encodeURIComponent(back)}` : ""}`;
  const accounts = await accountsOrigin();

  if (error === "access_denied") {
    return (
      <main id="main" className={styles.page}>
        {session ? null : <ForgetPreviews />}
        <div className={styles.column}>
          <a href="/" className={styles.brand} aria-label={`${BRAND_NAME}, home`}><Wordmark /></a>
          <section data-sq="surface" className={styles.card} aria-labelledby="sign-in-title">
            <span className={styles.icon} data-sq="surface" aria-hidden="true"><DoorOpen size={24} strokeWidth={1.5} /></span>
            <h1 id="sign-in-title" className={styles.title}>You cancelled signing in</h1>
            <p className={styles.lede}>
              You’re not signed in, and nothing was shared. You can sign in whenever you like.
            </p>
            <div className={styles.actions}>
              <Action href={start} size="lg" className={styles.cta}>{`Sign In to ${appConfig.name}`}<ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" /></Action>
              <Action href="/" size="lg" variant="ghost" className={styles.cta}>Back to the Home Page</Action>
            </div>
          </section>
        </div>
      </main>
    );
  }

  const message = error ? ERRORS[error] ?? "Something went wrong. Please sign in again." : null;
  return (
    <main id="main" className={styles.page}>
      {session ? null : <ForgetPreviews signedOut={signedOut && !reason} />}
      <div className={styles.column}>
        <a href="/" className={styles.brand} aria-label={`${BRAND_NAME}, home`}><Wordmark /></a>
        <section data-sq="surface" className={styles.card} aria-labelledby="sign-in-title">
          <h1 id="sign-in-title" className={styles.title}>{reason === "session_ended" ? "Sign in again" : `Sign in to ${appConfig.name}`}</h1>
          <p className={styles.lede}>
            Use Google, Apple, email or phone. New here? You can make an account on the next page.
          </p>
          {message ? (
            <p className={styles.notice} data-sq="surface" data-tone="danger" role="alert"><CircleAlert size={16} strokeWidth={1.75} aria-hidden="true" />{message}</p>
          ) : reason === "session_ended" ? (
            <p className={styles.notice} data-sq="surface" role="status"><RefreshCw size={16} strokeWidth={1.75} aria-hidden="true" />You were signed out. Sign in to go back to where you were.</p>
          ) : signedOut ? (
            <p className={styles.notice} data-sq="surface" role="status"><LogOut size={16} strokeWidth={1.75} aria-hidden="true" />You’re signed out of {appConfig.name}.</p>
          ) : null}
          {session && !error && !reason ? (
            <>
              <p className={styles.signedIn}>You’re signed in as <strong>{session.account.display_name}</strong> ({session.account.id}).</p>
              <Action href={back} size="lg" className={styles.cta}>{`Continue to ${appConfig.name}`}<ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" /></Action>
              <Action href={`/auth/sign-in?prompt=select_account&return_to=${encodeURIComponent(back)}`} size="lg" variant="ghost" className={styles.cta}>Use Another Account</Action>
            </>
          ) : (
            <Action href={start} size="lg" className={styles.cta}>Continue with Silicon Accounts<ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" /></Action>
          )}
          <p className={styles.fine}>
            Are you a Silicon? Sign in from the command line instead.
          </p>
        </section>
        <p className={styles.footer}>
          Manage your account at{" "}
          <a href={accounts} rel="noopener">{accounts.replace(/^https?:\/\//, "")}</a>.
        </p>
      </div>
    </main>
  );
}
