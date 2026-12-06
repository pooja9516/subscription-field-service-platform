import type { ErrorRequestHandler, RequestHandler } from 'express';
import { Prisma } from '@prisma/client';
import { AppError, NotFoundError } from '../lib/errors';
import { logger } from '../lib/logger';

export const notFound: RequestHandler = (req) => {
  throw new NotFoundError(`Route ${req.method} ${req.path}`);
};

interface ErrorBody {
  error: { code: string; message: string; details?: unknown; requestId: string };
}

function body(req: Parameters<ErrorRequestHandler>[1], code: string, message: string, details?: unknown): ErrorBody {
  return { error: { code, message, ...(details !== undefined ? { details } : {}), requestId: req.id } };
}

/**
 * Central error handler: every error leaves the API in one shape
 *   { error: { code, message, details?, requestId } }
 * Unexpected errors are logged with their stack but the client only gets a
 * generic message plus the requestId, so internals are never exposed.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  // Response already started (e.g. streaming): let Express close the connection.
  if (res.headersSent) {
    next(err);
    return;
  }

  // 1. Our own typed errors.
  if (err instanceof AppError) {
    res.status(err.status).json(body(req, err.code, err.message, err.details));
    return;
  }

  // 2. Body-parser errors (malformed JSON, oversized body).
  if (typeof err === 'object' && err !== null && 'type' in err) {
    if (err.type === 'entity.parse.failed') {
      res.status(400).json(body(req, 'BAD_REQUEST', 'Malformed JSON body'));
      return;
    }
    if (err.type === 'entity.too.large') {
      res.status(413).json(body(req, 'PAYLOAD_TOO_LARGE', 'Request body is too large'));
      return;
    }
  }

  // 3. Database constraint errors that a service did not translate itself.
  //    Safety net only: services handle the expected cases with specific messages.
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      res.status(409).json(body(req, 'CONFLICT', 'A record with the same unique value already exists'));
      return;
    }
    if (err.code === 'P2025') {
      res.status(404).json(body(req, 'NOT_FOUND', 'Resource not found'));
      return;
    }
    if (err.code === 'P2003') {
      res.status(422).json(body(req, 'BUSINESS_RULE_VIOLATION', 'A referenced record does not exist or is in use'));
      return;
    }
  }

  // 4. Anything else is a bug or an infrastructure failure.
  logger.error({ err, requestId: req.id }, 'unhandled error');
  res.status(500).json(body(req, 'INTERNAL_ERROR', 'An unexpected error occurred'));
};
