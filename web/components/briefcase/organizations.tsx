"use client";
import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, Plus, RotateCcw, ShieldCheck, ShieldOff, UserRoundPlus, UserRoundX, UsersRound, X } from "lucide-react";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { ActionItem, LinkItem, Row, Section, SectionSkeleton, Tile } from "@/components/foundation/page/rows";
import { LoadFailed } from "@/components/foundation/feedback/load-failed";
import { AccountMenuItem, AccountMenuSeparator } from "@teamofsilicons/silicon-ui/account-menu";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { Input } from "@teamofsilicons/silicon-ui/input";
import { SearchField } from "@teamofsilicons/silicon-ui/search-field";
import { Select } from "@teamofsilicons/silicon-ui/select";
import { Checkbox } from "@teamofsilicons/silicon-ui/checkbox";
import { Dialog, DialogContent } from "@teamofsilicons/silicon-ui/dialog";
import { HoldToConfirm } from "@teamofsilicons/silicon-ui/hold-to-confirm";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@teamofsilicons/silicon-ui/tabs";
import { api } from "@/lib/client/api";
import { useSessionView } from "@/lib/client/session";
import { plural } from "@/lib/format";
import { notify } from "@/lib/notify";
import { message } from "@/lib/briefcase/types";
import { canManageAdmin, canManageTeam, memberRole, type Member, type OrganizationDetail, type Team } from "@/lib/briefcase/organizations";
import { addAccount } from "@/lib/client/accounts";
import { Start } from "@/components/foundation/page/start";
import organizationsArt from "./art/organizations.webp";
import { SignedInAccounts } from "./account-list";
import { useOrganizations } from "./organizations-query";
import { PersonAvatar, usePerson } from "./person-label";
import { RowMenu } from "./row-menu";
import menuStyles from "./entry-actions.module.css";
import styles from "./organizations.module.css";

/** A list this short is read, not searched. */
const FEW = 8;
const icon = { size: 16, strokeWidth: 2, "aria-hidden": true } as const;
/** A member's photo: a saved contact's, or their initials. */
const MemberPhoto = ({ member }: { member: Member }) => { const known = usePerson(member); return <PersonAvatar person={{ ...known, id: member.id, display_name: member.display_name }} />; };

const ORGANIZATIONS_SITE = "https://organizations.teamofsilicons.com/";

/** Your organizations, or what to do when this account has none; each action is on the page once. */
export function OrganizationsHome() {
  const query = useOrganizations();
  const mine = query.data?.organizations ?? [];
  return <>
    <PageBar title="Organizations" actions={mine.length ? <Button variant="secondary" size="sm" onClick={addAccount}><UserRoundPlus size={16} strokeWidth={2} aria-hidden="true" />Add Work Account</Button> : undefined} />
    <Page>
      {query.error ? <LoadFailed error={query.error} what="your organizations" retry={query.refetch} />
        : query.isPending ? <SectionSkeleton rows={1} label="Loading your organizations" />
        : mine.length ? (
          <Section id="organizations" label="Your organizations">
            {mine.map(org => (
              <LinkItem key={org.org_id} href={`/organizations/${encodeURIComponent(org.org_id)}`} lead={<Tile><Building2 size={16} strokeWidth={2} /></Tile>} title={org.name} detail={[`@${org.org_id}`, plural(org.member_count, "member"), org.team_count ? plural(org.team_count, "team") : ""].filter(Boolean).join(" · ")} end={<span className={styles.muted}>{org.capabilities.owner ? "Owner" : org.capabilities.admin ? "Admin" : "Member"}</span>} />
            ))}
          </Section>
        ) : (
          <Start image={organizationsArt} title="Bring your team into Briefcase" description="This is your personal account. Use a work account to share files with your team."
            note={<>No organization yet? <a href={ORGANIZATIONS_SITE} target="_blank" rel="noreferrer">Create or join one</a></>}>
            <Button size="sm" onClick={addAccount}>Add Work Account</Button>
          </Start>
        )}
      <SignedInAccounts />
    </Page>
  </>;
}

type Action = (body: Record<string, unknown>, success?: string) => Promise<boolean>;
export function OrganizationWorkspace({ organization }: { organization: string }) {
  const session = useSessionView();
  const cache = useQueryClient();
  const endpoint = `/v1/organizations/${encodeURIComponent(organization)}`;
  const query = useQuery({ queryKey: ["organization", session.account?.uuid, organization], queryFn: () => api.get<OrganizationDetail>(endpoint), refetchInterval: 30_000 });
  const [tab, setTab] = useState("people");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const pending = useRef<{ fingerprint: string; key: string } | null>(null);
  const action: Action = async (body, success = "Organization updated") => {
    if (busy) return false;
    const fingerprint = JSON.stringify(body);
    if (pending.current?.fingerprint !== fingerprint) pending.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true); setFailure("");
    try {
      await api.post(endpoint + "/actions", body, { idempotencyKey: pending.current.key });
      pending.current = null;
      await Promise.all([cache.invalidateQueries({ queryKey: ["organization"] }), cache.invalidateQueries({ queryKey: ["organizations"] }), cache.invalidateQueries({ queryKey: ["files"] })]);
      notify.success(success); return true;
    } catch (error) { setFailure(message(error)); notify.error(error); return false; }
    finally { setBusy(false); }
  };
  const trail = [{ href: "/organizations", label: "Organizations" }];
  if (query.error) return <>
    <PageBar trail={trail} title="Organization" />
    <Page><LoadFailed error={query.error} what="this organization" retry={query.refetch}>
      {query.error.status === 403 || query.error.status === 404 ? <Button variant="ghost" size="sm" onClick={addAccount}>Choose Another Account</Button> : null}
    </LoadFailed></Page>
  </>;
  if (!query.data) return <>
    <PageBar trail={trail} title="Organization" />
    <Page><SectionSkeleton rows={3} label="Opening your organization" /></Page>
  </>;
  const detail = query.data;
  return <>
    <PageBar trail={trail} title={detail.org.name} />
    <Page>
      <p className={styles.lead}>@{detail.org.org_id} · {detail.capabilities.owner ? "Owner" : detail.capabilities.admin ? "Admin" : "Member"} · <Link href="/files">Your work files</Link></p>
      <Tabs value={tab} onValueChange={value => { setTab(value); setFailure(""); }} className={styles.tabs}>
        <div className={styles.tabBar}>
          <TabsList aria-label="Organization sections">
            <TabsTrigger value="people">People</TabsTrigger>
            <TabsTrigger value="teams">Teams</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
          {tab === "people" && detail.capabilities.admin ? <Button size="sm" onClick={() => setAdding(true)}><Plus size={16} strokeWidth={2} aria-hidden="true" />Invite</Button>
            : tab === "teams" && detail.capabilities.team_structure ? <Button size="sm" onClick={() => setAdding(true)}><Plus size={16} strokeWidth={2} aria-hidden="true" />Create a Team</Button> : null}
        </div>
        {failure ? <Alert tone="danger" title="That didn’t work" onDismiss={() => setFailure("")}>{failure}</Alert> : null}
        <TabsContent value="people" forceMount className={styles.panel}><People detail={detail} action={action} busy={busy} inviting={adding && tab === "people"} setInviting={setAdding} /></TabsContent>
        <TabsContent value="teams" forceMount className={styles.panel}><Teams detail={detail} action={action} busy={busy} creating={adding && tab === "teams"} setCreating={setAdding} /></TabsContent>
        <TabsContent value="settings" forceMount className={styles.panel}><OrganizationSettings key={detail.org.org_id} detail={detail} action={action} busy={busy} /></TabsContent>
      </Tabs>
    </Page>
  </>;
}

function People({ detail, action, busy, inviting, setInviting }: { detail: OrganizationDetail; action: Action; busy: boolean; inviting: boolean; setInviting: (open: boolean) => void }) {
  const [search, setSearch] = useState("");
  const [target, setTarget] = useState("");
  const [handle, setHandle] = useState("");
  const [team, setTeam] = useState("none");
  const [removing, setRemoving] = useState<Member | null>(null);
  const caps = detail.capabilities;
  const members = detail.members.filter(member => !member.removed_at && `${member.id} ${member.display_name}`.toLowerCase().includes(search.toLowerCase()));
  const invites = detail.invites.filter(invite => invite.status === "pending");
  async function invite(event: FormEvent) {
    event.preventDefault();
    if (await action({ action: "invite", target: target.trim(), handle: handle.trim(), teams: team === "none" ? [] : [team] }, "Invitation sent")) { setInviting(false); setTarget(""); setHandle(""); }
  }
  const removingName = removing ? removing.display_name || removing.id : "";
  return <section className={styles.section}>
    {detail.members.length > FEW ? <div className={styles.find}><SearchField hideLabel label="Find a member" placeholder="Name or ID" value={search} onValueChange={setSearch} /></div> : null}
    {members.length ? (
      <Section id="members" label="Members">
        {members.map(member => {
          const name = member.display_name || member.id;
          const manages = canManageAdmin(caps, member);
          const removable = caps.admin && !member.owner && (!(member.admin || member.effective_admin) || manages);
          const delegates = caps.owner && member.admin && !member.owner;
          return (
            <Row key={member.uuid} lead={<MemberPhoto member={member} />} title={name} detail={member.id}>
              <span className={styles.muted}>{memberRole(member)}</span>
              {manages || delegates || removable ? <RowMenu name={name}>
                {manages ? <AccountMenuItem icon={member.admin ? <ShieldOff {...icon} /> : <ShieldCheck {...icon} />} onClick={() => void action({ action: "admin_set", member: member.uuid, admin: !member.admin }, member.admin ? "No longer an admin" : "Made an admin")}>{member.admin ? "Remove as admin" : "Make admin"}</AccountMenuItem> : null}
                {delegates ? <AccountMenuItem icon={<UsersRound {...icon} />} onClick={() => void action({ action: "admin_set", member: member.uuid, admin: true, manage_admins: !member.manage_admins }, "Admin permissions updated")}>{member.manage_admins ? "Stop managing admins" : "Let them manage admins"}</AccountMenuItem> : null}
                {removable && (manages || delegates) ? <AccountMenuSeparator /> : null}
                {removable ? <AccountMenuItem className={menuStyles.danger} icon={<UserRoundX {...icon} />} onClick={() => setRemoving(member)}>Remove from organization</AccountMenuItem> : null}
              </RowMenu> : caps.admin ? <span className={styles.noMenu} /> : null}
            </Row>
          );
        })}
      </Section>
    ) : <p className={styles.muted}>We can’t find anyone with that name.</p>}
    <Dialog open={!!removing} onOpenChange={open => { if (!open) setRemoving(null); }}>
      <DialogContent title={`Remove ${removingName}?`} description={`They’ll lose the files shared with ${detail.org.name} and its teams. They keep files shared with them by name.`}>
        <div className={styles.dialogActions}>
          <Button variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
          <Button variant="danger" loading={busy} onClick={() => { if (removing) void action({ action: "member_remove", member: removing.uuid }, "Member removed").then(ok => { if (ok) setRemoving(null); }); }}>Remove Member</Button>
        </div>
      </DialogContent>
    </Dialog>
    {invites.length ? <Section id="invitations" title="Pending invitations">
      {invites.map(invite => <Row key={invite.id} lead={<Tile><UserRoundPlus size={16} strokeWidth={2} /></Tile>} title={invite.target} detail={`${invite.handle} · expires ${new Date(invite.expires_at * 1000).toLocaleDateString()}`}>
        {caps.admin ? <RowMenu name={invite.target}>
          <AccountMenuItem icon={<RotateCcw {...icon} />} onClick={() => void action({ action: "invite_resend", invite: invite.id }, "Invitation resent")}>Resend</AccountMenuItem>
          <AccountMenuItem className={menuStyles.danger} icon={<X {...icon} />} onClick={() => void action({ action: "invite_cancel", invite: invite.id }, "Invitation cancelled")}>Cancel invitation</AccountMenuItem>
        </RowMenu> : null}
      </Row>)}
    </Section> : null}
    <Dialog open={inviting} onOpenChange={setInviting}><DialogContent title="Invite a Member" description="We’ll invite them to make a work account here."><form className={styles.form} onSubmit={invite}><Input label="Email or ID" value={target} onChange={event => setTarget(event.target.value)} required /><Input label="Work username" description={`Their name in ${detail.org.org_id}.`} value={handle} onChange={event => setHandle(event.target.value)} pattern="[a-z0-9_-]+" required /><Select label="Add to a team" value={team} onValueChange={setTeam} options={[{ value: "none", label: "No team yet" }, ...detail.teams.map(team => ({ value: team.id, label: team.name }))]} /><div className={styles.dialogActions}><Button type="button" variant="ghost" onClick={() => setInviting(false)}>Cancel</Button><Button type="submit" loading={busy}>Send Invitation</Button></div></form></DialogContent></Dialog>
  </section>;
}

function Teams({ detail, action, busy, creating, setCreating }: { detail: OrganizationDetail; action: Action; busy: boolean; creating: boolean; setCreating: (open: boolean) => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const team = detail.teams.find(team => team.id === selected);
  async function create(event: FormEvent) { event.preventDefault(); if (await action({ action: "team_create", name: name.trim(), description: description.trim() }, "Team created")) { setCreating(false); setName(""); setDescription(""); } }
  return <section className={styles.section}>
    {detail.teams.length ? <Section id="teams" label="Teams">
      {detail.teams.map(team => <ActionItem key={team.id} onClick={() => setSelected(team.id)} lead={<Tile><UsersRound size={16} strokeWidth={2} /></Tile>} title={team.name}
        detail={[plural(team.members.length, "member"), team.description].filter(Boolean).join(" · ")} end={team.admin_team ? <span className={styles.muted}>Admin team</span> : null} />)}
    </Section> : <Start as="empty" image={organizationsArt} title="A place for every team" description={detail.capabilities.team_structure ? "Make a team, add people, and share files with all of them at once." : "When you join a team, you’ll see it here."} />}
    <Dialog open={creating} onOpenChange={setCreating}><DialogContent title="Create a Team" description="Share files with everyone in it at once."><form className={styles.form} onSubmit={create}><Input label="Team name" placeholder="Design, Engineering, Operations…" value={name} onChange={event => setName(event.target.value)} required maxLength={160} /><Input label="Description" value={description} onChange={event => setDescription(event.target.value)} maxLength={4000} /><div className={styles.dialogActions}><Button type="button" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button><Button type="submit" loading={busy}>Create Team</Button></div></form></DialogContent></Dialog>
    {team && <Dialog open onOpenChange={open => { if (!open) setSelected(null); }}><DialogContent className={styles.wide} title={team.name} description="Who’s in the team, and what they can do."><TeamEditor key={team.id} team={team} detail={detail} action={action} busy={busy} onDeleted={() => setSelected(null)} /></DialogContent></Dialog>}
  </section>;
}

function TeamEditor({ team, detail, action, busy, onDeleted }: { team: Team; detail: OrganizationDetail; action: Action; busy: boolean; onDeleted: () => void }) {
  const [member, setMember] = useState("");
  const [name, setName] = useState(team.name);
  const [description, setDescription] = useState(team.description || "");
  const [extraApps, setExtraApps] = useState(team.settings.extra_apps.join(", "));
  const [excludedApps, setExcludedApps] = useState(team.settings.excluded_apps.join(", "));
  const caps = detail.capabilities;
  const canMembers = canManageTeam(caps, team, "members") && (!team.admin_team || caps.manage_admins);
  const canAdmins = canManageTeam(caps, team, "admins");
  const available = detail.members.filter(member => !member.removed_at && !team.members.includes(member.uuid) && (!team.admin_team || canManageAdmin(caps, member)));
  return <div className={styles.form}>
    {caps.team_structure && <form className={styles.form} onSubmit={event => { event.preventDefault(); void action({ action: "team_update", team: team.id, name: name.trim(), description: description.trim() }, "Team updated"); }}><div className={styles.fields}><Input label="Team name" value={name} onChange={event => setName(event.target.value)} required /><Input label="Description" value={description} onChange={event => setDescription(event.target.value)} /></div><div className={styles.formEnd}><Button type="submit" variant="secondary" size="sm" loading={busy}>Save Team Details</Button></div></form>}
    <Section id="team-members" title="Members">
      {detail.members.filter(member => !member.removed_at && team.members.includes(member.uuid)).map(member => {
        const name = member.display_name || member.id, leads = team.admins.includes(member.uuid);
        const removable = canMembers && (!team.admin_team || canManageAdmin(caps, member));
        return <Row key={member.uuid} lead={<MemberPhoto member={member} />} title={name} detail={member.id}>
          {leads ? <span className={styles.muted}>Team admin</span> : null}
          {canAdmins || removable ? <RowMenu name={name}>
            {canAdmins ? <AccountMenuItem icon={leads ? <ShieldOff {...icon} /> : <ShieldCheck {...icon} />} onClick={() => void action({ action: "team_admin_set", team: team.id, member: member.uuid, admin: !leads }, "Team admin updated")}>{leads ? "Remove as team admin" : "Make team admin"}</AccountMenuItem> : null}
            {removable ? <AccountMenuItem className={menuStyles.danger} icon={<UserRoundX {...icon} />} onClick={() => void action({ action: "team_member_remove", team: team.id, member: member.uuid }, "Removed from team")}>Remove from team</AccountMenuItem> : null}
          </RowMenu> : null}
        </Row>;
      })}
    </Section>
    {!team.members.length ? <p className={styles.muted}>No one is in this team yet.</p> : null}
    {canMembers && available.length > 0 && <form className={styles.form} onSubmit={event => { event.preventDefault(); if (member) void action({ action: "team_member_add", team: team.id, member }, "Added to team").then(ok => { if (ok) setMember(""); }); }}><Select label="Add an organization member" value={member} onValueChange={setMember} options={available.map(member => ({ value: member.uuid, label: `${member.display_name || member.id} · ${member.id}` }))} /><div className={styles.formEnd}><Button type="submit" size="sm" disabled={!member} loading={busy}>Add to Team</Button></div></form>}
    {caps.team_settings && caps.manage_admins && <Checkbox label="Admin team" description="Makes everyone in this team an admin of the organization." checked={team.admin_team} disabled={busy} onCheckedChange={value => void action({ action: "team_update", team: team.id, admin_team: value === true }, "Admin team setting updated")} />}
    {canManageTeam(caps, team, "settings") && <form className={styles.form} onSubmit={event => { event.preventDefault(); void action({ action: "policy_update", scope: "team", team: team.id, settings: { ...team.settings, extra_apps: caps.team_settings ? extraApps.split(/[\s,]+/).filter(Boolean) : team.settings.extra_apps, excluded_apps: excludedApps.split(/[\s,]+/).filter(Boolean) } }, "Team app access updated"); }}><h3 className={styles.subTitle}>Team app access</h3><p className={styles.muted}>{caps.team_settings ? "Choose which apps this team can use. A blocked app stays blocked, even if another team allows it." : "You can block apps for this team. Only an organization admin can unblock them."}</p>{caps.team_settings && <Input label="Allowed apps" value={extraApps} onChange={event => setExtraApps(event.target.value)} placeholder="briefcase, write" />}<Input label="Blocked apps" value={excludedApps} onChange={event => setExcludedApps(event.target.value)} placeholder="App IDs, separated by commas" /><div className={styles.formEnd}><Button type="submit" variant="secondary" size="sm" loading={busy}>Save Team App Access</Button></div></form>}
    <p className={styles.muted}>If you remove someone, they lose the files shared with this team. They keep files shared with them by name.</p>
    {caps.team_structure && (!team.admin_team || caps.manage_admins) && <HoldToConfirm label="Hold to delete team" tone="danger" disabled={busy} onConfirm={() => { void action({ action: "team_delete", team: team.id }, "Team deleted").then(ok => { if (ok) onDeleted(); }); }} />}
  </div>;
}

function OrganizationSettings({ detail, action, busy }: { detail: OrganizationDetail; action: Action; busy: boolean }) {
  const [name, setName] = useState(detail.org.name);
  const [mode, setMode] = useState(detail.org.settings.mode);
  const [apps, setApps] = useState(detail.org.settings.apps.join(", "));
  const caps = detail.capabilities;
  return <section className={styles.section}>
    <div className={styles.cards}><form data-sq="surface" className={styles.card} onSubmit={event => { event.preventDefault(); void action({ action: "update", name: name.trim() }, "Organization renamed"); }}><h3>Identity</h3><Input label="Organization name" value={name} onChange={event => setName(event.target.value)} required disabled={!caps.admin} /><p className={styles.muted}>Permanent ID: @{detail.org.org_id}</p>{caps.admin && <div className={styles.formEnd}><Button type="submit" size="sm" loading={busy}>Save Name</Button></div>}</form>
    <div data-sq="surface" className={styles.card}><h3>Admins can manage teams</h3><p>Choose what admins can do with teams. This doesn’t change what team admins can do.</p>{(["enabled", "structure", "members", "admins", "settings"] as const).map(key => <Checkbox key={key} label={{ enabled: "Allow team management", structure: "Create, rename, and delete teams", members: "Add and remove team members", admins: "Choose team admins", settings: "Change team settings" }[key]} checked={detail.org.admin_team_permissions[key]} disabled={busy || !caps.owner || (key !== "enabled" && !detail.org.admin_team_permissions.enabled)} onCheckedChange={value => void action({ action: "update", admin_team_permissions: { ...detail.org.admin_team_permissions, [key]: value === true } }, "Team permissions updated")} />)}</div></div>
    {caps.admin && <form data-sq="surface" className={styles.card} onSubmit={event => { event.preventDefault(); void action({ action: "policy_update", scope: "org", settings: { ...detail.org.settings, mode, apps: apps.split(/[\s,]+/).filter(Boolean) } }, "App access updated"); }}><h3>App access</h3><p>Choose which apps people here can use. Teams can block more.</p><div className={styles.fields}><Select label="Which apps" value={mode} onValueChange={value => setMode(value as typeof mode)} options={[{ value: "everywhere", label: "All apps" }, { value: "only", label: "Only the apps listed" }, { value: "except", label: "All apps except the ones listed" }]} /><Input label="App IDs, separated by commas" placeholder="briefcase, silicon-write" value={apps} disabled={mode === "everywhere"} onChange={event => setApps(event.target.value)} /></div><div className={styles.formEnd}><Button type="submit" size="sm" loading={busy}>Save App Access</Button></div></form>}
  </section>;
}
