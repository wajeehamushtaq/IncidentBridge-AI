/** Reliability Impact Dashboard input (contracts/api/resolvers.md). Dates are calendar days in UTC; `to` is inclusive. */
import { z } from 'zod';
import { ORIGINS, type DashboardFilters } from '../modules/reporting/domain/metrics';
import { SEVERITIES } from '../platform/configuration/schema';

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/);
const DAY = 86_400_000;
export const MAX_RANGE_DAYS = 366;

export const dashboardInput = z
  .strictObject({
    from: z.iso.date(),
    to: z.iso.date(),
    severities: z.array(z.enum(SEVERITIES)).max(4).default([]),
    serviceId: slug.nullable().default(null),
    teamId: slug.nullable().default(null),
    environment: z.enum(['production', 'staging', 'development']).nullable().default(null),
    origin: z.enum(ORIGINS).default('ALL'),
  })
  .refine((i) => i.from <= i.to, {
    message: 'The start date must not be after the end date.',
    path: ['from'],
  })
  .refine((i) => (Date.parse(i.to) - Date.parse(i.from)) / DAY < MAX_RANGE_DAYS, {
    message: `The date range can be at most ${MAX_RANGE_DAYS} days.`,
    path: ['to'],
  });

export type DashboardInput = z.infer<typeof dashboardInput>;

export const toFilters = (i: DashboardInput): DashboardFilters => ({
  from: `${i.from}T00:00:00.000Z`,
  to: new Date(Date.parse(`${i.to}T00:00:00.000Z`) + DAY).toISOString(),
  severities: i.severities,
  serviceId: i.serviceId,
  teamId: i.teamId,
  environment: i.environment,
  origin: i.origin,
});
