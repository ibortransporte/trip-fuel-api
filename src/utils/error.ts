import type { Response } from 'express';
import { z } from 'zod';

// ----------------------------------------------------------------------

export class FluxuError extends Error {
  status;
  message;
  error;

  constructor({
    status,
    message,
    error,
  }: {
    status: number;
    message: string;
    error?: unknown;
  }) {
    super(message);
    this.name = this.constructor.name;
    //
    this.message = message;
    this.status = status;
    this.error = error;
  }
}

// ----------------------------------------------------------------------

/** Logs the error; when `res` is given (Express route), also answers the request. */
export const errorHandler = ({
  origin,
  error,
  res,
}: {
  origin: string;
  error: unknown;
  res?: Response;
}) => {
  if (!res) {
    console.error(`[Fluxu] Error (${origin}): `, error);
    return;
  }

  if (error instanceof z.ZodError) {
    res.status(400).json({
      message: 'Requisição inválida.',
      invalidFields: error.issues.map((e) =>
        e.path.length > 0 ? e.path.join('.') : e.message,
      ),
    });
    return;
  }

  if (error instanceof FluxuError) {
    if (error.status >= 500) {
      console.error(`[Fluxu] Error (${origin}): `, error);
    }
    res.status(error.status).json({ message: error.message });
    return;
  }

  console.error(`[Fluxu] Error (${origin}): `, error);
  res.status(500).json({ message: 'Ocorreu um erro inesperado.' });
};

// ----------------------------------------------------------------------

/** Serializable version of an error, saved in `sync_job.error`. */
export const errorParser = (
  error: unknown,
): { type: string; message: string; error: string } => {
  if (error instanceof FluxuError) {
    return {
      type: 'FluxuError',
      message: error.message,
      // getOwnPropertyNames throws on null/undefined (FluxuError without `error`)
      error:
        error.error !== null && typeof error.error === 'object'
          ? JSON.stringify(error.error, Object.getOwnPropertyNames(error.error))
          : JSON.stringify(error.error ?? null),
    };
  }
  if (error instanceof Error) {
    return {
      type: 'Error',
      message: error.message,
      error: JSON.stringify(error, Object.getOwnPropertyNames(error)),
    };
  }
  return {
    type: 'unknown',
    message: 'unknown',
    error:
      typeof error === 'object'
        ? JSON.stringify(error, Object.getOwnPropertyNames(error))
        : JSON.stringify(error),
  };
};
