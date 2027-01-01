/**
 * Error codes for serial port operations.
 *
 * These codes identify specific error conditions that can occur when working with
 * serial ports. Each error code corresponds to a specific failure scenario, making
 * it easier to handle errors programmatically.
 *
 * @example
 * ```typescript
 * import { firstValueFrom } from 'rxjs';
 * import {
 *   createSerialSession,
 *   SerialError,
 *   SerialErrorCode,
 * } from '@gurezo/web-serial-rxjs';
 *
 * const session = createSerialSession({ baudRate: 115200 });
 *
 * try {
 *   await firstValueFrom(session.connect$());
 * } catch (error) {
 *   if (error instanceof SerialError) {
 *     switch (error.code) {
 *       case SerialErrorCode.BROWSER_NOT_SUPPORTED:
 *         console.error('Please use a supported desktop browser (Chrome, Edge, Opera, or Firefox 151+)');
 *         break;
 *       case SerialErrorCode.OPERATION_CANCELLED:
 *         console.log('User cancelled port selection');
 *         break;
 *       // ... handle other error codes
 *     }
 *   }
 * }
 * ```
 */
export const SerialErrorCode = {
  /**
   * Browser does not support the Web Serial API.
   *
   * Emitted on `connect$` when `navigator.serial` is unavailable.
   *
   * **Suggested action**: Inform the user to use a supported browser.
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/438 | Issue #438}
   */
  BROWSER_NOT_SUPPORTED: 'BROWSER_NOT_SUPPORTED',

  /**
   * Failed to open the serial port.
   *
   * Emitted on `connect$` when `port.open()` rejects.
   *
   * **Suggested action**: Verify connection parameters and check hardware connections.
   */
  PORT_OPEN_FAILED: 'PORT_OPEN_FAILED',

  /**
   * Serial port is already open.
   *
   * Emitted on `connect$` when the session is not in `'idle'` or `'error'`
   * (non-fatal; session state is unchanged).
   *
   * **Suggested action**: Disconnect the current port before connecting a new one.
   */
  PORT_ALREADY_OPEN: 'PORT_ALREADY_OPEN',

  /**
   * Serial port is not open.
   *
   * Emitted when `send$` or `disconnect$` is called in an invalid session
   * state (for example before `connect$` completes).
   *
   * **Suggested action**: Call {@link SerialSession.connect$} before sending data.
   */
  PORT_NOT_OPEN: 'PORT_NOT_OPEN',

  /**
   * Failed to read from the serial port.
   *
   * This error occurs when reading data from the port fails, typically due to
   * connection loss, hardware issues, or stream errors.
   *
   * **Suggested action**: Check the connection and hardware, then retry the read operation.
   */
  READ_FAILED: 'READ_FAILED',

  /**
   * Failed to write to the serial port.
   *
   * This error occurs when writing data to the port fails, typically due to
   * connection loss, hardware issues, or stream errors.
   *
   * **Suggested action**: Check the connection and hardware, then retry the write operation.
   */
  WRITE_FAILED: 'WRITE_FAILED',

  /**
   * A `send$` write exceeded {@link SerialSendOptions.timeoutMs}, or
   * `timeoutMs` was invalid at subscribe time.
   *
   * Delivered only to that `send$` subscriber. `errors$` does not emit it.
   * When abort succeeds the session stays `'connected'`. The removed
   * `OPERATION_TIMEOUT` code is not restored.
   *
   * **Suggested action**: Retry the send, raise `timeoutMs`, or inspect
   * hardware flow control if writes stall.
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/699 | Issue #699}
   */
  WRITE_TIMEOUT: 'WRITE_TIMEOUT',

  /**
   * A `send$` write was aborted by {@link SerialSendOptions.signal}, or
   * `signal` was already aborted at subscribe time.
   *
   * Delivered only to that `send$` subscriber. `errors$` does not emit it.
   * When abort succeeds the session stays `'connected'`.
   * {@link SerialErrorCode.OPERATION_CANCELLED} remains reserved for port
   * picker cancellation.
   *
   * **Suggested action**: Treat as a caller-requested cancel. Retry only if
   * the application still wants the payload written.
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/699 | Issue #699}
   */
  WRITE_ABORTED: 'WRITE_ABORTED',

  /**
   * Serial port connection was lost.
   *
   * This error occurs when the connection to the serial port is unexpectedly
   * terminated, such as when the device is disconnected or the port is closed
   * by another process.
   *
   * **Suggested action**: Check the physical connection and reconnect if needed.
   */
  CONNECTION_LOST: 'CONNECTION_LOST',

  /**
   * Invalid filter options provided.
   *
   * This error occurs when port filter options are invalid, such as when
   * filter values are out of range or missing required fields.
   *
   * **Suggested action**: Verify filter options match the expected format and value ranges.
   */
  INVALID_FILTER_OPTIONS: 'INVALID_FILTER_OPTIONS',

  /**
   * The user dismissed the port selection dialog.
   *
   * Emitted when `requestPort()` rejects with `NotFoundError` before a port
   * exists. `connect$` errors with this code; `errors$` does not emit it;
   * `state$` returns to `'idle'` without entering `'error'`. Write failures
   * and disconnect cancellation use other codes.
   *
   * **Suggested action**: This is a normal condition - no action required, but you may want
   * to inform the user that port selection was cancelled.
   */
  OPERATION_CANCELLED: 'OPERATION_CANCELLED',

  /**
   * Internal line buffer exceeded its configured size limit.
   *
   * This error occurs when the incomplete line tail held by the {@link SerialSession.lines$}
   * framing buffer grows beyond {@link SerialSessionOptions.lineBuffer} `maxChars`.
   * Leading characters are discarded to bound memory; the session remains connected.
   *
   * **Suggested action**: Increase `lineBuffer.maxChars`, handle framing on `receive$`,
   * or ensure the device sends line terminators.
   */
  LINE_BUFFER_OVERFLOW: 'LINE_BUFFER_OVERFLOW',

  /**
   * Invalid terminal buffer options provided.
   *
   * This error occurs when {@link SerialSessionOptions.terminalBuffer} values are
   * out of range, such as a negative or non-integer `maxLines` or `maxChars`.
   *
   * **Suggested action**: Verify `terminalBuffer` options match the documented
   * ranges and value types.
   */
  INVALID_TERMINAL_BUFFER_OPTIONS: 'INVALID_TERMINAL_BUFFER_OPTIONS',

  /**
   * Invalid line buffer options provided.
   *
   * This error occurs when {@link SerialSessionOptions.lineBuffer} values are
   * out of range, such as a negative or non-integer `maxChars`.
   *
   * **Suggested action**: Verify `lineBuffer` options match the documented
   * ranges and value types.
   */
  INVALID_LINE_BUFFER_OPTIONS: 'INVALID_LINE_BUFFER_OPTIONS',

  /**
   * Invalid connection options provided.
   *
   * This error occurs when connection fields such as `baudRate` are out of
   * range at session creation time.
   *
   * **Suggested action**: Verify connection options match the documented
   * ranges and value types.
   */
  INVALID_CONNECTION_OPTIONS: 'INVALID_CONNECTION_OPTIONS',

  /**
   * Session has been disposed and can no longer be used.
   *
   * This error occurs when calling {@link SerialSession.connect$} or
   * {@link SerialSession.send$} after {@link SerialSession.dispose} has
   * settled. Create a new session instead of reusing a disposed instance.
   *
   * **Suggested action**: Call {@link SerialSession.dispose} only when
   * permanently tearing down a session, then create a new one if needed.
   */
  SESSION_DISPOSED: 'SESSION_DISPOSED',

  /**
   * Unknown error occurred.
   *
   * Emitted as a fallback when dispose or disconnect encounters an error that
   * cannot be classified more specifically. The underlying failure is on
   * {@link SerialError.context | context.cause}.
   *
   * **Suggested action**: Check the error message and `context.cause` for more details.
   */
  UNKNOWN: 'UNKNOWN',
} as const;

/**
 * String union of allowed {@link SerialErrorCode} runtime values
 * (same set as the values on the {@link SerialErrorCode} object).
 */
export type SerialErrorCode =
  (typeof SerialErrorCode)[keyof typeof SerialErrorCode];
