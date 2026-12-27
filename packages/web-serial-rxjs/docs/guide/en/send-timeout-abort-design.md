# `send$()` write timeout and abort — design decision

This page records the **contract** for `send$()` write timeouts and aborts. It does **not** add a public API in the current release. Implementation and the hung-write tests (A-9) belong in a **separate issue and a separate PR**.

Issue: [#657](https://github.com/gurezo/web-serial-rxjs/issues/657) · Related: [#633](https://github.com/gurezo/web-serial-rxjs/issues/633) (error notification contract) · [Timeout, cancel, and retry](./timeout-cancel-retry.md) · [API concepts – `send$`](./concepts.md#senddata-string--uint8array-observablevoid)

## Recommendation (current)

**Settle the write, queue, and port states after timeout / abort as the contract below. Do not implement the public API on this page.**

| Decision | Status |
| --- | --- |
| Current `send$` contract (unsubscribe does not stop an in-flight write) | **Keep** |
| Abort an in-flight write with RxJS `timeout` / `takeUntil` alone | **No** |
| Add `timeoutMs` only, without stopping the write | **Rejected** |
| Future public shape | Additive opt-in: `send$(data, { signal?, timeoutMs? })` |
| Port after timeout / abort | Stay `'connected'` when abort succeeds; fatal teardown only when abort fails |
| Implementation | Separate issue + separate PR from this design note, with A-9 tests |

## Current behavior

Current `send$` behaves as follows. The contract on this page does **not** replace that behavior. Until a later implementation ships `signal` / `timeoutMs`, the public API and runtime stay unchanged.

- `writeToPort` waits on `writer.write()` with no deadline
- Concurrent `send$` calls are serialised in call order by an internal FIFO queue
- Unsubscribing while a send is still queued (including via `takeUntil` or RxJS `timeout`) skips that write
- Unsubscribing after `writer.write()` has started stops only `next` / `error` / `complete` for that subscriber; the in-flight write is not aborted
- The next `send$` waits for the in-flight write to settle
- `disconnect$`, `dispose()`, and a `connect$` that is about to become `'connected'` drop sends that have not started. The in-flight write is not aborted
- Write failures are delivered as `WRITE_FAILED` to the `send$` subscriber only. They are not emitted on `errors$`. `state$` is unchanged (non-fatal)

If hardware flow control (RTS/CTS) stalls the peer, `writer.write()` may never settle and the whole queue can stall. The current API has no way to bound that wait and stop the write itself.

Web Serial has no write timeout. `writable.abort()` discards transmit buffers and closes that writable stream. The port itself can remain open. Reading `port.writable` again after abort can create a new stream.

## Rejected alternatives

| Alternative | Verdict |
| --- | --- |
| Add `timeoutMs` only | **Rejected.** The wait can end while `writer.write()` keeps running, and later queue items still wait |
| Abort an in-flight write on RxJS `timeout` / unsubscribe | **Rejected.** Unsubscription and write cancellation stay distinct operations |
| Treat every timeout / abort as fatal and release the port | **Rejected.** If abort succeeds and `writable` can be reacquired, the session can continue |
| Restore the removed `OPERATION_TIMEOUT` code | **Rejected.** It was removed in v5 ([#658](https://github.com/gurezo/web-serial-rxjs/issues/658)) |
| Reuse `OPERATION_CANCELLED` for send abort | **Rejected.** That code stays reserved for port-picker cancellation |

## Settled contract

An implementation PR follows this contract. Current `send$(data)` stays unchanged until that future API ships.

### Public API (implementation is a separate PR)

```typescript
session.send$(data, {
  signal?: AbortSignal;
  timeoutMs?: number;
});
```

- The second argument is optional. Existing `send$(data)` stays compatible
- There is no default timeout (opt-in)
- `timeoutMs` and `signal` apply both while queued and while the write is in flight
- Handling of an already-aborted `signal`, or an invalid `timeoutMs`, is left to input validation in the implementation PR. This page requires that such a send fail at subscribe time and not start a write
- RxJS unsubscribe / `timeout` / `takeUntil` keep the current rule: an in-flight write is not aborted

### State after timeout / abort

| Moment | unsubscribe / RxJS `timeout` | `signal` / `timeoutMs` |
| --- | --- | --- |
| Queued | That payload is not written. The subscriber is not notified | The write does not start. Only that subscriber fails. Later items stay FIFO |
| In flight | Only subscriber notifications stop. The write is not aborted. Later sends wait for it | Call `writer.abort()` on that write. Later sends wait until abort settles |

For in-flight `signal` / `timeoutMs`:

- If abort succeeds and `port.writable` can be reacquired, the session stays `'connected'`
- If abort fails, or `writable` is unusable, perform fatal teardown. `state$` becomes `'error'`. Release the port and read pump
- Abort discards transmit buffers. Some bytes may already have reached the device. Do not auto-resend
- `disconnect$` / `dispose()` still do not abort an in-flight write. This contract covers only `send$` `signal` / `timeoutMs`

```mermaid
flowchart TD
  subscribe[send$ subscribe] --> queued{write started?}
  queued -->|no| waitQueue[FIFO wait]
  waitQueue --> cancelQueued{unsubscribe or signal or timeout?}
  cancelQueued -->|unsubscribe| skipWrite[skip write no notify]
  cancelQueued -->|signal or timeout| failQueued[subscriber error queue continues]
  cancelQueued -->|no| startWrite[writer.write]
  queued -->|yes| startWrite
  startWrite --> inflight{unsubscribe or signal or timeout?}
  inflight -->|unsubscribe| notifyStop[stop subscriber notify write continues]
  inflight -->|signal or timeout| abortWrite[writer.abort]
  abortWrite --> abortOk{writable reusable?}
  abortOk -->|yes| stayConnected[stay connected next send waits]
  abortOk -->|no| fatal[fatal teardown state error]
```

### Errors

- Do not restore the removed `OPERATION_TIMEOUT` code
- Additive candidates at implementation time: `WRITE_TIMEOUT` (`timeoutMs`) and `WRITE_ABORTED` (`signal`)
- Both are non-fatal when abort succeeds. Deliver them only to the `send$` subscriber, not on `errors$` ([#633](https://github.com/gurezo/web-serial-rxjs/issues/633))
- Use the existing fatal path (`state$` `'error'`, and `errors$` when required) only when teardown becomes fatal
- Keep `OPERATION_CANCELLED` reserved for port-picker cancellation

## Unsubscribe versus stopping the write

Unsubscription and actually stopping the write are different.

- `unsubscribe()`, `takeUntil`, and RxJS `timeout` stop the subscription. A queued send is not written. An in-flight send stops notifications only; `writer.write()` continues
- A future `send$(data, { signal, timeoutMs })` fails the subscriber without starting a queued write, and calls `writer.abort()` to stop an in-flight write

If the app only needs to stop waiting, current RxJS `timeout` is enough. If a write stalled by hardware flow control must be released so later queue items can proceed, use `signal` / `timeoutMs` after they are implemented.

## Acceptance criteria if implemented

An implementation PR must at least:

- Match this public shape, queue, port, and error contract in docs and tests
- **A-9:** test the case where `writer.write()` never settles. After timeout / abort, that subscriber, later queue items, `state$`, and the port must follow this page
- After a successful abort, keep the session `'connected'` and let the next `send$` proceed
- On abort failure, perform fatal teardown
- Keep the current rule that unsubscribe does not abort an in-flight write
- Keep Fake `SerialSession` and example `send$` compatibility (the second argument is optional)

This design page alone is not approval to merge API code.

## Out of scope

- Adding the `send$` second argument, `writer.abort()`, or queue changes in this documentation change
- Adding `WRITE_TIMEOUT` / `WRITE_ABORTED`
- Adding A-9 tests
- Aborting an in-flight write from `disconnect$` / `dispose()`
- Core auto-retry or auto-resend
- API changes to examples / Fake `SerialSession`

## Related guides

- [Timeout, cancel, and retry](./timeout-cancel-retry.md) — RxJS wait bounds; in-flight writes are not aborted
- [API concepts – `send$`](./concepts.md#senddata-string--uint8array-observablevoid) — current send contract
- [Request / Response](./request-response.md) — distinguish response-wait timeout from send failure
- [Migrating to v5](./migration-v5.md) — error notification contract and removed `OPERATION_TIMEOUT`
- [Troubleshooting – Error Recovery Matrix](./troubleshooting.md#error-recovery-matrix) — recommended actions after failure
