import { SerialErrorCode } from '../../errors/serial-error-code';

/**
 * Internal error classification used by the single `reportError` entry
 * point.
 *
 * - `'fatal'` drives `state$` into `'error'` and tears down the live
 *   session (pump stop + port close).
 * - `'non-fatal'` does not mutate session state.
 * - `'cancelled'`, while `'connecting'`, returns `state$` to `'idle'`
 *   without tearing down a port.
 *
 * Whether the error is also published on `errors$` is chosen by the
 * caller via `emitOnErrors`. Severity does not decide the channel.
 *
 * @internal
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/399 | Issue #399}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/653 | Issue #653}
 */
export type ReportErrorSeverity = 'fatal' | 'non-fatal' | 'cancelled';

/**
 * Maps each {@link SerialErrorCode} that can surface through session
 * `reportError` to its severity. Unmapped codes fall back to `'fatal'`
 * in {@link resolveErrorSeverity}.
 *
 * @internal
 */
export const ERROR_SEVERITY = {
  [SerialErrorCode.READ_FAILED]: 'fatal',
  [SerialErrorCode.CONNECTION_LOST]: 'fatal',
  [SerialErrorCode.PORT_OPEN_FAILED]: 'fatal',
  [SerialErrorCode.OPERATION_CANCELLED]: 'cancelled',
  [SerialErrorCode.UNKNOWN]: 'fatal',
  [SerialErrorCode.LINE_BUFFER_OVERFLOW]: 'non-fatal',
  [SerialErrorCode.BROWSER_NOT_SUPPORTED]: 'non-fatal',
  [SerialErrorCode.PORT_ALREADY_OPEN]: 'non-fatal',
  [SerialErrorCode.PORT_NOT_OPEN]: 'non-fatal',
  [SerialErrorCode.WRITE_FAILED]: 'non-fatal',
  [SerialErrorCode.WRITE_TIMEOUT]: 'non-fatal',
  [SerialErrorCode.WRITE_ABORTED]: 'non-fatal',
} as const satisfies Partial<Record<SerialErrorCode, ReportErrorSeverity>>;

/**
 * Resolve the reporting severity for a normalised {@link SerialErrorCode}.
 *
 * @internal
 */
export function resolveErrorSeverity(
  code: SerialErrorCode,
): ReportErrorSeverity {
  if (code in ERROR_SEVERITY) {
    return ERROR_SEVERITY[code as keyof typeof ERROR_SEVERITY];
  }
  return 'fatal';
}
