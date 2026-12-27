import {
  asExampleSerialError,
  createSerialSessionController,
  formatExampleSerialErrorDetail,
  getExampleSupportStatus,
  type SerialSessionController,
} from '@gurezo/examples-shared';
import {
  SerialSessionStatus,
  type SerialError,
  type SerialSessionState,
} from '@gurezo/web-serial-rxjs';
import { useEffect, useRef, useState } from 'react';
import { tap, type Observable, Subscription } from 'rxjs';

/** v2 `SerialSession` を薄くラップ。表示は `terminalText$`（再接続時は世代でリセット）。 */
export interface UseSerialSessionReturn {
  browserSupported: boolean;
  canConnect: boolean;
  state: SerialSessionState;
  isConnected: boolean;
  receivedData: string;
  errorMessage: string | null;
  errorType: 'info' | 'error' | null;
  errorCode: string | null;
  errorContext: string | null;
  connect$: (baudRate?: number) => Observable<void>;
  disconnect$: () => Observable<void>;
  send$: (data: string | Uint8Array) => Observable<void>;
  clearReceivedData: () => void;
  clearError: () => void;
}

export function useSerialSession(
  initialBaudRate = 9600,
): UseSerialSessionReturn {
  const controllerRef = useRef<SerialSessionController | null>(null);

  // StrictMode の二重マウントでクリーンアップが ref を null に戻した後でも、
  // useEffect の再 setup から呼び出されたときに controller を作り直す。
  const ensureController = (baudRate: number) => {
    if (controllerRef.current === null) {
      controllerRef.current = createSerialSessionController({
        initialBaudRate: baudRate,
      });
    }
  };

  ensureController(initialBaudRate);

  const [supportStatus] = useState(() => getExampleSupportStatus());
  const [state, setState] = useState<SerialSessionState>({
    status: SerialSessionStatus.Idle,
  });
  const [isConnected, setIsConnected] = useState(false);
  const [receivedData, setReceivedData] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorType, setErrorType] = useState<'info' | 'error' | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [errorContext, setErrorContext] = useState<string | null>(null);

  const clearError = () => {
    setErrorMessage(null);
    setErrorType(null);
    setErrorCode(null);
    setErrorContext(null);
  };

  useEffect(() => {
    ensureController(initialBaudRate);
    const controller = controllerRef.current as SerialSessionController;
    const sub = new Subscription();
    sub.add(
      controller.state$.subscribe((next) => {
        setState(next);
        setIsConnected(next.status === SerialSessionStatus.Connected);
        if (
          next.status === SerialSessionStatus.Connected ||
          next.status === SerialSessionStatus.Idle
        ) {
          clearError();
        }
      }),
    );
    sub.add(controller.terminalText$.subscribe(setReceivedData));
    sub.add(
      controller.errors$.subscribe((e: SerialError) => {
        const display = formatExampleSerialErrorDetail(e);
        setErrorMessage(display.message);
        setErrorType(display.type);
        setErrorCode(display.code);
        setErrorContext(display.contextSummary);
      }),
    );
    return () => {
      sub.unsubscribe();
      void controller.dispose();
      controllerRef.current = null;
    };
  }, []);

  const showOperationError = (error: unknown): void => {
    const serialError = asExampleSerialError(error);
    if (!serialError) {
      return;
    }
    const display = formatExampleSerialErrorDetail(serialError);
    setErrorMessage(display.message);
    setErrorType(display.type);
    setErrorCode(display.code);
    setErrorContext(display.contextSummary);
  };
  const connect$ = (baudRate?: number): Observable<void> => {
    setReceivedData('');
    return (controllerRef.current as SerialSessionController)
      .connect$(baudRate)
      .pipe(tap({ error: showOperationError }));
  };
  const disconnect$ = (): Observable<void> =>
    (controllerRef.current as SerialSessionController)
      .disconnect$()
      .pipe(tap({ error: showOperationError }));
  const send$ = (data: string | Uint8Array): Observable<void> =>
    (controllerRef.current as SerialSessionController)
      .send$(data)
      .pipe(tap({ error: showOperationError }));
  const clearReceivedData = (): void => {
    (controllerRef.current as SerialSessionController).resetTerminalBuffer();
    setReceivedData('');
  };

  return {
    browserSupported: supportStatus.apiSupported,
    canConnect: supportStatus.canConnect,
    state,
    isConnected,
    receivedData,
    errorMessage,
    errorType,
    errorCode,
    errorContext,
    connect$,
    disconnect$,
    send$,
    clearReceivedData,
    clearError,
  };
}
