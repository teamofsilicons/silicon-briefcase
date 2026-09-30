'use client';
import { useEffect, useState } from 'react';
import { ThemeSwitch } from '@/registry/components/theme-switch/theme-switch';

export function AppearanceToggle() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem('briefcase-appearance');
    } catch {
      /* Use the system appearance when storage is unavailable. */
    }
    const next =
      saved === 'dark' || saved === 'light'
        ? saved
        : matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light';
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle('dark', next === 'dark');
    // eslint-disable-next-line react/react-compiler -- Hydrate saved browser appearance after the server render.
    setTheme(next);
  }, []);
  return (
    <ThemeSwitch
      theme={theme}
      iconOnly
      onThemeChange={(next) => {
        setTheme(next);
        document.documentElement.dataset.theme = next;
        document.documentElement.classList.toggle('dark', next === 'dark');
        try {
          localStorage.setItem('briefcase-appearance', next);
        } catch {
          /* Appearance still works for this visit. */
        }
      }}
    />
  );
}
