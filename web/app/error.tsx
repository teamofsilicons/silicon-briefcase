"use client";

/** A page outside the workspace, or the workspace's own shell, could not open. */
import { PageFailed } from "@/components/foundation/feedback/page-failed";

export default function ErrorPage({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <main id="main" style={{ display: "grid", minHeight: "100dvh" }}><PageFailed error={error} retry={retry} home={{ href: "/", label: "Go to the Home Page" }} /></main>;
}
