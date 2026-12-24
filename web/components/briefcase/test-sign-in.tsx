'use client';
import { useRef, useState, type SubmitEvent } from 'react';
import { Button } from '@teamofsilicons/silicon-ui/button';
import { Input } from '@teamofsilicons/silicon-ui/input';
import { api, enterTestingEnvironment, type BrowserSession } from '@/lib/api';
import { Note } from '@/components/shell/page';
import styles from './entry.module.css';

export default function TestSignIn() {
  const [expanded, setExpanded] = useState(false);
  const [secret, setSecret] = useState('');
  const [slt, setSlt] = useState('');
  const [org, setOrg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef('');
  function changed(set: (value: string) => void, value: string) {
    operation.current = '';
    set(value);
  }
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!operation.current) operation.current = crypto.randomUUID();
    setBusy(true);
    setError('');
    try {
      const result = await api<BrowserSession>('/environments/enter', 'POST', {
        app_secret: secret,
        slt,
        ...(org.trim() ? { org: org.trim() } : {}),
        operation_id: operation.current,
      });
      if (!result.test_environment)
        throw new Error('Briefcase did not return a testing environment.');
      setSecret('');
      setSlt('');
      enterTestingEnvironment(result.test_environment.id);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Unable to sign in to the test environment.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.actions}>
      <Button
        className={styles.full}
        variant="secondary"
        disabled={busy}
        aria-expanded={expanded}
        onClick={() => {
          setExpanded(!expanded);
          setSecret('');
          setSlt('');
          setError('');
          operation.current = '';
        }}
      >
        {expanded ? 'Close Testing Sign-In' : 'Sign In to a Test Environment'}
      </Button>
      {expanded ? (
        <form onSubmit={submit} className={styles.testForm}>
          <p className={styles.testIntro}>
            Use your IAM test application secret and a test identity. A
            production sign-in is optional.
          </p>
          <Input
            label="Test organisation (optional)"
            value={org}
            disabled={busy}
            autoComplete="off"
            onChange={(e) => changed(setOrg, e.target.value)}
            placeholder="tos"
          />
          <Input
            label="Test app secret"
            required
            type="password"
            value={secret}
            disabled={busy}
            autoComplete="off"
            onChange={(e) => changed(setSecret, e.target.value)}
          />
          <Input
            label="IAM test SLT or Carbon/Silicon ID"
            required
            type="password"
            value={slt}
            disabled={busy}
            autoComplete="off"
            onChange={(e) => changed(setSlt, e.target.value)}
          />
          {error ? <Note tone="danger">{error}</Note> : null}
          <Button type="submit" loading={busy} disabled={busy}>
            Enter Test Environment
          </Button>
        </form>
      ) : null}
    </div>
  );
}
