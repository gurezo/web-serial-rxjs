import {
  createSerialSession,
  SerialSessionStatus,
  type SerialConnectionOptions,
  type SerialError,
  type SerialPayload,
  type SerialSession,
  type SerialSessionState,
} from '@gurezo/web-serial-rxjs';
import {
  BehaviorSubject,
  combineLatest,
  distinctUntilChanged,
  from,
  type Observable,
  ReplaySubject,
  share,
  shareReplay,
  switchMap,
  map,
} from 'rxjs';

export interface SerialSessionControllerOptions {
  initialBaudRate?: SerialConnectionOptions['baudRate'];
}

export interface SerialSessionController {
  readonly state$: Observable<SerialSessionState>;
  readonly isConnected$: Observable<boolean>;
  readonly terminalText$: Observable<string>;
  readonly errors$: Observable<SerialError>;
  readonly receive$: Observable<string>;
  connect$(baudRate?: SerialConnectionOptions['baudRate']): Observable<void>;
  disconnect$(): Observable<void>;
  send$(data: SerialPayload): Observable<void>;
  resetTerminalBuffer(): void;
  dispose(): Promise<void>;
}

export function createSerialSessionController(
  options: SerialSessionControllerOptions = {},
): SerialSessionController {
  const initialBaudRate = options.initialBaudRate ?? 9600;
  const sessions$ = new ReplaySubject<SerialSession>(1);
  const terminalBufferEpoch$ = new BehaviorSubject(0);

  let currentBaudRate = initialBaudRate;
  let currentSession: SerialSession = createSerialSession({
    baudRate: currentBaudRate,
  });
  let disposed = false;

  sessions$.next(currentSession);

  const state$ = sessions$.pipe(
    switchMap((session) => session.state$),
    shareReplay({ bufferSize: 1, refCount: true }),
  );
  const isConnected$ = state$.pipe(
    map((state) => state.status === SerialSessionStatus.Connected),
    distinctUntilChanged(),
  );
  const receive$ = sessions$.pipe(
    switchMap((session) => session.receive$),
    share(),
  );
  const terminalText$ = combineLatest([sessions$, terminalBufferEpoch$]).pipe(
    switchMap(([session]) => session.terminalText$),
    shareReplay({ bufferSize: 1, refCount: true }),
  );
  const errors$ = sessions$.pipe(
    switchMap((session) => session.errors$),
    share(),
  );

  const resetTerminalBuffer = (): void => {
    terminalBufferEpoch$.next(terminalBufferEpoch$.value + 1);
  };

  const connect$ = (baudRate?: SerialConnectionOptions['baudRate']): Observable<void> => {
    resetTerminalBuffer();
    if (baudRate !== undefined && baudRate !== currentBaudRate) {
      const previousSession = currentSession;
      currentBaudRate = baudRate;
      currentSession = createSerialSession({ baudRate });
      sessions$.next(currentSession);
      return from(previousSession.dispose()).pipe(
        switchMap(() => currentSession.connect$()),
      );
    }
    return currentSession.connect$();
  };

  const disconnect$ = (): Observable<void> => currentSession.disconnect$();

  const send$ = (data: SerialPayload): Observable<void> =>
    currentSession.send$(data);

  const dispose = (): Promise<void> => {
    if (!disposed) {
      disposed = true;
      sessions$.complete();
      terminalBufferEpoch$.complete();
    }
    return currentSession.dispose();
  };

  return {
    state$,
    isConnected$,
    terminalText$,
    errors$,
    receive$,
    connect$,
    disconnect$,
    send$,
    resetTerminalBuffer,
    dispose,
  };
}
