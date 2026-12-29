/** Notifications are in the bell now. An old link opens it over the files it was about. */
import { redirect } from "next/navigation";

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ drive?: string }> }) {
  const { drive } = await searchParams;
  redirect(`/files${drive ? `?drive=${encodeURIComponent(drive)}` : ""}#notifications`);
}
