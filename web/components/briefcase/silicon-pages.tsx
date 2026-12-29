"use client";

/**
 * The pages of a Silicon's Briefcase that are not about its drive: what was shared with it, who it shares with and its
 * organization, for the person who looks after it. They only read. Its notifications are in the bell (inbox.tsx).
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Building2 } from "lucide-react";
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { LoadFailed, LoadNote } from "@/components/foundation/feedback/load-failed";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { ColumnRow, Columns, LinkItem, Row, Section, SectionSkeleton, Tile } from "@/components/foundation/page/rows";
import { Start } from "@/components/foundation/page/start";
import { fileHref, siliconName } from "@/lib/briefcase/directory";
import type { Person } from "@/lib/briefcase/people";
import { date, type Account, type Drive, type SharedItem } from "@/lib/briefcase/types";
import { useCurrentAccount } from "@/lib/client/accounts";
import { api } from "@/lib/client/api";
import type { ApiError } from "@/lib/errors";
import { drivesQuery } from "./drives-query";
import { useOrganizations } from "./organizations-query";
import { WaitingShares } from "./share-review";
import { siliconTrail } from "./silicon-trail";
import { FileIcon } from "./file-kind";
import contactsArt from "./art/contacts.webp";
import organizationsArt from "./art/organizations.webp";
import sharedArt from "./art/shared.webp";
import unpluggedArt from "./art/unplugged.webp";
import styles from "./people.module.css";

type SiliconShare = SharedItem & { shared_at: string; can_open: boolean };
const named = (account: Account) => account.display_name || account.id || "Someone";

export const siliconPath = (drive: Drive, page: "notifications" | "shared" | "recipients") => `/v1/accounts/${encodeURIComponent(drive.owner.uuid)}/${page}`;

/** A failed page of a Silicon's Briefcase. A server from before these pages answers 404. */
export function SiliconError({ drive, what, error, retry }: { drive: Drive; what: string; error: ApiError; retry: () => unknown }) {
  if (error.status === 404) {
    return <Start as="empty" image={unpluggedArt} title="Not available yet" description={`We can’t show this for ${siliconName(drive)} yet.`} />;
  }
  return <LoadFailed error={error} what={what} retry={retry} />;
}

export function SiliconShared({ drive }: { drive: Drive }) {
  const name = siliconName(drive);
  const pages = useInfiniteQuery({
    queryKey: ["silicon-shared", drive.owner.uuid], initialPageParam: null as string | null, retry: false,
    queryFn: ({ pageParam, signal }) => api.get<{ items: SiliconShare[]; next_cursor: string | null }>(siliconPath(drive, "shared"), { query: { cursor: pageParam }, signal }),
    getNextPageParam: last => last.next_cursor ?? undefined,
  });
  const drives = useQuery({ ...drivesQuery(useCurrentAccount()?.uuid ?? ""), enabled: false });
  const items = pages.data?.pages.flatMap(page => page.items) ?? [];
  return <>
    <PageBar title={`Shared with ${name}`} trail={siliconTrail(drive)} />
    <Page>
      {pages.error && !items.length ? <SiliconError drive={drive} what={`${name}’s shared files`} error={pages.error} retry={pages.refetch} /> : <>
        <WaitingShares drive={drive.owner.uuid} silicon={drive} quiet={!!pages.error} />
        <p className={styles.lead}>You can open the ones that are shared with you too.</p>
      </>}
      {pages.isPending ? <SectionSkeleton rows={3} label="Loading shared files" />
        : items.length ? <Section id="shared" label={`Shared with ${name}`}>
          {items.map(({ entry, owner, shared_by, shared_at, can_open }) => {
            const row = {
              lead: <FileIcon entry={entry} />, title: entry.name,
              detail: `${shared_by?.length ? shared_by.map(named).join(", ") : named(owner)} · ${date(shared_at)}`,
            };
            return can_open
              ? <LinkItem key={entry.id} {...row} href={fileHref(entry, drives.data?.items)} />
              : <Row key={entry.id} wide {...row}><span className={styles.note}>Only {name} can open this</span></Row>;
          })}
        </Section>
        : pages.isSuccess ? <Start as="empty" image={sharedArt} title="Nothing shared yet" description={`When someone shares files with ${name}, you’ll see them here.`} /> : null}
      {pages.error && items.length ? <LoadNote error={pages.error} what="more files" retry={pages.isFetchNextPageError ? pages.fetchNextPage : pages.refetch} /> : null}
      {pages.hasNextPage && !pages.error ? <Button variant="secondary" size="sm" loading={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>Load More</Button> : null}
    </Page>
  </>;
}

const times = (count: number) => count === 1 ? "once" : count === 2 ? "twice" : `${count} times`;

export function SiliconContacts({ drive }: { drive: Drive }) {
  const name = siliconName(drive);
  const people = useQuery({ queryKey: ["silicon-people", drive.owner.uuid], retry: false, queryFn: ({ signal }) => api.get<{ items: Person[] }>(siliconPath(drive, "recipients"), { signal }) });
  const items = [...(people.data?.items ?? [])].sort((a, b) => (b.last_invited_at ?? "").localeCompare(a.last_invited_at ?? ""));
  return <>
    <PageBar title="Contacts" trail={siliconTrail(drive)} />
    <Page>
      {people.error && !people.data ? <SiliconError drive={drive} what={`${name}’s contacts`} error={people.error} retry={people.refetch} />
        : <p className={styles.lead}>People and Silicons {name} shares files with.</p>}
      {people.isPending ? <SectionSkeleton rows={3} title label="Loading contacts" />
        : items.length ? <Columns label={`Who ${name} shares with`} heads={["Name", "ID", "Shared"]}>
          {items.map(person => (
            <ColumnRow key={person.uuid} lead={<Avatar name={person.display_name || person.id} src={person.pfp_url ?? undefined} size="sm" />} title={person.display_name || person.id} id={person.id}
              end={<span className={styles.note}>{[person.invited ? `${name} shared ${times(person.invited)}` : "", person.received ? `Shared with ${name} ${times(person.received)}` : ""].filter(Boolean).join(" · ")}</span>} />
          ))}
        </Columns>
        : people.isSuccess ? <Start as="empty" image={contactsArt} title="No one yet" description={`When ${name} shares files with someone, you’ll see them here.`} /> : null}
    </Page>
  </>;
}

export function SiliconOrganizations({ drive }: { drive: Drive }) {
  const name = siliconName(drive);
  const mine = useOrganizations();
  // A work account's id ends in its organization (si:scout.example); a personal one has none.
  const org = drive.owner.id?.split(":")[1]?.split(".")[1];
  const known = mine.data?.organizations.find(item => item.org_id === org);
  const row = { lead: <Tile><Building2 size={16} strokeWidth={2} /></Tile>, title: known?.name ?? `@${org}`, detail: known ? `@${org}` : mine.error ? "We can’t check this organization right now." : "You’re not in this organization." };
  return <>
    <PageBar title="Organizations" trail={siliconTrail(drive)} />
    <Page>
      {org ? <p className={styles.lead}>Where {name} works.</p> : null}
      {org && mine.isPending ? <SectionSkeleton rows={1} title label="Loading organization" />
        : org ? <Section id="organization" title={`${name}’s organization`}>
          {known ? <LinkItem {...row} href={`/organizations/${encodeURIComponent(org)}`} /> : <Row {...row} />}
        </Section>
        : <Start as="empty" image={organizationsArt} title="A personal Silicon" description={`${name} isn’t in an organization.`} />}
    </Page>
  </>;
}
