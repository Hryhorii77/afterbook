import { NextResponse, type NextRequest } from 'next/server';
import { MODE_COOKIE, MODE_MAX_AGE } from '@/lib/mode';

// Turns the Simple preview on (or, with ?off, off) in this browser, then opens the home page. Linked from nowhere until
// Simple is ready (lib/mode.ts). It only sets a display choice, so a plain GET is fine.
export function GET(req: NextRequest) {
  const off = req.nextUrl.searchParams.has('off');
  // A relative address: behind a proxy req.url can carry another host.
  const res = new NextResponse(null, { status: 307, headers: { location: '/', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  res.cookies.set(MODE_COOKIE, off ? '' : 'simple', {
    path: '/',
    maxAge: off ? 0 : MODE_MAX_AGE,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && req.nextUrl.hostname !== 'localhost',
  });
  return res;
}
