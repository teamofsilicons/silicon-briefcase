"use client";

/**
 * The boot script (lib/theme.ts), run as the page's HTML is read. When React draws the whole page again in the browser (a
 * missing page, a failed one), a script would not run and React warns about it, so there it is plain text. A client
 * component, because only one of those can tell the browser from the server.
 */
import { THEME_BOOT_SCRIPT } from "@/lib/theme";

export function BootScript({ nonce }: { nonce?: string }) {
  return <script nonce={nonce} type={typeof window === "undefined" ? "text/javascript" : "text/plain"} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />;
}
