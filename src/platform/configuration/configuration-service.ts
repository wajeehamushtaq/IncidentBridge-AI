/**
 * Enterprise Configuration application service (docs/specifications/administration.md).
 * Flow: draft (KVS) -> validate -> activate (immutable version + active pointer + audit + outbox in one transaction).
 */
import { createAuditRecord, type AuditInput, type AuditRecord } from '../audit/audit-record';
import { assertAuthorized, authorize, type Action } from '../authorization/authorize';
import { ROLES, type ActorContext, type Role } from '../authorization/roles';
import { createEvent } from '../events/registry';
import type {
  Clock,
  EventPublisher,
  IdGenerator,
  KeyValueStore,
  TransactionalStore,
} from '../../shared/ports';
import { AppError } from '../../shared/result';
import { createDefaultConfiguration } from './defaults';
import { configurationSchema, type OrganizationConfiguration } from './schema';
import { validateConfiguration, type ValidationResult } from './validate';

export const CONFIG_ENTITY = 'configuration';

const isStale = (stored: { baseVersion?: number }, activeVersion: number) =>
  activeVersion > 0 && (stored.baseVersion === undefined || stored.baseVersion !== activeVersion);

/**
 * Forward-compatible read of a stored configuration. A configuration activated by an older app version lacks fields
 * added later (e.g. severityRules in Phase 3). Parsing through the current schema applies their defaults.
 * If the stored value no longer parses, it is returned unchanged rather than failing every request.
 */
export function upgradeStoredConfig(stored: OrganizationConfiguration): OrganizationConfiguration {
  const migrated: Record<string, unknown> = { ...stored };
  // Migration v1 -> Phase 3: organizations upgrading get the standard severity rules, not an empty list
  // (an empty list would map every alert to the default severity).
  if (!('severityRules' in migrated) || migrated.severityRules === undefined) {
    migrated.severityRules = createDefaultConfiguration({
      adminAccountId: 'migration',
      organizationName: 'migration',
    }).severityRules;
  }
  const parsed = configurationSchema.safeParse(migrated);
  return parsed.success ? parsed.data : stored;
}
const ACTIVE_KEY = 'active';
const DRAFT_KEY = 'config:draft';
const MAX_DRAFT_BYTES = 150_000; // well under the 240 KiB KVS value limit

export interface ActiveConfiguration {
  version: number;
  config: OrganizationConfiguration;
  activatedAt: string;
  activatedBy: string;
}

interface StoredDraft {
  draft: unknown;
  savedBy: string;
  savedAt: string;
  /** Active version the draft was edited from. Missing on drafts saved before this field existed (treated as stale). */
  baseVersion?: number;
}

export interface DraftView {
  draft: unknown;
  activeVersion: number;
  savedBy?: string;
  savedAt?: string;
  /** True when the saved draft was edited from an older active version (activating it would drop newer changes). */
  stale: boolean;
  validation: ValidationResult;
}

export interface ConfigurationDeps {
  store: TransactionalStore;
  kv: KeyValueStore;
  publisher: EventPublisher;
  clock: Clock;
  ids: IdGenerator;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

export class ConfigurationService {
  constructor(private readonly deps: ConfigurationDeps) {}

  async getActive(): Promise<ActiveConfiguration | undefined> {
    const rec = await this.deps.store.getEntity<ActiveConfiguration>(CONFIG_ENTITY, ACTIVE_KEY);
    if (!rec) return undefined;
    return { ...rec.payload, config: upgradeStoredConfig(rec.payload.config) };
  }

  async getDraft(actor: ActorContext): Promise<DraftView> {
    await this.authorizeOrAudit(actor, 'config.read');
    const [stored, active] = await Promise.all([this.deps.kv.get<StoredDraft>(DRAFT_KEY), this.getActive()]);
    const draft =
      stored?.draft ??
      active?.config ??
      createDefaultConfiguration({ adminAccountId: actor.accountId, organizationName: 'My organization' });
    const activeVersion = active?.version ?? 0;
    const view: DraftView = {
      draft,
      activeVersion,
      stale: !!stored && isStale(stored, activeVersion),
      validation: validateConfiguration(draft),
    };
    if (stored) {
      view.savedBy = stored.savedBy;
      view.savedAt = stored.savedAt;
    }
    return view;
  }

  /**
   * Saves the draft. `baseVersion` is the active version the editor loaded (defaults to the current active version).
   * Saving a draft edited from an outdated version is refused, so edits cannot silently drop newer changes.
   */
  async saveDraft(actor: ActorContext, draft: unknown, baseVersion?: number): Promise<ValidationResult> {
    await this.authorizeOrAudit(actor, 'config.saveDraft');
    if (JSON.stringify(draft ?? null).length > MAX_DRAFT_BYTES) {
      throw new AppError('VALIDATION_ERROR', `Configuration draft exceeds ${MAX_DRAFT_BYTES} bytes.`);
    }
    const activeVersion = (await this.getActive())?.version ?? 0;
    const base = baseVersion ?? activeVersion;
    if (base !== activeVersion) {
      throw new AppError(
        'CONFLICT',
        `The configuration changed (v${base} → v${activeVersion}) while you were editing. Discard the draft and reload.`,
      );
    }
    await this.deps.kv.set<StoredDraft>(DRAFT_KEY, {
      draft,
      savedBy: actor.accountId,
      savedAt: this.deps.clock.now().toISOString(),
      baseVersion: base,
    });
    return validateConfiguration(draft);
  }

  /** Throws away the saved draft; the editor then shows the active configuration. */
  async discardDraft(actor: ActorContext): Promise<void> {
    await this.authorizeOrAudit(actor, 'config.saveDraft');
    await this.deps.kv.delete(DRAFT_KEY);
  }

  async validateDraft(actor: ActorContext): Promise<ValidationResult> {
    await this.authorizeOrAudit(actor, 'config.validate');
    const stored = await this.deps.kv.get<StoredDraft>(DRAFT_KEY);
    return validateConfiguration(stored?.draft);
  }

  /** expectedVersion is the active version the admin was looking at (0 = none). */
  async activate(actor: ActorContext, expectedVersion: number): Promise<{ version: number }> {
    await this.authorizeOrAudit(actor, 'config.activate');
    const stored = await this.deps.kv.get<StoredDraft>(DRAFT_KEY);
    if (!stored) throw new AppError('PRECONDITION_FAILED', 'Save a configuration draft before activating.');
    const activeVersion = (await this.getActive())?.version ?? 0;
    if (isStale(stored, activeVersion)) {
      // Lost-update protection (found on site 2026-12-02: a stale draft dropped a learned policy gate).
      throw new AppError(
        'CONFLICT',
        `This draft was edited from an older configuration (active is now v${activeVersion}). Discard the draft and reload before editing.`,
      );
    }
    const result = await this.activateValidated(actor, stored.draft, expectedVersion, 'config.activate');
    await this.deps.kv.delete(DRAFT_KEY);
    return result;
  }

  /** Role assignments of the active configuration (admin view for the roles form). */
  async getRoles(actor: ActorContext): Promise<{
    version: number;
    assignments: { accountId: string; roles: Role[] }[];
    roles: readonly Role[];
  }> {
    await this.authorizeOrAudit(actor, 'config.read');
    const active = await this.getActive();
    return {
      version: active?.version ?? 0,
      assignments: (active?.config.roleAssignments ?? []).map((a) => ({
        accountId: a.accountId,
        roles: [...a.roles],
      })),
      roles: ROLES,
    };
  }

  /**
   * Replaces only the role assignments and activates the result as a new configuration version
   * (same validation, optimistic concurrency, audit and event as any activation).
   * Duplicate accounts are merged; accounts without roles are removed.
   * Lockout protection: the caller cannot remove their own ADMIN role.
   */
  async setRoleAssignments(
    actor: ActorContext,
    assignments: { accountId: string; roles: Role[] }[],
    expectedVersion: number,
  ): Promise<{ version: number }> {
    await this.authorizeOrAudit(actor, 'config.activate');
    const active = await this.getActive();
    if (!active) throw new AppError('PRECONDITION_FAILED', 'Activate a configuration first.');
    const merged = new Map<string, Role[]>();
    for (const a of assignments) {
      const prev = merged.get(a.accountId) ?? [];
      merged.set(a.accountId, [...prev, ...a.roles.filter((r) => !prev.includes(r))]);
    }
    const next = [...merged]
      .filter(([, roles]) => roles.length > 0)
      .map(([accountId, roles]) => ({ accountId, roles }));
    if (!next.some((a) => a.accountId === actor.accountId && a.roles.includes('ADMIN'))) {
      throw new AppError('VALIDATION_ERROR', 'You cannot remove your own ADMIN role.', [
        'Ask another administrator to change your roles.',
      ]);
    }
    return this.activateDerived(
      actor,
      { ...active.config, roleAssignments: next },
      expectedVersion,
      'config.setRoles',
    );
  }

  /**
   * Activates a configuration derived by the application (e.g. an approved policy proposal) instead of the draft.
   * The caller must already have authorized the actor for that action. Validation, versioning and audit are identical.
   */
  async activateDerived(
    actor: ActorContext,
    config: unknown,
    expectedVersion: number,
    action: string,
  ): Promise<{ version: number }> {
    const result = await this.activateValidated(actor, config, expectedVersion, action);
    // Any saved draft predates this change; drop it so the editor reloads the new active configuration.
    await this.deps.kv.delete(DRAFT_KEY);
    return result;
  }

  private async activateValidated(
    actor: ActorContext,
    candidate: unknown,
    expectedVersion: number,
    action: string,
  ): Promise<{ version: number }> {
    const { store, clock, ids } = this.deps;
    const result = validateConfiguration(candidate);
    if (!result.valid || !result.config) {
      const reasons = result.errors.map((e) => `${e.path}: ${e.message}`);
      await store.commit({ audit: [this.audit(actor, 'FAILED', action, reasons)] });
      throw new AppError('VALIDATION_ERROR', 'The configuration draft is invalid.', reasons);
    }

    const current = await store.getEntity<ActiveConfiguration>(CONFIG_ENTITY, ACTIVE_KEY);
    const currentVersion = current?.version ?? 0;
    if (currentVersion !== expectedVersion) {
      throw new AppError(
        'CONFLICT',
        `Configuration is at version ${currentVersion}, not ${expectedVersion}. Reload.`,
      );
    }

    const version = currentVersion + 1;
    const now = clock.now();
    const active: ActiveConfiguration = {
      version,
      config: result.config,
      activatedAt: now.toISOString(),
      activatedBy: actor.accountId,
    };
    const correlationId = `config-v${version}`;
    const event = createEvent(
      {
        key: 'PolicyActivated@1',
        aggregateType: 'OrganizationConfiguration',
        aggregateId: ACTIVE_KEY,
        aggregateVersion: version,
        correlationId,
        actor: { type: 'user', accountId: actor.accountId },
        payload: { policyType: 'organization-configuration', version, previousVersion: currentVersion },
      },
      ids.next(),
      now,
    );
    const record = { version, updatedAt: now.toISOString(), payload: active };

    await store.commit({
      writes: [
        {
          entityName: CONFIG_ENTITY,
          key: ACTIVE_KEY,
          record,
          expectedVersion: current ? currentVersion : null,
        },
        { entityName: CONFIG_ENTITY, key: `v${version}`, record, expectedVersion: null },
      ],
      audit: [this.audit(actor, 'SUCCESS', action, [], { policyVersion: version, correlationId })],
      outbox: [event],
    });

    try {
      await this.deps.publisher.publish([event]);
    } catch (err) {
      // The event is safe in the outbox, and the reconciler re-pushes it (ADR-0005).
      this.deps.log?.('event publish deferred to outbox', { eventId: event.eventId, error: String(err) });
    }
    return { version };
  }

  private async authorizeOrAudit(actor: ActorContext, action: Action): Promise<void> {
    const d = authorize(actor, action);
    if (!d.allowed) {
      await this.deps.store.commit({ audit: [this.audit(actor, 'DENIED', action, d.reasons)] });
    }
    assertAuthorized(actor, action);
  }

  private audit(
    actor: ActorContext,
    outcome: AuditInput['outcome'],
    action: string,
    reasons: string[],
    extra: { policyVersion?: number; correlationId?: string } = {},
  ): AuditRecord {
    const input: AuditInput = {
      actor: { type: 'user', accountId: actor.accountId },
      action,
      targetType: 'OrganizationConfiguration',
      targetId: ACTIVE_KEY,
      outcome,
      reasons,
      correlationId: extra.correlationId ?? 'configuration',
    };
    if (extra.policyVersion !== undefined) input.policyVersion = extra.policyVersion;
    return createAuditRecord(input, this.deps.ids.next(), this.deps.clock.now());
  }
}
