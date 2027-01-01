import {
  filter,
  firstValueFrom,
  lastValueFrom,
  skip,
  take,
  toArray,
} from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SerialError } from '../../src/errors/serial-error';
import { SerialErrorCode } from '../../src/errors/serial-error-code';
import { createSerialSession } from '../../src/session/create-serial-session';
import { isWebSerialSupported } from '../../src/session';
import type { SerialSession } from '../../src/session/serial-session';
import {
  SerialSessionStatus,
  type SerialSessionState,
} from '../../src/session/serial-session-state';

const S = SerialSessionStatus;

const connectedState = (): SerialSessionState => ({
  status: S.Connected,
  portInfo: stubPortInfo,
});

const stubPortInfo: SerialPortInfo = {
  usbVendorId: 0x1a86,
  usbProductId: 0x7523,
};

type MockPort = {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  getInfo: ReturnType<typeof vi.fn>;
};

type StreamHandle = {
  stream: ReadableStream<Uint8Array>;
  controller: ReadableStreamDefaultController<Uint8Array>;
};

const makeStream = (): StreamHandle => {
  let captured!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      captured = controller;
    },
  });
  return { stream, controller: captured };
};

type ReaderSpies = {
  cancel: ReturnType<typeof vi.fn>;
  releaseLock: ReturnType<typeof vi.fn>;
};

type StreamWithReaderSpy = StreamHandle & {
  readerSpies: ReaderSpies[];
};

const makeStreamWithReaderSpy = (): StreamWithReaderSpy => {
  const readerSpies: ReaderSpies[] = [];
  let captured!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      captured = controller;
    },
  });

  vi.spyOn(stream, 'getReader').mockImplementation(function (
    this: ReadableStream<Uint8Array>,
  ) {
    const reader = ReadableStream.prototype.getReader.call(this);
    const originalCancel = reader.cancel.bind(reader);
    const cancelSpy = vi.fn((reason?: unknown) => originalCancel(reason));
    reader.cancel = cancelSpy;

    const originalReleaseLock = reader.releaseLock.bind(reader);
    const releaseLockSpy = vi.fn(() => originalReleaseLock());
    reader.releaseLock = releaseLockSpy;

    readerSpies.push({ cancel: cancelSpy, releaseLock: releaseLockSpy });
    return reader;
  });

  return { stream, controller: captured, readerSpies };
};

const makeMockPort = (
  stream: ReadableStream<Uint8Array>,
  close: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(undefined),
  writable: WritableStream<Uint8Array> | null = null,
): MockPort => ({
  readable: stream,
  writable,
  open: vi.fn().mockResolvedValue(undefined),
  close,
  getInfo: vi.fn().mockReturnValue(stubPortInfo),
});

type WritableHarness = {
  stream: WritableStream<Uint8Array>;
  writes: Uint8Array[];
};

const makeRecordingWritable = (
  onChunk?: (chunk: Uint8Array) => Promise<void> | void,
): WritableHarness => {
  const writes: Uint8Array[] = [];
  const stream = new WritableStream<Uint8Array>({
    async write(chunk) {
      writes.push(chunk);
      await onChunk?.(chunk);
    },
  });
  return { stream, writes };
};

type FakeWriter = {
  write: (chunk: Uint8Array) => Promise<void>;
  abort: () => Promise<void>;
  releaseLock: () => void;
};

type RenewableWritablePort = MockPort & {
  writes: Uint8Array[];
  abortCalls: number;
};

/**
 * Mock port whose writer can hang until `abort()`, matching Web Serial:
 * `writer.abort()` rejects the pending write, and `port.writable` can be
 * reacquired afterwards. A real Node `WritableStream` waits for an in-flight
 * sink `write()` before running abort, so it cannot model a hung serial write.
 */
const makeRenewableWritablePort = (
  readable: ReadableStream<Uint8Array>,
  options: {
    hangWrites?: boolean;
    abortImpl?: () => Promise<void> | void;
    writableAfterAbort?: 'renew' | 'null';
  } = {},
): RenewableWritablePort => {
  const writes: Uint8Array[] = [];
  let abortCalls = 0;
  const hangWrites = options.hangWrites ?? false;
  const writableAfterAbort = options.writableAfterAbort ?? 'renew';
  let rejectHungWrite: ((reason?: unknown) => void) | null = null;
  let hung = hangWrites;

  const createWriter = (): FakeWriter => ({
    write: (chunk: Uint8Array) => {
      writes.push(chunk);
      if (hung) {
        hung = false;
        return new Promise<void>((_, reject) => {
          rejectHungWrite = reject;
        });
      }
      return Promise.resolve();
    },
    abort: async () => {
      abortCalls += 1;
      rejectHungWrite?.(new DOMException('The operation was aborted.', 'AbortError'));
      rejectHungWrite = null;
      await options.abortImpl?.();
    },
    releaseLock: () => undefined,
  });

  const writable = {
    getWriter: () => createWriter(),
  } as unknown as WritableStream<Uint8Array>;

  const port: RenewableWritablePort = {
    readable,
    get writable() {
      if (writableAfterAbort === 'null' && abortCalls > 0) {
        return null;
      }
      return writable;
    },
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: vi.fn().mockReturnValue(stubPortInfo),
    writes,
    get abortCalls() {
      return abortCalls;
    },
  };

  return port;
};

const installNavigator = (port: MockPort): void => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      serial: {
        requestPort: vi.fn().mockResolvedValue(port),
        getPorts: vi.fn().mockResolvedValue([]),
      },
    },
  });
};

const installUnsupportedNavigator = (): void => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {},
  });
};

const flushMicrotasks = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

/**
 * Connected session whose first `writer.write` stays pending until
 * `releaseFirst`. Later `send$` subscriptions remain queued.
 */
const connectSessionWithHeldFirstWrite = async (): Promise<{
  session: SerialSession;
  writes: Uint8Array[];
  releaseFirst: () => void;
}> => {
  const { stream } = makeStream();
  let releaseFirst!: () => void;
  const firstPending = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let chunkIndex = 0;
  const { stream: writable, writes } = makeRecordingWritable(async () => {
    if (chunkIndex === 0) {
      chunkIndex += 1;
      await firstPending;
    }
  });
  const port = makeMockPort(stream, undefined, writable);
  installNavigator(port);

  const session = createSerialSession();
  await firstValueFrom(session.connect$());
  return { session, writes, releaseFirst };
};

describe('createSerialSession', () => {
  const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'navigator',
  );

  beforeEach(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testing: Reset navigator for isolation
    delete (globalThis as any).navigator;
  });

  afterEach(() => {
    if (originalNavigatorDescriptor) {
      Object.defineProperty(
        globalThis,
        'navigator',
        originalNavigatorDescriptor,
      );
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testing: cleanup mocked navigator
    delete (globalThis as any).navigator;
  });

  describe('contract', () => {
    it('returns an object that satisfies the SerialSession contract', () => {
      const session: SerialSession = createSerialSession();

      expect(typeof session.connect$).toBe('function');
      expect(typeof session.disconnect$).toBe('function');
      expect(typeof session.dispose).toBe('function');
      expect(typeof session.dispose$).toBe('function');
      expect(typeof session.send$).toBe('function');
      expect(session.state$).toBeDefined();
      expect(session.errors$).toBeDefined();
      expect(session.receive$).toBeDefined();
      expect(session.receiveBytes$).toBeDefined();
      expect(session.terminalText$).toBeDefined();
      expect(session.lines$).toBeDefined();
    });

    it('accepts SerialSessionOptions without throwing', () => {
      expect(() =>
        createSerialSession({ baudRate: 115200, bufferSize: 1024 }),
      ).not.toThrow();
    });
  });

  describe('isWebSerialSupported', () => {
    it('returns true when navigator.serial is present', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testing: Mock navigator
      (globalThis as any).navigator = { serial: {} };

      expect(isWebSerialSupported()).toBe(true);
    });

    it('returns false when navigator.serial is missing', () => {
      installUnsupportedNavigator();

      expect(isWebSerialSupported()).toBe(false);
    });

    it('returns false when navigator is undefined', () => {
      expect(isWebSerialSupported()).toBe(false);
    });
  });

  describe('state$', () => {
    it('replays idle on subscribe when Web Serial API is available', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testing: Mock navigator
      (globalThis as any).navigator = { serial: {} };

      const session = createSerialSession();

      const state = await firstValueFrom(session.state$);

      expect(state).toEqual({ status: S.Idle });
    });

    it('replays unsupported when navigator.serial is missing', async () => {
      const session = createSerialSession();

      const state = await firstValueFrom(session.state$);

      expect(state).toEqual({ status: S.Unsupported });
    });

    it('includes portInfo on connected state', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const state = await firstValueFrom(session.state$);
      expect(state).toEqual(connectedState());
      if (state.status === S.Connected) {
        expect(state.portInfo).toEqual(stubPortInfo);
      } else {
        throw new Error('expected connected state');
      }
    });

    it('includes the same SerialError instance on error state and connect$', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      port.open.mockRejectedValueOnce(new Error('cannot open'));
      installNavigator(port);

      const session = createSerialSession();
      const emissions: SerialError[] = [];
      const subscription = session.errors$.subscribe((error) => {
        emissions.push(error);
      });

      const rejected = await firstValueFrom(session.connect$()).catch(
        (error: unknown) => error,
      );

      expect(rejected).toBeInstanceOf(SerialError);
      expect(emissions).toEqual([]);
      const state = await firstValueFrom(session.state$);
      expect(state.status).toBe(S.Error);
      if (
        state.status === S.Error &&
        rejected instanceof SerialError
      ) {
        expect(rejected.code).toBe(SerialErrorCode.PORT_OPEN_FAILED);
        expect(state.error).toBe(rejected);
      } else {
        throw new Error('expected error state');
      }
      subscription.unsubscribe();
    });
  });

  describe('connect$ and disconnect$', () => {
    it('transitions idle -> connecting -> connected on successful connect', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession({ baudRate: 115200 });
      const statesPromise = lastValueFrom(
        session.state$.pipe(take(3), toArray()),
      );

      await firstValueFrom(session.connect$());

      const states = await statesPromise;
      expect(states).toEqual([
        { status: S.Idle },
        { status: S.Connecting },
        connectedState(),
      ]);
      expect(port.open).toHaveBeenCalledTimes(1);
      expect(port.open).toHaveBeenCalledWith(
        expect.objectContaining({ baudRate: 115200 }),
      );
    });

    it('returns to idle when the user cancels the port picker', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      const requestPort = vi
        .fn()
        .mockRejectedValueOnce(new DOMException('user cancel', 'NotFoundError'))
        .mockResolvedValueOnce(port);
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { serial: { requestPort, getPorts: vi.fn() } },
      });

      const session = createSerialSession();
      const statesPromise = lastValueFrom(
        session.state$.pipe(take(3), toArray()),
      );
      const emissions: SerialError[] = [];
      const subscription = session.errors$.subscribe((error) => {
        emissions.push(error);
      });

      let connectError: unknown;
      try {
        await firstValueFrom(session.connect$());
      } catch (error) {
        connectError = error;
      }

      const states = await statesPromise;
      expect(states).toEqual([
        { status: S.Idle },
        { status: S.Connecting },
        { status: S.Idle },
      ]);
      expect(connectError).toBeInstanceOf(SerialError);
      expect(connectError).toMatchObject({
        code: SerialErrorCode.OPERATION_CANCELLED,
      });
      expect(emissions).toEqual([]);
      expect(port.open).not.toHaveBeenCalled();
      expect(port.close).not.toHaveBeenCalled();

      await firstValueFrom(session.connect$());
      expect(await firstValueFrom(session.state$)).toEqual(connectedState());
      expect(port.open).toHaveBeenCalledTimes(1);
      expect(port.close).not.toHaveBeenCalled();
      subscription.unsubscribe();
    });

    it('maps generic port.open failure to PORT_OPEN_FAILED', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      port.open.mockRejectedValueOnce(new Error('cannot open'));
      installNavigator(port);

      const session = createSerialSession();
      const emissions: SerialError[] = [];
      const subscription = session.errors$.subscribe((error) => {
        emissions.push(error);
      });

      await expect(firstValueFrom(session.connect$())).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.PORT_OPEN_FAILED,
      });

      expect(emissions).toEqual([]);
      subscription.unsubscribe();
    });

    it('maps NotFoundError from port.open to PORT_OPEN_FAILED and enters error', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      port.open.mockRejectedValueOnce(
        new DOMException('missing', 'NotFoundError'),
      );
      installNavigator(port);

      const session = createSerialSession();
      const emissions: SerialError[] = [];
      const subscription = session.errors$.subscribe((error) => {
        emissions.push(error);
      });

      const rejected = await firstValueFrom(session.connect$()).catch(
        (error: unknown) => error,
      );

      expect(rejected).toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.PORT_OPEN_FAILED,
        message: 'Failed to open port: missing',
      });
      expect(emissions).toEqual([]);
      expect(port.close).toHaveBeenCalledTimes(1);
      expect(await firstValueFrom(session.state$)).toEqual({
        status: S.Error,
        error: rejected,
      });
      subscription.unsubscribe();
    });

    it('returns to idle when connect$ is unsubscribed before requestPort resolves', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);

      let resolveRequestPort!: (value: MockPort) => void;
      const requestPort = vi.fn().mockImplementation(
        () =>
          new Promise<MockPort>((resolve) => {
            resolveRequestPort = resolve;
          }),
      );
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { serial: { requestPort, getPorts: vi.fn() } },
      });

      const session = createSerialSession();
      const stateAfterConnecting = firstValueFrom(session.state$.pipe(skip(1), take(1)));

      const subscription = session.connect$().subscribe({
        error: () => undefined,
      });
      expect(await stateAfterConnecting).toEqual({ status: S.Connecting });

      subscription.unsubscribe();
      resolveRequestPort(port);
      await flushMicrotasks();

      expect(await firstValueFrom(session.state$)).toEqual({ status: S.Idle });
      expect(port.open).not.toHaveBeenCalled();
      expect(port.close).not.toHaveBeenCalled();
    });

    it('returns to idle when disconnect$ is called before requestPort resolves', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);

      let resolveRequestPort!: (value: MockPort) => void;
      const requestPort = vi.fn().mockImplementation(
        () =>
          new Promise<MockPort>((resolve) => {
            resolveRequestPort = resolve;
          }),
      );
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { serial: { requestPort, getPorts: vi.fn() } },
      });

      const session = createSerialSession();
      const stateAfterConnecting = firstValueFrom(session.state$.pipe(skip(1), take(1)));

      session.connect$().subscribe({ error: () => undefined });
      expect(await stateAfterConnecting).toEqual({ status: S.Connecting });

      await expect(firstValueFrom(session.disconnect$())).resolves.toBeUndefined();
      expect(await firstValueFrom(session.state$)).toEqual({ status: S.Idle });

      resolveRequestPort(port);
      await flushMicrotasks();

      expect(await firstValueFrom(session.state$)).toEqual({ status: S.Idle });
      expect(port.open).not.toHaveBeenCalled();
      expect(port.close).not.toHaveBeenCalled();
    });

    it('does not reach connected after disconnect$ while connect$ is still in flight', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);

      let resolveRequestPort!: (value: MockPort) => void;
      const requestPort = vi.fn().mockImplementation(
        () =>
          new Promise<MockPort>((resolve) => {
            resolveRequestPort = resolve;
          }),
      );
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { serial: { requestPort, getPorts: vi.fn() } },
      });

      const session = createSerialSession();
      const connectComplete = vi.fn();
      const stateAfterConnecting = firstValueFrom(
        session.state$.pipe(filter((s) => s.status === S.Connecting), take(1)),
      );
      session.connect$().subscribe({
        next: connectComplete,
        error: () => undefined,
      });
      await stateAfterConnecting;

      await firstValueFrom(session.disconnect$());
      resolveRequestPort(port);
      await flushMicrotasks();

      expect(await firstValueFrom(session.state$)).toEqual({ status: S.Idle });
      expect(connectComplete).not.toHaveBeenCalled();
      expect(port.open).not.toHaveBeenCalled();
      expect(port.close).not.toHaveBeenCalled();
    });

    it('completes disconnect$ after close when called while open is in flight (#651)', async () => {
      const { stream } = makeStream();
      let resolveOpen!: () => void;
      let resolveClose!: () => void;
      const close = vi.fn().mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveClose = resolve;
          }),
      );
      const port = makeMockPort(stream, close);
      port.open.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveOpen = resolve;
          }),
      );
      installNavigator(port);

      const session = createSerialSession();
      const connectComplete = vi.fn();
      const stateAfterConnecting = firstValueFrom(
        session.state$.pipe(filter((s) => s.status === S.Connecting), take(1)),
      );
      session.connect$().subscribe({
        next: connectComplete,
        error: () => undefined,
      });
      await stateAfterConnecting;
      await flushMicrotasks();
      expect(port.open).toHaveBeenCalledTimes(1);

      const disconnectNext = vi.fn();
      session.disconnect$().subscribe({ next: disconnectNext });
      await flushMicrotasks();

      expect(await firstValueFrom(session.state$)).toEqual({ status: S.Idle });
      expect(disconnectNext).not.toHaveBeenCalled();
      expect(port.close).not.toHaveBeenCalled();

      resolveOpen();
      await flushMicrotasks();

      expect(port.close).toHaveBeenCalledTimes(1);
      expect(disconnectNext).not.toHaveBeenCalled();
      expect(connectComplete).not.toHaveBeenCalled();

      resolveClose();
      await flushMicrotasks();

      expect(disconnectNext).toHaveBeenCalledTimes(1);
      expect(await firstValueFrom(session.state$)).toEqual({ status: S.Idle });
    });

    it('completes immediately when disconnect$ is called while already disconnecting', async () => {
      const { stream } = makeStream();
      let resolveClose!: () => void;
      const close = vi.fn().mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveClose = resolve;
          }),
      );
      const port = makeMockPort(stream, close);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const firstDisconnect = firstValueFrom(session.disconnect$());
      await expect(firstValueFrom(session.disconnect$())).resolves.toBeUndefined();

      resolveClose();
      await expect(firstDisconnect).resolves.toBeUndefined();
      expect(await firstValueFrom(session.state$)).toEqual({ status: S.Idle });
    });

    it('rejects connect$ with BROWSER_NOT_SUPPORTED when navigator.serial is missing', async () => {
      const session = createSerialSession();

      await expect(
        firstValueFrom(session.connect$()),
      ).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.BROWSER_NOT_SUPPORTED,
      });
    });

    it('rejects connect$ with PORT_ALREADY_OPEN while connected without changing state$', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const emissions: SerialError[] = [];
      const subscription = session.errors$.subscribe((error) => {
        emissions.push(error);
      });
      await expect(firstValueFrom(session.connect$())).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.PORT_ALREADY_OPEN,
      });

      expect(emissions).toEqual([]);
      expect(await firstValueFrom(session.state$)).toEqual(connectedState());
      subscription.unsubscribe();
    });

    it('disconnect$ completes immediately when state is idle', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testing: Mock navigator
      (globalThis as any).navigator = { serial: {} };

      const session = createSerialSession();

      await expect(firstValueFrom(session.disconnect$())).resolves.toBeUndefined();
    });

    it('transitions connected -> disconnecting -> idle on disconnect$ and closes the port', async () => {
      const { stream } = makeStream();
      const close = vi.fn().mockResolvedValue(undefined);
      const port = makeMockPort(stream, close);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const statesPromise = lastValueFrom(
        session.state$.pipe(take(3), toArray()),
      );

      await firstValueFrom(session.disconnect$());

      const states = await statesPromise;
      expect(states).toEqual([
        connectedState(),
        { status: S.Disconnecting },
        { status: S.Idle },
      ]);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('cancels and releases the reader lock on disconnect$', async () => {
      const { stream, readerSpies } = makeStreamWithReaderSpy();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      expect(readerSpies).toHaveLength(1);

      await firstValueFrom(session.disconnect$());

      expect(readerSpies[0]?.cancel).toHaveBeenCalledTimes(1);
      expect(readerSpies[0]?.releaseLock).toHaveBeenCalledTimes(1);
    });

    it('allows connect$ again after disconnect$ and receives on the new pump', async () => {
      const first = makeStream();
      const second = makeStream();
      const firstPort = makeMockPort(first.stream);
      const secondPort = makeMockPort(second.stream);
      const requestPort = vi
        .fn()
        .mockResolvedValueOnce(firstPort)
        .mockResolvedValueOnce(secondPort);
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { serial: { requestPort, getPorts: vi.fn() } },
      });

      const session = createSerialSession();
      await firstValueFrom(session.connect$());
      await firstValueFrom(session.disconnect$());
      expect(await firstValueFrom(session.state$)).toEqual({ status: S.Idle });

      const chunks: string[] = [];
      const subscription = session.receive$.subscribe((text) =>
        chunks.push(text),
      );

      await firstValueFrom(session.connect$());
      second.controller.enqueue(new TextEncoder().encode('reconnected'));
      await flushMicrotasks();

      expect(chunks).toEqual(['reconnected']);
      subscription.unsubscribe();
    });
  });

  describe('state$.portInfo', () => {
    it('exposes SerialPort.getInfo on connected state and drops it on disconnect', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const connected = await firstValueFrom(session.state$);
      expect(port.getInfo).toHaveBeenCalled();
      expect(connected).toEqual(connectedState());
      if (connected.status === S.Connected) {
        expect(connected.portInfo).toEqual(stubPortInfo);
      } else {
        throw new Error('expected connected state');
      }

      await firstValueFrom(session.disconnect$());

      const idle = await firstValueFrom(session.state$);
      expect(idle).toEqual({ status: S.Idle });
      expect(idle).not.toHaveProperty('portInfo');
    });

    it('drops portInfo when the read pump errors fatally', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const errorPromise = firstValueFrom(session.errors$);
      controller.error(new Error('device unplugged'));
      await errorPromise;

      const state = await firstValueFrom(session.state$);
      expect(state.status).toBe(S.Error);
      expect(state).not.toHaveProperty('portInfo');
    });
  });

  describe('receive$', () => {
    it('emits decoded UTF-8 text chunks after connect$', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const receivedPromise = firstValueFrom(
        session.receive$.pipe(take(1)),
      );

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('hello'));

      await expect(receivedPromise).resolves.toBe('hello');
    });

    it('delivers subsequent chunks to late subscribers as strings', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      controller.enqueue(new TextEncoder().encode('early'));
      await flushMicrotasks();

      const lateArrival = firstValueFrom(session.receive$.pipe(take(1)));
      controller.enqueue(new TextEncoder().encode('late'));

      await expect(lateArrival).resolves.toBe('late');
    });

    it('preserves interior carriage returns in a single decoded chunk', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const receivedPromise = firstValueFrom(session.receive$.pipe(take(1)));

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('A\rB'));

      await expect(receivedPromise).resolves.toBe('A\rB');
    });

    it('routes pump errors to errors$ and moves state$ to error', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const errorPromise = firstValueFrom(session.errors$);
      controller.error(new Error('device unplugged'));

      const received = await errorPromise;
      expect(received).toBeInstanceOf(SerialError);
      expect(received.code).toBe(SerialErrorCode.READ_FAILED);

      await flushMicrotasks();
      expect(await firstValueFrom(session.state$)).toEqual({
        status: S.Error,
        error: received,
      });
    });

    it('treats done:true stream completion as connection lost and leaves connected', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const errorPromise = firstValueFrom(session.errors$);
      controller.close();

      const received = await errorPromise;
      expect(received).toBeInstanceOf(SerialError);
      expect(received.code).toBe(SerialErrorCode.CONNECTION_LOST);

      await flushMicrotasks();
      expect(await firstValueFrom(session.state$)).toEqual({
        status: S.Error,
        error: received,
      });
    });
  });

  describe('receiveBytes$', () => {
    it('emits copied wire bytes after connect$', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const receivedPromise = firstValueFrom(
        session.receiveBytes$.pipe(take(1)),
      );

      await firstValueFrom(session.connect$());
      const encoded = new TextEncoder().encode('hello');
      controller.enqueue(encoded);

      await expect(receivedPromise).resolves.toEqual(encoded);
    });

    it('preserves invalid UTF-8 bytes that receive$ replaces with U+FFFD', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const bytesPromise = firstValueFrom(session.receiveBytes$.pipe(take(1)));
      const textPromise = firstValueFrom(session.receive$.pipe(take(1)));

      await firstValueFrom(session.connect$());
      const invalid = new Uint8Array([0xff, 0xfe, 0xfd]);
      controller.enqueue(invalid);

      await expect(bytesPromise).resolves.toEqual(invalid);
      await expect(textPromise).resolves.toContain('\uFFFD');
    });

    it('emits split multi-byte bytes while receive$ waits for a complete character', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const firstBytes = firstValueFrom(session.receiveBytes$.pipe(take(1)));
      const textChunks: string[] = [];
      const textSub = session.receive$.subscribe((chunk) =>
        textChunks.push(chunk),
      );

      await firstValueFrom(session.connect$());
      const encoded = new TextEncoder().encode('あ');
      controller.enqueue(encoded.slice(0, 1));

      await expect(firstBytes).resolves.toEqual(encoded.slice(0, 1));
      expect(textChunks).toEqual([]);

      const restBytes = firstValueFrom(session.receiveBytes$.pipe(take(1)));
      const decoded = firstValueFrom(session.receive$.pipe(take(1)));
      controller.enqueue(encoded.slice(1));

      await expect(restBytes).resolves.toEqual(encoded.slice(1));
      await expect(decoded).resolves.toBe('あ');
      textSub.unsubscribe();
    });

    it('does not replay past chunks to late subscribers', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      controller.enqueue(new TextEncoder().encode('early'));
      await flushMicrotasks();

      const lateArrival = firstValueFrom(session.receiveBytes$.pipe(take(1)));
      controller.enqueue(new TextEncoder().encode('late'));

      await expect(lateArrival).resolves.toEqual(
        new TextEncoder().encode('late'),
      );
    });

    it('does not alter receive$, lines$, or terminalText$ semantics', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const rawChunk = firstValueFrom(session.receive$.pipe(take(1)));
      const line = firstValueFrom(session.lines$.pipe(take(1)));
      const terminalText = firstValueFrom(session.terminalText$.pipe(take(1)));
      const bytes = firstValueFrom(session.receiveBytes$.pipe(take(1)));

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('A\rB\n'));
      await flushMicrotasks();

      await expect(rawChunk).resolves.toBe('A\rB\n');
      await expect(line).resolves.toBe('A');
      await expect(terminalText).resolves.toBe('B\n');
      await expect(bytes).resolves.toEqual(new TextEncoder().encode('A\rB\n'));
    });
  });

  describe('factory option validation', () => {
    it('throws INVALID_CONNECTION_OPTIONS for invalid baudRate at factory time', () => {
      expect(() => createSerialSession({ baudRate: -1 })).toThrow(SerialError);
      try {
        createSerialSession({ baudRate: 0 });
      } catch (error) {
        expect(error).toBeInstanceOf(SerialError);
        expect((error as SerialError).code).toBe(
          SerialErrorCode.INVALID_CONNECTION_OPTIONS,
        );
        expect((error as SerialError).context).toEqual({
          field: 'baudRate',
          value: 0,
          constraint: 'positive-safe-integer',
        });
      }
    });

    it('throws INVALID_FILTER_OPTIONS for invalid filters at factory time', () => {
      expect(() => createSerialSession({ filters: [{}] })).toThrow(SerialError);
      try {
        createSerialSession({ filters: [{ usbVendorId: -1 }] });
      } catch (error) {
        expect(error).toBeInstanceOf(SerialError);
        expect((error as SerialError).code).toBe(
          SerialErrorCode.INVALID_FILTER_OPTIONS,
        );
        expect((error as SerialError).context).toMatchObject({
          field: 'usbVendorId',
          value: -1,
          constraint: 'usb-id-0-65535',
          filterIndex: 0,
        });
      }
    });
  });

  describe('lines$', () => {
    it('emits one line per LF and supports multiple lines in one chunk', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const twoLines = firstValueFrom(
        session.lines$.pipe(take(2), toArray()),
      );

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('a\nb\n'));
      await flushMicrotasks();

      await expect(twoLines).resolves.toEqual(['a', 'b']);
    });

    it('splits CRLF that spans two decoder chunks', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const oneLine = firstValueFrom(session.lines$.pipe(take(1)));

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('x\r'));
      await flushMicrotasks();
      controller.enqueue(new TextEncoder().encode('\n'));
      await flushMicrotasks();

      await expect(oneLine).resolves.toBe('x');
    });

    it('does not emit when no line terminator is present', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      let lineCount = 0;
      session.lines$.subscribe(() => {
        lineCount += 1;
      });

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('no-eol-here'));
      await flushMicrotasks();

      expect(lineCount).toBe(0);
    });

    it('emits two lines when interior CR splits content before LF', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const twoLines = firstValueFrom(
        session.lines$.pipe(take(2), toArray()),
      );

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('A\rB\n'));
      await flushMicrotasks();

      await expect(twoLines).resolves.toEqual(['A', 'B']);
    });

    it('applies lineBuffer.maxChars from SerialSessionOptions', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession({
        lineBuffer: { maxChars: 4 },
      });
      const oneLine = firstValueFrom(session.lines$.pipe(take(1)));

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('abcdef'));
      await flushMicrotasks();
      controller.enqueue(new TextEncoder().encode('\n'));
      await flushMicrotasks();

      await expect(oneLine).resolves.toBe('cdef');
    });

    it('emits LINE_BUFFER_OVERFLOW on errors$ when line buffer overflows', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession({
        lineBuffer: { maxChars: 4 },
      });
      const errorPromise = firstValueFrom(session.errors$);

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('abcdef'));
      await flushMicrotasks();

      const error = await errorPromise;
      expect(error.code).toBe(SerialErrorCode.LINE_BUFFER_OVERFLOW);
      expect(error.context).toEqual({ maxChars: 4 });
    });

    it('does not mutate state$ when line buffer overflows (non-fatal)', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession({
        lineBuffer: { maxChars: 4 },
      });
      const errorPromise = firstValueFrom(session.errors$);

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('abcdef'));
      await flushMicrotasks();

      await errorPromise;
      expect(await firstValueFrom(session.state$)).toEqual(connectedState());
    });
  });

  describe('terminalText$', () => {
    it('collapses carriage-return redraw (A\\rB -> B)', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const textPromise = firstValueFrom(session.terminalText$.pipe(take(1)));

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('A\rB'));
      await flushMicrotasks();

      await expect(textPromise).resolves.toBe('B');
    });

    it('handles mixed newline styles (\\n and \\r\\n)', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const latest = firstValueFrom(session.terminalText$.pipe(take(3), toArray()));

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('line1\n'));
      await flushMicrotasks();
      controller.enqueue(new TextEncoder().encode('line2\r\n'));
      await flushMicrotasks();
      controller.enqueue(new TextEncoder().encode('line3\n'));
      await flushMicrotasks();

      await expect(latest).resolves.toEqual([
        'line1\n',
        'line1\nline2\n',
        'line1\nline2\nline3\n',
      ]);
    });

    it('does not alter receive$ raw chunk semantics', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const rawChunk = firstValueFrom(session.receive$.pipe(take(1)));
      const terminalText = firstValueFrom(session.terminalText$.pipe(take(1)));

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('A\rB'));
      await flushMicrotasks();

      await expect(rawChunk).resolves.toBe('A\rB');
      await expect(terminalText).resolves.toBe('B');
    });

    it('covers issue #290 ls -la style redraw on terminalText$', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const latest = firstValueFrom(session.terminalText$.pipe(take(2), toArray()));

      await firstValueFrom(session.connect$());
      controller.enqueue(
        new TextEncoder().encode('-rw-r--r--  1 alice  staff  123 ./foo\r'),
      );
      await flushMicrotasks();
      controller.enqueue(
        new TextEncoder().encode('-rw-r--r--  1 bob    staff  123 ./foo\n'),
      );
      await flushMicrotasks();

      await expect(latest).resolves.toEqual([
        '',
        '-rw-r--r--  1 bob    staff  123 ./foo\n',
      ]);
    });

    it('covers issue #290 prompt redraw flow on terminalText$', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const latest = firstValueFrom(session.terminalText$.pipe(take(5), toArray()));

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('login: user\r'));
      await flushMicrotasks();
      controller.enqueue(new TextEncoder().encode('$ '));
      await flushMicrotasks();
      controller.enqueue(new TextEncoder().encode('whoami\r\n'));
      await flushMicrotasks();
      controller.enqueue(new TextEncoder().encode('user\r\n'));
      await flushMicrotasks();
      controller.enqueue(new TextEncoder().encode('# '));
      await flushMicrotasks();

      await expect(latest).resolves.toEqual([
        '',
        '$ ',
        '$ whoami\n',
        '$ whoami\nuser\n',
        '$ whoami\nuser\n# ',
      ]);
    });

    it('applies terminalBuffer.maxLines from SerialSessionOptions', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession({
        terminalBuffer: { maxLines: 2, maxChars: 0 },
      });
      const latest = firstValueFrom(session.terminalText$.pipe(take(1)));

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('line1\nline2\nline3\nline4'));
      await flushMicrotasks();

      await expect(latest).resolves.toBe('line2\nline3\nline4');
    });

    it('applies terminalBuffer.maxChars from SerialSessionOptions', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession({
        terminalBuffer: { maxLines: 0, maxChars: 6 },
      });
      const latest = firstValueFrom(session.terminalText$.pipe(take(1)));

      await firstValueFrom(session.connect$());
      controller.enqueue(new TextEncoder().encode('abcdef\nghij'));
      await flushMicrotasks();

      await expect(latest).resolves.toBe('f\nghij');
    });

    it('issue #634: completes terminalText$ on dispose and does not replay history', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      const values: string[] = [];
      let completed = false;
      const subscription = session.terminalText$.subscribe({
        next: (text) => {
          values.push(text);
        },
        complete: () => {
          completed = true;
        },
      });

      try {
        await firstValueFrom(session.connect$());
        controller.enqueue(new TextEncoder().encode('hello\n'));
        await flushMicrotasks();
        expect(values.at(-1)).toBe('hello\n');

        await firstValueFrom(session.dispose$());
        expect(completed).toBe(true);
      } finally {
        subscription.unsubscribe();
      }

      const lateValues: string[] = [];
      let lateCompleted = false;
      const late = session.terminalText$.subscribe({
        next: (text) => {
          lateValues.push(text);
        },
        complete: () => {
          lateCompleted = true;
        },
      });
      late.unsubscribe();

      expect(lateValues).toEqual([]);
      expect(lateCompleted).toBe(true);
    });
  });

  describe('send$', () => {
    it('rejects with PORT_NOT_OPEN when called before connect$', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testing: Mock navigator
      (globalThis as any).navigator = { serial: {} };

      const session = createSerialSession();

      await expect(
        firstValueFrom(session.send$('ping\r\n')),
      ).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.PORT_NOT_OPEN,
      });
    });

    it('rejects with PORT_NOT_OPEN when a send$ created before connect is subscribed while idle', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testing: Mock navigator
      (globalThis as any).navigator = { serial: {} };

      const session = createSerialSession();
      const pending = session.send$('ping\r\n');

      await expect(firstValueFrom(pending)).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.PORT_NOT_OPEN,
      });
    });

    it('writes a send$ created before subscribe when the session stays connected', async () => {
      const { stream } = makeStream();
      const { stream: writable, writes } = makeRecordingWritable();
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const pending = session.send$('ping\r\n');
      await firstValueFrom(pending);

      expect(writes).toHaveLength(1);
      const [write] = writes;
      expect(write).toBeDefined();
      if (write) {
        expect(new TextDecoder().decode(write)).toBe('ping\r\n');
      }
    });

    it('rejects a send$ created before dispose with SESSION_DISPOSED when subscribed after dispose', async () => {
      const { stream } = makeStream();
      const { stream: writable } = makeRecordingWritable();
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const pending = session.send$('x');
      await session.dispose();

      await expect(firstValueFrom(pending)).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.SESSION_DISPOSED,
      });
    });

    it('rejects an idle send$ created before dispose with SESSION_DISPOSED when subscribed after dispose', async () => {
      const session = createSerialSession();
      const pending = session.send$('x');

      await session.dispose();

      await expect(firstValueFrom(pending)).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.SESSION_DISPOSED,
      });
    });

    it('rejects send$ called after dispose with SESSION_DISPOSED', async () => {
      const session = createSerialSession();
      await session.dispose();

      await expect(firstValueFrom(session.send$('y'))).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.SESSION_DISPOSED,
      });
    });

    it('encodes string payloads as UTF-8 and writes them through the port writer', async () => {
      const { stream } = makeStream();
      const { stream: writable, writes } = makeRecordingWritable();
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      await firstValueFrom(session.send$('ping\r\n'));

      expect(writes).toHaveLength(1);
      const [write] = writes;
      expect(write).toBeDefined();
      if (write) {
        expect(new TextDecoder().decode(write)).toBe('ping\r\n');
      }
    });

    it('writes a copy of the Uint8Array captured when send$ is subscribed', async () => {
      const { stream } = makeStream();
      const { stream: writable, writes } = makeRecordingWritable();
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const payload = new Uint8Array([0x01, 0x02, 0x03]);
      await firstValueFrom(session.send$(payload));

      expect(writes).toHaveLength(1);
      const [write] = writes;
      expect(write).toBeDefined();
      if (write) {
        expect(write).not.toBe(payload);
        expect(Array.from(write)).toEqual([0x01, 0x02, 0x03]);
      }
    });

    it('keeps queued Uint8Array bytes from subscribe time when the caller mutates the buffer', async () => {
      const { session, writes, releaseFirst } =
        await connectSessionWithHeldFirstWrite();

      const held = firstValueFrom(session.send$(new Uint8Array([0x0a])));
      await flushMicrotasks();
      expect(writes).toHaveLength(1);

      const payload = new Uint8Array([0x01, 0x02, 0x03]);
      const queued = firstValueFrom(session.send$(payload));
      await flushMicrotasks();
      expect(writes).toHaveLength(1);
      payload[0] = 0xff;
      payload[1] = 0xfe;
      payload[2] = 0xfd;

      releaseFirst();
      await Promise.all([held, queued]);

      expect(writes).toHaveLength(2);
      const queuedWrite = writes[1];
      expect(queuedWrite).toBeDefined();
      if (queuedWrite) {
        expect(queuedWrite).not.toBe(payload);
        expect(Array.from(queuedWrite)).toEqual([0x01, 0x02, 0x03]);
      }
    });

    it('snapshots each subscription of the same send$ Observable separately', async () => {
      const { session, writes, releaseFirst } =
        await connectSessionWithHeldFirstWrite();

      const held = firstValueFrom(session.send$(new Uint8Array([0x0a])));
      await flushMicrotasks();

      const payload = new Uint8Array([0x01, 0x02, 0x03]);
      const send = session.send$(payload);
      const first = firstValueFrom(send);
      await flushMicrotasks();
      payload.set([0x09, 0x08, 0x07]);
      const second = firstValueFrom(send);

      releaseFirst();
      await Promise.all([held, first, second]);

      expect(writes.slice(1).map((buf) => Array.from(buf))).toEqual([
        [0x01, 0x02, 0x03],
        [0x09, 0x08, 0x07],
      ]);
    });

    it('does not write a Uint8Array send$ unsubscribed while queued', async () => {
      const { session, writes, releaseFirst } =
        await connectSessionWithHeldFirstWrite();

      const held = firstValueFrom(session.send$(new Uint8Array([0x0a])));
      await flushMicrotasks();
      expect(writes).toHaveLength(1);

      const payload = new Uint8Array([0x01, 0x02, 0x03]);
      const queued = session.send$(payload).subscribe();
      await flushMicrotasks();
      queued.unsubscribe();
      payload.set([0xff, 0xfe, 0xfd]);

      releaseFirst();
      await held;
      await flushMicrotasks();

      expect(writes.map((buf) => Array.from(buf))).toEqual([[0x0a]]);
    });

    it('copies only the subarray range captured when send$ is subscribed', async () => {
      const { session, writes, releaseFirst } =
        await connectSessionWithHeldFirstWrite();

      const held = firstValueFrom(session.send$(new Uint8Array([0x0a])));
      await flushMicrotasks();

      const raw = new Uint8Array([0x00, 0x01, 0x02, 0x03]);
      const view = raw.subarray(1, 3);
      const queued = firstValueFrom(session.send$(view));
      await flushMicrotasks();
      raw[1] = 0xaa;
      raw[2] = 0xbb;

      releaseFirst();
      await Promise.all([held, queued]);

      const queuedWrite = writes[1];
      expect(queuedWrite).toBeDefined();
      if (queuedWrite) {
        expect(queuedWrite).not.toBe(view);
        expect(Array.from(queuedWrite)).toEqual([0x01, 0x02]);
      }
    });

    it('uses Uint8Array contents from subscribe time, not from the send$ call', async () => {
      const { stream } = makeStream();
      const { stream: writable, writes } = makeRecordingWritable();
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const payload = new Uint8Array([0x01, 0x02]);
      const send = session.send$(payload);
      payload[0] = 0x07;
      await firstValueFrom(send);

      const [write] = writes;
      expect(write).toBeDefined();
      if (write) {
        expect(Array.from(write)).toEqual([0x07, 0x02]);
      }
    });

    it('guarantees FIFO order for concurrently subscribed send$ calls', async () => {
      const { stream } = makeStream();
      let releaseFirst!: () => void;
      const firstPending = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let chunkIndex = 0;
      const { stream: writable, writes } = makeRecordingWritable(async () => {
        if (chunkIndex === 0) {
          chunkIndex += 1;
          await firstPending;
        }
      });
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const first = firstValueFrom(session.send$('a'));
      const second = firstValueFrom(session.send$('b'));
      const third = firstValueFrom(session.send$('c'));

      await flushMicrotasks();
      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual(['a']);

      releaseFirst();
      await Promise.all([first, second, third]);

      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual([
        'a',
        'b',
        'c',
      ]);
    });

    it('does not write a send$ unsubscribed while an earlier write is pending', async () => {
      const { stream } = makeStream();
      let releaseFirst!: () => void;
      const firstPending = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let chunkIndex = 0;
      const { stream: writable, writes } = makeRecordingWritable(async () => {
        if (chunkIndex === 0) {
          chunkIndex += 1;
          await firstPending;
        }
      });
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const first = firstValueFrom(session.send$('a'));
      await flushMicrotasks();
      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual(['a']);

      const queued = session.send$('b').subscribe();
      queued.unsubscribe();

      releaseFirst();
      await first;
      await flushMicrotasks();

      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual(['a']);

      await firstValueFrom(session.send$('c'));
      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual([
        'a',
        'c',
      ]);
    });

    it('maps writer failures to WRITE_FAILED on the send$ subscriber only', async () => {
      const { stream } = makeStream();
      const writable = new WritableStream<Uint8Array>({
        write() {
          return Promise.reject(new Error('write rejected'));
        },
      });
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const emissions: SerialError[] = [];
      const subscription = session.errors$.subscribe((error) => {
        emissions.push(error);
      });

      await expect(firstValueFrom(session.send$('x'))).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.WRITE_FAILED,
      });

      expect(emissions).toEqual([]);
      subscription.unsubscribe();
    });

    it('keeps send$(data) compatible when the optional options argument is omitted', async () => {
      const { stream } = makeStream();
      const { stream: writable, writes } = makeRecordingWritable();
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());
      await firstValueFrom(session.send$('compat'));

      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual([
        'compat',
      ]);
    });

    it('rejects an already-aborted signal at subscribe without writing', async () => {
      const { stream } = makeStream();
      const { stream: writable, writes } = makeRecordingWritable();
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const controller = new AbortController();
      controller.abort();

      await expect(
        firstValueFrom(session.send$('x', { signal: controller.signal })),
      ).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.WRITE_ABORTED,
      });
      expect(writes).toEqual([]);
    });

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
      'rejects invalid timeoutMs %s at subscribe without writing',
      async (timeoutMs) => {
        const { stream } = makeStream();
        const { stream: writable, writes } = makeRecordingWritable();
        const port = makeMockPort(stream, undefined, writable);
        installNavigator(port);

        const session = createSerialSession();
        await firstValueFrom(session.connect$());

        await expect(
          firstValueFrom(session.send$('x', { timeoutMs })),
        ).rejects.toMatchObject({
          name: 'SerialError',
          code: SerialErrorCode.WRITE_TIMEOUT,
        });
        expect(writes).toEqual([]);
      },
    );

    it('fails a queued send$ on timeout without writing it and lets the next send proceed', async () => {
      const { session, writes, releaseFirst } =
        await connectSessionWithHeldFirstWrite();

      const first = firstValueFrom(session.send$('a'));
      await flushMicrotasks();
      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual(['a']);

      const queued = firstValueFrom(
        session.send$('b', { timeoutMs: 20 }),
      );
      await expect(queued).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.WRITE_TIMEOUT,
      });

      releaseFirst();
      await first;
      await firstValueFrom(session.send$('c'));

      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual([
        'a',
        'c',
      ]);
    });

    it('fails a queued send$ on signal abort without writing it and lets the next send proceed', async () => {
      const { session, writes, releaseFirst } =
        await connectSessionWithHeldFirstWrite();

      const first = firstValueFrom(session.send$('a'));
      await flushMicrotasks();

      const controller = new AbortController();
      const queued = firstValueFrom(
        session.send$('b', { signal: controller.signal }),
      );
      controller.abort();

      await expect(queued).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.WRITE_ABORTED,
      });

      releaseFirst();
      await first;
      await firstValueFrom(session.send$('c'));

      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual([
        'a',
        'c',
      ]);
    });

    it('A-9: times out a hung write, stays connected, and lets the next send proceed', async () => {
      const { stream } = makeStream();
      const port = makeRenewableWritablePort(stream, { hangWrites: true });
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const emissions: SerialError[] = [];
      const errorsSub = session.errors$.subscribe((error) => {
        emissions.push(error);
      });
      const states: SerialSessionState[] = [];
      const stateSub = session.state$.subscribe((state) => {
        states.push(state);
      });

      const hung = firstValueFrom(session.send$('hang', { timeoutMs: 30 }));
      const queued = firstValueFrom(session.send$('next'));

      await expect(hung).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.WRITE_TIMEOUT,
      });
      await expect(queued).resolves.toBeUndefined();

      expect(port.abortCalls).toBeGreaterThan(0);
      expect(port.writes.map((buf) => new TextDecoder().decode(buf))).toEqual([
        'hang',
        'next',
      ]);
      expect(session).toBeDefined();
      expect(states.at(-1)?.status).toBe(SerialSessionStatus.Connected);
      expect(emissions).toEqual([]);

      errorsSub.unsubscribe();
      stateSub.unsubscribe();
    });

    it('A-9: aborts a hung write from signal, stays connected, and lets the next send proceed', async () => {
      const { stream } = makeStream();
      const port = makeRenewableWritablePort(stream, { hangWrites: true });
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const emissions: SerialError[] = [];
      const errorsSub = session.errors$.subscribe((error) => {
        emissions.push(error);
      });

      const controller = new AbortController();
      const hung = firstValueFrom(
        session.send$('hang', { signal: controller.signal }),
      );
      await flushMicrotasks();
      const queued = firstValueFrom(session.send$('next'));
      controller.abort();

      await expect(hung).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.WRITE_ABORTED,
      });
      await expect(queued).resolves.toBeUndefined();

      expect(port.writes.map((buf) => new TextDecoder().decode(buf))).toEqual([
        'hang',
        'next',
      ]);
      await expect(firstValueFrom(session.state$)).resolves.toMatchObject({
        status: SerialSessionStatus.Connected,
      });
      expect(emissions).toEqual([]);
      errorsSub.unsubscribe();
    });

    it('does not abort an in-flight write when the send$ subscriber unsubscribes', async () => {
      const { stream } = makeStream();
      let releaseFirst!: () => void;
      const firstPending = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const writes: Uint8Array[] = [];
      let abortCalls = 0;
      let holdFirst = true;
      const writable = new WritableStream<Uint8Array>({
        async write(chunk) {
          writes.push(chunk);
          if (holdFirst) {
            holdFirst = false;
            await firstPending;
          }
        },
        abort() {
          abortCalls += 1;
        },
      });
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const subscription = session.send$('a').subscribe();
      await flushMicrotasks();
      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual(['a']);

      subscription.unsubscribe();
      await flushMicrotasks();
      expect(abortCalls).toBe(0);

      releaseFirst();
      await flushMicrotasks();
      await firstValueFrom(session.send$('b'));
      expect(writes.map((buf) => new TextDecoder().decode(buf))).toEqual([
        'a',
        'b',
      ]);
      expect(abortCalls).toBe(0);
    });

    it('enters fatal teardown when aborting a hung write fails', async () => {
      const { stream } = makeStream();
      const port = makeRenewableWritablePort(stream, {
        hangWrites: true,
        abortImpl: () => Promise.reject(new Error('abort failed')),
      });
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      await expect(
        firstValueFrom(session.send$('hang', { timeoutMs: 30 })),
      ).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.CONNECTION_LOST,
      });

      await expect(firstValueFrom(session.state$)).resolves.toMatchObject({
        status: SerialSessionStatus.Error,
      });
    });

    it('enters fatal teardown when writable cannot be reused after abort', async () => {
      const { stream } = makeStream();
      const port = makeRenewableWritablePort(stream, {
        hangWrites: true,
        writableAfterAbort: 'null',
      });
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      await expect(
        firstValueFrom(session.send$('hang', { timeoutMs: 30 })),
      ).rejects.toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.CONNECTION_LOST,
      });

      await expect(firstValueFrom(session.state$)).resolves.toMatchObject({
        status: SerialSessionStatus.Error,
      });
    });
  });

  describe('errors$ integration (#204)', () => {
    it('delivers connect$ failures to the subscriber and not to errors$', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      port.open.mockRejectedValueOnce(new Error('cannot open'));
      installNavigator(port);

      const session = createSerialSession();
      const emissions: SerialError[] = [];
      const subscription = session.errors$.subscribe((error) => {
        emissions.push(error);
      });

      try {
        const rejection = await firstValueFrom(session.connect$()).catch(
          (error: unknown) => error as SerialError,
        );

        expect(rejection).toBeInstanceOf(SerialError);
        expect(rejection.code).toBe(SerialErrorCode.PORT_OPEN_FAILED);
        expect(emissions).toEqual([]);
        expect(await firstValueFrom(session.state$)).toEqual({
          status: S.Error,
          error: rejection,
        });
      } finally {
        subscription.unsubscribe();
      }
    });

    it('does not mutate state$ when a write fails (non-fatal)', async () => {
      const { stream } = makeStream();
      const writable = new WritableStream<Uint8Array>({
        write() {
          return Promise.reject(new Error('write rejected'));
        },
      });
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      await expect(firstValueFrom(session.send$('x'))).rejects.toMatchObject({
        code: SerialErrorCode.WRITE_FAILED,
      });

      expect(await firstValueFrom(session.state$)).toEqual(connectedState());
    });

    it('routes close failures on disconnect$ to the subscriber as CONNECTION_LOST and state -> error', async () => {
      const { stream } = makeStream();
      const close = vi.fn().mockRejectedValue(new Error('close failed'));
      const port = makeMockPort(stream, close);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const emissions: SerialError[] = [];
      const subscription = session.errors$.subscribe((error) => {
        emissions.push(error);
      });

      const rejected = await firstValueFrom(session.disconnect$()).catch(
        (error: unknown) => error,
      );

      expect(rejected).toMatchObject({
        name: 'SerialError',
        code: SerialErrorCode.CONNECTION_LOST,
      });
      expect(emissions).toEqual([]);
      expect(await firstValueFrom(session.state$)).toEqual({
        status: S.Error,
        error: rejected,
      });
      subscription.unsubscribe();
    });

    it('forwards DOMException(NotFoundError) on requestPort as a single OPERATION_CANCELLED emission', async () => {
      const requestPort = vi
        .fn()
        .mockRejectedValue(new DOMException('cancel', 'NotFoundError'));
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { serial: { requestPort, getPorts: vi.fn() } },
      });

      const session = createSerialSession();
      const emissions: SerialError[] = [];
      const subscription = session.errors$.subscribe((error) => {
        emissions.push(error);
      });

      try {
        const rejected = await firstValueFrom(session.connect$()).catch(
          (error: unknown) => error,
        );

        expect(rejected).toMatchObject({
          code: SerialErrorCode.OPERATION_CANCELLED,
        });
        expect(emissions).toEqual([]);
        expect(await firstValueFrom(session.state$)).toEqual({
          status: S.Idle,
        });
      } finally {
        subscription.unsubscribe();
      }
    });

    it('publishes background pump errors on errors$ without operation failures', async () => {
      const { stream, controller } = makeStream();
      const writable = new WritableStream<Uint8Array>({
        write() {
          return Promise.reject(new Error('write rejected'));
        },
      });
      const port = makeMockPort(stream, undefined, writable);
      installNavigator(port);

      const session = createSerialSession();
      const emissions: SerialError[] = [];
      const subscription = session.errors$.subscribe((error) => {
        emissions.push(error);
      });

      try {
        await firstValueFrom(session.connect$());

        const writeError = await firstValueFrom(session.send$('x')).catch(
          (error: unknown) => error,
        );

        expect(writeError).toMatchObject({
          code: SerialErrorCode.WRITE_FAILED,
        });
        expect(emissions).toEqual([]);

        controller.error(new Error('device unplugged'));
        await flushMicrotasks();

        expect(emissions.map((error) => error.code)).toEqual([
          SerialErrorCode.READ_FAILED,
        ]);
        expect(emissions).not.toContain(writeError);
      } finally {
        subscription.unsubscribe();
      }
    });
  });

  describe('dispose$', () => {
    it('transitions idle -> disposed and completes state$', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testing: Mock navigator
      (globalThis as any).navigator = { serial: {} };

      const session = createSerialSession();
      const states = lastValueFrom(session.state$.pipe(toArray()));

      await firstValueFrom(session.dispose$());

      await expect(states).resolves.toEqual([
        { status: S.Idle },
        { status: S.Disposed },
      ]);
    });

    it('closes the port and completes streams when connected', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const states = lastValueFrom(session.state$.pipe(toArray()));
      const errors = lastValueFrom(session.errors$.pipe(toArray()));
      const receive = lastValueFrom(session.receive$.pipe(toArray()));
      const receiveBytes = lastValueFrom(session.receiveBytes$.pipe(toArray()));
      const lines = lastValueFrom(session.lines$.pipe(toArray()));

      await firstValueFrom(session.dispose$());

      expect(port.close).toHaveBeenCalledTimes(1);
      await expect(states).resolves.toEqual([
        connectedState(),
        { status: S.Disposed },
      ]);
      await expect(errors).resolves.toEqual([]);
      await expect(receive).resolves.toEqual([]);
      await expect(receiveBytes).resolves.toEqual([]);
      await expect(lines).resolves.toEqual([]);
    });

    it('cancels connect and disposes when called while connecting', async () => {
      let resolveRequest!: (port: MockPort) => void;
      const requestPort = vi.fn(
        () =>
          new Promise<MockPort>((resolve) => {
            resolveRequest = resolve;
          }),
      );
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { serial: { requestPort, getPorts: vi.fn() } },
      });

      const session = createSerialSession();
      const states = lastValueFrom(session.state$.pipe(toArray()));
      const connectSub = session.connect$().subscribe();

      await flushMicrotasks();
      await firstValueFrom(session.dispose$());
      resolveRequest(port);
      await flushMicrotasks();
      connectSub.unsubscribe();

      await expect(states).resolves.toEqual(
        expect.arrayContaining([
          { status: S.Connecting },
          { status: S.Disposed },
        ]),
      );
    });

    it('disposes from error state', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());
      controller.error(new Error('device unplugged'));
      await flushMicrotasks();
      const errorState = await firstValueFrom(session.state$);
      expect(errorState.status).toBe(S.Error);

      const states = lastValueFrom(session.state$.pipe(toArray()));
      await firstValueFrom(session.dispose$());

      await expect(states).resolves.toEqual(
        expect.arrayContaining([
          { status: S.Error, error: expect.any(SerialError) },
          { status: S.Disposed },
        ]),
      );
    });

    it('is idempotent', async () => {
      const session = createSerialSession();

      await firstValueFrom(session.dispose$());
      await expect(firstValueFrom(session.dispose$())).resolves.toBeUndefined();
    });

    it('rejects connect$ and send$ after dispose with SESSION_DISPOSED', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.dispose$());

      await expect(firstValueFrom(session.connect$())).rejects.toMatchObject({
        code: SerialErrorCode.SESSION_DISPOSED,
      });
      await expect(firstValueFrom(session.send$('x'))).rejects.toMatchObject({
        code: SerialErrorCode.SESSION_DISPOSED,
      });
    });

    it('completes disconnect$ immediately after dispose', async () => {
      const session = createSerialSession();
      await firstValueFrom(session.dispose$());

      await expect(firstValueFrom(session.disconnect$())).resolves.toBeUndefined();
    });
  });

  describe('dispose()', () => {
    it('transitions idle -> disposed and completes state$', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testing: Mock navigator
      (globalThis as any).navigator = { serial: {} };

      const session = createSerialSession();
      const states = lastValueFrom(session.state$.pipe(toArray()));

      await session.dispose();

      await expect(states).resolves.toEqual([
        { status: S.Idle },
        { status: S.Disposed },
      ]);
    });

    it('closes the port and completes streams when connected', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());

      const states = lastValueFrom(session.state$.pipe(toArray()));
      const errors = lastValueFrom(session.errors$.pipe(toArray()));
      const receive = lastValueFrom(session.receive$.pipe(toArray()));
      const receiveBytes = lastValueFrom(session.receiveBytes$.pipe(toArray()));
      const lines = lastValueFrom(session.lines$.pipe(toArray()));

      await session.dispose();

      expect(port.close).toHaveBeenCalledTimes(1);
      await expect(states).resolves.toEqual([
        connectedState(),
        { status: S.Disposed },
      ]);
      await expect(errors).resolves.toEqual([]);
      await expect(receive).resolves.toEqual([]);
      await expect(receiveBytes).resolves.toEqual([]);
      await expect(lines).resolves.toEqual([]);
    });

    it('disposes from error state', async () => {
      const { stream, controller } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await firstValueFrom(session.connect$());
      controller.error(new Error('device unplugged'));
      await flushMicrotasks();
      const errorState = await firstValueFrom(session.state$);
      expect(errorState.status).toBe(S.Error);

      const states = lastValueFrom(session.state$.pipe(toArray()));
      await session.dispose();

      await expect(states).resolves.toEqual(
        expect.arrayContaining([
          { status: S.Error, error: expect.any(SerialError) },
          { status: S.Disposed },
        ]),
      );
    });

    it('is idempotent', async () => {
      const session = createSerialSession();

      await session.dispose();
      await expect(session.dispose()).resolves.toBeUndefined();
    });

    it('rejects connect$ and send$ after dispose with SESSION_DISPOSED', async () => {
      const { stream } = makeStream();
      const port = makeMockPort(stream);
      installNavigator(port);

      const session = createSerialSession();
      await session.dispose();

      await expect(firstValueFrom(session.connect$())).rejects.toMatchObject({
        code: SerialErrorCode.SESSION_DISPOSED,
      });
      await expect(firstValueFrom(session.send$('x'))).rejects.toMatchObject({
        code: SerialErrorCode.SESSION_DISPOSED,
      });
    });

    it('completes disconnect$ immediately after dispose', async () => {
      const session = createSerialSession();
      await session.dispose();

      await expect(
        firstValueFrom(session.disconnect$()),
      ).resolves.toBeUndefined();
    });
  });
});
