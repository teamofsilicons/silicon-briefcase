"use client";

/** Designs for Settings to compare: the answer at the end of each row, then three ways of adding pictures to it. */
import { useState, type ReactNode } from "react";
import type { StaticImageData } from "next/image";
import { Bucket, CloudUpload, Flag, HardDrive, Inbox } from "kubai-icons-react/duotone";
import { Button } from "@teamofsilicons/silicon-ui/button";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { Switch } from "@teamofsilicons/silicon-ui/switch";
import { Row, Section, SettingIcon } from "@/components/foundation/page/rows";
import bucketArt from "./bucket.webp";
import bucketSmall from "./bucket-small.webp";
import driveArt from "./drive.webp";
import driveSmall from "./drive-small.webp";
import flagSmall from "./flag-small.webp";
import inboxSmall from "./inbox-small.webp";
import uploadArt from "./upload.webp";
import uploadSmall from "./upload-small.webp";
import styles from "./options.module.css";

type Leads = Record<"used" | "uploads" | "bucket" | "sharing" | "report", ReactNode>;
/* eslint-disable-next-line @next/next/no-img-element -- a small local picture */
const Picture = ({ image, className }: { image: StaticImageData; className: string }) => <img src={image.src} width={image.width} height={image.height} alt="" className={className} />;
const small = (image: StaticImageData) => <Picture image={image} className={styles.small} />;
const ICONS: Leads = { used: <SettingIcon icon={HardDrive} />, uploads: <SettingIcon icon={CloudUpload} />, bucket: <SettingIcon icon={Bucket} />, sharing: <SettingIcon icon={Inbox} />, report: <SettingIcon icon={Flag} /> };
const PICTURES: Leads = { used: small(driveSmall), uploads: small(uploadSmall), bucket: small(bucketSmall), sharing: small(inboxSmall), report: small(flagSmall) };

const Value = ({ children, of }: { children: ReactNode; of?: string }) => <span className={styles.value}>{children}{of ? <span> of {of}</span> : null}</span>;
const Connect = () => <Button size="sm" variant="secondary">Connect</Button>;

const Measures = ({ leads }: { leads: Leads }) => <>
  <Row lead={leads.used} title="Used"><Value>40.9 MB</Value></Row>
  <Row lead={leads.uploads} title="Uploads today" detail="Starts again at 5:30 AM"><Value of="100 GB">0 B</Value></Row>
</>;
const BucketRow = ({ leads }: { leads: Leads }) => <Row lead={leads.bucket} title="Your own S3 bucket" detail="Save new files in your own Amazon storage."><Connect /></Row>;

/** Sharing and Help, the same rows in every design. */
function Rest({ leads }: { leads: Leads }) {
  const [on, setOn] = useState(true);
  return <>
    <Section id="sharing" title="Sharing" fill>
      <Row wrap lead={leads.sharing} title={<span id="review-label">Review shares from new people</span>} detail="New people’s files wait in Shared with me until you say yes."><Switch aria-labelledby="review-label" checked={on} onCheckedChange={setOn} /></Row>
    </Section>
    <Section id="help" title="Help" fill>
      <Row lead={leads.report} title="Report a problem" detail="Tell us what went wrong."><Button size="sm" variant="secondary">Report</Button></Row>
    </Section>
  </>;
}

/** Every row the same: its name, and the answer at its end. */
const Rows = ({ leads }: { leads: Leads }) => <><Section id="storage" title="Storage" fill><Measures leads={leads} /><BucketRow leads={leads} /></Section><Rest leads={leads} /></>;

/** Storage as three cards, each with its picture. */
const Cards = () => <>
  <section className={styles.block} aria-labelledby="storage">
    <h2 id="storage">Storage</h2>
    <ul className={styles.cards}>
      <li data-sq="surface"><Picture image={driveArt} className={styles.art} /><p className={styles.name}>Used</p><Value>40.9 MB</Value></li>
      <li data-sq="surface"><Picture image={uploadArt} className={styles.art} /><p className={styles.name}>Uploads today</p><Value of="100 GB">0 B</Value></li>
      <li data-sq="surface"><Picture image={bucketArt} className={styles.art} /><p className={styles.name}>Your own S3 bucket</p><Connect /></li>
    </ul>
  </section>
  <Rest leads={ICONS} />
</>;

/** One picture, for the one thing there is to set up. The rest stay plain rows. */
const One = () => <>
  <Section id="storage" title="Storage" fill><Measures leads={ICONS} /></Section>
  <section data-sq="surface" className={styles.feature} aria-labelledby="bucket">
    <div><h2 id="bucket">Use your own storage</h2><p>Connect an S3 bucket, and new files are saved in your own Amazon storage.</p><Connect /></div>
    <Picture image={bucketArt} className={styles.featureArt} />
  </section>
  <Rest leads={ICONS} />
</>;

const DESIGNS = [
  { value: "icons", label: "Icons", design: <Rows leads={ICONS} /> },
  { value: "small", label: "Small pictures", design: <Rows leads={PICTURES} /> },
  { value: "cards", label: "Cards", design: <Cards /> },
  { value: "one", label: "One picture", design: <One /> },
];

export function SettingsOptions() {
  const [shown, setShown] = useState("small");
  return (
    <div className={styles.options}>
      <SegmentedControl size="sm" label="Design" value={shown} onValueChange={setShown} options={DESIGNS.map(({ value, label }) => ({ value, label }))} />
      <div key={shown} className={styles.design}>{DESIGNS.find(design => design.value === shown)!.design}</div>
    </div>
  );
}
