# Advanced Usage

`SerialSession` intentionally exposes a small surface. Most "advanced" workflows are expressed by composing plain RxJS operators over `receive$` and `send$`. If you are new to the API, read [SerialSession overview](./overview.md#serialsession-at-a-glance) and [Quick Start](./quick-start.md) first; this page focuses on **recipes** (line framing, derived streams, and recovery) that the overview defers on purpose. For a pattern → page index, see [Communication pattern Recipes](./recipes.md). For choosing among `receive$`, `lines$`, and `terminalText$`, see [Choosing receive$ / lines$ / terminalText$](./stream-selection.md). For **command + matching reply** flows (`lines$` / `receive$`, wait-then-send, `concatMap` serialization), see the dedicated [Request / Response recipes](./request-response.md). For lifecycle, prefer `state$` with `state.status` narrowing. Handle operation failures on that Observable's `error`, and session-scoped failures on `errors$` with `error.is()` — see [Migrating to v5](./migration-v5.md). For swapping the concrete session via DI or test fakes, see [Swappable public contract](./concepts.md#swappable-public-contract-decision-536) and [Hardware-free testing with a Fake SerialSession](./testing.md).

This page maps directly to [issue #228](https://github.com/gurezo/web-serial-rxjs/issues/228): built-in **`lines$`** and the imperative methods cover common cases. Prefer **`state$`** narrowing for connection UI. Patterns such as **`sendLine`**, **`readUntil`**, and **`waitForState`** are still things you build on the core API (no extra exports for those). For a real-world serial-console style app, see [CHIRIMEN PiZeroWebSerialConsole](https://github.com/chirimen-oh/PiZeroWebSerialConsole) (Web Serial over USB OTG); the same recipes apply when you reimplement its read/write loop with `SerialSession`.

## Line Framing (built-in `lines$` vs custom framing on `receive$`)

**Default:** `lines$` emits one complete line at a time, handling `\n`, `\r\n`, and a lone interior `\r` the way the built-in line buffer does. It is the right choice for typical newline-delimited devices.

`receive$` still emits unframed UTF-8 decoded **chunks** as they arrive (decoded text, not wire bytes). Use `scan` (or a similar stateful transform) when you need a custom delimiter, regex split, or batching that differs from the built-in `lines$`:

```typescript
import { filter, map, scan } from 'rxjs';
import { createSerialSession } from '@gurezo/web-serial-rxjs';

const session = createSerialSession({ baudRate: 115200 });
session.connect$().subscribe();

// Custom framing: only when the built-in `lines$` is not enough.
const customLines$ = session.receive$.pipe(
  scan(
    (acc, chunk) => {
      const combined = acc.buffer + chunk;
      const parts = combined.split('\n');
      return { buffer: parts.pop() ?? '', lines: parts };
    },
    { buffer: '', lines: [] as string[] },
  ),
  filter((s) => s.lines.length > 0),
  map((s) => s.lines),
);

customLines$
  .subscribe((lines) => lines.forEach((line) => console.log('line:', line)));
```

Many embedded shells use `\r\n` line endings. The default `lines$` already normalises the common cases; the pattern above is for custom rules only.

**Prompts and data without a newline:** `lines$` only emits when a line ending is recognised. If the device prints a **prompt** or **partial line** with no `\n` / `\r\n` yet, use accumulation on `receive$` (see [readUntil pattern](#readuntil-pattern-readuntil--prompt-style-reads) below) instead of waiting for `lines$`.

## Connected boolean (UI) (`state$` narrowing)

Even when you only need an "is the port open?" flag for buttons or templates, prefer **`state$`** as the canonical API. Narrow on `state.status === SerialSessionStatus.Connected` so TypeScript keeps connected-state type information. Derive a boolean from `state$` when your UI only needs a flag:

```typescript
import { distinctUntilChanged, map } from 'rxjs';
import { SerialSessionStatus } from '@gurezo/web-serial-rxjs';

const isConnected$ = session.state$.pipe(
  map((state) => state.status === SerialSessionStatus.Connected),
  distinctUntilChanged(),
);

isConnected$.subscribe((isOpen) => {
  // enable / disable actions
});
```

The local `isConnected$` above is **derived from `state$`** — it is not a `SerialSession` member. For full lifecycle UI, prefer driving from `state$` directly (see [State-driven UI](#state-driven-ui) below).

When you need connected-only fields such as `portInfo` inside an RxJS pipeline, use `isConnectedSessionState` with `filter()` — inline status comparisons do not narrow types in TypeScript:

```typescript
import { filter } from 'rxjs';
import { isConnectedSessionState } from '@gurezo/web-serial-rxjs';

session.state$
  .pipe(filter(isConnectedSessionState))
  .subscribe((state) => {
    console.log(state.portInfo);
  });
```

## Send line (`sendLine` / `sendLine$` pattern)

Interactive shells often expect a full line terminated by CRLF. Wrap `send$` in a small helper instead of adding API to the library:

```typescript
const sendLine = (line: string) => session.send$(`${line}\r\n`);

sendLine('ls -al').subscribe({
  error: (error) => console.error('send failed:', error),
});
```

Use `\n` only when the remote explicitly expects LF-only (some UART protocols). The session encodes strings as UTF-8 the same way in both cases.

## Ordered Writes

`send$` is already serialised by an internal FIFO queue, so concurrent subscribers are delivered in call order:

```typescript
import { from, concatMap } from 'rxjs';

const commands = ['help\n', 'status\n', 'version\n'];
from(commands)
  .pipe(concatMap((cmd) => session.send$(cmd)))
  .subscribe({
    error: (error) => console.error('Command failed:', error),
  });
```

## readUntil pattern (`readUntil$` / prompt-style reads)

For the full Request / Response recipe (line waits, send-vs-timeout errors, `concatMap` serialization), see **[Request / Response recipes](./request-response.md)**. The snippets below are a short `receive$` prompt-style primer.

`receive$` delivers **chunks**, not logical messages. A **read-until** pattern accumulates text until a predicate (delimiter, regex, prompt) matches. Because `receive$` is hot and does not replay past chunks to late subscribers, **start waiting on `receive$` before you `send$`** if the device may respond immediately.

```typescript
import { firstValueFrom, scan, filter, map, take, timeout } from 'rxjs';

async function readUntil(
  predicate: (buffer: string) => boolean,
  options: { timeoutMs?: number } = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const match$ = session.receive$.pipe(
    scan((buffer, chunk) => buffer + chunk, ''),
    filter(predicate),
    map((buffer) => buffer),
    take(1),
    timeout(timeoutMs),
  );
  return firstValueFrom(match$);
}

const sendLine = (line: string) => session.send$(`${line}\r\n`);

// Example: wait for a login prompt, then send credentials (illustrative only)
await readUntil((buf) => /login:\s*$/im.test(buf));
await firstValueFrom(sendLine('pi'));
await readUntil((buf) => /password:\s*$/im.test(buf));
await firstValueFrom(sendLine('raspberry'));
```

One-shot **command + prompt** pairs use the same accumulation pipeline; subscribe first, then send:

```typescript
async function query(cmd: string, prompt = /device>\s$/): Promise<string> {
  const response$ = session.receive$.pipe(
    scan((buffer, chunk) => buffer + chunk, ''),
    filter((buffer) => prompt.test(buffer)),
    map((buffer) => buffer),
    take(1),
    timeout(5000),
  );
  const responsePromise = firstValueFrom(response$);
  await firstValueFrom(session.send$(cmd));
  return responsePromise;
}
```

## waitForState

Sometimes you need to **await** a specific lifecycle status (for example `SerialSessionStatus.Connected` after UI-driven `connect$`, or `SerialSessionStatus.Idle` after `disconnect$`) instead of wiring everything through `subscribe`. Use `state$` with `filter`, `take(1)`, and an optional timeout:

```typescript
import { filter, take, firstValueFrom, timeout } from 'rxjs';
import { SerialSessionStatus } from '@gurezo/web-serial-rxjs';

async function waitForState(
  target: (typeof SerialSessionStatus)[keyof typeof SerialSessionStatus],
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  await firstValueFrom(
    session.state$.pipe(
      filter((s) => s.status === target),
      take(1),
      timeout(timeoutMs),
    ),
  );
}

// Example: after connect$ completes, you are already 'connected'; this is for
// coordination with other async code or stricter timeout handling.
await firstValueFrom(session.connect$());
await waitForState(SerialSessionStatus.Connected, { timeoutMs: 5000 });
```

## State-Driven UI

Drive every UI transition from `state$` rather than tracking a boolean:

```typescript
import { SerialSessionStatus } from '@gurezo/web-serial-rxjs';

session.state$.subscribe((state) => {
  switch (state.status) {
    case SerialSessionStatus.Idle:
      showConnectButton();
      break;
    case SerialSessionStatus.Connecting:
    case SerialSessionStatus.Disconnecting:
      showSpinner();
      break;
    case SerialSessionStatus.Connected:
      showSendUi(state.portInfo);
      break;
    case SerialSessionStatus.Error:
      showErrorBanner(state.error);
      break;
    case SerialSessionStatus.Unsupported:
      showUnsupportedBanner();
      break;
  }
});
```

## Unified Error Handling

`errors$` is the session-scoped error channel. Failures of `connect$`, `send$`, and `disconnect$` go only to that subscription's `error`. On a fatal failure, `state.error` is that same `SerialError` instance.

```typescript
import { SerialErrorCode } from '@gurezo/web-serial-rxjs';

session.errors$.subscribe((error) => {
  if (error.is(SerialErrorCode.READ_FAILED)) {
    // fatal — session is already in 'error' and the port is torn down
    console.error(error.context.cause);
    session.disconnect$().subscribe();
  }
});
```

## Reconnect On Fatal Error

Because fatal failures drive `state$` to `{ status: 'error', error }`, a reconnect policy is straightforward. Prefer a **limited** retry and never reconnect after `dispose()` — see [Timeout / cancel / retry](./timeout-cancel-retry.md). Decide per `SerialErrorCode` with the [Error Recovery Matrix](./troubleshooting.md#error-recovery-matrix). The snippet below is a minimal sketch; add `retry({ count })`, skip `OPERATION_CANCELLED`, and stop when `status === 'disposed'`.

```typescript
import { filter, concatMap } from 'rxjs';
import { SerialSessionStatus } from '@gurezo/web-serial-rxjs';

session.state$
  .pipe(
    filter((state) => state.status === SerialSessionStatus.Error),
    concatMap(() => session.disconnect$()),
    concatMap(() => session.connect$()),
  )
  .subscribe({
    error: (error) => console.error('Reconnect failed:', error),
  });
```

## Framework Integration

Each example application in this repository demonstrates one idiomatic integration. For **when to call `disconnect$()` vs `dispose()`** and **where to unsubscribe** in Angular, React, Vue, Svelte, and Vanilla TS, see [Framework session lifecycle](./framework-session-lifecycle.md).

Live apps: [Examples](../../examples/).
