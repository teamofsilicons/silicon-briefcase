/**
 * The root layout: <html> and <body>, the Silicon look as Silicon Accounts has it (Silicon UI's styles, the tokens, squircles,
 * the base and self-hosted Allo for text and titles),
 * the light-only boot script (inline, with the request's CSP nonce from proxy.ts), the app's colour and the
 * metadata every page shares. Its only client code is that script's: the public pages stay server-rendered HTML with a
 * few small islands, and the signed-in workspace mounts its providers in app/(workspace)/layout.tsx. Every page renders
 * per request (the nonce changes each time).
 */
import "@teamofsilicons/silicon-ui/styles.css";
import "@/styles/tokens.css";
import "@/styles/squircle.css";
import "@/styles/base.css";
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import localFont from "next/font/local";
import type { CSSProperties, ReactNode } from "react";
import { DevTools } from "@/components/foundation/dev/dev-tools";
import { BootScript } from "@/components/foundation/theme/boot-script";
import { appConfig } from "@/lib/app.config";
import { publicOrigin } from "@/lib/server/site";

const allo = localFont({
  src: "../assets/fonts/allo/AlloVariable.woff2",
  weight: "100 900",
  variable: "--font-allo",
  display: "swap",
});

export async function generateMetadata(): Promise<Metadata> {
  const origin = publicOrigin();
  return {
    metadataBase: new URL(origin),
    title: { default: appConfig.name, template: `%s · ${appConfig.name}` },
    description: appConfig.description,
    applicationName: appConfig.name,
    referrer: "strict-origin-when-cross-origin",
    // The signed-in workspace is private; the landing page opens itself to search engines (app/page.tsx).
    robots: { index: false, follow: false },
    manifest: "/manifest.webmanifest",
    openGraph: { type: "website", siteName: appConfig.name, locale: "en_US", images: [{ url: `${origin}/og.png`, width: 1200, height: 630, alt: `${appConfig.name}: ${appConfig.tagline}` }] },
    twitter: { card: "summary_large_image" },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#FCFCFC",
  colorScheme: "light",
};

/** The dev tools, in development only. The test runs (their own NEXT_DIST_DIR) go without: their pages are what people see. */
const devTools = process.env.NODE_ENV === "development" && !process.env.NEXT_DIST_DIR;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const accent = appConfig.accent ? ({ "--app-accent-light": appConfig.accent.light, "--app-accent-dark": appConfig.accent.dark } as CSSProperties) : undefined;
  return (
    <html lang="en" className={allo.variable} data-theme="light" data-corners="squircle" style={accent} suppressHydrationWarning>
      <head>
        <BootScript nonce={nonce} />
      </head>
      <body>
        {children}
        {devTools ? <DevTools /> : null}
      </body>
    </html>
  );
}
