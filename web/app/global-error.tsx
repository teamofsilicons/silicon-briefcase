"use client";

/**
 * The last resort: the root layout itself failed, so this renders its own <html> with the tokens inline (the
 * stylesheets may be what failed). Plain words and one way back.
 */
import unplugged from "@/components/briefcase/art/unplugged.webp";

export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "grid", placeItems: "center", background: "#FCFCFC", color: "#1B1B1B", font: "16px/1.4 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif" }}>
        <main style={{ maxWidth: 460, padding: 24, textAlign: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- next/image needs the layout that failed */}
          <img src={unplugged.src} width={320} height={Math.round((320 * unplugged.height) / unplugged.width)} alt="" style={{ maxWidth: "80%", height: "auto" }} />
          <h1 style={{ margin: "12px 0 4px", fontSize: 18, fontWeight: 600 }}>Briefcase didn’t open</h1>
          <p style={{ margin: "0 0 16px", fontSize: 14, color: "#505050" }}>Please try again in a minute.{error.digest ? ` Reference: ${error.digest}` : ""}</p>
          <button type="button" onClick={retry} style={{ font: "inherit", fontSize: 14, padding: "6px 12px", borderRadius: 6, border: 0, background: "#181818", color: "#FCFCFC", fontWeight: 500, cursor: "pointer" }}>Try Again</button>
        </main>
      </body>
    </html>
  );
}
