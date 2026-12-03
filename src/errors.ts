export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function validationError(fields: Record<string, string>, message = '输入不符合要求'): HttpError {
  return new HttpError(400, 'VALIDATION_FAILED', message, { fields });
}

export const notFound = (message = '找不到该记录'): HttpError => new HttpError(404, 'NOT_FOUND', message);
