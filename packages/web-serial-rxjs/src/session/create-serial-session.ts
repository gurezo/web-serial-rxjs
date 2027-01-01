import { catchError, defer, Observable, Subject, throwError } from 'rxjs';
import { SerialError } from '../errors/serial-error';
import { SerialErrorCode } from '../errors/serial-error-code';
import { createTerminalBuffer } from '../terminal/create-terminal-buffer';
import type { SerialPayload, SerialSendOptions } from '../types';
import { isWebSerialSupported } from './internal/has-web-serial-support';
import { createPortTeardown } from './internal/port-teardown';
import { createReceivePipeline } from './internal/receive-pipeline';
import { createSessionErrorReporter } from './internal/session-error-reporter';
import { createSessionLifecycle } from './internal/session-lifecycle';
import {
  assertValidSendOptions,
  createSendCancelError,
  createSendWriteAbortHandle,
} from './internal/send-write-abort';
import { createSendQueue, SendQueueClearedError } from './send-queue';
import type { SerialSession } from './serial-session';
import {
  resolveSerialSessionOptions,
  type SerialSessionOptions,
} from './serial-session-options';
import { SerialSessionStatus } from './serial-session-state';
import {
  createInitialRuntime,
  createSessionRuntimeController,
} from './session-runtime';

/**
 * Create a {@link SerialSession}.
 *
 * This release wires the internal read pump (#202) and the internal send
 * queue (#203) into the session so that `connect$`, `disconnect$`,
 * `receive$`, `receiveBytes$`, and `send$` all operate end-to-end. Error handling is
 * centralised through a single `reportError` helper (#204, #633) so every
 * failure path normalises through {@link normalizeSerialError}. Operation
 * failures stay on the calling Observable. Session-scoped failures are
 * published on `errors$`.
 *
 * Key behaviors:
 *
 * - `state$` replays the current lifecycle state driven by the internal
 *   {@link SessionRuntime} controller.
 * - `connect$()` opens a user-selected port, starts the internal read pump,
 *   and transitions `idle -> connecting -> connected`.
 * - `disconnect$()` stops the read pump, closes the port, and transitions
 *   `connected -> disconnecting -> idle`. When called during `connecting`,
 *   it cancels the in-flight `connect$()` and returns to `idle`. If `open()`
 *   has started, it completes after that port is released; `state$` may
 *   already be `idle` before that completion. While `requestPort()` is still
 *   pending it completes without waiting, because the picker cannot be
 *   aborted and no port is held yet.
 * - `dispose()` starts permanent teardown immediately and resolves when
 *   the port and read pump are released. `state$` may emit `'disposed'`
 *   first. During `connecting`, it waits for an in-flight `open()` to
 *   release the port and does not wait for `requestPort()`. Deprecated
 *   `dispose$()` is a cold compatibility wrapper around that same teardown.
 * - `receive$` emits UTF-8 decoded text chunks pushed by the pump. It is
 *   **not** subscription-lazy - the pump is started by `connect$` and
 *   decoded text is multicast to all subscribers; late subscribers see only
 *   new data.
 * - `receiveBytes$` emits a copy of each non-empty wire chunk **before**
 *   UTF-8 decoding. It is hot, has no replay, and does not frame protocol
 *   messages. Late subscribers miss past chunks, matching `receive$`.
 * - `lines$` emits the same decoded stream split into line-terminated
 *   segments (`\n`, `\r\n`); a trailing line without a terminator is
 *   buffered. It is also not subscription-lazy relative to the pump.
 * - `send$` enqueues each payload on an internal FIFO queue so concurrent
 *   subscribers are written to the port in call order. The bytes are fixed
 *   when the Observable is subscribed: strings are UTF-8 encoded through a
 *   shared `TextEncoder`, and `Uint8Array` values are copied. Optional
 *   `signal` / `timeoutMs` can abort a queued or in-flight write.
 * - `errors$` publishes session-scoped failures: read-pump errors after
 *   `'connected'`, an unexpected stream close while connected, and
 *   `LINE_BUFFER_OVERFLOW`. `connect$` / `send$` / `disconnect$` failures
 *   go only to that subscriber. Fatal failures still move `state$` to
 *   `'error'` with the same {@link SerialError}. Write failures are
 *   non-fatal and do not mutate `state$`.
 *
 * @param options - Session options. W3C connection fields (`baudRate`,
 *   `dataBits`, …) are passed to `port.open`. `filters` is forwarded to
 *   `navigator.serial.requestPort`. `lineBuffer` / `terminalBuffer` configure
 *   {@link SerialSession.lines$} and {@link SerialSession.terminalText$}.
 *   Omitted fields use {@link resolveSerialSessionOptions} defaults; minimal
 *   callers typically only set `baudRate`.
 * @returns A {@link SerialSession} instance.
 *
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/199 | Issue #199}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/202 | Issue #202}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/203 | Issue #203}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/204 | Issue #204}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/633 | Issue #633}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/397 | Issue #397}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/399 | Issue #399}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/401 | Issue #401}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/655 | Issue #655}
 */
export function createSerialSession(
  options?: SerialSessionOptions,
): SerialSession {
  const resolvedOptions = resolveSerialSessionOptions(options);

  const controller = createSessionRuntimeController(
    createInitialRuntime(isWebSerialSupported()),
  );
  const errorsSubject = new Subject<SerialError>();
  const sendQueue = createSendQueue();
  const textEncoder = new TextEncoder();

  const isDisposed = (): boolean =>
    controller.status === SerialSessionStatus.Disposed;

  // Overflow can only happen after connect, so the callback is wired once
  // reportError exists and before the session is returned.
  let onBufferError: (error: SerialError) => void = () => undefined;
  const receivePipeline = createReceivePipeline({
    resolvedOptions,
    onBufferError: (error) => onBufferError(error),
  });

  const { teardownPump, closePortSafely, captureResources, teardownResources } =
    createPortTeardown({
      receivePipeline,
      sendQueue,
    });

  const { reportError, createDisposedError, whenFatalTeardownSettled } =
    createSessionErrorReporter({
      controller,
      errorsSubject,
      isDisposed,
      captureResources,
      teardownResources,
    });

  onBufferError = (error) => reportError(error, { fallbackCode: error.code });

  const lifecycle = createSessionLifecycle({
    controller,
    resolvedOptions,
    sendQueue,
    receivePipeline,
    errorsSubject,
    isDisposed,
    teardownPump,
    closePortSafely,
    captureResources,
    teardownResources,
    reportError,
    createDisposedError,
    whenFatalTeardownSettled,
  });

  const { receive$, receiveBytes$, lines$ } = receivePipeline;
  const errors$ = errorsSubject.asObservable();
  const terminalText$ = createTerminalBuffer(
    receive$,
    resolvedOptions.terminalBuffer,
  ).text$;

  return {
    connect$: lifecycle.connect$,
    disconnect$: lifecycle.disconnect$,
    dispose: lifecycle.dispose,
    dispose$: lifecycle.dispose$,
    send$(data: SerialPayload, options?: SerialSendOptions): Observable<void> {
      return defer(() => {
        if (isDisposed()) {
          throw createDisposedError();
        }

        assertValidSendOptions(options);

        const payload = snapshotSerialPayload(data, textEncoder);
        const abortHandle = createSendWriteAbortHandle();

        return new Observable<void>((subscriber) => {
          let writeStarted = false;
          let finished = false;
          let timeoutId: ReturnType<typeof setTimeout> | undefined;
          let queueSubscription: { unsubscribe: () => void } = {
            unsubscribe: () => undefined,
          };

          const cleanupWatchers = (): void => {
            if (timeoutId !== undefined) {
              clearTimeout(timeoutId);
              timeoutId = undefined;
            }
            options?.signal?.removeEventListener('abort', onSignalAbort);
          };

          const settleError = (error: unknown): void => {
            if (finished || subscriber.closed) {
              return;
            }
            finished = true;
            cleanupWatchers();
            subscriber.error(error);
          };

          const requestCancel = (reason: 'timeout' | 'signal'): void => {
            if (
              finished ||
              abortHandle.reason ||
              abortHandle.writeSucceeded
            ) {
              return;
            }
            abortHandle.reason = reason;
            const error = createSendCancelError(reason);

            if (!writeStarted) {
              settleError(error);
              queueSubscription.unsubscribe();
              return;
            }

            void lifecycle.abortInFlightWrite().catch((fatalError: unknown) => {
              abortHandle.fatalError =
                fatalError instanceof SerialError
                  ? fatalError
                  : abortHandle.fatalError;
            });
          };

          const onSignalAbort = (): void => {
            requestCancel('signal');
          };

          if (options?.timeoutMs !== undefined) {
            timeoutId = setTimeout(() => {
              requestCancel('timeout');
            }, options.timeoutMs);
          }
          options?.signal?.addEventListener('abort', onSignalAbort);

          queueSubscription = sendQueue
            .enqueue(async () => {
              writeStarted = true;
              if (abortHandle.reason) {
                throw createSendCancelError(abortHandle.reason);
              }
              try {
                await lifecycle.writeToPort(payload, abortHandle);
              } catch (error) {
                if (abortHandle.fatalError) {
                  throw abortHandle.fatalError;
                }
                throw reportError(error, {
                  fallbackCode: SerialErrorCode.WRITE_FAILED,
                  messagePrefix: 'Failed to write data',
                  emitOnErrors: false,
                });
              }
            })
            .subscribe({
              next: () => {
                if (!finished && !subscriber.closed) {
                  finished = true;
                  cleanupWatchers();
                  subscriber.next();
                }
              },
              error: (error: unknown) => {
                settleError(error);
              },
              complete: () => {
                if (!finished && !subscriber.closed) {
                  finished = true;
                  cleanupWatchers();
                  subscriber.complete();
                }
              },
            });

          return () => {
            cleanupWatchers();
            queueSubscription.unsubscribe();
          };
        });
      }).pipe(
        catchError((error: unknown) => {
          if (error instanceof SendQueueClearedError) {
            return throwError(
              () =>
                new SerialError(
                  SerialErrorCode.PORT_NOT_OPEN,
                  'Cannot send data while session is not connected',
                ),
            );
          }
          return throwError(() => error);
        }),
      );
    },
    state$: controller.state$,
    errors$,
    receive$,
    receiveBytes$,
    terminalText$,
    lines$,
  } satisfies SerialSession;
}

/**
 * Freeze the bytes that {@link SerialSession.send$} will write.
 *
 * Runs when the cold Observable is subscribed, which is also when the send
 * is enqueued. `Uint8Array` values are copied so a later mutation of the
 * caller's buffer cannot change a queued write. Strings are immutable and
 * are UTF-8 encoded at the same moment. `new Uint8Array(data)` copies the
 * view (including `subarray`) into a new buffer. `Buffer#slice` is not used
 * because it shares the underlying memory.
 */
function snapshotSerialPayload(
  data: SerialPayload,
  textEncoder: TextEncoder,
): Uint8Array {
  return typeof data === 'string'
    ? textEncoder.encode(data)
    : new Uint8Array(data);
}
