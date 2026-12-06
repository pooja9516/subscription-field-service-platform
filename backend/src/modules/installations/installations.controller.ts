import type { Request, Response } from 'express';
import { contextFrom } from '../../lib/context';
import { sendData, validatedQuery } from '../../lib/http';
import { AppError, type ErrorCode } from '../../lib/errors';
import * as jobs from './installations.service';
import * as updates from './installation-updates.service';
import { REASON_MESSAGES, type UpdateReason } from './installation-updates.service';
import type { AssignJobInput, CancelJobInput, CreateJobInput, EngineerUpdateInput, ListJobsQuery } from './installations.schemas';

const id = (req: Request) => req.params.id as string;

export async function list(req: Request, res: Response): Promise<void> {
  const query = validatedQuery<ListJobsQuery>(req);
  const { items, total } = await jobs.listJobs(contextFrom(req), query);
  sendData(res, items, 200, { page: query.page, pageSize: query.pageSize, total });
}

export async function getById(req: Request, res: Response): Promise<void> {
  sendData(res, await jobs.getJob(contextFrom(req), id(req)));
}

export async function create(req: Request, res: Response): Promise<void> {
  sendData(res, await jobs.createJob(contextFrom(req), req.body as CreateJobInput), 201);
}

export async function assign(req: Request, res: Response): Promise<void> {
  sendData(res, await jobs.assignJob(contextFrom(req), id(req), req.body as AssignJobInput));
}

const REASON_HTTP: Record<UpdateReason, [number, ErrorCode]> = {
  NOT_ASSIGNED: [403, 'FORBIDDEN'],
  INVALID_TRANSITION: [422, 'BUSINESS_RULE_VIOLATION'],
  JOB_CANCELLED: [409, 'CONFLICT'],
  STALE_VERSION: [409, 'CONFLICT'],
  DEPENDENCY_NOT_APPLIED: [409, 'CONFLICT'],
  DEPENDENCY_MISSING: [409, 'CONFLICT'], // not stored: retry after sending the dependency
};

/**
 * POST /installation-jobs/:id/updates (engineer).
 * APPLIED -> 201 (200 + Idempotent-Replayed on a retry). Not applied -> error
 * response whose details tell the device what to do (refresh, drop, show office note).
 * A retry of a not-applied update gets the same error again.
 */
export async function engineerUpdate(req: Request, res: Response): Promise<void> {
  const result = await updates.applyEngineerUpdate(contextFrom(req), id(req), req.body as EngineerUpdateInput);
  if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');

  const reason = result.reason;
  if (reason) {
    const [status, code] = REASON_HTTP[reason];
    throw new AppError(status, code, REASON_MESSAGES[reason], {
      reason,
      outcome: result.outcome,
      updateId: result.update?.id ?? null,
      currentStatus: result.job.status,
      currentVersion: result.job.version,
    });
  }
  sendData(res, { update: result.update, job: result.job, activated: result.activated }, result.replayed ? 200 : 201);
}

export async function cancel(req: Request, res: Response): Promise<void> {
  sendData(res, await jobs.cancelJob(contextFrom(req), id(req), req.body as CancelJobInput));
}
