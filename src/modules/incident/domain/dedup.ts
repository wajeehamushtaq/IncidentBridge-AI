import { createHash } from 'node:crypto';

/** FR-B4: repeat firings of the same alert (same source + fingerprint/alertId + service) map to one key. */
export function dedupKey(a: {
  source: string;
  alertId: string;
  fingerprint?: string;
  serviceId: string;
}): string {
  return createHash('sha256')
    .update(`${a.source}|${a.fingerprint ?? a.alertId}|${a.serviceId}`)
    .digest('hex')
    .slice(0, 24);
}
