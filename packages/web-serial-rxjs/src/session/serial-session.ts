import type { Observable } from 'rxjs';
import type { SerialError } from '../errors/serial-error';
import type { SerialPayload, SerialSendOptions } from '../types';
import type { SerialSessionState } from './serial-session-state';

/**
 * Public API for interacting with the Web Serial API through a
 * minimal, session-oriented surface.
 *
 * This interface is the **swappable public contract** for dependency injection
 * and test fakes. Prefer typing application code against `SerialSession` and
 * calling {@link createSerialSession} only at composition boundaries. Any
 * object that structurally matches this shape (including a hand-written fake)
 * is assignable to `SerialSession`; a separate `SerialSessionLike`-style
 * alias is intentionally not exported.
 *
 * The session is intentionally slim so that apps (Angular, Vue, React, etc.)
 * can drive their UI from `state$` (canonical lifecycle state) + `errors$`
 * (session-scoped errors) + `receive$` + `receiveBytes$` + `terminalText$` +
 * `lines$` and never have to rebuild BehaviorSubjects, manage a read loop, or
 * serialize writes themselves.
 *
 * All imperative Web Serial work (open / read loop / write / close) is
 * encapsulated by the implementation. Streams stay Observables. One-shot
 * teardown is {@link SerialSession.dispose}.
 *
 * @example
 * ```typescript
 * import { concatMap } from 'rxjs';
 * import {
 *   createSerialSession,
 *   isWebSerialSupported,
 *   SerialSessionStatus,
 * } from '@gurezo/web-serial-rxjs';
 *
 * if (!isWebSerialSupported()) {
 *   // fallback UI
 * }
 *
 * const session = createSerialSession({ baudRate: 115200 });
 *
 * session.state$.subscribe((state) => {
 *   switch (state.status) {
 *     case SerialSessionStatus.Connected:
 *       console.log('connected:', state.portInfo);
 *       break;
 *     case SerialSessionStatus.Error:
 *       console.error('error:', state.error);
 *       break;
 *   }
 * });
 * session.receive$.subscribe((chunk) => console.log('rx:', chunk));
 * session.errors$.subscribe((error) => console.error('err:', error));
 *
 * // Start connect$ from a user gesture such as a button click.
 * session
 *   .connect$()
 *   .pipe(concatMap(() => session.send$('hello\r\n')))
 *   .subscribe({ error: (e) => console.error(e) });
 * ```
 *
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/199 | Issue #199}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/200 | Issue #200}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/203 | Issue #203}
 * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/536 | Issue #536}
 */
export interface SerialSession {
  /**
   * Open a serial port and start the internal read pump.
   *
   * Returns an Observable that completes when the port is fully opened and
   * the read pump is running. Failures, including a port-picker cancel
   * ({@link SerialErrorCode.OPERATION_CANCELLED}), are delivered only to
   * this subscriber and are not mirrored on {@link errors$}. A fatal open
   * or startup failure still moves `state$` to `'error'` with that same
   * {@link SerialError}. A picker cancel returns `state$` to `'idle'`.
   * Subscribing to `receive$` or `receiveBytes$` before calling `connect$`
   * is safe: emissions simply start after the pump is active. Unsubscribing during
   * `'connecting'` abandons that attempt. A port the abandoned attempt
   * already opened is closed, and a later `connect$()` does not share its
   * `requestPort` or `open`.
   *
   * @returns An Observable that completes on successful connection.
   */
  connect$(): Observable<void>;

  /**
   * Close the active serial port and stop the internal read pump.
   *
   * Safe to call when already disconnected or while a disconnect is already
   * in progress. When called during `'connecting'`, cancels the in-flight
   * `connect$()` and returns the session to `'idle'` without reaching
   * `'connected'`. If `open()` has already started, this Observable completes
   * only after that attempt releases the port. `state$` may emit `'idle'`
   * before that completion. If `open()` has not started, including while
   * `requestPort()` is still pending, it completes without waiting.
   * `requestPort()` cannot be aborted, so an open port picker stays up and a
   * port chosen afterward is not opened. Close failures are delivered only
   * to this subscriber. A fatal close still moves `state$` to `'error'`
   * with that same {@link SerialError}.
   *
   * @returns An Observable that completes when an opened port is fully
   *   closed. During `'connecting'`, before `open()` starts, it completes
   *   once the attempt is cancelled.
   */
  disconnect$(): Observable<void>;

  /**
   * Permanently tear down the session and complete all observables.
   *
   * Starts immediately. Resolves when the port and read pump are released.
   * {@link state$} may emit `'disposed'` before that. `port.close()`
   * failures are swallowed, matching a subscribed {@link dispose$}. An
   * unexpected teardown failure rejects with {@link SerialError}.
   *
   * A second call returns the same promise, including while release is
   * still in progress. Subscribing to {@link dispose$} joins that same
   * teardown.
   *
   * During `'connecting'`, if `open()` has started, this promise resolves
   * only after that port is released. If `open()` has not started,
   * including while `requestPort()` is pending, it resolves without
   * waiting. The port picker is not dismissed, and a port selected
   * afterward is not opened.
   *
   * Unlike {@link disconnect$}, which returns the session to `'idle'` for
   * reuse, `dispose` closes any active connection, releases internal
   * resources, emits `'disposed'` on {@link state$}, and completes every
   * session stream. After disposal, {@link connect$} and {@link send$}
   * fail with {@link SerialErrorCode.SESSION_DISPOSED}; create a new
   * session instead of reusing this instance.
   *
   * @returns A promise that resolves when release has finished.
   *
   * @example
   * ```typescript
   * await session.dispose();
   * ```
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/655 | Issue #655}
   */
  dispose(): Promise<void>;

  /**
   * Permanently tear down the session and complete all observables.
   *
   * @deprecated Use {@link SerialSession.dispose}. `dispose$` stays as a
   * cold compatibility API and is not removed in this release.
   *
   * Calling it only returns an Observable. The port is not released, and
   * {@link state$} does not move to `'disposed'`, until that Observable is
   * subscribed. Subscribe with `subscribe()`, or wait with an API that
   * subscribes, such as `firstValueFrom`.
   *
   * A subscription starts the same teardown as {@link SerialSession.dispose}
   * and completes when that release finishes. A later subscription waits
   * for the same in-flight teardown. An unexpected failure errors this
   * subscriber with the same {@link SerialError} that rejects `dispose()`.
   *
   * @returns An Observable that completes when disposal has finished.
   *   Nothing runs until it is subscribed.
   *
   * @example
   * ```typescript
   * // Does nothing: no port release and no 'disposed' transition.
   * session.dispose$();
   *
   * // Tears the session down. Prefer `await session.dispose()`.
   * session.dispose$().subscribe({
   *   error: (error) => console.error(error),
   * });
   * ```
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/373 | Issue #373}
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/655 | Issue #655}
   */
  dispose$(): Observable<void>;

  /**
   * Canonical lifecycle source for the session.
   *
   * Reactive session lifecycle state as a discriminated union. Replays the
   * current state on subscribe. Switch on `state.status` and use the
   * per-variant fields (`portInfo` when {@link SerialSessionStatus.Connected},
   * `error` when {@link SerialSessionStatus.Error}) instead of correlating
   * separate streams.
   */
  readonly state$: Observable<SerialSessionState>;

  /**
   * Session-scoped error channel.
   *
   * Emits {@link SerialError} for failures that are not the result of one
   * `connect$`, `send$`, or `disconnect$` call: a read-pump error after
   * the session is `'connected'`, an unexpected stream close while
   * connected, and {@link SerialErrorCode.LINE_BUFFER_OVERFLOW}.
   *
   * Operation failures stay on that Observable's subscriber. They are not
   * mirrored here. A fatal failure still places the same {@link SerialError}
   * on `state$` when `status` is `'error'`, whether or not this stream
   * emits it. Non-fatal session errors, such as line-buffer overflow, do
   * not change `state$`.
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/204 | Issue #204}
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/633 | Issue #633}
   */
  readonly errors$: Observable<SerialError>;

  /**
   * Incoming data from the serial port as UTF-8 decoded text.
   *
   * The stream is driven by the read pump started by `connect$` and is
   * decoded internally with a streaming `TextDecoder`, so multi-byte
   * characters split across chunks are joined correctly. It is **not**
   * subscription-lazy: emissions happen regardless of whether a consumer
   * is currently subscribed, so late subscribers see only new data.
   *
   * Emits **raw decoder chunks** (not line-aligned): carriage returns and
   * other control characters from the peer are preserved. Use this for
   * terminal-like mirrors, progress output that relies on `\r`, or raw
   * inspection. Do **not** drive those UIs from {@link lines$}, which may
   * split on interior `\r` and break redraw semantics.
   *
   * For newline-framed protocols, logs, or line-by-line parsing, prefer
   * {@link lines$} or derive custom framing from `receive$`.
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/273 | Issue #273}
   */
  readonly receive$: Observable<string>;

  /**
   * Incoming wire bytes from the serial port, before UTF-8 decoding.
   *
   * The stream is driven by the same read pump as {@link receive$}. Each
   * emission is a copy of a non-empty `ReadableStream` read, taken
   * **before** the streaming `TextDecoder` runs. Invalid UTF-8 and
   * arbitrary octets therefore arrive unchanged. Multi-byte characters
   * that straddle chunk boundaries still emit their raw bytes on this
   * stream even when {@link receive$} has nothing to emit yet.
   *
   * It is **hot** and **not** subscription-lazy: the pump multicasts
   * regardless of whether a consumer is currently subscribed, and there
   * is **no replay**. Late subscribers miss past chunks, matching
   * {@link receive$}. Chunk boundaries follow the browser / OS read size
   * and are **not** protocol frames. Length prefixes, CRC, COBS, SLIP,
   * and similar framing stay in application code.
   *
   * This stream is additive and opt-in. Text applications can keep using
   * {@link receive$}, {@link lines$}, and {@link terminalText$}. Do **not**
   * recover wire bytes with `new TextEncoder().encode(chunk)` on
   * {@link receive$} values: that round-trip is lossy for invalid UTF-8
   * and binary protocols.
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/698 | Issue #698}
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/635 | Issue #635}
   */
  readonly receiveBytes$: Observable<Uint8Array>;

  /**
   * Terminal-display oriented cumulative text derived from {@link receive$}.
   *
   * This stream collapses carriage-return redraws (`\r`) and keeps normal
   * newline behavior (`\n`, `\r\n`) so apps can bind terminal-like output
   * directly without wrapping {@link createTerminalBuffer} in every consumer.
   * By default, retains at most 10,000 completed lines and 1,048,576
   * characters; configure via {@link SerialSessionOptions.terminalBuffer}.
   * Those limits apply only while at least one subscriber remains.
   *
   * History is subscriber-scoped. While another subscriber is connected, a
   * new subscriber receives the latest folded value. When the subscriber
   * count returns to zero, the folded state is dropped and the next
   * subscription starts empty. Chunks that arrive during the gap are not
   * folded. {@link SerialSession.dispose$} completes an active subscription.
   * A subscription that starts after dispose completes without replaying
   * the previous text.
   *
   * Equivalent behavior:
   *
   * ```typescript
   * createTerminalBuffer(receive$).text$
   * ```
   */
  readonly terminalText$: Observable<string>;

  /**
   * Decoded text split into **complete lines** using `\n`, `\r\n`, and
   * lone interior `\r` (see implementation). Intended for **logs**,
   * newline-framed command responses, and parsers—not for mirroring raw
   * terminal output where `\r` must be preserved for progress/redraw. For
   * rendering terminal text, prefer {@link terminalText$}.
   *
   * A trailing fragment without a line terminator is buffered until a later
   * chunk completes a line, or discarded on disconnect. The incomplete tail is
   * bounded by {@link SerialSessionOptions.lineBuffer} `maxChars` (default
   * 1,048,576); when exceeded, leading characters are discarded and a
   * non-fatal {@link SerialErrorCode.LINE_BUFFER_OVERFLOW} is emitted on
   * {@link errors$}. Pass `{ maxChars: 0 }` for unlimited growth. It is **not**
   * subscription-lazy: the same framing runs whenever the read pump is active,
   * independent of subscribers.
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/273 | Issue #273}
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/371 | Issue #371}
   */
  readonly lines$: Observable<string>;

  /**
   * Enqueue data for ordered transmission.
   *
   * Writes are serialized internally through a FIFO send queue so that
   * concurrent `send$` calls are delivered to the port in **call order**,
   * regardless of how quickly each subscriber runs. The bytes are fixed when
   * the Observable is subscribed, not when `send$()` is called. String
   * payloads are UTF-8 encoded via a shared `TextEncoder` at that moment.
   * `Uint8Array` payloads are copied then and those bytes are written
   * unchanged. Mutating the caller's buffer after subscribe does not change
   * a queued write. Each subscription snapshots independently. Write
   * failures are normalized into {@link SerialError} with
   * {@link SerialErrorCode.WRITE_FAILED} and delivered to the subscriber
   * only. They are not emitted on {@link SerialSession.errors$}. Calling
   * `send$` while the session is not in `'connected'` state fails fast
   * with {@link SerialErrorCode.PORT_NOT_OPEN}, also only on the subscriber.
   *
   * The returned Observable completes once the enqueued payload has been
   * flushed to the underlying writer.
   *
   * Unsubscribing before that write starts skips the payload. Unsubscribing
   * after `writer.write()` has started stops `next` / `error` / `complete`
   * for that subscriber only. The in-flight write is still awaited and is
   * not aborted. `takeUntil` and `timeout` follow the same rule because
   * they unsubscribe.
   *
   * Optional {@link SerialSendOptions} are measured from subscribe time.
   * `timeoutMs` and `signal` apply while the send is queued and while the
   * write is in flight. A queued timeout or abort skips the write and
   * errors only that subscriber. An in-flight timeout or abort calls
   * `writer.abort()`. Later sends wait until that abort settles. Abort
   * success leaves the session `'connected'`. Abort failure is fatal.
   * There is no default timeout.
   *
   * `disconnect$`, `dispose`, `dispose$`, and a `connect$` that is about to become
   * `'connected'` drop sends that have not started. Those subscribers error
   * with {@link SerialErrorCode.PORT_NOT_OPEN}, and that failure is not
   * emitted on {@link SerialSession.errors$}. The in-flight write is not
   * aborted. The next `send$` waits until it settles, so the writes do not
   * overlap.
   *
   * @param data - Text (UTF-8 encoded at subscribe) or raw bytes copied at
   *   subscribe.
   * @param options - Optional abort signal and write timeout. Omit to keep
   *   the historical `send$(data)` contract.
   * @returns An Observable that completes when the payload is written.
   *
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/203 | Issue #203}
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/627 | Issue #627}
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/628 | Issue #628}
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/654 | Issue #654}
   * @see {@link https://github.com/gurezo/web-serial-rxjs/issues/699 | Issue #699}
   */
  send$(data: SerialPayload, options?: SerialSendOptions): Observable<void>;
}
