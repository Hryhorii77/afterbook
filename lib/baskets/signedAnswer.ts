/** What a failed answer means for something the person already signed (a withdrawal, a start, an enrollment).
 *  Refused for certain: a 4xx, or a 503 carrying our own message. Our routes send 503 only before anything reaches Glider
 *  (guard.ts, the start route), and turn Glider's own 5xx into 502 (`errorResponse`). Anything else (a lost connection,
 *  500, 502, a bare 503 from the host) may still have been accepted. */
export function signedFailureText(what: string, status: number | undefined, said: string | undefined): string {
  const refused = status !== undefined && ((status >= 400 && status < 500) || (status === 503 && !!said));
  return refused
    ? `Your ${what} was not accepted: ${said ?? `request failed (${status})`}`
    : `You signed your ${what}, but whether it was accepted couldn’t be read. Check your balance and the automation status here before trying again.`;
}
