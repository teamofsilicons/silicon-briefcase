'use client';
import { useRef, useState } from 'react';
import { Button } from '@teamofsilicons/silicon-ui/button';
import { Dialog, DialogContent } from '@teamofsilicons/silicon-ui/dialog';
import { Input } from '@teamofsilicons/silicon-ui/input';
import {
  api,
  ApiError,
  enterTestingEnvironment,
  type BrowserSession,
} from '@/lib/api';
import { DialogActions, Fields, Note } from '@/components/shell/page';
import styles from './dialogs.module.css';

/** Enter an existing test environment for this workspace (Honeycomb creates and manages them). */
export default function TestingEnvironments({
  session,
  open,
  onOpenChange,
  onUnauthorized,
}: {
  session: BrowserSession;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUnauthorized: () => void;
}) {
  const [appSecret, setAppSecret] = useState('');
  const [slt, setSlt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef('');
  if (session.testing) return null;
  async function enter() {
    operation.current ||= crypto.randomUUID();
    setBusy(true);
    setError('');
    try {
      const result = await api<BrowserSession>('/environments/enter', 'POST', {
        app_secret: appSecret,
        slt,
        org: session.org,
        operation_id: operation.current,
      });
      if (!result.test_environment)
        throw new Error(
          'The server did not select a test environment. Retry entering testing mode.',
        );
      setAppSecret('');
      setSlt('');
      enterTestingEnvironment(result.test_environment.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onUnauthorized();
      setError(
        e instanceof Error ? e.message : 'Unable to enter testing mode.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (busy) return;
        onOpenChange(value);
        if (!value) {
          setAppSecret('');
          setSlt('');
          setError('');
          operation.current = '';
        }
      }}
    >
      <DialogContent
        title="Enter a test environment"
        description={
          <>
            Files and changes stay in the environment you enter, for{' '}
            <strong>{session.org}</strong>. IAM checks the test identity, and
            file actions follow its permissions.
          </>
        }
        className={styles.narrow}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void enter();
          }}
        >
          <Fields>
            <Input
              label="Briefcase test app secret"
              type="password"
              autoComplete="off"
              value={appSecret}
              required
              disabled={busy}
              onChange={(event) => {
                setAppSecret(event.target.value);
                operation.current = '';
              }}
            />
            <Input
              label="Test SLT or Carbon/Silicon ID"
              type="password"
              autoComplete="off"
              value={slt}
              required
              disabled={busy}
              onChange={(event) => {
                setSlt(event.target.value);
                operation.current = '';
              }}
            />
            {error ? <Note tone="danger">{error}</Note> : null}
          </Fields>
          <DialogActions>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={busy}>
              Enter Testing Mode
            </Button>
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
