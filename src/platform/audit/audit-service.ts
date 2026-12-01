/** Audit explorer and chain verification (FR-F3, FR-F4). Admin-only for the global view. */
import type { EntityQuery } from '../../shared/ports';
import { assertAuthorized } from '../authorization/authorize';
import type { ActorContext } from '../authorization/roles';
import { AUDIT_ENTITY, type AuditRecord } from './audit-record';
import { verifyChain } from './chain';

export class AuditService {
  constructor(private readonly deps: { query: EntityQuery }) {}

  async listGlobal(actor: ActorContext, cursor?: string) {
    assertAuthorized(actor, 'audit.listGlobal');
    const page = await this.deps.query.list<AuditRecord>(AUDIT_ENTITY, {
      index: 'by-at',
      limit: 50,
      sort: 'DESC',
      ...(cursor ? { cursor } : {}),
    });
    return { items: page.items.map((i) => i.payload), cursor: page.cursor ?? null };
  }

  async verify(actor: ActorContext, correlationId: string) {
    assertAuthorized(actor, 'audit.listGlobal');
    const records: AuditRecord[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const res = await this.deps.query.list<AuditRecord>(AUDIT_ENTITY, {
        index: 'by-correlation-at',
        partition: [correlationId],
        limit: 100,
        sort: 'ASC',
        ...(cursor ? { cursor } : {}),
      });
      records.push(...res.items.map((i) => i.payload));
      if (!res.cursor) break;
      cursor = res.cursor;
    }
    return { correlationId, ...verifyChain(records) };
  }
}
