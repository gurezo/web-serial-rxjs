# Previously granted port reconnect — design decision

This page records the **design decision** for reconnecting to a previously granted port with `navigator.serial.getPorts()`. v5.x does **not** adopt that path. Reconnect today means subscribing to `connect$()` again from a user gesture and picking the same port in the browser dialog.

Parent: [#697](https://github.com/gurezo/web-serial-rxjs/issues/697) · Issue: [#700](https://github.com/gurezo/web-serial-rxjs/issues/700) · Related: [#555](https://github.com/gurezo/web-serial-rxjs/issues/555) · [API concepts – `connect$`](./concepts.md#connect-observablevoid) · [Timeout, cancel, and retry](./timeout-cancel-retry.md) · [Troubleshooting – Reconnect fails](./troubleshooting.md#reconnect-fails)

## Recommendation (current)

**For v5.x, do not adopt reconnect to previously granted ports via `navigator.serial.getPorts()`. Leave the public API, implementation, and Examples unchanged.**

| Decision | Status |
| --- | --- |
| Reconnect to previously granted ports with `getPorts()` | **Deferred** |
| Meaning of argument-free `connect$()` | **Keep.** Every call still uses `navigator.serial.requestPort()` |
| Core auto-reconnect | **Do not add** |
| Expose `SerialPort`, or accept a `getPorts()` result | **Rejected** |
| Restore removed `PORT_NOT_AVAILABLE` | **Rejected** |
| Implementation | **None.** This issue records the decision only |

Parent [#697](https://github.com/gurezo/web-serial-rxjs/issues/697) splits investigation items as decision-only. This also matches [#555](https://github.com/gurezo/web-serial-rxjs/issues/555): do not expand the core API casually.

## Current connect and reconnect

`connect$()` calls `navigator.serial.requestPort()` on subscribe so the user can pick a port. On success it opens that port and starts the internal read pump.

- After `disconnect$`, the same `SerialSession` can subscribe to `connect$()` again
- After a fatal error, `connect$()` can reconnect while the session is `'error'`
- In both cases the browser port picker appears again. The user selects the same port
- `requestPort()` must run from a user gesture such as a button click. Otherwise the browser does not open the dialog
- The library does not auto-reconnect. Retry policy stays in application RxJS composition — [Timeout, cancel, and retry](./timeout-cancel-retry.md)

Showing the picker again is inconvenient, but reconnect already works by resubscribing to `connect$()`. That is not a requirement the current API cannot meet.

```mermaid
flowchart TD
  reconnect[Need to reconnect]
  current["Today: connect$ calls requestPort"]
  picker[User picks the port again]
  deferred["#700: getPorts reconnect deferred"]
  reconnect --> current --> picker
  reconnect --> deferred
```

## Reasons for deferral

| Concern | Assessment |
| --- | --- |
| Can the current API reconnect? | **Yes.** Resubscribe to `connect$()` after `disconnect$`, or from `'error'` |
| Concrete requirement that re-showing the picker is a blocker | **Not confirmed.** Inconvenience alone is not a reason to add a core API ([#555](https://github.com/gurezo/web-serial-rxjs/issues/555)) |
| Reconnect without a user gesture | **Likely conflicts with the current contract.** `getPorts()` can run without a user gesture. Do not add an API while dialog-free reconnect is undecided |
| Zero or multiple granted ports | **Undecided.** Do not publish a shape before choosing fallback-to-picker vs error |
| Error contract | **Undecided.** Port acquisition failures stay `PORT_OPEN_FAILED` or `OPERATION_CANCELLED` |
| `SerialPort` boundary | **Keep.** The public surface exposes dictionaries only. The `SerialPort` class is not exported ([#659](https://github.com/gurezo/web-serial-rxjs/issues/659)) |
| `PORT_NOT_AVAILABLE` | **Do not restore.** Removed in v5. Do not bring it back until a real emit path exists ([Migrating to v5](./migration-v5.md#removed-deprecated-apis); historical audit in [Migrating to v3 §8](./migration-v3.md#8-serialerrorcode-runtime-emission-audit)) |
| `connect$` cancel and races | **Keep.** `requestPort()` cannot be aborted. Stale results after unsubscribe are dropped by generation |

`getPorts()` itself is the standard Web Serial API for listing ports the origin may already access, without a user gesture. The deferral is not because the browser API is unusable. It is because this library is not expanding its public surface or reconnect contract now.

## Rejected and deferred alternatives

| Alternative | Verdict |
| --- | --- |
| Add `connect$({ port: 'previously-granted', filter })` in v5.x | **Deferred.** Keep as a candidate if adopted later. Do not publish it now |
| Skip the picker when exactly one granted port matches; otherwise fall back to `requestPort()` | **Deferred.** Zero/multiple-port and user-gesture contracts come first |
| Error when granted ports cannot be narrowed to one | **Deferred.** Error contract and `PORT_NOT_AVAILABLE` come first |
| Let callers invoke `navigator.serial.getPorts()` and pass the `SerialPort` into the library | **Rejected.** `SerialSession` does not accept a port today. That would put `SerialPort` on the public surface |
| Auto-reconnect from core on page load or after a fatal error | **Rejected.** Auto-reconnect stays out of core |
| Restore removed `PORT_NOT_AVAILABLE` to represent zero ports | **Rejected.** Do not restore a code with no emit path |

Candidate shape from [#700](https://github.com/gurezo/web-serial-rxjs/issues/700):

```typescript
session.connect$({
  port: 'previously-granted',
  filter: (info) => info.usbVendorId === 0x2341,
});
// Fall back to requestPort when granted ports cannot be narrowed to one
```

That shape is a candidate if the feature is adopted later. It is not part of the v5.x public API. Argument-free `connect$()` keeps its current meaning.

## Conditions for a later adoption

All of the following should be true before implementation is considered. This page alone is not enough to merge an implementation.

1. A concrete usage requirement shows that re-showing the picker is a blocker
2. The API is additive and opt-in, and argument-free `connect$()` keeps its meaning
3. Zero/multiple-port behavior, whether a user gesture is required, and the error contract are decided first
4. The design stays consistent with current `connect$` cancel and generation handling (`requestPort()` cannot be aborted)
5. Always-on auto-reconnect stays out of scope
6. `SerialPort` stays unpublished, and removed `PORT_NOT_AVAILABLE` is not restored casually
7. The Guide documents the public shape, zero/multiple-port behavior, and error contract before implementation

If the feature is adopted later, keep the current rule that unsubscribing from `connect$`, calling `disconnect$`, or calling `dispose()` abandons an in-flight connect attempt.

## Go / no-go checklist

| Criterion | Current assessment |
| --- | --- |
| Can existing `connect$()` reconnect? | **Yes** |
| Concrete requirement that re-showing the picker is a blocker | **No — not confirmed** |
| Zero/multiple-port behavior decided | **No** |
| Dialog-free reconnect without a user gesture decided | **No** |
| Error contract decided | **No** |
| Can this stay without exposing `SerialPort`? | **Current boundary kept** |
| This page alone is enough to merge implementation | **No — deferred** |

### No-go

- Adding a `getPorts()` reconnect API without a concrete usage requirement
- Publishing a shape while zero/multiple-port behavior, user gesture, or the error contract is undecided
- Exposing `SerialPort`, or accepting a caller-supplied port on the session
- Core auto-reconnect
- Restoring removed `PORT_NOT_AVAILABLE`
- Changing the meaning of argument-free `connect$()`

## Out of scope

- Adding options to `connect$`
- Implementing calls to `navigator.serial.getPorts()`
- Restoring `PORT_NOT_AVAILABLE`
- Changing Examples or the Fake `SerialSession`
- Control signals (DTR / RTS) and `[Symbol.asyncDispose]` ([#701](https://github.com/gurezo/web-serial-rxjs/issues/701)) — [design decision](./signals-async-dispose-design.md)

## Related guides

- [API concepts – `connect$`](./concepts.md#connect-observablevoid) — current connect contract
- [Timeout, cancel, and retry](./timeout-cancel-retry.md) — no core auto-reconnect
- [Troubleshooting – Reconnect fails](./troubleshooting.md#reconnect-fails) — checks after disconnect or dispose
- [Communication pattern Recipes – Reconnect policy](./recipes.md#reconnect-policy) — app-owned reconnect
- [Migrating to v5 – Removed deprecated APIs](./migration-v5.md#removed-deprecated-apis) — `PORT_NOT_AVAILABLE` removal
- [Migrating to v3 §8](./migration-v3.md#8-serialerrorcode-runtime-emission-audit) — audit from when `getPorts` was unimplemented
