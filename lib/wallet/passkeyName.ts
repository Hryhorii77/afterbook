// What the person's device calls the way Base Account signs them in (a passkey), for the button on the Simple start screen.
// From the user agent the server got, so the first HTML is already right. "Face ID" on every iPhone: the few with
// Touch ID can't be told apart, and Base Account's window asks for whichever the phone has. An iPad says it is a Mac, so it
// gets the general word.
export type PasskeyName = 'faceId' | 'fingerprint' | 'passkey';

export function passkeyName(userAgent: string | null | undefined): PasskeyName {
  if (/iPhone/.test(userAgent ?? '')) return 'faceId';
  if (/Android/.test(userAgent ?? '')) return 'fingerprint';
  return 'passkey';
}
