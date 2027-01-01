import { describe, expect, it, vi } from 'vitest';
import { SerialError } from '../../src/errors/serial-error';
import { SerialErrorCode } from '../../src/errors/serial-error-code';
import { createReceivePipeline } from '../../src/session/internal/receive-pipeline';
import { resolveSerialSessionOptions } from '../../src/session/serial-session-options';

describe('createReceivePipeline onBufferError (#476)', () => {
  it('reports LINE_BUFFER_OVERFLOW when the line tail exceeds maxChars', () => {
    const onBufferError = vi.fn<(error: SerialError) => void>();
    const pipeline = createReceivePipeline({
      resolvedOptions: resolveSerialSessionOptions({
        lineBuffer: { maxChars: 3 },
      }),
      onBufferError,
    });

    pipeline.handleChunk('abcd');

    expect(onBufferError).toHaveBeenCalledTimes(1);
    const error = onBufferError.mock.calls[0]?.[0];
    expect(error).toBeInstanceOf(SerialError);
    expect(error?.code).toBe(SerialErrorCode.LINE_BUFFER_OVERFLOW);
  });

  it('completes receive$, receiveBytes$, and lines$ when the pipeline completes', () => {
    const pipeline = createReceivePipeline({
      resolvedOptions: resolveSerialSessionOptions(),
      onBufferError: vi.fn(),
    });

    let receiveCompleted = false;
    let receiveBytesCompleted = false;
    let linesCompleted = false;
    pipeline.receive$.subscribe({
      complete: () => {
        receiveCompleted = true;
      },
    });
    pipeline.receiveBytes$.subscribe({
      complete: () => {
        receiveBytesCompleted = true;
      },
    });
    pipeline.lines$.subscribe({
      complete: () => {
        linesCompleted = true;
      },
    });

    pipeline.complete();

    expect(receiveCompleted).toBe(true);
    expect(receiveBytesCompleted).toBe(true);
    expect(linesCompleted).toBe(true);
  });

  it('multicasts copied bytes on receiveBytes$ without decoding', () => {
    const pipeline = createReceivePipeline({
      resolvedOptions: resolveSerialSessionOptions(),
      onBufferError: vi.fn(),
    });
    const received: number[][] = [];
    pipeline.receiveBytes$.subscribe((bytes) => {
      received.push(Array.from(bytes));
    });

    pipeline.handleBytes(new Uint8Array([0xff, 0x00]));

    expect(received).toEqual([[0xff, 0x00]]);
  });
});
