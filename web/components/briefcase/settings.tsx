"use client";

/**
 * Settings: storage, sharing and help. What is used is two cards with a picture; what can be changed is rows on a soft
 * fill. A form opens from its row, in a dialog, so the page stays as long as what it says.
 */
import { useState, type ReactNode } from "react";
import type { StaticImageData } from "next/image";
import { useQuery } from "@tanstack/react-query";
import { Bucket, Flag } from "kubai-icons-react/duotone";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import { Badge } from "@teamofsilicons/silicon-ui/badge";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { Input } from "@teamofsilicons/silicon-ui/input";
import { Dialog, DialogContent } from "@teamofsilicons/silicon-ui/dialog";
import { Textarea } from "@teamofsilicons/silicon-ui/textarea";
import { Select } from "@teamofsilicons/silicon-ui/select";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import driveArt from "./art/drive.webp";
import uploadArt from "./art/upload.webp";
import { SharingSettings, useIncomingShares } from "./share-review";
import { siliconTrail } from "./silicon-trail";
import { Row, Section, SettingIcon } from "@/components/foundation/page/rows";
import { SkeletonBlock } from "@/components/foundation/feedback/skeleton-block";
import { LoadFailed, LoadNote } from "@/components/foundation/feedback/load-failed";
import { api } from "@/lib/client/api";
import { DOCS_URL } from "@/lib/endpoints";
import { notify } from "@/lib/notify";
import { message, size, type Drive, type Usage } from "@/lib/briefcase/types";
import styles from "./settings.module.css";

/** One measure and its picture. The measure is what is read, so its name is the quieter of the two. */
const Measure = ({ name, image, note, children }: { name: string; image: StaticImageData; note?: string; children: ReactNode }) => (
  <li data-sq="surface" className={styles.card}>
    <div className={styles.words}>
      <p className={styles.name}>{name}</p>
      <p className={styles.value}>{children}</p>
      {note ? <p className={styles.name}>{note}</p> : null}
    </div>
    {/* eslint-disable-next-line @next/next/no-img-element -- a small local picture */}
    <img src={image.src} width={image.width} height={image.height} alt="" className={styles.art} />
  </li>
);
const time = (value: string) => new Date(value).toLocaleTimeString(undefined, { timeStyle: "short" });

export function Settings({ chosen }: { chosen?: Drive }) {
  const drive = chosen?.owner.uuid ?? "";
  const [open, setOpen] = useState<"storage" | "report" | null>(null);
  const show = (which: typeof open) => { setFailure(""); setOpen(which); };
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [report, setReport] = useState("");
  const [bucket, setBucket] = useState({ bucket_name: "", region: "us-east-1", role_arn: "", prefix: "briefcase", aws_account_id: "", encryption_mode: "sse_s3", kms_key_arn: "" });
  const usage = useQuery({ queryKey: ["usage", drive], queryFn: () => api.get<Usage>("/v1/usage", { query: { drive } }), enabled: !!drive });
  const { rule } = useIncomingShares(drive);
  async function act(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    setFailure("");
    try { await work(); notify.success(success); setOpen(null); }
    catch (error) { setFailure(message(error)); }
    finally { setBusy(false); }
  }
  const uploads = usage.data?.daily_uploads;
  const percent = uploads?.limit_bytes ? Math.min(100, Math.round((uploads.used_bytes / uploads.limit_bytes) * 100)) : 0;

  // Neither part came: one problem, so it is said once.
  if (usage.error && rule.error && !usage.data && !rule.data) return <>
    <PageBar title="Settings" trail={siliconTrail(chosen)} />
    <Page><LoadFailed error={usage.error} what="your settings" retry={() => Promise.all([usage.refetch(), rule.refetch()])} /></Page>
  </>;

  return <>
    <PageBar title="Settings" trail={siliconTrail(chosen)} />
    <Page>
      {usage.isPending && drive ? (
        <div className={styles.storage} role="status" aria-busy="true" aria-label="Loading storage">
          <SkeletonBlock width="5rem" height="1.25rem" />
          <div className={styles.cards}><SkeletonBlock height="8rem" radius="var(--radius-container)" /><SkeletonBlock height="8rem" radius="var(--radius-container)" index={1} /></div>
          <SkeletonBlock height="3.75rem" radius="var(--radius-container)" index={2} />
        </div>
      ) : usage.data && uploads ? (
        <section className={styles.storage} aria-labelledby="storage">
          <h2 id="storage">Storage</h2>
          <ul className={styles.cards}>
            {/* No limit on storage has been decided, so this only says what is used. Uploads do have a daily limit. */}
            <Measure name="Used" image={driveArt}>{size(usage.data.storage.used_bytes)}</Measure>
            <Measure name="Uploads today" image={uploadArt} note={`Starts again at ${time(uploads.resets_at)}`}>
              {size(uploads.used_bytes)} <span className={styles.of}>of {size(uploads.limit_bytes)}</span>
              {percent >= 90 ? <> <Badge size="sm" tone="warning">{percent}% used</Badge></> : null}
            </Measure>
          </ul>
          <Section id="bucket" label="S3 bucket" fill>
            <Row lead={<SettingIcon icon={Bucket} />} title="Your own S3 bucket" detail="Save new files in your own Amazon storage."><Button size="sm" variant="secondary" onClick={() => show("storage")}>Connect</Button></Row>
          </Section>
        </section>
      ) : usage.error ? <Section id="storage" title="Storage" fill><LoadNote row error={usage.error} what="your storage" retry={usage.refetch} /></Section> : null}

      {chosen ? <SharingSettings account={chosen} /> : null}
      <Section id="help" title="Help" fill>
        <Row lead={<SettingIcon icon={Flag} />} title="Report a problem" detail="Tell us what went wrong."><Button size="sm" variant="secondary" onClick={() => show("report")}>Report</Button></Row>
      </Section>
      <Dialog open={open === "storage"} onOpenChange={value => { if (!value) setOpen(null); }}>
        <DialogContent className={styles.wide} title="Connect an S3 Bucket" description="New files will be saved there. Files you already have stay where they are. We’ll check that the bucket works first.">
        <form className={styles.form} onSubmit={event => { event.preventDefault(); void act(async () => { const result = await api.put<{ status: string; failure_reason: string | null }>("/v1/storage/configuration", { ...bucket, drive, kms_key_arn: bucket.encryption_mode === "sse_kms" ? bucket.kms_key_arn : null }); if (result.status !== "configured") throw new Error(result.failure_reason || "We couldn’t use this bucket. New files still go where they went before."); }, "Your bucket is connected"); }}>
          <div className={styles.fields}>
            {([{ key: "bucket_name", label: "Bucket name" }, { key: "region", label: "AWS region" }, { key: "role_arn", label: "Role ARN" }, { key: "prefix", label: "Object prefix" }, { key: "aws_account_id", label: "AWS account ID" }] as const).map(field => <Input key={field.key} label={field.label} required value={bucket[field.key]} onChange={event => setBucket(previous => ({ ...previous, [field.key]: event.target.value }))} />)}
            <Select label="Encryption" value={bucket.encryption_mode} onValueChange={encryption_mode => setBucket(previous => ({ ...previous, encryption_mode }))} options={[{ value: "sse_s3", label: "S3 managed encryption" }, { value: "sse_kms", label: "KMS encryption" }]} />
            {bucket.encryption_mode === "sse_kms" ? <Input label="KMS key ARN" required value={bucket.kms_key_arn} onChange={event => setBucket(previous => ({ ...previous, kms_key_arn: event.target.value }))} /> : null}
          </div>
          <p className={styles.description}>Allow the Briefcase service role in your bucket role’s trust policy, with this drive’s External ID condition. <a href={DOCS_URL} target="_blank" rel="noreferrer">Storage setup instructions</a></p>
          {chosen?.storage_external_id ? <Input label="STS External ID for this drive" readOnly value={chosen.storage_external_id} onFocus={event => event.target.select()} /> : null}
          {failure ? <Alert tone="danger" title="That didn’t work">{failure}</Alert> : null}
          <div className={styles.end}><Button type="button" variant="ghost" onClick={() => setOpen(null)}>Cancel</Button><Button loading={busy} type="submit">Connect Bucket</Button></div>
        </form>
        </DialogContent>
      </Dialog>
      <Dialog open={open === "report"} onOpenChange={value => { if (!value) setOpen(null); }}>
        <DialogContent title="Report a Problem" description="Tell us what happened, and what you expected.">
        <form className={styles.form} onSubmit={event => { event.preventDefault(); void act(() => api.post("/v1/reports", { message: report }, { idempotencyKey: true }), "Thanks. We got your report"); }}>
          <Textarea label="What happened?" rows={5} value={report} onChange={event => setReport(event.target.value)} required />
          {failure ? <Alert tone="danger" title="That didn’t work">{failure}</Alert> : null}
          <div className={styles.end}><Button type="button" variant="ghost" onClick={() => setOpen(null)}>Cancel</Button><Button loading={busy} variant="secondary">Send Report</Button></div>
        </form>
        </DialogContent>
      </Dialog>
    </Page>
  </>;
}
