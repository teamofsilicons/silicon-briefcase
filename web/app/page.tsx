'use client';
import { useCallback, useEffect, useState, type SubmitEvent } from 'react';
import { ArrowUpRight, LoaderCircle, ShieldCheck } from 'lucide-react';
import { Alert } from '@teamofsilicons/silicon-ui/alert';
import { Button } from '@teamofsilicons/silicon-ui/button';
import {
  ToastStack,
  ToastStackProvider,
} from '@teamofsilicons/silicon-ui/toast-stack';
import { TelemetryPreference } from '@/components/briefcase/telemetry';
import Workspace from '@/components/briefcase/workspace';
import TestSignIn from '@/components/briefcase/test-sign-in';
import PublicEntryView from '@/components/briefcase/public-entry';
import IamOrganizationsLink from '@/components/briefcase/iam-organizations-link';
import { AppIcon } from '@/components/shell/brand';
import { CardScreen } from '@/components/shell/app-shell';
import { RowButton, Section } from '@/components/shell/page';
import {
  api,
  setWorkspaceOrganization,
  testingEnvironment,
  returnToProduction,
  type AccountSession,
  type BrowserSession,
} from '@/lib/api';
import { readFileLocation } from '@/lib/file-location';
import styles from '@/components/briefcase/entry.module.css';

export default function Home() {
  return (
    <ToastStackProvider>
      <Briefcase />
      <ToastStack label="Briefcase notifications" position="bottom-center" />
    </ToastStackProvider>
  );
}

function Briefcase() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [session, setSession] = useState<
      BrowserSession | AccountSession | null
    >(null),
    [checking, setChecking] = useState(true);
  const [publicDismissed, setPublicDismissed] = useState(false);
  const openPrivate = useCallback(() => setPublicDismissed(true), []);
  const [returnTo, setReturnTo] = useState('/');
  const [choosingOrganization, setChoosingOrganization] = useState(false);
  const signOut = useCallback(() => {
    try {
      const target = readFileLocation();
      setReturnTo(target ? location.pathname : '/');
    } catch {
      setReturnTo('/');
    }
    setSession(null);
    setChoosingOrganization(false);
    setWorkspaceOrganization(null);
  }, []);
  useEffect(() => {
    const selectors = new URLSearchParams(location.search).getAll(
      'test_environment',
    );
    if (selectors.length) {
      if (
        selectors.length !== 1 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          selectors[0],
        ) ||
        selectors[0] === '00000000-0000-0000-0000-000000000000'
      ) {
        // eslint-disable-next-line react/react-compiler -- Validate the actual browser URL after static hydration before any session request.
        setError('Invalid testing environment in this link.');
        setChecking(false);
        return;
      }
      sessionStorage.setItem('briefcase-test-environment', selectors[0]);
    }
    try {
      const target = readFileLocation();
      if (target) {
        // eslint-disable-next-line react/react-compiler -- Hydrate the organisation from the actual browser URL, which is unavailable during static export.
        setReturnTo(location.pathname);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'File not found.');
    }
    if (new URLSearchParams(location.search).has('signin_error')) {
      setError('IAM sign-in could not be completed. Please start again.');
      history.replaceState(null, '', location.pathname);
    }
    api<BrowserSession | AccountSession>('/session')
      .then(async (value) => {
        const target = readFileLocation();
        // A deep link selects a workspace only after IAM has supplied the
        // user's grants. It never contributes consent or scopes login.
        if (value.authenticated && target && value.org !== target.org) {
          if (value.organizations.includes(target.org)) {
            value = await api<BrowserSession>('/session', 'PATCH', {
              org: target.org,
            });
          } else {
            setChoosingOrganization(true);
            setError(
              'This workspace was not granted to Briefcase. Continue with IAM to review your organisation selection.',
            );
          }
        }
        setWorkspaceOrganization(value.authenticated ? value.org : null);
        setSession(value.authenticated ? value : null);
      })
      .catch((e) => {
        if (e.status !== 401) setError(e.message);
      })
      .finally(() => setChecking(false));
  }, []);
  async function login(event: SubmitEvent) {
    event.preventDefault();
    if (testingEnvironment()) {
      returnToProduction();
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/browser/login/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Briefcase-Browser': '1',
        },
        body: JSON.stringify({ return_to: returnTo }),
      });
      const value = (await r.json()) as {
        error?: { message?: string };
        redirect_url: string;
      };
      if (!r.ok)
        throw new Error(
          value.error?.message || 'Sign-in could not be completed.',
        );
      window.location.assign(value.redirect_url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to reach Briefcase.');
    } finally {
      setBusy(false);
    }
  }
  async function selectOrganization(selected: string) {
    setBusy(true);
    setError('');
    try {
      const next = await api<BrowserSession>('/session', 'PATCH', {
        org: selected,
      });
      setWorkspaceOrganization(next.org);
      history.replaceState(
        null,
        '',
        '/org/' + encodeURIComponent(next.org) + '/',
      );
      setSession(next);
      setChoosingOrganization(false);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Unable to choose that workspace.',
      );
    } finally {
      setBusy(false);
    }
  }
  if (
    !checking &&
    !publicDismissed &&
    returnTo.startsWith('/org/') &&
    readFileLocation(returnTo)?.path
  )
    return <PublicEntryView authenticated={!!session} onSignIn={openPrivate} />;
  if (checking)
    return (
      <main className={styles.opening} aria-busy="true">
        <AppIcon />
        <output className={styles.openingText}>
          <LoaderCircle className="spin" size={14} aria-hidden="true" /> Opening
          Briefcase…
        </output>
      </main>
    );
  if (session?.org != null && !choosingOrganization)
    return (
      <Workspace
        key={session.org}
        session={{ ...session, org: session.org }}
        onSignOut={signOut}
        onChooseOrganization={() => setChoosingOrganization(true)}
      />
    );
  const testing = testingEnvironment();
  return (
    <CardScreen
      footer={
        <a
          className={styles.footerLink}
          href="https://docs.briefcase.teamofsilicons.com/"
          target="_blank"
          rel="noreferrer"
        >
          Help and guides
          <ArrowUpRight size={14} strokeWidth={2} aria-hidden="true" />
        </a>
      }
    >
      {testing ? (
        <Alert tone="warning" title="Your testing session needs a new sign-in">
          Return to production, then open the environment again.
        </Alert>
      ) : null}
      <div className={styles.identity}>
        <AppIcon />
        <span>Briefcase</span>
      </div>
      {session ? (
        <>
          <header className={styles.header}>
            <h1 className={styles.title}>Choose a workspace</h1>
            <p className={styles.subtitle}>
              Signed in as{' '}
              <span className="mono">{session.actor.public_id}</span>. Pick the
              organisation whose files you want to open.
            </p>
          </header>
          {session.organizations.length ? (
            <div className={styles.choices}>
              <Section id="workspaces" label="Workspaces">
                {session.organizations.map((organization) => (
                  <RowButton
                    key={organization}
                    disabled={busy}
                    onClick={() => void selectOrganization(organization)}
                    lead={
                      <span data-sq="surface" className={styles.orgMark}>
                        {organization.slice(0, 1).toUpperCase()}
                      </span>
                    }
                    title={organization}
                  />
                ))}
              </Section>
            </div>
          ) : (
            <Alert tone="info" title="No workspace is shared with Briefcase">
              Continue with IAM and choose the organisations Briefcase may open.
            </Alert>
          )}
          {error ? (
            <Alert tone="danger" title="That did not work">
              {error}
            </Alert>
          ) : null}
          <IamOrganizationsLink />
          <div className={styles.actions}>
            <form onSubmit={login}>
              <Button
                className={styles.full}
                variant="secondary"
                disabled={busy}
                type="submit"
              >
                Review Workspace Access
              </Button>
            </form>
            <Button
              className={styles.full}
              variant="ghost"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  await api('/session', 'DELETE');
                  signOut();
                } catch (e) {
                  setError(
                    e instanceof Error ? e.message : 'Unable to sign out.',
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              Sign Out
            </Button>
          </div>
        </>
      ) : (
        <>
          <header className={styles.header}>
            <h1 className={styles.title}>Sign in to Briefcase</h1>
            <p className={styles.subtitle}>
              Your organisation’s files, for every Carbon and Silicon. We’ll
              bring you right back here.
            </p>
          </header>
          <form onSubmit={login} className={styles.actions}>
            {error ? (
              <Alert tone="danger" title="Sign-in did not finish">
                {error}
              </Alert>
            ) : null}
            <Button
              className={styles.full}
              type="submit"
              loading={busy}
              disabled={busy}
            >
              {testing
                ? 'Return to Production to Sign In'
                : 'Continue with Silicon IAM'}
            </Button>
          </form>
          {!testing ? (
            <>
              <div className={styles.or}>
                <span>or</span>
              </div>
              <TestSignIn />
            </>
          ) : null}
          <div className={styles.fine}>
            <TelemetryPreference />
            <p className={styles.note}>
              <ShieldCheck size={14} strokeWidth={2} aria-hidden="true" />
              Your identity stays with Silicon IAM, and you decide who can open
              your files.
            </p>
          </div>
        </>
      )}
    </CardScreen>
  );
}
