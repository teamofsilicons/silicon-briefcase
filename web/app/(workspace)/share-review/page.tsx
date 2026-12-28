/** What waits for review is at the top of Shared with me now, and the choice is in Settings. */
import { redirect } from "next/navigation";

export default async function ShareReviewPage({ searchParams }: { searchParams: Promise<{ drive?: string }> }) {
  const { drive } = await searchParams;
  redirect(`/shared${drive ? `?drive=${encodeURIComponent(drive)}` : ""}`);
}
