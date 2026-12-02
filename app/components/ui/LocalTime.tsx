'use client';
// A moment in the reader's own time zone (2026-12-02: a plan link said "Made Dec 2, 09:28 PM" for 23:28 in Kyiv). The
// server doesn't know the reader's zone, so it renders the time in UTC, labelled; after hydration the browser
// replaces it with local time. suppressHydrationWarning alone kept the server's unlabelled UTC text.
import { useEffect, useState } from 'react';

const OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };

export function LocalTime({ ms }: { ms: number }) {
  const [local, setLocal] = useState(false);
  useEffect(() => setLocal(true), []);
  const d = new Date(ms);
  return (
    <time dateTime={d.toISOString()}>
      {local ? d.toLocaleString(undefined, OPTIONS) : `${d.toLocaleString('en-US', { ...OPTIONS, timeZone: 'UTC' })} UTC`}
    </time>
  );
}
