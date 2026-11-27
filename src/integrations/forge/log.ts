/**
 * Safe structured logging (docs/security/threat-model.md).
 * Only allow-listed metadata keys are written, so payloads, evidence text and secrets never reach the logs.
 */
const ALLOWED_KEYS = new Set([
  'action',
  'code',
  'eventId',
  'eventType',
  'consumer',
  'outcome',
  'version',
  'attempt',
  'durationMs',
  'error',
]);

export function log(message: string, meta: Record<string, unknown> = {}): void {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (ALLOWED_KEYS.has(k)) safe[k] = typeof v === 'string' ? v.slice(0, 300) : v;
  }
  // eslint-disable-next-line no-console -- the single sanctioned log sink (Forge collects stdout)
  console.log(JSON.stringify({ msg: message, ...safe }));
}
