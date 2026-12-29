import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { BRAND_NAME, Wordmark } from "@/components/foundation/brand/app-mark";
import { appConfig } from "@/lib/app.config";
import { serverEnv } from "@/lib/server/env";
import { accountsOrigin } from "@/lib/server/site";
import { safeReturnPath } from "@/lib/server/session";
import { DeviceSignIn } from "./device-sign-in";
import styles from "../sign-in.module.css";

export const metadata = { title: "Device sign-in", robots: { index: false, follow: false } };

export default async function DevicePage({ searchParams }: { searchParams: Promise<{ return_to?: string }> }) {
  const env = serverEnv();
  if (!env.deviceSignIn) notFound();
  const target = (await searchParams).return_to;
  const back = safeReturnPath(typeof target === "string" ? target : appConfig.home);
  if ((await headers()).get("host") !== new URL(env.publicUrl).host) {
    redirect(`${env.publicUrl}/sign-in/device?return_to=${encodeURIComponent(back)}`);
  }
  return (
    <main id="main" className={styles.page}>
      <div className={styles.column}>
        <a href="/" className={styles.brand} aria-label={`${BRAND_NAME}, home`}><Wordmark /></a>
        <section data-sq="surface" className={styles.card} aria-labelledby="device-title">
          <h1 id="device-title" className={styles.title}>{`Sign in to ${appConfig.name}`}</h1>
          <p className={styles.lede}>This local app connects to your live Briefcase. Changes you make here affect your files.</p>
          <DeviceSignIn accountsUrl={await accountsOrigin()} back={back} />
        </section>
      </div>
    </main>
  );
}
