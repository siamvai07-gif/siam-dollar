export type AdminErrorPayload = {
  error?: string;
  message?: string;
  retryAfterSeconds?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isResponse(value: unknown): value is Response {
  return typeof Response !== 'undefined' && value instanceof Response;
}

export function adminErrorStatus(context: unknown): number | undefined {
  if (isResponse(context)) return context.status;
  if (isRecord(context) && typeof context.status === 'number') return context.status;
  return undefined;
}

export async function adminErrorPayload(context: unknown): Promise<AdminErrorPayload | null> {
  let payload: unknown = context;

  if (isResponse(context)) {
    try {
      // Keep the SDK's original response body available to other error handlers.
      payload = await context.clone().json();
    } catch {
      return null;
    }
  }

  if (!isRecord(payload)) return null;

  const result: AdminErrorPayload = {};
  if (typeof payload.error === 'string') result.error = payload.error;
  if (typeof payload.message === 'string') result.message = payload.message;
  if (typeof payload.retryAfterSeconds === 'number' && Number.isFinite(payload.retryAfterSeconds)) {
    result.retryAfterSeconds = payload.retryAfterSeconds;
  }
  return Object.keys(result).length ? result : null;
}
