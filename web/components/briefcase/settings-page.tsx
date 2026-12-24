'use client';

/**
 * Settings for the workspace, as the account site draws Data & privacy: the page bar, then sections, each an h2 over
 * one boxed list: Usage, Privacy, Organisations, Testing, then your own storage (a form in its box).
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type SubmitEvent,
} from 'react';
import {
  ArrowUpRight,
  BarChart3,
  Building2,
  Database,
  FlaskConical,
  RefreshCw,
} from 'lucide-react';
import { Alert } from '@teamofsilicons/silicon-ui/alert';
import { Button } from '@teamofsilicons/silicon-ui/button';
import { ButtonLink } from '@teamofsilicons/silicon-ui/button-link';
import { Input } from '@teamofsilicons/silicon-ui/input';
import { Select } from '@teamofsilicons/silicon-ui/select';
import { api, ApiError, bytes, type BrowserSession } from '@/lib/api';
import {
  Lead,
  Note,
  Page,
  PageBar,
  Row,
  RowBody,
  Section,
  Tile,
} from '@/components/shell/page';
import { TELEMETRY_LABEL, TELEMETRY_NOTE, TelemetrySwitch } from './telemetry';
import TestingEnvironments from './testing-environments';
import styles from './workspace.module.css';

type Usage = {
  used_bytes: number;
  carbon_used_bytes: number;
  silicons: { actor_type: string; actor_id: string; used_bytes: number }[];
};
type Configuration = {
  bucket_name: string;
  region: string;
  role_arn: string;
  prefix: string;
  aws_account_id: string;
  encryption_mode: 'sse_s3' | 'sse_kms';
  kms_key_arn: string | null;
};
type Probe = {
  status: 'configured' | 'failed';
  tested_at: string;
  failure_reason: string | null;
};
const blank: Configuration = {
  bucket_name: '',
  region: '',
  role_arn: '',
  prefix: 'briefcase',
  aws_account_id: '',
  encryption_mode: 'sse_s3',
  kms_key_arn: null,
};

export default function SettingsPage({
  session,
  uploadBusy,
  onUnauthorized,
}: {
  session: BrowserSession;
  uploadBusy: boolean;
  onUnauthorized: () => void;
}) {
  const [usage, setUsage] = useState<Usage | null>(null),
    [loading, setLoading] = useState(false),
    [usageError, setUsageError] = useState('');
  const [configuration, setConfiguration] = useState<Configuration>(blank);
  const [result, setResult] = useState<Probe | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false),
    [operation, setOperation] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const intent = useRef<{
    configuration: Configuration;
    operation_id: string;
  } | null>(null);

  const refreshUsage = useCallback(async () => {
    setLoading(true);
    setUsageError('');
    try {
        setUsage(await api<Usage>('/usage/storage'));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onUnauthorized();
      else
        setUsageError(
          error instanceof Error ? error.message : 'Usage could not be loaded.',
        );
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized]);
  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- Load usage when the page opens; the Refresh button loads it again.
    void refreshUsage();
  }, [refreshUsage]);
  function change<K extends keyof Configuration>(
    key: K,
    value: Configuration[K],
  ) {
    setConfiguration((previous) => ({
      ...previous,
      [key]: value,
      ...(key === 'encryption_mode' && value === 'sse_s3'
        ? { kms_key_arn: null }
        : {}),
    }));
    setResult(null);
    setError('');
    intent.current = null;
    setOperation(null);
  }
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!intent.current)
      intent.current = {
        configuration: { ...configuration },
        operation_id: crypto.randomUUID(),
      };
    setOperation(intent.current.operation_id);
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const probe = await api<Probe>(
        '/storage/configuration',
        'PUT',
        intent.current,
      );
      setResult(probe);
      setUncertain(false);
      intent.current = null;
      if (probe.status === 'configured') await refreshUsage();
    } catch (error) {
      // A transport or intermediary failure cannot prove whether the durable
      // activation happened. Keep the exact intent and lock fields until it is
      // recovered, rather than silently starting a different probe.
      const rejected =
        error instanceof ApiError &&
        [400, 403, 404, 405, 413, 415, 422].includes(error.status);
      setUncertain(!rejected);
      if (rejected) intent.current = null;
      if (error instanceof ApiError && error.status === 401) onUnauthorized();
      else
        setError(
          error instanceof Error
            ? error.message
            : 'The configuration response was lost.',
        );
    } finally {
      setBusy(false);
    }
  }
  const locked = busy || uncertain;
  return (
    <>
      <PageBar
        title="Settings"
        actions={
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            aria-label="Refresh usage"
            onClick={() => void refreshUsage()}
          >
            <RefreshCw size={16} strokeWidth={2} aria-hidden="true" />
          </Button>
        }
      />
      <Page>
        <Lead>
          How much <strong>{session.org}</strong> stores, where its files live,
          and what this browser shares
          {session.testing ? ' · Testing environment' : ''}.
        </Lead>
        <Section
          id="settings-usage"
          title="Usage"
          description="Stored data includes retained versions and items in the bin."
        >
          {usageError ? (
            <Row
              lead={
                <Tile>
                  <BarChart3 />
                </Tile>
              }
              title="Usage is not loading"
              error={usageError}
            />
          ) : usage ? (
            <>
              <Row
                lead={
                  <Tile>
                    <Database />
                  </Tile>
                }
                title="All stored data"
                detail={
                  <span title={usage.used_bytes.toLocaleString() + ' bytes'}>
                    {bytes(usage.used_bytes)}
                  </span>
                }
              />
              <Row
                lead={<span aria-hidden="true" />}
                title="Carbon-owned files"
                detail={bytes(usage.carbon_used_bytes)}
              />
              {usage.silicons.map((silicon) => (
                <Row
                  key={silicon.actor_id}
                  lead={<span aria-hidden="true" />}
                  title={silicon.actor_id}
                  detail={
                    <span title={silicon.used_bytes.toLocaleString() + ' bytes'}>
                      {bytes(silicon.used_bytes)}
                    </span>
                  }
                />
              ))}
            </>
          ) : (
            <Row
              lead={
                <Tile>
                  <BarChart3 />
                </Tile>
              }
              title="Stored data"
              detail="Loading…"
            />
          )}
        </Section>
        <Section id="settings-privacy" title="Privacy">
          <Row
            lead={
              <Tile>
                <BarChart3 />
              </Tile>
            }
            title={TELEMETRY_LABEL}
            detail={TELEMETRY_NOTE}
          >
            <TelemetrySwitch />
          </Row>
        </Section>
        <Section id="settings-organisations" title="Organisations">
          <Row
            lead={
              <Tile>
                <Building2 />
              </Tile>
            }
            title="Create or manage organisations"
            detail="In IAM. After joining one, review your access selection so Briefcase can open it."
          >
            <ButtonLink
              href="https://iam.teamofsilicons.com/"
              variant="secondary"
              size="sm"
              target="_blank"
              rel="noopener noreferrer"
            >
              Open IAM
              <ArrowUpRight size={14} strokeWidth={2} aria-hidden="true" />
            </ButtonLink>
          </Row>
        </Section>
        {!session.testing ? (
          <Section id="settings-testing" title="Testing">
            <Row
              lead={
                <Tile>
                  <FlaskConical />
                </Tile>
              }
              title="Test environments"
              detail="Try Briefcase with a test identity in an existing environment."
              wide
            >
              <ButtonLink
                href="https://console.honeycomb.teamofsilicons.com"
                variant="ghost"
                size="sm"
                target="_blank"
                rel="noreferrer"
              >
                Honeycomb
                <ArrowUpRight size={14} strokeWidth={2} aria-hidden="true" />
              </ButtonLink>
              <Button
                variant="secondary"
                size="sm"
                disabled={uploadBusy}
                onClick={() => setTesting(true)}
              >
                Enter
              </Button>
            </Row>
          </Section>
        ) : null}
        <Section
          id="settings-storage"
          title="Your own storage"
          description="Keep this organisation's files in your own S3 bucket. An owner or authorised admin can set it up; Briefcase assumes your AWS role, so never enter AWS access keys or IAM secrets here."
        >
          <RowBody plain>
            <form onSubmit={save} className={styles.storageForm}>
              <fieldset disabled={locked} className={styles.storageFields}>
                <legend className="sr-only">S3 configuration</legend>
                <Input
                  label="Bucket name"
                  required
                  minLength={3}
                  maxLength={63}
                  value={configuration.bucket_name}
                  onChange={(event) =>
                    change('bucket_name', event.target.value)
                  }
                  autoComplete="off"
                  placeholder="organisation-files"
                />
                <Input
                  label="AWS region"
                  required
                  maxLength={64}
                  value={configuration.region}
                  onChange={(event) => change('region', event.target.value)}
                  autoComplete="off"
                  placeholder="ap-south-1"
                />
                <Input
                  label="AWS account ID"
                  required
                  pattern="[0-9]{12}"
                  inputMode="numeric"
                  maxLength={12}
                  value={configuration.aws_account_id}
                  onChange={(event) =>
                    change('aws_account_id', event.target.value)
                  }
                  autoComplete="off"
                  placeholder="12-digit account ID"
                />
                <Input
                  label="Bucket prefix"
                  required
                  maxLength={512}
                  value={configuration.prefix}
                  onChange={(event) => change('prefix', event.target.value)}
                  autoComplete="off"
                />
                <div className={styles.full}>
                  <Input
                    label="IAM role ARN"
                    required
                    maxLength={2048}
                    value={configuration.role_arn}
                    onChange={(event) => change('role_arn', event.target.value)}
                    autoComplete="off"
                    placeholder="arn:aws:iam::123456789012:role/briefcase"
                  />
                </div>
                <div className={styles.full}>
                  <Select
                    label="Encryption"
                    value={configuration.encryption_mode}
                    disabled={locked}
                    options={[
                      { value: 'sse_s3', label: 'S3-managed keys (SSE-S3)' },
                      { value: 'sse_kms', label: 'KMS key (SSE-KMS)' },
                    ]}
                    onValueChange={(value) => {
                      if (value === 'sse_s3' || value === 'sse_kms')
                        change('encryption_mode', value);
                    }}
                  />
                </div>
                {configuration.encryption_mode === 'sse_kms' ? (
                  <div className={styles.full}>
                    <Input
                      label="KMS key ARN"
                      required
                      maxLength={2048}
                      value={configuration.kms_key_arn || ''}
                      onChange={(event) =>
                        change('kms_key_arn', event.target.value)
                      }
                      autoComplete="off"
                      description="Use a key in the bucket’s account and region."
                    />
                  </div>
                ) : null}
              </fieldset>
              <Note>
                Saving writes, reads, updates and deletes a temporary probe
                object. The bucket is used only after every check and the
                cleanup pass; new versions go there, and existing versions stay
                where they are.
              </Note>
              {error ? (
                <Alert tone="danger" title="The bucket was not set up">
                  {error}
                </Alert>
              ) : null}
              {uncertain ? (
                <Alert tone="warning" title="The result is not confirmed">
                  Retry the same configuration to recover its outcome. Keep this
                  page open: the unchanged request is kept here.
                </Alert>
              ) : null}
              {result ? (
                <Alert
                  tone={result.status === 'configured' ? 'success' : 'danger'}
                  title={
                    result.status === 'configured'
                      ? 'S3 bucket configured'
                      : 'Validation failed'
                  }
                >
                  {result.status === 'failed'
                    ? 'The previous storage configuration stays selected. ' +
                      (result.failure_reason
                        ? `Reason: ${result.failure_reason}. `
                        : '')
                    : ''}
                  Checked {new Date(result.tested_at).toLocaleString()}.
                </Alert>
              ) : null}
              <div className={styles.storageActions}>
                {operation ? (
                  <span className={styles.operation}>
                    Operation <span className="mono">{operation}</span>
                  </span>
                ) : (
                  <span />
                )}
                <Button
                  type="submit"
                  size="sm"
                  loading={busy}
                  disabled={busy || result?.status === 'configured'}
                >
                  {uncertain
                    ? 'Retry Same Configuration'
                    : result?.status === 'failed'
                      ? 'Validate Again'
                      : result?.status === 'configured'
                        ? 'Bucket Configured'
                        : 'Validate and Use Bucket'}
                </Button>
              </div>
            </form>
          </RowBody>
        </Section>
      </Page>
      <TestingEnvironments
        session={session}
        open={testing}
        onOpenChange={setTesting}
        onUnauthorized={onUnauthorized}
      />
    </>
  );
}
