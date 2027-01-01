# `send$()` write timeout and abort — design decision

This page records the **contract** for `send$()` write timeouts and aborts. The public API is implemented in [#699](https://github.com/gurezo/web-serial-rxjs/issues/699).

Issue: [#657](https://github.com/gurezo/web-serial-rxjs/issues/657) · Implementation: [#699](https://github.com/gurezo/web-serial-rxjs/issues/699) · Related: [#633](https://github.com/gurezo/web-serial-rxjs/issues/633) (error notification contract) · [Timeout, cancel, and retry](./timeout-cancel-retry.md) · [API concepts – `send$`](./concepts.md#senddata-string--uint8array-observablevoid)

## Recommendation

**Settle the write, queue, and port states after timeout / abort as the contract below. Ship the public API as an additive opt-in.**

| Decision | Status |
| --- | --- |
| Current `send$` contract (unsubscribe does not stop an in-flight write) | **Keep** |
| Abort an in-flight write with RxJS `timeout` / `takeUntil` alone | **No** |
| Add `timeoutMs` only, without stopping the write | **Rejected** |
| Public shape | Additive opt-in: `send$(data, { signal?, timeoutMs? })` |
| Port after timeout / abort | Stay `'connected'` when abort succeeds; fatal teardown only when abort fails |
| Implementation | [#699](https://github.com/gurezo/web-serial-rxjs/issues/699), with A-9 tests |

## Behavior that stays the same

The following stays true for `send$(data)` when the second argument is omitted:

- `send$(data)` without options still waits on `writer.write()` with no deadline
- Concurrent `send$` calls are serialised in call order by an internal FIFO queue
- Unsubscribing while a send is still queued (including via `takeUntil` or RxJS `timeout`) skips that write
- Unsubscribing after `writer.write()` has started stops only `next` / `error` / `complete` for that subscriber; the in-flight write is not aborted
- The next `send$` waits for the in-flight write to settle
- `disconnect$`, `dispose()`, and a `connect$` that is about to become `'connected'` drop sends that have not started. The in-flight write is not aborted
- Write failures are delivered as `WRITE_FAILED` to the `send$` subscriber only. They are not emitted on `errors$`. `state$` is unchanged (non-fatal)

If hardware flow control (RTS/CTS) stalls the peer, `writer.write()` may never settle and the whole queue can stall. Use `send$` `signal` / `timeoutMs` to release that write.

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

### Public API

```typescript
session.send$(data, {
  signal?: AbortSignal;
  timeoutMs?: number;
});
```

- The second argument is optional. Existing `send$(data)` stays compatible
- There is no default timeout (opt-in)
- `timeoutMs` is measured from subscribe time and applies both while queued and while the write is in flight
- `signal` applies both while queued and while the write is in flight
- An already-aborted `signal` fails at subscribe time with `WRITE_ABORTED` and does not start a write
- An invalid `timeoutMs` (non-finite, `<= 0`, or not a number) fails at subscribe time with `WRITE_TIMEOUT` and does not start a write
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
- Use `WRITE_TIMEOUT` (`timeoutMs`) and `WRITE_ABORTED` (`signal`)
- Both are non-fatal when abort succeeds. Deliver them only to the `send$` subscriber, not on `errors$` ([#633](https://github.com/gurezo/web-serial-rxjs/issues/633))
- Use the existing fatal path (`state$` `'error'`, and `errors$` when required) only when teardown becomes fatal
- Keep `OPERATION_CANCELLED` reserved for port-picker cancellation

## Unsubscribe versus stopping the write

Unsubscription and actually stopping the write are different.

- `unsubscribe()`, `takeUntil`, and RxJS `timeout` stop the subscription. A queued send is not written. An in-flight send stops notifications only; `writer.write()` continues
- `send$(data, { signal, timeoutMs })` fails the subscriber without starting a queued write, and calls `writer.abort()` to stop an in-flight write

If the app only needs to stop waiting, RxJS `timeout` is enough. If a write stalled by hardware flow control must be released so later queue items can proceed, use `signal` / `timeoutMs`.

## Acceptance criteria

The implementation:

- Matches this public shape, queue, port, and error contract in docs and tests
- **A-9:** tests the case where `writer.write()` never settles. After timeout / abort, that subscriber, later queue items, `state$`, and the port follow this page
- After a successful abort, keeps the session `'connected'` and lets the next `send$` proceed
- On abort failure, performs fatal teardown
- Keeps the current rule that unsubscribe does not abort an in-flight write
- Keeps Fake `SerialSession` and example `send$` compatibility (the second argument is optional)

## Out of scope

- Aborting an in-flight write from `disconnect$` / `dispose()`
- Core auto-retry or auto-resend
- API changes to examples / Fake `SerialSession`

## Related guides

- [Timeout, cancel, and retry](./timeout-cancel-retry.md) — RxJS wait bounds; in-flight writes are not aborted
- [API concepts – `send$`](./concepts.md#senddata-string--uint8array-observablevoid) — send contract
- [Request / Response](./request-response.md) — distinguish response-wait timeout from send failure
- [Migrating to v5](./migration-v5.md) — error notification contract and removed `OPERATION_TIMEOUT`
- [Troubleshooting – Error Recovery Matrix](./troubleshooting.md#error-recovery-matrix) — recommended actions after failure
