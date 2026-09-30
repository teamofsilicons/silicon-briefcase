import type { Metadata } from 'next';
import { TelemetryProvider } from '@/components/briefcase/telemetry';
import '@fontsource-variable/inter';
import '@fontsource-variable/geist';
import '@/registry/foundation.css';
import './globals.css';
import './workspace.css';
import './entry.css';
export const metadata: Metadata = {
  title: 'Briefcase · Team of Silicons',
  description:
    'Manage your organisation’s files, shared spaces, permissions, and version history with Silicon Briefcase.',
};
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-accent="blue">
      <body>
        <TelemetryProvider />
        {children}
      </body>
    </html>
  );
}
