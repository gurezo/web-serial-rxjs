import { SerialError } from '../../errors/serial-error';
import { SerialErrorCode } from '../../errors/serial-error-code';
import type { SerialSendOptions } from '../../types';

/**
 * Why an opt-in `send$` write is being cancelled.
 *
 * @internal
 */
export type SendWriteAbortReason = 'timeout' | 'signal';

/**
 * Mutable abort state shared by one `send$` subscription and the in-flight
 * {@link SessionLifecycle.writeToPort} call.
 *
 * @internal
 */
export interface SendWriteAbortHandle {
  reason: SendWriteAbortReason | null;
  fatalError: SerialError | null;
  writeSucceeded: boolean;
  abortStarted: boolean;
  abortPromise: Promise<void> | null;
}

/**
 * @internal
 */
export function createSendWriteAbortHandle(): SendWriteAbortHandle {
  return {
    reason: null,
    fatalError: null,
    writeSucceeded: false,
    abortStarted: false,
    abortPromise: null,
  };
}

/**
 * @internal
 */
export function createWriteTimeoutError(): SerialError {
  return new SerialError(
    SerialErrorCode.WRITE_TIMEOUT,
    'Serial write timed out',
  );
}

/**
 * @internal
 */
export function createWriteAbortedError(): SerialError {
  return new SerialError(
    SerialErrorCode.WRITE_ABORTED,
    'Serial write was aborted',
  );
}

/**
 * @internal
 */
export function createSendCancelError(
  reason: SendWriteAbortReason,
): SerialError {
  return reason === 'timeout'
    ? createWriteTimeoutError()
    : createWriteAbortedError();
}

/**
 * Validate optional `send$` controls at subscribe time.
 *
 * Already-aborted signals fail with {@link SerialErrorCode.WRITE_ABORTED}.
 * Invalid `timeoutMs` values fail with {@link SerialErrorCode.WRITE_TIMEOUT}.
 * Neither path starts a write.
 *
 * @internal
 */
export function assertValidSendOptions(options?: SerialSendOptions): void {
  if (options === undefined) {
    return;
  }

  if (options.signal?.aborted) {
    throw new SerialError(
      SerialErrorCode.WRITE_ABORTED,
      'Cannot send data because signal is already aborted',
    );
  }

  if (options.timeoutMs !== undefined) {
    const { timeoutMs } = options;
    if (
      typeof timeoutMs !== 'number' ||
      !Number.isFinite(timeoutMs) ||
      timeoutMs <= 0
    ) {
      throw new SerialError(
        SerialErrorCode.WRITE_TIMEOUT,
        'send$ timeoutMs must be a finite number greater than 0',
      );
    }
  }
}
