import { type Observable, Subject } from 'rxjs';
import { SerialError } from '../../errors/serial-error';
import { SerialErrorCode } from '../../errors/serial-error-code';
import { createLineBuffer, type LineBuffer } from './line-buffer';
import type { ResolvedSerialSessionOptions } from '../serial-session-options';

/**
 * Dependencies for {@link createReceivePipeline}.
 *
 * @internal
 */
export interface ReceivePipelineDeps {
  resolvedOptions: ResolvedSerialSessionOptions;
  /**
   * Invoked when the incomplete line tail exceeds `lineBuffer.maxChars`.
   * The factory routes this into the session's single error-reporting entry
   * point so the receive pipeline stays decoupled from error reporting and
   * initialization order.
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/476 | Issue #476}
   */
  onBufferError: (error: SerialError) => void;
}

/**
 * Receive-side stream wiring for {@link createSerialSession}.
 *
 * @internal
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/401 | Issue #401}
 */
export interface ReceivePipeline {
  receive$: Observable<string>;
  receiveBytes$: Observable<Uint8Array>;
  lines$: Observable<string>;
  clearLineBuffer: () => void;
  handleChunk: (text: string) => void;
  handleBytes: (bytes: Uint8Array) => void;
  complete: () => void;
}

/**
 * @internal
 */
export function createReceivePipeline(
  deps: ReceivePipelineDeps,
): ReceivePipeline {
  const { resolvedOptions, onBufferError } = deps;

  const receiveSubject = new Subject<string>();
  const receiveBytesSubject = new Subject<Uint8Array>();
  const linesSubject = new Subject<string>();
  const lineBuffer: LineBuffer = createLineBuffer(resolvedOptions.lineBuffer);

  const receive$ = receiveSubject.asObservable();
  const receiveBytes$ = receiveBytesSubject.asObservable();
  const lines$ = linesSubject.asObservable();

  const clearLineBuffer = (): void => {
    lineBuffer.clear();
  };

  const handleBytes = (bytes: Uint8Array): void => {
    receiveBytesSubject.next(bytes);
  };

  const handleChunk = (text: string): void => {
    receiveSubject.next(text);
    const { lines, overflowed } = lineBuffer.feed(text);
    if (overflowed) {
      onBufferError(
        new SerialError(
          SerialErrorCode.LINE_BUFFER_OVERFLOW,
          'Line buffer exceeded maxChars; leading data was discarded',
          { maxChars: resolvedOptions.lineBuffer.maxChars },
        ),
      );
    }
    for (const line of lines) {
      linesSubject.next(line);
    }
  };

  const complete = (): void => {
    receiveSubject.complete();
    receiveBytesSubject.complete();
    linesSubject.complete();
  };

  return {
    receive$,
    receiveBytes$,
    lines$,
    clearLineBuffer,
    handleChunk,
    handleBytes,
    complete,
  };
}
