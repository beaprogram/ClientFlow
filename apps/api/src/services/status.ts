import { and, eq, inArray } from '@clientflow/db/orm';
import { applications, recordEvent, type Tx } from '@clientflow/db';
import type { ApplicationStatus } from '@clientflow/shared';
import { conflict } from '../errors.js';

/**
 * Moves an application between statuses with an optimistic check on the current
 * status, and records the change in history. Throws 409 if the status moved underneath us.
 */
export async function transition(
  tx: Tx,
  opts: {
    applicationId: string;
    from: ApplicationStatus | ApplicationStatus[];
    to: ApplicationStatus;
    actorUserId: string | null;
    set?: Partial<typeof applications.$inferInsert>;
  },
) {
  const from = Array.isArray(opts.from) ? opts.from : [opts.from];
  const [current] = await tx
    .select({ status: applications.status })
    .from(applications)
    .where(eq(applications.id, opts.applicationId));
  const rows = await tx
    .update(applications)
    .set({ ...opts.set, status: opts.to, updatedAt: new Date() })
    .where(and(eq(applications.id, opts.applicationId), inArray(applications.status, from)))
    .returning({ id: applications.id });
  if (rows.length === 0) {
    throw conflict(`This application can't move to "${opts.to}" from its current status.`, {
      currentStatus: current?.status,
    });
  }
  if (current?.status !== opts.to) {
    await recordEvent(tx, {
      applicationId: opts.applicationId,
      actorUserId: opts.actorUserId,
      type: 'status_changed',
      payload: { from: current?.status, to: opts.to },
    });
  }
}
