"use client";

/** A workspace page could not open: the shell stays. Pages show a service's own words with tryApiFetch() and <ErrorAlert>. */
import { PageFailed } from "@/components/foundation/feedback/page-failed";
import { appConfig } from "@/lib/app.config";

export default function WorkspaceError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <PageFailed error={error} retry={retry} home={{ href: appConfig.home, label: "Go to My Files" }} />;
}
