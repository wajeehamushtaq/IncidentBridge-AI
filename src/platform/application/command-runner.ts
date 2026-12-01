/**
 * Runs a state-changing command so that CLAUDE.md rule 8 holds for every use case:
 * - the guards (authorization, state, policy, version) run inside `work`;
 * - success commits the entity writes, a SUCCESS audit record and the versioned events atomically;
 * - a refusal (forbidden, policy denial, invalid transition, unmet precondition) commits a DENIED audit record
 *   and is then rethrown (Scenario 5);
 * - events are pushed to the queue after commit. A push failure leaves them in the outbox.
 */
import { createAuditRecord, type AuditInput } from '../audit/audit-record';
import type { ActorContext } from '../authorization/roles';
import { createEvent, type AnyNewEvent } from '../events/registry';
import type { Clock, EntityWrite, EventPublisher, IdGenerator, TransactionalStore } from '../../shared/ports';
import { AppError, type ErrorCode } from '../../shared/result';

const AUDITED_REFUSALS: ReadonlySet<ErrorCode> = new Set([
  'FORBIDDEN',
  'UNAUTHENTICATED',
  'POLICY_DENIED',
  'INVALID_TRANSITION',
  'PRECONDITION_FAILED',
]);

export interface CommandMeta {
  actor: ActorContext;
  /** 'simulator' / 'system' for authenticated non-human sources (audit + event actor type). Default 'user'. */
  actorType?: 'user' | 'system' | 'simulator';
  action: string;
  targetType: string;
  targetId: string;
  correlationId: string;
}

export interface CommandOutcome<T> {
  result: T;
  writes: EntityWrite[];
  events: Omit<AnyNewEvent, 'correlationId' | 'actor'>[];
  policyVersion?: number;
  evidenceRefs?: string[];
  reasons?: string[];
}

export interface CommandRunnerDeps {
  store: TransactionalStore;
  publisher: EventPublisher;
  clock: Clock;
  ids: IdGenerator;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

export class CommandRunner {
  constructor(private readonly deps: CommandRunnerDeps) {}

  async execute<T>(meta: CommandMeta, work: () => Promise<CommandOutcome<T>>): Promise<T> {
    const { store, clock, ids } = this.deps;
    let outcome: CommandOutcome<T>;
    try {
      outcome = await work();
    } catch (err) {
      if (err instanceof AppError && AUDITED_REFUSALS.has(err.code)) {
        await store.commit({ audit: [this.audit(meta, 'DENIED', [err.message, ...err.reasons])] });
      }
      throw err;
    }

    const now = clock.now();
    const actor = { type: meta.actorType ?? ('user' as const), accountId: meta.actor.accountId };
    const events = outcome.events.map((e) =>
      createEvent({ ...e, correlationId: meta.correlationId, actor } as AnyNewEvent, ids.next(), now),
    );
    const extra: Pick<AuditInput, 'policyVersion' | 'evidenceRefs'> = {};
    if (outcome.policyVersion !== undefined) extra.policyVersion = outcome.policyVersion;
    if (outcome.evidenceRefs) extra.evidenceRefs = outcome.evidenceRefs;

    await store.commit({
      writes: outcome.writes,
      audit: [this.audit(meta, 'SUCCESS', outcome.reasons ?? [], extra)],
      outbox: events,
    });
    try {
      await this.deps.publisher.publish(events);
    } catch (err) {
      this.deps.log?.('event publish deferred to outbox', { action: meta.action, error: String(err) });
    }
    return outcome.result;
  }

  private audit(
    meta: CommandMeta,
    outcome: AuditInput['outcome'],
    reasons: string[],
    extra: Pick<AuditInput, 'policyVersion' | 'evidenceRefs'> = {},
  ) {
    return createAuditRecord(
      {
        actor: { type: meta.actorType ?? 'user', accountId: meta.actor.accountId },
        action: meta.action,
        targetType: meta.targetType,
        targetId: meta.targetId,
        outcome,
        reasons,
        correlationId: meta.correlationId,
        ...extra,
      },
      this.deps.ids.next(),
      this.deps.clock.now(),
    );
  }
}
