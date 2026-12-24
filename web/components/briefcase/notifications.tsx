'use client';

/**
 * Notifications, as the account site draws Activity: the page bar with its buttons, one line on what is here, then a
 * section per day (an h2 over a boxed list), each notification a row that opens the file it is about. The sidebar's
 * Notifications row carries the unread count.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  CheckCheck,
  KeyRound,
  MessageCircleQuestion,
  RefreshCw,
  ShieldOff,
} from 'lucide-react';
import { Alert } from '@teamofsilicons/silicon-ui/alert';
import { Badge } from '@teamofsilicons/silicon-ui/badge';
import { Button } from '@teamofsilicons/silicon-ui/button';
import { EmptyState } from '@teamofsilicons/silicon-ui/empty-state';
import { Skeleton } from '@teamofsilicons/silicon-ui/skeleton';
import { api, ApiError, type Entry } from '@/lib/api';
import {
  Lead,
  Page,
  PageBar,
  Row,
  RowLink,
  Section,
  Tile,
} from '@/components/shell/page';
import { fileLocation } from '@/lib/file-location';
import { ACCESS_WORDS } from './file-page';
import styles from './workspace.module.css';

type Notice = {
  id: string;
  kind:
    | 'access_granted'
    | 'access_revoked'
    | 'access_requested'
    | 'access_request_decided';
  read: boolean;
  actor: { type: string; id: string } | null;
  subject: { entry_id: string; name: string; path: string } | null;
  access: string[] | null;
  decision: 'approved' | 'denied' | null;
  created_at: string;
};
type Inbox = { items: Notice[]; unread_count: number };
const LABELS = {
  access_granted: 'Access granted',
  access_revoked: 'Access removed',
  access_requested: 'Access requested',
  access_request_decided: 'Request decided',
};
const ICONS = {
  access_granted: KeyRound,
  access_revoked: ShieldOff,
  access_requested: MessageCircleQuestion,
  access_request_decided: CheckCheck,
};

/** The inbox: loaded on start and again whenever the window comes back into focus. */
export function useInbox(onUnauthorized: () => void) {
  const [inbox, setInbox] = useState<Inbox>({ items: [], unread_count: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const report = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      setError(
        error instanceof Error
          ? error.message
          : 'The inbox could not be loaded.',
      );
    },
    [onUnauthorized],
  );
  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setInbox(await api<Inbox>('/notifications'));
    } catch (error) {
      report(error);
    } finally {
      setLoading(false);
    }
  }, [report]);
  const markAllRead = useCallback(async () => {
    setWorking(true);
    try {
      setInbox(await api<Inbox>('/notifications/read', 'POST'));
    } catch (error) {
      report(error);
    } finally {
      setWorking(false);
    }
  }, [report]);
  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- Initialize the external inbox request and synchronize it again on window focus.
    void refresh();
    const focus = () => {
      void refresh();
    };
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [refresh]);
  return { inbox, loading, error, working, refresh, markAllRead, report };
}

export type InboxState = ReturnType<typeof useInbox>;

function day(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}

function time(value: string) {
  return new Date(value).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function NotificationsPage({
  org,
  state,
  onEntry,
}: {
  org: string;
  state: InboxState;
  onEntry: (entry: Entry) => void;
}) {
  const { inbox, loading, error, working, refresh, markAllRead, report } =
    state;
  const days = new Map<string, Notice[]>();
  for (const notice of inbox.items) {
    const key = day(notice.created_at);
    days.set(key, [...(days.get(key) ?? []), notice]);
  }
  async function open(notice: Notice) {
    try {
      onEntry(await api<Entry>('/entries/' + notice.subject!.entry_id));
    } catch (error) {
      report(error);
    }
  }
  return (
    <>
      <PageBar
        title="Notifications"
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={loading}
              aria-label="Refresh"
              onClick={() => void refresh()}
            >
              <RefreshCw size={16} strokeWidth={2} aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={working || !inbox.unread_count}
              onClick={() => void markAllRead()}
            >
              Mark All as Read
            </Button>
          </>
        }
      />
      <Page>
        <Lead>
          Who shared files with you, removed access or asked for it, newest
          first. Your latest 20 are here
          {inbox.unread_count ? ` · ${inbox.unread_count} unread` : ''}.
        </Lead>
        {error ? (
          <div className={styles.alert}>
            <Alert tone="danger" title="Notifications are not loading">
              {error}
            </Alert>
          </div>
        ) : null}
        {loading && !inbox.items.length ? (
          <div className={styles.alert}>
            <Skeleton label="Loading notifications" lines={4} avatar />
          </div>
        ) : null}
        {!loading && !error && !inbox.items.length ? (
          <div className={styles.empty}>
            <EmptyState
              icon={<KeyRound size={20} strokeWidth={2} />}
              title="No notifications yet"
              description="When someone shares a file with you or asks for access, it shows up here."
            />
          </div>
        ) : null}
        {[...days].map(([label, notices], index) => (
          <Section key={label} id={'day-' + index} title={label}>
            {notices.map((notice) => {
              const Icon = ICONS[notice.kind];
              const title =
                LABELS[notice.kind] +
                (notice.decision ? ': ' + notice.decision : '');
              const detail = [
                notice.subject?.name,
                notice.actor ? notice.actor.type + ':' + notice.actor.id : '',
                notice.access?.length
                  ? notice.access
                      .map((value) => ACCESS_WORDS[value] || value)
                      .join(', ')
                  : '',
              ]
                .filter(Boolean)
                .join(' · ');
              const end = (
                <>
                  {!notice.read ? (
                    <Badge size="sm" tone="info">
                      New
                    </Badge>
                  ) : null}
                  <time className={styles.time} dateTime={notice.created_at}>
                    {time(notice.created_at)}
                  </time>
                </>
              );
              const lead = (
                <Tile>
                  <Icon />
                </Tile>
              );
              return notice.subject ? (
                <RowLink
                  key={notice.id}
                  href={fileLocation(org, notice.subject.path)}
                  onOpen={() => void open(notice)}
                  lead={lead}
                  title={title}
                  detail={detail}
                  end={end}
                />
              ) : (
                <Row key={notice.id} lead={lead} title={title} detail={detail}>
                  {end}
                </Row>
              );
            })}
          </Section>
        ))}
      </Page>
    </>
  );
}
