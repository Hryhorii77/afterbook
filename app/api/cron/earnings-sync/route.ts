import { NextRequest, NextResponse } from 'next/server';
import { earningsChecksDue } from '@/lib/stocks/earningsDates';
import { syncEarningsMoves } from '@/lib/stocks/earningsHistory';
import { sendTelegramMessageOk } from '@/lib/alerts/telegram';
import { cronAuthorized } from '@/lib/server/sharedSecret';

export const revalidate = 0;
export const maxDuration = 120;

// Daily. The earnings dates themselves are a list in the code (lib/stocks/earningsDates.ts), so this only reminds the
// owner when some need checking again, then adds recent reports' price moves to the history (lib/stocks/earningsHistory.ts).
export async function GET(request: NextRequest) {
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { due, remind } = earningsChecksDue();
  const adminChatId = process.env.TELEGRAM_ADMIN_CHAT_ID;
  let reminded = false;
  if (remind) {
    reminded = adminChatId
      ? await sendTelegramMessageOk(
          adminChatId,
          `Earnings dates need a check for ${due.length} stock${due.length === 1 ? '' : 's'}: ${due.join(', ')}. Refresh lib/stocks/earningsDates.ts from the companies' announcements. Without it, plans say they couldn't confirm the date.`,
        )
      : false;
    if (!reminded) console.error('[earnings-sync] reminder not sent; dates to check:', due.join(', '));
  }

  const historyRecorded = await syncEarningsMoves().catch((err) => {
    console.error('[earnings-sync] history', err);
    return 0;
  });

  const ok = !remind || reminded;
  return NextResponse.json({ ok, due, reminded, historyRecorded }, { status: ok ? 200 : 500 });
}
