/** Any address the site does not know: a public page, server-rendered, in the landing page's frame. */
import type { Metadata } from "next";
import mailbox from "@/components/briefcase/art/mailbox.webp";
import { Start } from "@/components/foundation/page/start";
import { Action } from "@/components/site/action";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { appConfig } from "@/lib/app.config";
import { ApiError } from "@/lib/errors";
import { getSession } from "@/lib/server/rsc";

export const metadata: Metadata = { title: { absolute: `Not found · ${appConfig.name}` }, robots: { index: false, follow: true } };

export default async function NotFound() {
  // This page needs no account, so it still says its piece while Silicon Accounts isn't answering.
  const signedIn = (await getSession().catch(error => {
    if (ApiError.is(error)) return null;
    throw error;
  })) !== null;
  return (
    <>
      <SiteHeader path="/404" signedIn={signedIn} />
      <main id="main" tabIndex={-1}>
        <Start as="page" image={mailbox} title="This page doesn’t exist" description={`Check the link, or go to ${signedIn ? "your files" : "the home page"}.`}>
          <Action href={signedIn ? appConfig.home : "/"}>{signedIn ? `Open ${appConfig.name}` : "Go to the home page"}</Action>
          <Action href={appConfig.links.docs} variant="secondary" rel="noopener">Read the docs</Action>
        </Start>
      </main>
      <SiteFooter />
    </>
  );
}
