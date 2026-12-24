'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { Checkbox } from '@teamofsilicons/silicon-ui/checkbox';
import { Switch } from '@teamofsilicons/silicon-ui/switch';
import {
  startTelemetry,
  telemetryEnabled,
  setTelemetryEnabled,
} from '@/lib/telemetry';

export const TELEMETRY_LABEL = 'Share usage and diagnostic events';
export const TELEMETRY_NOTE =
  'Applies to this browser. File contents, names, credentials and typed text are excluded.';

export function TelemetryProvider() {
  useEffect(startTelemetry, []);
  return null;
}

export function useTelemetryPreference() {
  return useSyncExternalStore(subscribe, telemetryEnabled, () => true);
}

/** The preference as a checkbox with its note, for the sign-in card. */
export function TelemetryPreference() {
  const enabled = useTelemetryPreference();
  return (
    <Checkbox
      checked={enabled}
      label={TELEMETRY_LABEL}
      description={TELEMETRY_NOTE}
      onCheckedChange={(checked) => setTelemetryEnabled(checked === true)}
    />
  );
}

/** The preference as a switch, for a settings row. */
export function TelemetrySwitch() {
  const enabled = useTelemetryPreference();
  return (
    <Switch
      checked={enabled}
      aria-label={TELEMETRY_LABEL}
      onCheckedChange={(checked) => setTelemetryEnabled(checked)}
    />
  );
}

function subscribe(update: () => void) {
  window.addEventListener('briefcase-telemetry-change', update);
  window.addEventListener('storage', update);
  return () => {
    window.removeEventListener('briefcase-telemetry-change', update);
    window.removeEventListener('storage', update);
  };
}
