/**
 * Error tracking. Does nothing but log until SENTRY_DSN is set.
 *
 * Errors must not carry people's messages or captions out of our systems, so automatic request and
 * query capture is off, and a failed query is reported without its parameters.
 */
import * as Sentry from '@sentry/node';

export function initErrorTracking(service: 'web' | 'worker', options: { dsn: string | undefined; release: string }): void {
  if (!options.dsn) return;
  Sentry.init({ dsn: options.dsn, ...sentryOptions(service, options.release) });
}

export function sentryOptions(service: 'web' | 'worker', release: string): Sentry.NodeOptions {
  return {
    release,
    // On by default in Sentry 11, and any of it could hold captions, messages or sender IDs.
    dataCollection: {
      userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false,
      graphQL: { document: false, variables: false }, genAI: { inputs: false, outputs: false }, mcp: { inputs: false, outputs: false },
      databaseQueryData: false, stackFrameVariables: false, queues: false,
    },
    defaultIntegrations: false,
    integrations: [Sentry.onUncaughtExceptionIntegration(), Sentry.onUnhandledRejectionIntegration(), Sentry.dedupeIntegration()],
    initialScope: { tags: { service } },
    beforeSend: (event, hint) => {
      const safe = safeError(hint.originalException);
      const exception = event.exception?.values?.at(-1);
      if (safe !== hint.originalException && exception) {
        exception.value = safe.message;
        delete exception.stacktrace; // it was read from the original, and may hold lines of a caption
      }
      return event;
    },
  };
}

/** context holds IDs and counts only, never payloads. */
export function reportError(err: unknown, context: Record<string, string | number> = {}): void {
  const safe = safeError(err);
  console.error(`[error] ${describeError(err)}`, context);
  if (Sentry.isInitialized()) Sentry.captureException(safe, { extra: context });
}

export async function flushErrors(): Promise<void> {
  if (Sentry.isInitialized()) await Sentry.flush(2000);
}

/**
 * Drizzle puts every query parameter, captions included, in the message and stack of a failed query.
 * pg-boss passes errors on as plain objects, so this doesn't rely on getting a real Error.
 */
function safeError(err: unknown): Error {
  if (typeof err !== 'object' || err === null) return new Error(String(err));
  const failedQuery = 'query' in err && 'params' in err;
  if (err instanceof Error && err.message && !failedQuery) return err;

  const { message, stack, cause } = err as { message?: string; stack?: string; cause?: unknown };
  const safe = new Error(failedQuery ? `Database query failed: ${messageOf(cause)}` : messageOf(err));
  const end = stack && message ? stack.indexOf(message) + message.length : 0;
  if (stack) safe.stack = `${safe.name}: ${safe.message}${stack.slice(end)}`;
  return safe;
}

/** A refused connection has no message of its own, only a code or a list of errors. */
function messageOf(err: unknown): string {
  const { message, code, errors } = (err ?? {}) as { message?: string; code?: string; errors?: unknown[] };
  return message || code || (errors?.length ? messageOf(errors[0]) : 'unknown cause');
}

/** One line, safe to log or store. */
export const describeError = (err: unknown): string => safeError(err).message.split('\n')[0]!.slice(0, 500);
