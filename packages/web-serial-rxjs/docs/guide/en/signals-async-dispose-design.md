# Control signals and asyncDispose — design decision

This page records the **design decision** for control signals (DTR / RTS) and `[Symbol.asyncDispose]`. v5.x adopts **neither**. The public API, implementation, and Examples stay as they are. There is still no replacement API for control signals. Teardown remains `await session.dispose()`.

Parent: [#697](https://github.com/gurezo/web-serial-rxjs/issues/697) · Issue: [#701](https://github.com/gurezo/web-serial-rxjs/issues/701) · Related: [#555](https://github.com/gurezo/web-serial-rxjs/issues/555) · [#474](https://github.com/gurezo/web-serial-rxjs/issues/474) · [#655](https://github.com/gurezo/web-serial-rxjs/issues/655) · [API concepts – `dispose()`](./concepts.md#dispose-promisevoid) · [Migrating to v3 – signals](./migration-v3.md#native-web-serial-operations-signals-etc) · [Migrating to v5 – Completion](./migration-v5.md#completion) · [Framework session lifecycle](./framework-session-lifecycle.md)

## Recommendation (current)

**For v5.x, do not adopt a control-signal API or `[Symbol.asyncDispose]`. Leave the public API, implementation, and Examples unchanged.**

| Decision | Status |
| --- | --- |
| `setSignals$` / `getSignals$` (DTR / RTS, and similar) | **Deferred** |
| `[Symbol.asyncDispose]` | **Deferred** |
| Canonical teardown | **Keep.** `dispose(): Promise<void>` |
| Re-expose `SerialPort` | **Rejected** |
| Require `ESNext.Disposable` on the public types | **Rejected** |
| Implementation | **None.** This issue records the decision only |

Parent [#697](https://github.com/gurezo/web-serial-rxjs/issues/697) splits investigation items as decision-only. This also matches [#555](https://github.com/gurezo/web-serial-rxjs/issues/555): do not expand the core API casually. The two features are independent, and both are deferred for now.

## Current alternatives

### Control signals

`SerialPort` is not public. After `getCurrentPort()` was removed, callers cannot operate a raw port through the session ([#474](https://github.com/gurezo/web-serial-rxjs/issues/474)).

- Operations such as `getSignals()` / `setSignals()` that previously required a raw port have no `SerialSession` replacement yet — [Migrating to v3](./migration-v3.md#native-web-serial-operations-signals-etc)
- Uses such as an Arduino reset that toggle DTR / RTS cannot run on this library’s public surface
- If hardware flow control (RTS/CTS) stalls a write, use `send$` `signal` / `timeoutMs` rather than manual RTS control — [write timeout and abort](./send-timeout-abort-design.md)

The missing replacement is real, but a concrete requirement with a target device and use case is not confirmed. Do not add a core API before that demand is confirmed.

### Teardown

Canonical teardown is `dispose(): Promise<void>`. It starts immediately and resolves when the port and read pump are released.

```typescript
await session.dispose();
```

- Cleanup hooks that cannot be `async` can still start teardown with `void session.dispose()`
- Deprecated `dispose$()` joins the same teardown only when subscribed
- `[Symbol.asyncDispose]` is not included, so `await using` is unavailable — [Migrating to v5](./migration-v5.md#completion)

`await using` is a convenience. Session teardown already works with `dispose()`. That is not a requirement the current API cannot meet.

```mermaid
flowchart TD
  needSignals[Need to toggle DTR / RTS]
  noApi[Today: no SerialSession replacement]
  deferredSignals["#701: control signals deferred"]
  needDispose[Need to tear down the session]
  currentDispose["Today: await session.dispose()"]
  deferredDispose["#701: asyncDispose deferred"]
  needSignals --> noApi
  needSignals --> deferredSignals
  needDispose --> currentDispose
  needDispose --> deferredDispose
```

## Reasons for deferral

### Control signals (DTR / RTS)

| Concern | Assessment |
| --- | --- |
| Can the current API toggle DTR / RTS? | **No.** `SerialPort` is unpublished, and there is no replacement API |
| Concrete requirement with a target device and use case | **Not confirmed.** A generic Arduino-reset use is not enough to add a core API ([#555](https://github.com/gurezo/web-serial-rxjs/issues/555)) |
| Public shape | **Undecided.** Do not add APIs before choosing `setSignals$` / `getSignals$`, Promise forms, and whether input signals (CTS / DSR, and similar) are in scope |
| Errors when disconnected or disposed | **Undecided.** Do not publish before choosing `PORT_NOT_OPEN` / `SESSION_DISPOSED` and the states that emit them |
| `SerialPort` boundary | **Keep.** The public surface exposes dictionaries only. The `SerialPort` class is not exported ([#474](https://github.com/gurezo/web-serial-rxjs/issues/474), [#659](https://github.com/gurezo/web-serial-rxjs/issues/659)) |
| Hardware flow control | **Separate contract.** A write stalled by RTS/CTS is handled by `send$` timeout / abort |

`setSignals()` / `getSignals()` themselves are standard Web Serial APIs. The deferral is not because the browser APIs are unusable. It is because this library is not expanding its public surface until demand and the error contract are settled.

### `[Symbol.asyncDispose]`

| Concern | Assessment |
| --- | --- |
| Can the current API tear down the session? | **Yes.** `await session.dispose()` |
| Concrete requirement that `await using` is a blocker | **Not confirmed.** Convenience alone is not a reason to add a core API |
| Need | **Later.** [#655](https://github.com/gurezo/web-serial-rxjs/issues/655) said to consider it only when a need appears, and not to require it from the start |
| TypeScript `lib` | **Has impact.** The repository `lib` is `es2020` + `dom`. Consumer smoke tests use `ES2022` + `DOM`. Putting `[Symbol.asyncDispose]` on the public types requires `ESNext.Disposable` |
| Consumer type-checking | **Do not add unverified.** Confirm the effect on consumers that type-check without `skipLibCheck` and without Disposable types |
| v5 migration guide | **Keep.** "`[Symbol.asyncDispose]` is not part of this release." |

## Rejected and deferred alternatives

| Alternative | Verdict |
| --- | --- |
| Add `setSignals$` / `getSignals$` in v5.x | **Deferred.** Keep as a candidate if adopted later. Do not publish it now |
| Add `[Symbol.asyncDispose]()` that returns `dispose()` now | **Deferred.** The addition is small, but demand and TypeScript `lib` impact come first |
| Re-expose raw `SerialPort` so callers can invoke `setSignals()` directly | **Rejected.** That bypasses session lifecycle management ([#474](https://github.com/gurezo/web-serial-rxjs/issues/474)) |
| Put Disposable on the public interface so `await using` works | **Rejected.** Do not change consumer `lib` settings now |
| Publish input signals (CTS / DSR / RI / DCD) at the same time | **Deferred.** Demand for output signals is not even confirmed yet |

Candidate shape from [#701](https://github.com/gurezo/web-serial-rxjs/issues/701):

```typescript
session.setSignals$({ dataTerminalReady: false, requestToSend: false }): Observable<void>;
session.getSignals$(): Observable<SerialInputSignals>;

[Symbol.asyncDispose](): Promise<void> {
  return this.dispose();
}
```

That shape is a candidate if the features are adopted later. It is not part of the v5.x public API. `dispose()` keeps its current meaning.

## Conditions for a later adoption

All of the following should be true for the feature under consideration before implementation. This page alone is not enough to merge an implementation.

### Control signals

1. A concrete usage requirement names the target device and use case
2. The API is additive and does not expose `SerialPort`
3. The public shape (`setSignals$` / `getSignals$`, which signals, and whether input signals are included) is decided first
4. The error contract for disconnected, disconnecting, and disposed states is decided first
5. A write stalled by hardware flow control stays distinct from the current `send$` timeout / abort contract
6. The Guide and API Reference document the public shape and error contract before implementation

### `[Symbol.asyncDispose]`

1. A concrete usage requirement shows that `await using` is needed
2. `[Symbol.asyncDispose]` joins the same teardown as `dispose()` and does not change the completion contract
3. The TypeScript `lib` impact on the library and consumers (`ESNext.Disposable` and similar) is confirmed
4. Consumer type-checking without `skipLibCheck` still succeeds
5. The Guide and API Reference document the API before implementation

If either feature is adopted later, keep `dispose()` as canonical teardown, and keep the current rule that a disposed instance is not reused.

## Go / no-go checklist

| Criterion | Current assessment |
| --- | --- |
| Can the current API toggle DTR / RTS? | **No — no replacement** |
| Concrete control-signal usage requirement | **No — not confirmed** |
| Control-signal public shape and error contract decided | **No** |
| Can existing `dispose()` tear down the session? | **Yes** |
| Concrete requirement that `await using` is a blocker | **No — not confirmed** |
| Can `[Symbol.asyncDispose]` ship without changing consumer `lib`? | **No — `ESNext.Disposable` impact** |
| Can this stay without exposing `SerialPort`? | **Current boundary kept** |
| This page alone is enough to merge implementation | **No — deferred** |

### No-go

- Adding `setSignals$` / `getSignals$` without a concrete usage requirement
- Publishing control signals while the disconnected / disposed error contract is undecided
- Re-exposing `SerialPort`
- Adding `[Symbol.asyncDispose]` without a concrete usage requirement
- Publishing Disposable without confirming the consumer TypeScript `lib` impact
- Changing the `dispose()` completion or reuse contract

## Out of scope

- Implementing `setSignals$` / `getSignals$`
- Implementing `[Symbol.asyncDispose]` or adding `ESNext.Disposable`
- Re-exposing `SerialPort`
- Changing Examples or the Fake `SerialSession`
- Previously granted port reconnect ([#700](https://github.com/gurezo/web-serial-rxjs/issues/700)) — [design decision](./getports-reconnect-design.md)

## Related guides

- [API concepts – `dispose()`](./concepts.md#dispose-promisevoid) — current teardown contract
- [Framework session lifecycle](./framework-session-lifecycle.md) — when to use `disconnect$` vs `dispose()`
- [Migrating to v3 – signals](./migration-v3.md#native-web-serial-operations-signals-etc) — no replacement for raw-port operations
- [Migrating to v5 – Completion](./migration-v5.md#completion) — `[Symbol.asyncDispose]` not included
- [`send$()` write timeout and abort — design decision](./send-timeout-abort-design.md) — writes stalled by RTS/CTS
- [Previously granted port reconnect — design decision](./getports-reconnect-design.md) — deferral record from the same parent issue
