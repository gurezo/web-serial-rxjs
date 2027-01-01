import type {
  SerialError,
  SerialSession,
  SerialSessionState,
} from '@gurezo/web-serial-rxjs';
import * as webSerialRxjs from '@gurezo/web-serial-rxjs';
import {
  BehaviorSubject,
  of,
  Subject,
  throwError,
} from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSerialSessionController } from './create-serial-session-controller';

const SS = webSerialRxjs.SerialSessionStatus;

interface MockCore {
  session: SerialSession;
  stateSubject: BehaviorSubject<SerialSessionState>;
  receiveSubject: Subject<string>;
  errorsSubject: Subject<SerialError>;
  connect$: ReturnType<typeof vi.fn>;
  disconnect$: ReturnType<typeof vi.fn>;
  dispose$: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  send$: ReturnType<typeof vi.fn>;
}

const createMockCore = (): MockCore => {
  const stateSubject = new BehaviorSubject<SerialSessionState>({ status: SS.Idle });
  const receiveSubject = new Subject<string>();
  const errorsSubject = new Subject<SerialError>();
  const connect$ = vi.fn(() => of(undefined));
  const disconnect$ = vi.fn(() => of(undefined));
  const dispose$ = vi.fn(() => of(undefined));
  const dispose = vi.fn(() => Promise.resolve());
  const send$ = vi.fn(() => of(undefined));

  const session: SerialSession = {
    connect$,
    disconnect$,
    dispose,
    dispose$,
    send$,
    state$: stateSubject.asObservable(),
    errors$: errorsSubject.asObservable(),
    receive$: receiveSubject.asObservable(),
    receiveBytes$: new Subject<Uint8Array>().asObservable(),
    terminalText$: webSerialRxjs.createTerminalBuffer(receiveSubject.asObservable())
      .text$,
    lines$: receiveSubject.asObservable(),
  };

  return {
    session,
    stateSubject,
    receiveSubject,
    errorsSubject,
    connect$,
    disconnect$,
    dispose,
    dispose$,
    send$,
  };
};

let mockCores: MockCore[] = [];

vi.mock('@gurezo/web-serial-rxjs', async () => {
  const actual =
    await vi.importActual<typeof import('@gurezo/web-serial-rxjs')>(
      '@gurezo/web-serial-rxjs',
    );
  return {
    ...actual,
    createSerialSession: vi.fn(() => {
      const mock = createMockCore();
      mockCores.push(mock);
      return mock.session;
    }),
  };
});

const latestMock = (): MockCore => {
  const mock = mockCores.at(-1);
  if (!mock) throw new Error('createSerialSession was not called');
  return mock;
};

describe('createSerialSessionController', () => {
  beforeEach(() => {
    mockCores = [];
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('createSerialSession に初期ボーレートを渡す', () => {
    createSerialSessionController({ initialBaudRate: 9600 });
    expect(
      vi.mocked(webSerialRxjs.createSerialSession),
    ).toHaveBeenCalledWith({ baudRate: 9600 });
  });

  it('state$ / terminalText$ / errors$ を配信する', () => {
    const controller = createSerialSessionController();
    const mock = latestMock();
    const states: SerialSessionState[] = [];
    const texts: string[] = [];
    const errors: SerialError[] = [];

    const stateSub = controller.state$.subscribe((v) => states.push(v));
    const textSub = controller.terminalText$.subscribe((v) => texts.push(v));
    const errorSub = controller.errors$.subscribe((v) => errors.push(v));

    mock.stateSubject.next({ status: SS.Connecting });
    mock.receiveSubject.next('hello');
    mock.errorsSubject.next({ message: 'boom' } as SerialError);

    expect(states.at(-1)).toEqual({ status: SS.Connecting });
    expect(texts.at(-1)).toBe('hello');
    expect(errors.at(-1)?.message).toBe('boom');

    stateSub.unsubscribe();
    textSub.unsubscribe();
    errorSub.unsubscribe();
  });

  it('connect$ / disconnect$ / send$ は session の対応メソッドへ委譲する', () => {
    const controller = createSerialSessionController();
    const mock = latestMock();

    controller.connect$().subscribe();
    expect(mock.connect$).toHaveBeenCalled();

    controller.send$('ping').subscribe();
    expect(mock.send$).toHaveBeenCalledWith('ping');

    controller.disconnect$().subscribe();
    expect(mock.disconnect$).toHaveBeenCalled();
  });

  it('connect$(baudRate) で新しいボーレートの session を作成する', async () => {
    const controller = createSerialSessionController({ initialBaudRate: 9600 });
    const first = mockCores[0];

    controller.connect$(115200).subscribe();
    await Promise.resolve();

    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(latestMock().connect$).toHaveBeenCalledWith();
    expect(
      vi.mocked(webSerialRxjs.createSerialSession),
    ).toHaveBeenLastCalledWith({ baudRate: 115200 });
  });

  it('connect$(baudRate) 後は新 session の terminalText$ のみ反映する', () => {
    const controller = createSerialSessionController({ initialBaudRate: 9600 });
    const first = mockCores[0];
    const texts: string[] = [];
    const textSub = controller.terminalText$.subscribe((v) => texts.push(v));

    first.receiveSubject.next('old');
    expect(texts.at(-1)).toBe('old');

    controller.connect$(115200).subscribe();
    latestMock().receiveSubject.next('new');
    expect(texts.at(-1)).toBe('new');

    textSub.unsubscribe();
  });

  it('resetTerminalBuffer は購読中でも安全に呼び出せる', () => {
    const controller = createSerialSessionController();
    const mock = latestMock();
    const texts: string[] = [];
    const textSub = controller.terminalText$.subscribe((v) => texts.push(v));

    mock.receiveSubject.next('data');
    expect(() => controller.resetTerminalBuffer()).not.toThrow();
    mock.receiveSubject.next('more');
    expect(texts.at(-1)).toBe('more');

    textSub.unsubscribe();
  });

  it('connect$ が失敗すると subscriber にエラーが渡る', () => {
    const controller = createSerialSessionController();
    const err = new Error('no port');
    latestMock().connect$.mockReturnValueOnce(throwError(() => err));

    const onError = vi.fn();
    controller.connect$().subscribe({ error: onError });
    expect(onError).toHaveBeenCalledWith(err);
  });

  it('receive$ は遅れて購読した側に過去のチャンクを再送しない', () => {
    const controller = createSerialSessionController();
    const mock = latestMock();
    const first: string[] = [];
    const late: string[] = [];

    const firstSub = controller.receive$.subscribe((value) => first.push(value));
    mock.receiveSubject.next('chunk-1');

    const lateSub = controller.receive$.subscribe((value) => late.push(value));
    expect(late).toEqual([]);

    mock.receiveSubject.next('chunk-2');
    expect(first).toEqual(['chunk-1', 'chunk-2']);
    expect(late).toEqual(['chunk-2']);

    firstSub.unsubscribe();
    lateSub.unsubscribe();
  });

  it('errors$ は遅れて購読した側に過去のエラーを再送しない', () => {
    const controller = createSerialSessionController();
    const mock = latestMock();
    const firstError = { message: 'first' } as SerialError;
    const secondError = { message: 'second' } as SerialError;
    const first: SerialError[] = [];
    const late: SerialError[] = [];

    const firstSub = controller.errors$.subscribe((value) => first.push(value));
    mock.errorsSubject.next(firstError);

    const lateSub = controller.errors$.subscribe((value) => late.push(value));
    expect(late).toEqual([]);

    mock.errorsSubject.next(secondError);
    expect(first).toEqual([firstError, secondError]);
    expect(late).toEqual([secondError]);

    firstSub.unsubscribe();
    lateSub.unsubscribe();
  });

  it('state$ は遅れて購読した側に最新値を再送する', () => {
    const controller = createSerialSessionController();
    const mock = latestMock();
    const late: SerialSessionState[] = [];

    const firstSub = controller.state$.subscribe();
    mock.stateSubject.next({ status: SS.Connecting });

    const lateSub = controller.state$.subscribe((value) => late.push(value));
    expect(late).toEqual([{ status: SS.Connecting }]);

    firstSub.unsubscribe();
    lateSub.unsubscribe();
  });

  it('terminalText$ は遅れて購読した側に最新値を再送する', () => {
    const controller = createSerialSessionController();
    const mock = latestMock();
    const late: string[] = [];

    const firstSub = controller.terminalText$.subscribe();
    mock.receiveSubject.next('hello');

    const lateSub = controller.terminalText$.subscribe((value) =>
      late.push(value),
    );
    expect(late.at(-1)).toBe('hello');

    firstSub.unsubscribe();
    lateSub.unsubscribe();
  });

  it('dispose で dispose を呼ぶ', async () => {
    const controller = createSerialSessionController();
    const mock = latestMock();

    await controller.dispose();
    expect(mock.dispose).toHaveBeenCalled();
  });

  it('dispose() は session.dispose() の完了を待つ', async () => {
    const controller = createSerialSessionController();
    const mock = latestMock();
    let resolveDispose: (() => void) | undefined;
    mock.dispose.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDispose = resolve;
        }),
    );

    let settled = false;
    const pending = controller.dispose().then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);
    expect(mock.dispose).toHaveBeenCalledTimes(1);

    resolveDispose?.();
    await pending;
    expect(settled).toBe(true);
  });

  it('2 回目の dispose() も同じ解放完了を待てる', async () => {
    const controller = createSerialSessionController();
    const mock = latestMock();
    let resolveDispose: (() => void) | undefined;
    let disposePromise: Promise<void> | undefined;
    mock.dispose.mockImplementation(() => {
      disposePromise ??= new Promise<void>((resolve) => {
        resolveDispose = resolve;
      });
      return disposePromise;
    });

    let firstSettled = false;
    let secondSettled = false;
    const first = controller.dispose().then(() => {
      firstSettled = true;
    });
    const second = controller.dispose().then(() => {
      secondSettled = true;
    });

    await Promise.resolve();
    expect(firstSettled).toBe(false);
    expect(secondSettled).toBe(false);

    resolveDispose?.();
    await Promise.all([first, second]);
    expect(firstSettled).toBe(true);
    expect(secondSettled).toBe(true);
  });
});
