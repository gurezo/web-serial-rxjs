# API concepts and design notes

For exhaustive public API specifications, see the [English TypeDoc API Reference](modules.html). This page is a Guide supplement (tables and design notes)—not a TypeDoc substitute.


The public surface consists of a single factory (`createSerialSession`), the runtime `SerialSession` interface, one options type, one state union, and two error types.

## Supported data (text / binary / charset)

This library is **UTF-8 text–first**. The text path decodes with a streaming `TextDecoder` (UTF-8, `fatal: false`, `stream: true`). There is no public encoding option. Use the additive `receiveBytes$` stream when you need wire bytes.

| Item | Current support |
| --- | --- |
| UTF-8 text send / receive | Supported |
| Chunk-oriented string receive | `receive$` — **decoded chunks** (unframed text, not wire bytes) |
| Newline-delimited string receive | `lines$` |
| Terminal display with `\r` redraws | `receive$` / `terminalText$` |
| Binary send | `send$(Uint8Array)` — bytes copied at subscribe and written unchanged |
| Binary receive | `receiveBytes$` — unframed wire `Uint8Array` chunks taken before decode |
| Non-UTF-8 charsets (e.g. Shift_JIS) | **Not supported** — decode `receiveBytes$` in the application |
| Protocol framing (Modbus RTU, COBS, SLIP, custom binary frames) | **Application-side** — frame on `receiveBytes$` or handle outside this library |
| Control signals (DTR / RTS, etc.) | **Not supported** — deferred in v5.x. [Design decision](./signals-async-dispose-design.md) |

To choose among `receive$`, `lines$`, `terminalText$`, and `receiveBytes$` by use case, see [Choosing receive$ / lines$ / terminalText$ / receiveBytes$](./stream-selection.md).

### What “raw” means on `receive$`

In docs and JSDoc, **raw** means **unframed decoded text chunks** (not line-split; `\r` and other control characters preserved). It does **not** mean raw wire bytes or a `Uint8Array` stream.

`send$(string)` encodes with a shared `TextEncoder` (UTF-8) when subscribed. `send$(Uint8Array)` copies those bytes at subscribe and writes them unchanged. A later mutation of the caller's buffer does not change a queued write. Text receive stays UTF-8. Wire bytes arrive on `receiveBytes$`.

### Binary receive (`receiveBytes$`)

`receive$: Observable<string>` stays in place. The library also exposes additive `receiveBytes$: Observable<Uint8Array>`. Implementation: [#698](https://github.com/gurezo/web-serial-rxjs/issues/698).

Summary:

- **Additive** `receiveBytes$: Observable<Uint8Array>` (parallel to text streams), not a replacement for `receive$`
- Fan out a **copy** of wire bytes from the same read loop **before** `TextDecoder`. Leave `lines$` and terminal behavior unchanged
- Hot, no replay. Late subscribers miss past chunks (same as `receive$`)
- Chunk boundaries are not protocol frames. Framing stays in the application
- No unbounded backpressure promise for slow subscribers
- Re-encoding decoded text does **not** restore original wire bytes
- A `receive$` type change, rebuilding every feature on bytes, and full SessionCore integration are not adopted

Full usage requirements and design decision: [Binary receive API — design decision](./binary-receive-design.md) ([#635](https://github.com/gurezo/web-serial-rxjs/issues/635), prior design [#545](https://github.com/gurezo/web-serial-rxjs/issues/545), parent [#555](https://github.com/gurezo/web-serial-rxjs/issues/555)).

## Public exports

```typescript
import {
  createSerialSession,
  isWebSerialSupported,
  createTerminalBuffer,
  DEFAULT_TERMINAL_BUFFER_OPTIONS,
  SerialError,
  SerialErrorCode,
  SerialSessionStatus,
  type SerialSession,
  type SerialSessionState,
  type SerialSessionOptions,
  type SerialSessionFeatureOptions,
  type SerialConnectionOptions,
  type TerminalBufferOptions,
} from '@gurezo/web-serial-rxjs';
```

## createSerialSession(options?)

Factory that returns a new `SerialSession`. Safe to call when `navigator.serial` is unavailable; in that case `state$` is seeded with `{ status: 'unsupported' }` and `connect$` rejects with `SerialErrorCode.BROWSER_NOT_SUPPORTED`.

### Signature

```typescript
function createSerialSession(options?: SerialSessionOptions): SerialSession;
```

## SerialSessionOptions

`SerialSessionOptions` composes W3C connection parameters (`SerialConnectionOptions`) with library-specific session features (`SerialSessionFeatureOptions`). It is the factory argument for `createSerialSession`.

```text
SerialSessionOptions = Partial<SerialConnectionOptions> & SerialSessionFeatureOptions
```

Minimal callers typically only set `baudRate`; other fields keep safe defaults.

```typescript
const session = createSerialSession({ baudRate: 115200 });
```

See [Migrating to v3 – §10 Session options type responsibility audit](./migration-v3.md#10-session-options-type-responsibility-audit) for the audit rationale.
See also [Issue #488](https://github.com/gurezo/web-serial-rxjs/issues/488) for the Phase 2 options responsibility cleanup.

### Connection options (`SerialConnectionOptions`)

Derived from W3C `SerialOptions` and passed to `port.open`. All fields are optional at factory time; omitted values fall back to the defaults below.

| Field         | Type                                | Default  | Description                                                       |
| ------------- | ----------------------------------- | -------- | ----------------------------------------------------------------- |
| `baudRate`    | `number`                            | `9600`   | Bits per second. Must be a safe integer `> 0`.                    |
| `dataBits`    | `7 \| 8`                            | `8`      | Data bits per frame.                                              |
| `stopBits`    | `1 \| 2`                            | `1`      | Stop bits per frame.                                              |
| `parity`      | `'none' \| 'even' \| 'odd'`         | `'none'` | Parity checking mode.                                             |
| `bufferSize`  | `number`                            | `255`    | Read-stream buffer size in bytes. Must be a safe integer `> 0`.   |
| `flowControl` | `'none' \| 'hardware'`              | `'none'` | Flow control mode.                                                |

### Session feature options (`SerialSessionFeatureOptions`)

Library-specific session features. Not passed to W3C `port.open`.

| Field         | Type                                | Default  | Description                                                       |
| ------------- | ----------------------------------- | -------- | ----------------------------------------------------------------- |
| `filters`     | `SerialPortFilter[]` \| `undefined` | —        | Forwarded to `navigator.serial.requestPort` when selecting a port.|
| `terminalBuffer` | `TerminalBufferOptions` | `{ maxLines: 10000, maxChars: 1048576, stripAnsi: true }` | Memory limits and ANSI stripping for `terminalText$`; see `createTerminalBuffer`. |
| `lineBuffer` | `LineBufferOptions` | `{ maxChars: 1048576 }` | Memory limit for the incomplete line tail used by `lines$`; see below. |

At `createSerialSession` time (factory), `resolveSerialSessionOptions` validates the following. Invalid values throw `SerialError`:

| Target | Validation | Error code |
| --- | --- | --- |
| `baudRate` | safe integer and `> 0` | `INVALID_CONNECTION_OPTIONS` |
| `bufferSize` | safe integer and `> 0` | `INVALID_CONNECTION_OPTIONS` |
| `filters` | USB vendor/product ID ranges | `INVALID_FILTER_OPTIONS` |
| `terminalBuffer` | `maxLines` / `maxChars` are safe integers and `>= 0` | `INVALID_TERMINAL_BUFFER_OPTIONS` |
| `lineBuffer` | `maxChars` is a safe integer and `>= 0` | `INVALID_LINE_BUFFER_OPTIONS` |

#### Numeric boundary semantics

| Value | Connection (`baudRate` / `bufferSize`) | Buffer limits (`terminalBuffer` / `lineBuffer`) |
| --- | --- | --- |
| `undefined` | Apply default | Apply nested default |
| `0` | **Rejected** | **Unlimited** (disable that limit) |
| negative / non-integer / `NaN` / `Infinity` | Rejected | Rejected |

Do not mix meanings: `0` is never “unlimited” for connection fields.

### `TerminalBufferOptions`

Used by `createTerminalBuffer` and `SerialSessionOptions.terminalBuffer`. When a limit is exceeded, the **oldest** completed lines or leading characters are dropped so long-running terminal views do not grow without bound. Pass `0` for either field to disable that constraint. Character counts use UTF-16 string length (JavaScript `.length`).

| Field      | Type     | Default    | Description |
| ---------- | -------- | ---------- | ----------- |
| `maxLines` | `number` | `10000`    | Max number of completed lines retained in the cumulative display text. |
| `maxChars` | `number` | `1048576`  | Max total characters in the display text (`completed` + current line). |
| `stripAnsi` | `boolean` | `true` | When `true`, removes ANSI escape sequences before folding `\r` redraws. Set `false` to preserve raw escape codes in `terminalText$`. `receive$` is always unchanged. |

Invalid `maxLines` or `maxChars` values cause `createSerialSession` and standalone `createTerminalBuffer` to throw `SerialError` with `INVALID_TERMINAL_BUFFER_OPTIONS`.

### `LineBufferOptions`

Used by `SerialSessionOptions.lineBuffer` for the **incomplete line tail** held while framing `lines$`. When `maxChars` is exceeded, **leading** characters of the tail are discarded and a non-fatal `SerialError` with `SerialErrorCode.LINE_BUFFER_OVERFLOW` is emitted on `errors$`. Completed lines are emitted in full before the tail is trimmed. Pass `0` to disable the limit. Character counts use UTF-16 string length.

| Field      | Type     | Default    | Description |
| ---------- | -------- | ---------- | ----------- |
| `maxChars` | `number` | `1048576`  | Max characters retained in the incomplete line tail (no line terminator yet). |

Invalid `maxChars` values cause `createSerialSession` to throw `SerialError` with `INVALID_LINE_BUFFER_OPTIONS`.

## createTerminalBuffer(receive$, options?)

Builds a terminal-oriented cumulative text stream from any `Observable<string>` of decoded chunks (typically `SerialSession.receive$`). Folds `\r` redraws while preserving normal newline behavior. Defaults match `DEFAULT_TERMINAL_BUFFER_OPTIONS`. Invalid `maxLines` / `maxChars` throw the same `INVALID_TERMINAL_BUFFER_OPTIONS` error as session factory validation.

```typescript
function createTerminalBuffer(
  receive$: Observable<string>,
  options?: TerminalBufferOptions,
): TerminalBuffer;
```

## SerialSessionState / SerialSessionStatus

v3 exposes **`SerialSessionStatus`** as lifecycle string constants (e.g. `SerialSessionStatus.Connected` is `'connected'`) and **`SerialSessionState`** as the discriminated union type emitted by `state$`.

`state$` emits objects such as:

- `{ status: 'idle' }` — no active port; initial state when Web Serial is supported.
- `{ status: 'connecting' }` — `connect$` is in flight.
- `{ status: 'connected', portInfo }` — port is open and the read pump is running.
- `{ status: 'disconnecting' }` — `disconnect$` is in flight.
- `{ status: 'unsupported' }` — `navigator.serial` was not available at session creation time.
- `{ status: 'error', error }` — fatal failure; `error` is that failure's `SerialError`. Operation failures are not also emitted on `errors$`.
- `{ status: 'disposed' }` — session permanently torn down via `dispose()`. `'disposed'` can appear before `dispose()` resolves.

Cancelling the port picker (`OPERATION_CANCELLED`) does not enter `'error'`; `state$` returns to `'idle'`. `connect$` errors, and that `SerialError` is not emitted on `errors$`.

Example:

```typescript
import { filter } from 'rxjs';
import { isConnectedSessionState, SerialSessionStatus } from '@gurezo/web-serial-rxjs';

session.state$.subscribe((state) => {
  if (state.status === SerialSessionStatus.Connected) {
    console.log(state.portInfo);
  }
});

// RxJS pipelines: use the type predicate so TypeScript keeps ConnectedSessionState
session.state$
  .pipe(filter(isConnectedSessionState))
  .subscribe((state) => {
    console.log(state.portInfo);
  });
```

### `isConnectedSessionState(state)`

Type predicate for `ConnectedSessionState`. Use with RxJS `filter()` to preserve discriminated union narrowing in pipelines. Inline `filter((s) => s.status === SerialSessionStatus.Connected)` does not narrow types in TypeScript.

```typescript
import { filter } from 'rxjs';
import { isConnectedSessionState } from '@gurezo/web-serial-rxjs';

session.state$
  .pipe(filter(isConnectedSessionState))
  .subscribe((state) => {
    console.log(state.portInfo);
  });
```

See [Migrating to v3](./migration-v3.md) for the v2 string migration.

## SerialSession

```typescript
interface SerialSession {
  connect$(): Observable<void>;
  disconnect$(): Observable<void>;
  dispose(): Promise<void>;
  /** @deprecated Cold wrapper around `dispose()`. Subscribe to run it. */
  dispose$(): Observable<void>;

  readonly state$: Observable<SerialSessionState>;
  readonly errors$: Observable<SerialError>;
  readonly receive$: Observable<string>;
  readonly terminalText$: Observable<string>;
  readonly lines$: Observable<string>;

  send$(
    data: string | Uint8Array,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Observable<void>;
}
```

### Swappable public contract (Decision #536)

`SerialSession` is an exported **public interface**, not a class. Prefer typing application code against this type instead of coupling to the concrete `createSerialSession()` return site. Create real sessions only at DI boundaries, factories, or composition roots.

**Decision:** Do **not** add a separate `SerialSessionLike` (or similar) alias.

| Reason | Detail |
| --- | --- |
| Existing contract is enough | `SerialSession` is already the swappable public contract |
| Structural typing | Any same-shaped fake is assignable to `SerialSession` |
| Avoid dual maintenance | A second interface only adds long-term compatibility and docs cost |
| Parent #535 | Do not casually extend the core API |

For a controllable Fake, Vitest examples, Angular / React injection, and the **npm packaging decision** (Fake is **not** published), see **[Hardware-free testing with a Fake SerialSession](./testing.md)** (#537).

#### Recommended pattern

```typescript
import {
  createSerialSession,
  type SerialSession,
} from '@gurezo/web-serial-rxjs';

// App layer: depend on SerialSession only
function createSerialUi(session: SerialSession) {
  return session.state$.subscribe((state) => {
    // update UI
  });
}

// Create the concrete session at the boundary
const session = createSerialSession({ baudRate: 115200 });
createSerialUi(session);
```

#### Framework notes

| Environment | Typical typing |
| --- | --- |
| Angular | Inject `InjectionToken<SerialSession>`; production uses `createSerialSession()`, tests use a fake — see [testing](./testing.md#angular-inject-serialsession) |
| React | Type props / Context as `SerialSession` — see [testing](./testing.md#react-context-typed-as-serialsession) |
| Vue | Type `provide` / `inject` values as `SerialSession` |
| Svelte | Type `setContext` / `getContext` as `SerialSession` |
| Vanilla TS | Take `SerialSession` in constructors or factories |

### `isWebSerialSupported(): boolean`

Synchronous **feature detection**. Returns `true` when `navigator.serial` is available. Prefer this **before** creating a session. After the session exists, drive unsupported UI from `state$` with `SerialSessionStatus.Unsupported`.

This check is **not** a compatibility or official-support guarantee — see [Browser support and support policy](./browser-support.md). Secure context is a separate requirement. Migration notes: [Migrating to v4 – browser support](./migration-v4.md#browser-support-detection).

### `connect$(): Observable<void>`

Opens a user-selected serial port and starts the internal read pump. Completes on success; on failure the error goes to the subscriber only (not `errors$`). Transitions `idle → connecting → connected`. **Runs when subscribed.** Unsubscribing during `'connecting'` abandons that attempt. A port the abandoned attempt already opened is closed, and a later `connect$()` does not share its `requestPort` or `open`. Every call still uses `navigator.serial.requestPort()`. Reconnect to previously granted ports via `getPorts()` is deferred in v5.x — [design decision](./getports-reconnect-design.md).

### `disconnect$(): Observable<void>`

Stops the read pump and closes the port. Safe to call when already idle or while a disconnect is already in progress. When called during `'connecting'`, cancels the in-flight `connect$()` and returns to `'idle'` without reaching `'connected'`. If `open()` has started, it completes only after that port is released; `'idle'` may appear on `state$` first. If `open()` has not started, including while `requestPort()` is pending, it completes without waiting. The port picker is not dismissed by `disconnect$()`, and a port selected afterward is not opened. Transitions `connected → disconnecting → idle`. When called from `'error'` it still tears the port down and returns to `idle`. The session remains reusable after `disconnect$`; use `dispose()` for permanent teardown. **Runs when subscribed.**

### `dispose(): Promise<void>`

Permanently tears down the session. Starts immediately. Resolves when the port and read pump are released. `state$` may emit `'disposed'` before that. `port.close()` failures are swallowed. An unexpected teardown failure rejects with `SerialError`.

Closes any active connection, emits `'disposed'` on `state$`, and **completes every session observable** (`state$`, `errors$`, `receive$`, `receiveBytes$`, `lines$`, `terminalText$`). A second call returns the same promise and waits for the same release.

During `'connecting'`, if `open()` has started, the promise resolves only after that port is released. If `open()` has not started, including while `requestPort()` is pending, it resolves without waiting. The port picker is not dismissed, and a port selected afterward is not opened.

After disposal, `connect$` and `send$` fail with `SerialErrorCode.SESSION_DISPOSED`. `disconnect$` completes immediately. Create a new `SerialSession` instead of reusing a disposed instance (for example when replacing a session after a baud-rate change). `[Symbol.asyncDispose]` is deferred in v5.x — [design decision](./signals-async-dispose-design.md).

### `dispose$(): Observable<void>`

**Deprecated.** Cold compatibility wrapper around `dispose()`. Calling it only returns an Observable. Nothing runs, and `state$` does not move to `'disposed'`, until it is subscribed. A subscription joins the same teardown and completes when release finishes. Prefer `await session.dispose()`.

### `state$: Observable<SerialSessionState>`

Replays the current state on subscribe. Prefer driving your UI from this stream instead of rebuilding a `BehaviorSubject`. When `state.status` is `SerialSessionStatus.Connected`, read **`state.portInfo`** for device identification. There is no separate `portInfo$` / `getPortInfo()` / `isConnected$` / `destroy$()` / `getCurrentPort()` / `receiveReplay$` / `isBrowserSupported()` on the public API — see [Migrating to v4](./migration-v4.md).

### `errors$: Observable<SerialError>`

Session-scoped error channel. It emits read-pump errors after the session is connected, an unexpected stream close while connected, and `LINE_BUFFER_OVERFLOW`. Failures of `connect$`, `send$`, and `disconnect$` go only to that subscriber and are not emitted here. A fatal failure still moves `state$` to `{ status: 'error', error }` and tears down the live pump and port, whether or not this stream emits it.

### `receive$: Observable<string>`

UTF-8 decoded text pushed by the internal read pump as **decoder chunks** (not line-oriented, and **not** wire bytes). **Not subscription-lazy** — the pump is started by `connect$` and chunks are multicast. Late subscribers see only new data. Carriage returns and other control characters are preserved. Use **`receive$`** for terminal-like mirrors and any output that depends on `\r` (for example interactive shells or progress lines). Use **`lines$`** for newline-framed logs and line-by-line parsing. Use **`receiveBytes$`** for wire bytes. See [Supported data](#supported-data-text--binary--charset).

### `receiveBytes$: Observable<Uint8Array>`

Wire bytes taken **before** UTF-8 decoding. Each emission is a copy of a non-empty read, so invalid UTF-8 and arbitrary octets arrive unchanged. Split multi-byte characters still emit their raw bytes even while `receive$` has nothing to emit yet. The stream is **hot** with **no replay**. Late subscribers miss past chunks. Chunk boundaries are not protocol frames; length prefixes, CRC, COBS, and similar framing stay in application code. Re-encoding a `receive$` chunk with `TextEncoder` does **not** recover the original wire bytes.

### `terminalText$: Observable<string>`

Terminal-display oriented cumulative text derived from `receive$`. Collapses `\r` redraws while keeping normal newline behavior. By default strips ANSI escape sequences for plain-text views (for example `<textarea>`). Raw escape codes remain available on `receive$`. Equivalent to `createTerminalBuffer(receive$, options.terminalBuffer).text$`. By default retains at most 10,000 completed lines and 1,048,576 characters; configure via `SerialSessionOptions.terminalBuffer` or pass `{ maxLines: 0, maxChars: 0 }` for unlimited growth.

History belongs to the subscribers. The stream is shared only while at least one subscriber remains, and a subscriber that joins during that window receives only the latest value. When the last subscriber leaves, the folded state is dropped and the next subscription starts empty. Chunks that arrive during the gap are not folded. `dispose()` completes an active subscription. See [Subscription and replay contract](./stream-selection.md#subscription-replay-contract).

### `lines$: Observable<string>`

The same UTF-8 stream split into **complete lines** using `\n`, `\r\n`, and a lone interior `\r` (see library implementation). Trailing data without a line ending is buffered; incomplete tails are not emitted. By default the incomplete tail is capped at 1,048,576 characters via `SerialSessionOptions.lineBuffer`; overflow discards leading tail data and emits `LINE_BUFFER_OVERFLOW` on `errors$` without disconnecting. **Not subscription-lazy** with respect to the read pump, like `receive$`. Choose **`lines$`** for logs and parsers; for unframed terminal display where `\r` redraw semantics matter, subscribe to **`receive$`** instead.

### `send$(data: string | Uint8Array): Observable<void>`

Enqueues a payload for ordered transmission. The bytes are fixed when the Observable is subscribed, not when `send$()` is called. Strings are UTF-8 encoded through a shared `TextEncoder` at that moment. `Uint8Array` values are copied then and written unchanged. Matching receive is `receiveBytes$`. Mutating the caller's buffer after subscribe does not change a queued write. Each subscription snapshots independently. Concurrent `send$` calls are serialised in call order by an internal FIFO queue. Write failures are normalised to `SerialError` with `SerialErrorCode.WRITE_FAILED` and delivered to the subscriber only. Calling `send$` while not `'connected'` fails fast with `SerialErrorCode.PORT_NOT_OPEN`. That failure is not emitted on `errors$` either. **Runs when subscribed.** Unsubscribing while a send is still queued (including via `takeUntil` or `timeout`) skips that write. Unsubscribing after `writer.write()` has started stops only `next` / `error` / `complete`; the in-flight write is not aborted. `disconnect$`, `dispose()`, and a `connect$` that is about to become `'connected'` drop sends that have not started. Those subscribers error with `PORT_NOT_OPEN`, and that failure is not emitted on `errors$`. The in-flight write is not aborted; the next `send$` waits for it, so the writes do not overlap. See [Supported data](#supported-data-text--binary--charset).

The optional second argument `{ signal?, timeoutMs? }` is measured from subscribe time. A queued timeout or abort does not start the write; only that subscriber fails with `WRITE_TIMEOUT` / `WRITE_ABORTED`, and later items stay FIFO. An in-flight timeout or abort calls `writer.abort()`, and later sends wait until abort settles. Abort success leaves the session `'connected'`. Abort failure is fatal. There is no default timeout. See [`send$()` write timeout and abort — design decision](./send-timeout-abort-design.md) ([#657](https://github.com/gurezo/web-serial-rxjs/issues/657), implementation [#699](https://github.com/gurezo/web-serial-rxjs/issues/699)).

## SerialError / SerialErrorCode

`SerialError` extends `Error` with a `code: SerialErrorCode` and structured per-code metadata on `context`. `is(code)` narrows both `code` and `context` to the literal types for that code.

For recommended next actions after each code (reconnect vs dispose), see [Troubleshooting – Error Recovery Matrix](./troubleshooting.md#error-recovery-matrix).

For cause-bearing error codes, **`context.cause`** (`unknown`) is the source for the underlying failure. The v4 `originalError` property and legacy constructor cause argument are removed; see [Migrating to v5 – Removed deprecated APIs](./migration-v5.md#removed-deprecated-apis).

```typescript
session.errors$.subscribe((error) => {
  if (error.is(SerialErrorCode.READ_FAILED)) {
    console.error(error.context.cause);
  }
});

try {
  createSerialSession({ baudRate: 0 });
} catch (error) {
  if (error instanceof SerialError && error.is(SerialErrorCode.INVALID_CONNECTION_OPTIONS)) {
    console.error(error.context.field, error.context.value, error.context.constraint);
  }
}
```

The same union is available as a **const object** `SerialErrorCode` (e.g. `SerialErrorCode.READ_FAILED` is `'READ_FAILED'`) for IDE completion and to avoid string typos. String literals stay valid for types and runtime comparisons. See [Migrating to v3](./migration-v3.md) for the enum-to-const declaration change.

Runtime emission coverage for the implemented codes is audited in [Migrating to v3 §8](./migration-v3.md#8-serialerrorcode-runtime-emission-audit). Receive-replay codes were removed in [Migrating to v4 – Phase 2](./migration-v4.md#phase-2-api-removals). Reserved codes `PORT_NOT_AVAILABLE` and `OPERATION_TIMEOUT` were removed in [Migrating to v5](./migration-v5.md#removed-deprecated-apis).

| Code                     | `context` shape | When it is emitted                                                  |
| ------------------------ | --------------- | ------------------------------------------------------------------- |
| `LINE_BUFFER_OVERFLOW`   | `{ maxChars: number }` | `lines$` incomplete tail exceeded `lineBuffer.maxChars`; leading data discarded (non-fatal). |
| `INVALID_*` validation codes | `ValidationErrorContext` | Factory-time options validation; see below. Narrow with `error.is(code)`. |
| Cause-bearing codes (e.g. `PORT_OPEN_FAILED`) | `{ cause: unknown }` | See table below. Narrow with `error.is(code)` before reading `context.cause`. |
| Other codes              | `undefined`     | See table below.                                                    |

`ValidationErrorContext` is `{ field: string; value: unknown; constraint: ValidationErrorConstraint; filterIndex?: number }`. `message` stays human-readable; use `context` for programmatic handling.

### Emitted

| Code                     | When it is emitted                                                  |
| ------------------------ | ------------------------------------------------------------------- |
| `BROWSER_NOT_SUPPORTED`  | `connect$` without `navigator.serial`.                              |
| `PORT_OPEN_FAILED`       | `port.open()` rejected.                                             |
| `PORT_ALREADY_OPEN`      | `connect$` called while not in `'idle'` / `'error'`.                |
| `PORT_NOT_OPEN`          | `send$` or `disconnect$` called in an invalid session state.        |
| `READ_FAILED`            | Internal read pump errored.                                         |
| `WRITE_FAILED`           | `port.writable.getWriter().write()` rejected.                       |
| `WRITE_TIMEOUT`          | `send$` `timeoutMs` elapsed, or `timeoutMs` was invalid at subscribe. |
| `WRITE_ABORTED`          | `send$` `signal` aborted, or `signal` was already aborted at subscribe. |
| `CONNECTION_LOST`        | `port.close()` failed, the port dropped mid-session, or `port.readable` is missing after open and before connected. |
| `INVALID_FILTER_OPTIONS` | `filters` contained an invalid entry (at session creation).         | `ValidationErrorContext` |
| `INVALID_TERMINAL_BUFFER_OPTIONS` | `terminalBuffer.maxLines` or `terminalBuffer.maxChars` was out of range at session creation. | `ValidationErrorContext` |
| `INVALID_LINE_BUFFER_OPTIONS` | `lineBuffer.maxChars` was out of range at session creation. | `ValidationErrorContext` |
| `INVALID_CONNECTION_OPTIONS` | `baudRate` was out of range at session creation. | `ValidationErrorContext` |
| `OPERATION_CANCELLED`    | User cancelled the port picker.                                     |
| `SESSION_DISPOSED`       | `connect$` or `send$` called after `dispose()`.                      |
| `UNKNOWN`                | Unclassified dispose, disconnect, or post-open `connect$` failure; see `context.cause`. |
