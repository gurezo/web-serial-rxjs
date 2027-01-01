import { defer, from, Observable, type Subject, type Subscriber } from 'rxjs';
import { SerialError } from '../../errors/serial-error';
import { SerialErrorCode } from '../../errors/serial-error-code';
import { buildRequestOptions } from './build-request-options';
import { isWebSerialSupported } from './has-web-serial-support';
import type { ReceivePipeline } from './receive-pipeline';
import type {
  SessionResources,
  TeardownResourcesOptions,
} from './port-teardown';
import type { ReportErrorOptions } from './session-error-reporter';
import {
  isNotFoundDomException,
  normalizeSerialError,
} from '../normalize-serial-error';
import { createReadPump, type ReadPump } from '../read-pump';
import type { SendQueue } from '../send-queue';
import type { ResolvedSerialSessionOptions } from '../serial-session-options';
import { SerialSessionStatus } from '../serial-session-state';
import {
  createSendCancelError,
  type SendWriteAbortHandle,
} from './send-write-abort';
import {
  createConnectedRuntime,
  createConnectingRuntime,
  createDisconnectingRuntime,
  createDisposedRuntime,
  createIdleRuntime,
  type SessionRuntime,
  type SessionRuntimeController,
} from '../session-runtime';

/**
 * In-flight `connect$` attempt. Generation and cancellation live here so
 * each stage can drop stale results without sharing locals across `run`.
 *
 * @internal
 */
interface ConnectAttempt {
  readonly subscriber: Subscriber<void>;
  readonly waitForPrevious: Promise<void> | null;
  isCurrent: () => boolean;
  selectedPort: SerialPort | null;
  opened: boolean;
  pump: ReadPump | null;
  openRelease: Promise<void> | undefined;
  resolveOpenRelease: (() => void) | undefined;
}

/**
 * Dependencies for {@link createSessionLifecycle}.
 *
 * @internal
 */
export interface SessionLifecycleDeps {
  controller: SessionRuntimeController;
  resolvedOptions: ResolvedSerialSessionOptions;
  sendQueue: SendQueue;
  receivePipeline: ReceivePipeline;
  errorsSubject: Subject<SerialError>;
  isDisposed: () => boolean;
  teardownPump: (pump: ReadPump | null) => Promise<void>;
  closePortSafely: (port: SerialPort | null) => Promise<void>;
  captureResources: (runtime: SessionRuntime) => SessionResources;
  teardownResources: (
    resources: SessionResources,
    options?: TeardownResourcesOptions,
  ) => Promise<void>;
  reportError: (error: unknown, options: ReportErrorOptions) => SerialError;
  createDisposedError: () => SerialError;
  /**
   * In-flight fatal teardown, or `null` when the port is not being released.
   * Awaited at the start of `connect$` so `open()` does not overlap `close()`.
   */
  whenFatalTeardownSettled: () => Promise<void> | null;
}

/**
 * Port and pump lifecycle operations for {@link createSerialSession}.
 *
 * @internal
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/401 | Issue #401}
 */
export interface SessionLifecycle {
  connect$: () => Observable<void>;
  disconnect$: () => Observable<void>;
  dispose: () => Promise<void>;
  dispose$: () => Observable<void>;
  writeToPort: (
    payload: Uint8Array,
    abortHandle?: SendWriteAbortHandle,
  ) => Promise<void>;
  abortInFlightWrite: () => Promise<void>;
}

/**
 * @internal
 */
export function createSessionLifecycle(
  deps: SessionLifecycleDeps,
): SessionLifecycle {
  const {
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
  } = deps;

  const completeSubjects = (): void => {
    controller.complete();
    errorsSubject.complete();
    receivePipeline.complete();
  };

  // Set only in the turn that calls open(). disconnect$ and dispose wait on
  // it so completion means the opened port has been released. requestPort()
  // is excluded: it cannot be aborted and may never settle, and no port is
  // held until open().
  let pendingOpenRelease: Promise<void> | null = null;
  let disposal: Promise<void> | null = null;

  const dispose = (): Promise<void> => {
    if (disposal) {
      return disposal;
    }

    disposal = (async (): Promise<void> => {
      if (isDisposed()) {
        return;
      }

      const snapshot = controller.runtime;
      const openRelease =
        snapshot.status === SerialSessionStatus.Connecting
          ? pendingOpenRelease
          : null;
      const resources = captureResources(snapshot);
      controller.transition(createDisposedRuntime());

      try {
        resources.cancelConnect?.();
        if (openRelease) {
          await openRelease;
        }
        await teardownResources(resources, { closeMode: 'safe' });
        completeSubjects();
      } catch (error) {
        throw normalizeSerialError(error, {
          fallbackCode: SerialErrorCode.UNKNOWN,
          messagePrefix: 'Unexpected dispose failure',
        });
      }
    })();

    return disposal;
  };

  const dispose$ = (): Observable<void> => defer(() => from(dispose()));

  let activeWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  let activeAbortHandle: SendWriteAbortHandle | null = null;

  const fatalAbortFailure = (error: unknown): SerialError =>
    reportError(error, {
      fallbackCode: SerialErrorCode.CONNECTION_LOST,
      messagePrefix: 'Failed to abort serial write',
      emitOnErrors: true,
    });

  const ensureWritableReusable = (handle: SendWriteAbortHandle): void => {
    const runtime = controller.runtime;
    if (
      runtime.status !== SerialSessionStatus.Connected ||
      !runtime.port.writable
    ) {
      const fatal = fatalAbortFailure(
        new Error('Serial writable is unavailable after write abort'),
      );
      handle.fatalError = fatal;
      throw fatal;
    }

    try {
      const probe = runtime.port.writable.getWriter();
      probe.releaseLock();
    } catch (error) {
      const fatal = fatalAbortFailure(error);
      handle.fatalError = fatal;
      throw fatal;
    }
  };

  const abortActiveWriter = async (
    handle: SendWriteAbortHandle,
  ): Promise<void> => {
    if (handle.abortPromise) {
      await handle.abortPromise;
      return;
    }

    const writer = activeWriter;
    if (!writer) {
      return;
    }

    handle.abortStarted = true;
    handle.abortPromise = (async (): Promise<void> => {
      try {
        await writer.abort();
      } catch (error) {
        const fatal = fatalAbortFailure(error);
        handle.fatalError = fatal;
        throw fatal;
      }
    })();
    await handle.abortPromise;
  };

  const abortInFlightWrite = async (): Promise<void> => {
    const handle = activeAbortHandle;
    if (!handle?.reason || handle.writeSucceeded) {
      return;
    }
    await abortActiveWriter(handle);
  };

  const writeToPort = async (
    payload: Uint8Array,
    abortHandle?: SendWriteAbortHandle,
  ): Promise<void> => {
    if (abortHandle?.reason) {
      throw createSendCancelError(abortHandle.reason);
    }

    const runtime = controller.runtime;
    if (
      runtime.status !== SerialSessionStatus.Connected ||
      !runtime.port.writable
    ) {
      throw new SerialError(
        SerialErrorCode.PORT_NOT_OPEN,
        'Cannot send data while session is not connected',
      );
    }
    const writer = runtime.port.writable.getWriter();
    activeWriter = writer;
    activeAbortHandle = abortHandle ?? null;
    let cancelled = false;
    try {
      if (abortHandle?.reason) {
        await abortActiveWriter(abortHandle);
        cancelled = true;
      } else {
        await writer.write(payload);
        if (abortHandle) {
          abortHandle.writeSucceeded = true;
        }
      }
    } catch (error) {
      if (abortHandle?.fatalError) {
        cancelled = true;
      } else if (abortHandle?.reason) {
        if (!abortHandle.abortStarted) {
          await abortActiveWriter(abortHandle);
        } else if (abortHandle.abortPromise) {
          await abortHandle.abortPromise;
        }
        cancelled = true;
      } else {
        throw error;
      }
    } finally {
      activeWriter = null;
      activeAbortHandle = null;
      try {
        writer.releaseLock();
      } catch {
        // releaseLock throws when the stream is already errored; the real
        // failure is surfaced through the write() rejection above so we
        // intentionally swallow this secondary error.
      }
    }

    if (cancelled && abortHandle) {
      if (abortHandle.fatalError) {
        throw abortHandle.fatalError;
      }
      if (abortHandle.reason) {
        ensureWritableReusable(abortHandle);
        throw createSendCancelError(abortHandle.reason);
      }
    }
  };

  // A connect attempt can outlive unsubscribe while `requestPort` is still
  // pending. The generation drops that attempt's results. The next attempt
  // waits while a previous connect is in flight, and while a fatal teardown
  // is still closing the port. With neither pending, `requestPort` still
  // starts in the subscribe turn.
  let connectGeneration = 0;
  let connectInFlight: Promise<void> | null = null;

  // Connecting runtime does not hold the port, so reportError's fatal
  // teardown cannot close a port opened before the connected transition.
  const releaseOpenedPort = async (
    openedPump: ReadPump | null,
    openedPort: SerialPort | null,
  ): Promise<void> => {
    await teardownPump(openedPump);
    await closePortSafely(openedPort);
  };

  const waitForConnectGates = (
    attempt: ConnectAttempt,
  ): Promise<boolean> | null => {
    const fatalTeardown = whenFatalTeardownSettled();
    if (!fatalTeardown && !attempt.waitForPrevious) {
      return null;
    }

    return (async (): Promise<boolean> => {
      if (fatalTeardown) {
        await fatalTeardown;
        if (!attempt.isCurrent()) {
          return false;
        }
      }
      if (attempt.waitForPrevious) {
        await attempt.waitForPrevious;
      }
      return attempt.isCurrent();
    })();
  };

  const selectPort = async (
    attempt: ConnectAttempt,
  ): Promise<SerialPort | null> => {
    try {
      const selectedPort = await navigator.serial.requestPort(
        buildRequestOptions(resolvedOptions),
      );
      if (!attempt.isCurrent()) {
        return null;
      }
      attempt.selectedPort = selectedPort;
      return selectedPort;
    } catch (error) {
      if (!attempt.isCurrent()) {
        return null;
      }

      // Picker cancel is NotFoundError before a port exists.
      // `cancelled` severity returns to idle. The error stays on connect$.
      if (isNotFoundDomException(error)) {
        const reported = reportError(error, {
          fallbackCode: SerialErrorCode.OPERATION_CANCELLED,
          mapNotFoundError: true,
          emitOnErrors: false,
        });
        if (attempt.isCurrent()) {
          attempt.subscriber.error(reported);
        }
        return null;
      }

      const reported = reportError(error, {
        fallbackCode: SerialErrorCode.PORT_OPEN_FAILED,
        messagePrefix: 'Failed to open port',
        emitOnErrors: false,
      });
      if (attempt.isCurrent()) {
        attempt.subscriber.error(reported);
      }
      return null;
    }
  };

  const openPort = async (
    selectedPort: SerialPort,
    attempt: ConnectAttempt,
  ): Promise<SerialPort | null> => {
    attempt.openRelease = new Promise<void>((resolve) => {
      attempt.resolveOpenRelease = resolve;
    });
    pendingOpenRelease = attempt.openRelease;

    try {
      await selectedPort.open({
        baudRate: resolvedOptions.baudRate,
        dataBits: resolvedOptions.dataBits,
        stopBits: resolvedOptions.stopBits,
        parity: resolvedOptions.parity,
        bufferSize: resolvedOptions.bufferSize,
        flowControl: resolvedOptions.flowControl,
      } satisfies SerialOptions);
      attempt.opened = true;
    } catch (error) {
      if (!attempt.isCurrent()) {
        if (attempt.opened && attempt.selectedPort) {
          await releaseOpenedPort(null, attempt.selectedPort);
        }
        return null;
      }

      if (attempt.selectedPort) {
        await releaseOpenedPort(null, attempt.selectedPort);
      }
      if (!attempt.isCurrent()) {
        return null;
      }
      const reported = reportError(error, {
        fallbackCode: SerialErrorCode.PORT_OPEN_FAILED,
        messagePrefix: 'Failed to open port',
        emitOnErrors: false,
      });
      if (attempt.isCurrent()) {
        attempt.subscriber.error(reported);
      }
      return null;
    }

    if (!attempt.isCurrent()) {
      if (attempt.opened && attempt.selectedPort) {
        await releaseOpenedPort(null, attempt.selectedPort);
      }
      return null;
    }

    return selectedPort;
  };

  const startPumpAndConnect = async (
    selectedPort: SerialPort,
    attempt: ConnectAttempt,
  ): Promise<void> => {
    let startupError: SerialError | null = null;
    let transitioned = false;
    try {
      receivePipeline.clearLineBuffer();
      attempt.pump = createReadPump(selectedPort, {
        onBytes: receivePipeline.handleBytes,
        onChunk: receivePipeline.handleChunk,
        onError: (pumpError) => {
          // A synchronous failure inside start() happens before connected
          // and belongs to connect$. Later read errors run after
          // transitioned is set and belong to errors$ only.
          const duringConnect = !transitioned;
          const reported = reportError(pumpError, {
            fallbackCode: SerialErrorCode.READ_FAILED,
            messagePrefix: 'Read pump failed',
            emitOnErrors: !duringConnect,
          });
          if (duringConnect) {
            startupError = reported;
          }
        },
        onDone: () => {
          if (controller.status !== SerialSessionStatus.Connected) {
            return;
          }
          reportError(
            new SerialError(
              SerialErrorCode.CONNECTION_LOST,
              'Read pump ended unexpectedly: stream closed while connected',
            ),
            {
              fallbackCode: SerialErrorCode.CONNECTION_LOST,
            },
          );
        },
      });
      attempt.pump.start();
      if (startupError || !attempt.isCurrent()) {
        await releaseOpenedPort(attempt.pump, selectedPort);
        if (attempt.isCurrent() && startupError) {
          attempt.subscriber.error(startupError);
        }
        return;
      }

      sendQueue.clear();
      if (!attempt.isCurrent()) {
        await releaseOpenedPort(attempt.pump, selectedPort);
        return;
      }

      controller.transition(
        createConnectedRuntime(selectedPort, attempt.pump),
      );
      transitioned = true;
      attempt.subscriber.next();
      attempt.subscriber.complete();
    } catch (error) {
      if (!transitioned) {
        await releaseOpenedPort(attempt.pump, selectedPort);
      }
      if (!attempt.isCurrent() || transitioned) {
        return;
      }
      if (startupError) {
        attempt.subscriber.error(startupError);
        return;
      }
      const reported = reportError(error, {
        fallbackCode: SerialErrorCode.UNKNOWN,
        messagePrefix: 'Unexpected connect failure',
        emitOnErrors: false,
      });
      if (!attempt.isCurrent()) {
        return;
      }
      attempt.subscriber.error(reported);
    }
  };

  const connect$ = (): Observable<void> =>
    new Observable<void>((subscriber) => {
      if (isDisposed()) {
        subscriber.error(createDisposedError());
        return;
      }

      if (!isWebSerialSupported()) {
        const error = reportError(
          new SerialError(
            SerialErrorCode.BROWSER_NOT_SUPPORTED,
            'Web Serial API is not supported in this environment',
          ),
          {
            fallbackCode: SerialErrorCode.BROWSER_NOT_SUPPORTED,
            emitOnErrors: false,
          },
        );
        subscriber.error(error);
        return;
      }

      const current = controller.status;
      if (
        current !== SerialSessionStatus.Idle &&
        current !== SerialSessionStatus.Error
      ) {
        const error = reportError(
          new SerialError(
            SerialErrorCode.PORT_ALREADY_OPEN,
            `Cannot connect while session state is '${current}'`,
          ),
          {
            fallbackCode: SerialErrorCode.PORT_ALREADY_OPEN,
            emitOnErrors: false,
          },
        );
        subscriber.error(error);
        return;
      }

      const generation = ++connectGeneration;
      let cancelled = false;
      let settlePrevious = (): void => undefined;
      const finished = new Promise<void>((resolve) => {
        settlePrevious = resolve;
      });
      const waitForPrevious = connectInFlight;
      connectInFlight = finished;
      const isCurrentAttempt = (): boolean =>
        !cancelled && generation === connectGeneration && !isDisposed();

      const cancelInFlightConnect = (): void => {
        cancelled = true;
        if (
          generation === connectGeneration &&
          controller.status === SerialSessionStatus.Connecting
        ) {
          controller.transition(createIdleRuntime());
        }
      };
      controller.transition(createConnectingRuntime(cancelInFlightConnect));

      const attempt: ConnectAttempt = {
        subscriber,
        waitForPrevious,
        isCurrent: isCurrentAttempt,
        selectedPort: null,
        opened: false,
        pump: null,
        openRelease: undefined,
        resolveOpenRelease: undefined,
      };

      const run = async (): Promise<void> => {
        try {
          const gates = waitForConnectGates(attempt);
          if (gates) {
            if (!(await gates)) {
              return;
            }
          } else if (!attempt.isCurrent()) {
            return;
          }

          const port = await selectPort(attempt);
          if (!port) {
            return;
          }
          const opened = await openPort(port, attempt);
          if (!opened) {
            return;
          }
          await startPumpAndConnect(opened, attempt);
        } finally {
          attempt.resolveOpenRelease?.();
          if (
            attempt.openRelease &&
            pendingOpenRelease === attempt.openRelease
          ) {
            pendingOpenRelease = null;
          }
          settlePrevious();
          if (connectInFlight === finished) {
            connectInFlight = null;
          }
        }
      };

      void run();

      return () => {
        cancelInFlightConnect();
      };
    });

  const disconnect$ = (): Observable<void> =>
    new Observable<void>((subscriber) => {
      if (isDisposed()) {
        subscriber.next();
        subscriber.complete();
        return;
      }

      const runtime = controller.runtime;

      if (
        runtime.status === SerialSessionStatus.Idle ||
        runtime.status === SerialSessionStatus.Unsupported ||
        runtime.status === SerialSessionStatus.Disconnecting
      ) {
        subscriber.next();
        subscriber.complete();
        return;
      }

      if (runtime.status === SerialSessionStatus.Connecting) {
        const release = pendingOpenRelease;
        runtime.cancel();
        if (!release) {
          subscriber.next();
          subscriber.complete();
          return;
        }

        const waitForRelease = async (): Promise<void> => {
          await release;
          subscriber.next();
          subscriber.complete();
        };
        void waitForRelease();
        return;
      }

      if (
        runtime.status !== SerialSessionStatus.Connected &&
        runtime.status !== SerialSessionStatus.Error
      ) {
        const error = reportError(
          new SerialError(
            SerialErrorCode.PORT_NOT_OPEN,
            `Cannot disconnect while session state is '${runtime.status}'`,
          ),
          {
            fallbackCode: SerialErrorCode.PORT_NOT_OPEN,
            emitOnErrors: false,
          },
        );
        subscriber.error(error);
        return;
      }

      const resources = captureResources(runtime);
      controller.transition(createDisconnectingRuntime(resources.port));

      const run = async (): Promise<void> => {
        try {
          await teardownResources(resources, {
            closeMode: 'report',
            onCloseError: (error) => {
              throw reportError(error, {
                fallbackCode: SerialErrorCode.CONNECTION_LOST,
                messagePrefix: 'Failed to close port',
                emitOnErrors: false,
              });
            },
          });
          if (!isDisposed()) {
            controller.transition(createIdleRuntime());
          }
          subscriber.next();
          subscriber.complete();
        } catch (error) {
          if (error instanceof SerialError) {
            subscriber.error(error);
            return;
          }
          const serialError = reportError(error, {
            fallbackCode: SerialErrorCode.UNKNOWN,
            messagePrefix: 'Unexpected disconnect failure',
            emitOnErrors: false,
          });
          subscriber.error(serialError);
        }
      };

      void run();
    });

  return {
    connect$,
    disconnect$,
    dispose,
    dispose$,
    writeToPort,
    abortInFlightWrite,
  };
}
