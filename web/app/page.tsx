'use client';
import { TelemetryPreference } from '@/components/briefcase/telemetry';
import { useCallback, useEffect, useState, type SubmitEvent } from 'react';
import {
  ArrowRight,
  BriefcaseBusiness,
  ArrowUpRight,
  Building2,
  ChevronRight,
  LoaderCircle,
  LogOut,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import Workspace from '@/components/briefcase/workspace';
import TestSignIn from '@/components/briefcase/test-sign-in';
import PublicEntryView from '@/components/briefcase/public-entry';
import IamOrganizationsLink from '@/components/briefcase/iam-organizations-link';
import { AppearanceToggle } from '@/components/briefcase/appearance';
import {
  api,
  setWorkspaceOrganization,
  testingEnvironment,
  returnToProduction,
  type AccountSession,
  type BrowserSession,
} from '@/lib/api';
import { readFileLocation } from '@/lib/file-location';
export default function Home() {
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
  if (!checking && !publicDismissed && returnTo.startsWith('/org/'))
    return <PublicEntryView authenticated={!!session} onSignIn={openPrivate} />;
  if (checking)
    return (
      <main className="bc-entry-loading" aria-busy="true">
        <span className="bc-product-mark">
          <BriefcaseBusiness size={26} aria-hidden="true" />
        </span>
        <output>
          <LoaderCircle size={16} className="bc-spin" aria-hidden="true" />{' '}
          Opening Briefcase…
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
  return (
    <div className="bc-entry-page">
      {testingEnvironment() && (
        <aside className="testing-view-banner">
          <span>
            Your testing session has ended. Return to production to open the
            environment again.
          </span>
          <Button onClick={returnToProduction}>Return to production</Button>
        </aside>
      )}
      <header className="bc-entry-header">
        {/* Full-page navigation resets a deep-link sign-in attempt. */}
        {/* eslint-disable-next-line next/no-html-link-for-pages */}
        <a className="bc-entry-brand" href="/" aria-label="Briefcase home">
          <span className="bc-product-mark">
            <BriefcaseBusiness size={20} aria-hidden="true" />
          </span>
          Briefcase
        </a>
        <div className="bc-entry-header-actions">
          <a
            className="bc-entry-help"
            href="https://docs.briefcase.teamofsilicons.com/"
            target="_blank"
            rel="noreferrer"
          >
            Documentation <ArrowUpRight size={14} aria-hidden="true" />
          </a>
          <AppearanceToggle />
        </div>
      </header>
      <main className="bc-entry-main">
        <section className="bc-entry-card" aria-labelledby="signin-title">
          <div className="bc-entry-heading">
            <span className="bc-entry-heading-icon" aria-hidden="true">
              {session ? (
                <Building2 size={23} />
              ) : (
                <BriefcaseBusiness size={23} />
              )}
            </span>
            <h1 id="signin-title">
              {session ? 'Choose your workspace' : 'Open your Briefcase'}
            </h1>
            <p>
              {session
                ? 'A place for your files and the people you work with.'
                : 'Your files, shared spaces, and team. All together.'}
            </p>
          </div>
          {session ? (
            <>
              <div className="bc-account-identity">
                <span className="bc-entry-avatar" aria-hidden="true">
                  {session.actor.public_id
                    .replace(/^(c:|si:)/, '')
                    .slice(0, 2)
                    .toUpperCase()}
                </span>
                <span>
                  <small>Signed in as</small>
                  <strong>{session.actor.public_id}</strong>
                </span>
              </div>
              <div
                className="bc-organization-list"
                aria-label="Available workspaces"
                aria-busy={busy}
              >
                {session.organizations.map((organization) => (
                  <Button
                    variant="outline"
                    render={
                      <button
                        type="button"
                        aria-label={`Open ${organization} workspace`}
                      />
                    }
                    className="bc-workspace-choice"
                    key={organization}
                    disabled={busy}
                    onClick={() => selectOrganization(organization)}
                  >
                    <span className="bc-workspace-choice-icon">
                      <Building2 size={19} aria-hidden="true" />
                    </span>
                    <span>
                      <strong>{organization}</strong>
                      <small>Open workspace</small>
                    </span>
                    <ChevronRight size={17} aria-hidden="true" />
                  </Button>
                ))}
              </div>
              {session.organizations.length === 0 && (
                <output className="bc-entry-empty">
                  <Building2 size={23} aria-hidden="true" />
                  <strong>No workspaces yet</strong>
                  <p>
                    Choose the organisations Briefcase can access in IAM, then
                    come back here.
                  </p>
                </output>
              )}
              {error && (
                <p className="bc-entry-error" role="alert">
                  {error}
                </p>
              )}
              <form onSubmit={login}>
                <Button
                  variant={session.organizations.length ? 'outline' : 'default'}
                  className="bc-entry-action"
                  disabled={busy}
                  type="submit"
                >
                  {busy ? (
                    <LoaderCircle
                      size={16}
                      className="bc-spin"
                      aria-hidden="true"
                    />
                  ) : null}
                  {busy ? 'Continuing…' : 'Review workspace access in IAM'}
                  <ArrowUpRight size={16} aria-hidden="true" />
                </Button>
              </form>
              <details className="bc-entry-options">
                <summary>
                  Create or manage a workspace{' '}
                  <ChevronRight size={15} aria-hidden="true" />
                </summary>
                <div className="bc-entry-options-body">
                  <IamOrganizationsLink />
                </div>
              </details>
              <Button
                variant="ghost"
                className="bc-entry-signout"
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
                <LogOut size={15} aria-hidden="true" /> Sign out
              </Button>
            </>
          ) : (
            <>
              <div className="bc-iam-intro">
                <ShieldCheck size={19} aria-hidden="true" />
                <div>
                  <strong>One account. Your whole workspace.</strong>
                  <p>Sign in with your Silicon IAM account to continue.</p>
                </div>
              </div>
              <form onSubmit={login}>
                {error && (
                  <p className="bc-entry-error" role="alert">
                    {error}
                  </p>
                )}
                <Button
                  className="bc-entry-action"
                  type="submit"
                  disabled={busy}
                >
                  {busy ? (
                    <LoaderCircle
                      size={16}
                      className="bc-spin"
                      aria-hidden="true"
                    />
                  ) : null}
                  {testingEnvironment()
                    ? 'Return to production to sign in'
                    : busy
                      ? 'Continuing to IAM…'
                      : 'Continue with IAM'}
                  <ArrowRight size={17} aria-hidden="true" />
                </Button>
              </form>
              <p className="bc-entry-return-note">
                You’ll return here after signing in.
              </p>
            </>
          )}
          <details className="bc-entry-options bc-entry-preferences">
            <summary>
              Preferences & testing{' '}
              <ChevronRight size={15} aria-hidden="true" />
            </summary>
            <div className="bc-entry-options-body">
              <TelemetryPreference />
              {!testingEnvironment() && <TestSignIn />}
            </div>
          </details>
        </section>
        <p className="bc-entry-trust">
          <ShieldCheck size={14} aria-hidden="true" /> Your identity stays with
          IAM. Your files stay with you.
        </p>
      </main>
      <footer className="bc-entry-footer">
        <span>Briefcase by Team of Silicons</span>
        <span>Made for people & agents</span>
      </footer>
    </div>
  );
}
