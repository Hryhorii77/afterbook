// Splitting a long Telegram report into messages Telegram accepts (2026-12-21). One message over 4,096 characters
// is refused every time, so a report that only marks what was delivered would never mark anything: a few missed
// daily digests could reach that size. Each piece carries the keys it reports, and a caller marks only the keys of
// the messages Telegram accepted.

/** Telegram's limit on one message's text, in characters. */
export const TELEGRAM_MAX_TEXT = 4096;

export interface ReportPiece {
  /** One line (or a paragraph that must stay whole). Pieces are joined with a newline; start one with '\n' for a
   *  blank line before it (dropped at the top of a message). */
  text: string;
  /** What this piece reports, marked once its message is delivered. */
  keys?: string[];
}

export interface ReportMessage {
  text: string;
  keys: string[];
}

/** Packs pieces in order into as few messages as fit `max` characters each. A single piece longer than `max` is
 *  cut (with an ellipsis) so it can still be sent. */
export function packReport(pieces: ReportPiece[], max = TELEGRAM_MAX_TEXT): ReportMessage[] {
  const out: ReportMessage[] = [];
  let text = '';
  let keys: string[] = [];
  const flush = () => {
    if (text.trim()) out.push({ text, keys });
    text = '';
    keys = [];
  };
  for (const p of pieces) {
    let piece = text ? p.text : p.text.replace(/^\n+/, '');
    if (text && text.length + 1 + piece.length > max) {
      flush();
      piece = p.text.replace(/^\n+/, '');
    }
    if (piece.length > max) piece = `${piece.slice(0, max - 1)}…`;
    text = text ? `${text}\n${piece}` : piece;
    keys.push(...(p.keys ?? []));
  }
  flush();
  return out;
}
