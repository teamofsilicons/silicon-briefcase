'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import {
  startTelemetry,
  telemetryEnabled,
  setTelemetryEnabled,
} from '@/lib/telemetry';

export function TelemetryProvider() {
  useEffect(startTelemetry, []);
  return null;
}

export function TelemetryPreference() {
  const enabled = useSyncExternalStore(subscribe, telemetryEnabled, () => true);
  return (
    <div className="bc-telemetry-preference">
      <Checkbox
        checked={enabled}
        onCheckedChange={setTelemetryEnabled}
        label="Share usage and diagnostic events"
        description="Applies to this browser. File contents, names, credentials and typed text are excluded."
      />
    </div>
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
