import type { Metadata, Viewport } from 'next';
import { TelemetryProvider } from '@/components/briefcase/telemetry';
// Silicon UI's foundation first, then the look Briefcase shares with Silicon Accounts (styles/tokens.css).
import '@teamofsilicons/silicon-ui/styles.css';
import '../styles/tokens.css';
import '../styles/squircle.css';
import '../styles/base.css';

export const metadata: Metadata = {
  title: 'Briefcase · Team of Silicons',
  description:
    'Manage your organisation’s files, shared spaces, permissions, and version history with Silicon Briefcase.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#FCFCFC',
  colorScheme: 'light',
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-theme="light">
      <body>
        <TelemetryProvider />
        {children}
      </body>
    </html>
  );
}
