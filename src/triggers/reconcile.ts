/** Scheduled maintenance: outbox redelivery, Jira task reconciliation, mitigation expiry. Each step is isolated. */
import { createAppServices } from '../integrations/forge/composition';
import { log } from '../integrations/forge/log';
import { redeliverOutbox } from '../platform/events/outbox';

export async function handler(): Promise<void> {
  const svc = createAppServices();
  const steps: [string, () => Promise<unknown>][] = [
    ['outbox', () => redeliverOutbox(svc)],
    ['tasks', () => svc.orchestration.reconcile()],
    ['mitigations', () => svc.mitigations.expireStale()],
  ];
  for (const [name, run] of steps) {
    const started = Date.now();
    try {
      const result = await run();
      log('reconcile step done', {
        action: name,
        outcome: JSON.stringify(result),
        durationMs: Date.now() - started,
      });
    } catch (err) {
      log('reconcile step failed', { action: name, error: err instanceof Error ? err.message : String(err) });
    }
  }
}
