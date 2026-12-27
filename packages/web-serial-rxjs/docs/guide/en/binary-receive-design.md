# Binary receive API — design decision

This page records the **design decision** for a v5.x binary receive API (`receiveBytes$`). It does **not** ship a public `Uint8Array` receive stream in the current release. Implementation, plus tests that bytes arrive without loss or mutation and that text streams do not regress, belongs in a **separate issue and separate PR**.

Parent: [#555](https://github.com/gurezo/web-serial-rxjs/issues/555) · Issue: [#635](https://github.com/gurezo/web-serial-rxjs/issues/635) · Prior design: [#545](https://github.com/gurezo/web-serial-rxjs/issues/545) · Related: [Supported data](./concepts.md#supported-data-text--binary--charset) · [Choosing receive$ / lines$ / terminalText$](./stream-selection.md) · [v1 → v2 Migration](./migration-v2.md)

## Recommendation (current)

**For v5.x, keep `receive$: Observable<string>` and add `receiveBytes$: Observable<Uint8Array>` as an additive stream. This page does not implement the public API.**

| Decision | Status |
| --- | --- |
| Preferred public shape | Additive `receiveBytes$: Observable<Uint8Array>`. Leave `receive$` / `lines$` / `terminalText$` unchanged |
| Add binary receive to the public API in the current release | **No** (implementation is a separate PR) |
| Change the type of `receive$`, or rebuild every feature on bytes | **On hold** until concrete usage requirements appear |
| Full integration into a SessionCore class | **Rejected** |
| Document current limits clearly | Done ([Supported data](./concepts.md#supported-data-text--binary--charset), [#540](https://github.com/gurezo/web-serial-rxjs/issues/540)) |
| Implementation | Separate issue + separate PR from this design note. Bytes must arrive without loss or mutation, with regression tests for the text streams |

The prior design [#545](https://github.com/gurezo/web-serial-rxjs/issues/545) recorded a deferral until concrete demand was confirmed. v5.x [#635](https://github.com/gurezo/web-serial-rxjs/issues/635) adopts that preferred shape (additive `receiveBytes$`) and separates it from a `receive$` type change and from SessionCore integration.

This still matches parent [#555](https://github.com/gurezo/web-serial-rxjs/issues/555): do not expand the core API casually. Protocol implementations stay out of core; only the byte stream is added.

## Usage requirements

Before an implementation PR, the target protocols and required API are organized as follows.

| Need | What is required | Current API |
| --- | --- | --- |
| Newline / prompt text protocols, shells, logs | `lines$` / `receive$` / `terminalText$` | Sufficient |
| Custom **text** framing on decoder chunks | Compose RxJS on `receive$` | Sufficient |
| Preserve arbitrary octets or invalid UTF-8 | Wire bytes **before** `TextDecoder` | Current pump cannot provide this. Invalid UTF-8 is replaced with U+FFFD |
| Modbus RTU, COBS, SLIP, custom **binary** frames | Unframed `Uint8Array` chunks. Framing stays in the application | Binary receive is unsupported. Protocol implementations are out of core |
| Non-UTF-8 charsets (e.g. Shift_JIS) | Wire bytes plus application-side decoding | **Not supported**. Bytes-first would still need app decoding |

Required public API:

```typescript
readonly receiveBytes$: Observable<Uint8Array>;
```

- Emit **unframed** byte chunks. Chunk boundaries are not protocol frames
- Hot, no replay. Late subscribers miss past chunks (same as `receive$`)
- Uses that already fit text stay on the current three streams

Re-encoding decoded text (`new TextEncoder().encode(chunk)`) does **not** recover original wire bytes. It is lossy for invalid UTF-8 and binary protocols. Do not treat it as a substitute for `receiveBytes$`.

## Current behavior

The library is **UTF-8 text–first**. Public API and runtime behavior stay unchanged until an implementation PR lands.

- The internal read pump reads `port.readable` (`ReadableStream<Uint8Array>`), then immediately decodes with a streaming `TextDecoder` (UTF-8, `fatal: false`, `stream: true`).
- `receive$`, `lines$`, and `terminalText$` are all `Observable<string>` derived from those decoded chunks.
- **Binary send** via `send$(Uint8Array)` is supported; **binary receive** is not. Send and receive are asymmetric for binary payloads.
- In docs and JSDoc, **“raw” on `receive$` means unframed decoded text chunks**, not wire bytes.

There is no public encoding option and no public byte stream today. Binary receive is documented as out of scope in the README, so this is a new feature for v5.x.

## Rejected and held alternatives

| Alternative | Verdict |
| --- | --- |
| Change `receive$` to emit `Uint8Array` | **On hold.** The impact on existing text APIs is large |
| Make `receiveBytes$` the base stream and derive `receive$` from an `encoding` option | **On hold.** Rebuilding every feature on bytes waits for concrete usage requirements |
| Full integration into a SessionCore class | **Rejected.** Dependency count alone is not a reason to refactor, and a mega-class is a risk |
| Implement Modbus / COBS / SLIP inside the core package | **Rejected.** Framing stays an application responsibility |
| Restore wire bytes with `TextEncoder.encode` on `receive$` chunks | **Rejected.** The round-trip is not lossless |

Internal dependency cleanup stays small and only as needed to solve concrete problems such as [#650](https://github.com/gurezo/web-serial-rxjs/issues/650) (waiting for fatal teardown). Binary receive is not a reason to fold the session into SessionCore.

## Additive design that leaves text APIs unchanged

The additive approach does not remove or redefine `receive$` / `lines$` / `terminalText$`. Existing apps keep working without subscribing to bytes.

```mermaid
flowchart LR
  portReadable["port.readable Uint8Array"]
  readPump["read pump"]
  bytesFanout["future: receiveBytes$"]
  decoder["TextDecoder UTF-8"]
  textStreams["receive$ / lines$ / terminalText$"]
  portReadable --> readPump
  readPump --> bytesFanout
  readPump --> decoder
  decoder --> textStreams
```

Internal shape for an implementation PR:

1. Read `Uint8Array` from the **same** read loop. Text and bytes cannot each own a separate `getReader()`.
2. **Before** decoding, multicast a **copy** (or carefully documented ownership) to `receiveBytes$`.
3. Only then run `TextDecoder` for the existing text pipeline (`receive$` → `lines$` / `terminalText$`).
4. Leave `lines$` and terminal behavior unchanged. The text path stays on decoded chunks.

Passing binary through `TextDecoder` first and hoping to recover octets is incorrect.

Acceptance for an implementation:

- Bytes arrive without loss or mutation
- Regression tests cover `receive$` / `lines$` / `terminalText$`
- Supported data, stream selection, and migration notes are updated

## Technical notes

### Chunk boundaries vs `ReadableStream` read sizes

Web Serial delivers `Uint8Array` chunks sized by the browser / OS, **not** by application protocol frames.

- One logical frame may span many reads.
- One read may contain multiple frames or partial frames.
- A future `receiveBytes$` would still emit **unframed byte chunks**. Framing (length prefixes, CRC, COBS, etc.) remains application responsibility — same rule as “do not depend on chunk boundaries” for `receive$` ([stream selection](./stream-selection.md#do-not-depend-on-chunk-boundaries)).

### Fan-out from one read loop

The port has a **single** `readable` stream and one active reader. Text and bytes cannot each own a separate `getReader()` without tearing down the other.

Bytes must be taken **before** decoding. See [Additive design that leaves text APIs unchanged](#additive-design-that-leaves-text-apis-unchanged).

### Slow subscribers and buffer growth

Today the receive path uses a multicast `Subject` for decoded text: the pump keeps reading; there is **no** Observable backpressure into Web Serial. A slow `receive$` subscriber does not pause `reader.read()`.

A byte stream would inherit the same tension:

- Defaulting to unbounded buffering to “catch up” late or slow subscribers risks memory growth.
- Pausing the read loop for one slow byte subscriber would stall **all** consumers, including text UI.

**Preferred policy for implementation:** keep pump-driven multicast with **no** unbounded replay; document that late subscribers miss past chunks (same as `receive$`); consider explicit caps / drop / error strategies only if real overload cases appear. Do not promise TCP-style backpressure through RxJS alone.

### Relationship to `receive$` / `lines$` / `terminalText$`

| Stream | Role |
| --- | --- |
| `receive$` | Unframed UTF-8 **decoded** chunks |
| `lines$` | Newline-framed strings from the text pipeline |
| `terminalText$` | Display-oriented fold of `receive$` |
| `receiveBytes$` (planned for v5.x) | Unframed **wire** `Uint8Array` chunks — parallel opt-in, **not** a replacement |

Do **not** replace or redefine `receive$` as bytes. Keep text streams stable; any byte API must be additive.

## Additive sketch

Illustrative only — **not implemented**:

```typescript
interface SerialSession {
  readonly receive$: Observable<string>;
  readonly lines$: Observable<string>;
  readonly terminalText$: Observable<string>;
  /** Hypothetical — not in this release */
  readonly receiveBytes$: Observable<Uint8Array>;
}
```

Design constraints for a future implementation PR:

- **Additive / opt-in:** existing apps keep working without subscribing to bytes.
- **Not breaking:** no removal or semantic change of `receive$` / `lines$` / `terminalText$`.
- **Decode order:** bytes fan-out before `TextDecoder`.
- **No protocol helpers** in core (Modbus / COBS / SLIP stay out of scope — parent [#555](https://github.com/gurezo/web-serial-rxjs/issues/555)).
- **No full SessionCore integration.**
- **Separate PR** with tests; this design page alone is not an approval to merge API code.

Optional later refinements (also outside the first implementation PR): session option to disable text decoding when only bytes are needed; explicit buffer limits. None of these are required for the first additive `receiveBytes$`.

## Compatibility with v1 `client.bytes$`

v1 exposed `client.bytes$`. v2+ removed it; there is still no binary receive API. See [Migrating to v2](./migration-v2.md).

| Approach | Verdict |
| --- | --- |
| Restore a drop-in `bytes$` name for compatibility | Not required; v2 migration already documents removal |
| `TextEncoder.encode` on `receive$` chunks | **Rejected** — does not restore wire bytes |
| Additive `receiveBytes$` | Adopted v5.x shape; not a silent revive of v1 semantics without design |

If a byte API ships later, migration notes should point here and to `migration-v2.md`, and must not claim lossless round-trip from decoded strings.

## Go / no-go checklist

Use this table when opening an implementation PR.

| Criterion | Current assessment |
| --- | --- |
| Target protocols and required API organized | **Yes** (usage requirements on this page) |
| Agreement that additive `receiveBytes$` is the public shape | **Yes** ([#635](https://github.com/gurezo/web-serial-rxjs/issues/635)) |
| Responsibilities vs `receive$` / `lines$` / `terminalText$` documented | **Yes** (this page) |
| Same-loop fan-out (bytes before decode) understood | **Yes** |
| Additive design leaves existing text APIs unchanged | **Yes** |
| Slow-subscriber / buffer policy stated | **Yes** (no unbounded promise) |
| Additive API possible without breaking change | **Yes** |
| Need to change `receive$` or rebuild every feature on bytes | **No — on hold** |
| Need full SessionCore integration | **No — rejected** |
| This page alone is enough to merge implementation | **No — implementation is a separate PR** |

### Go (implementation PR)

All of the following should be true before implementation proceeds:

1. Usage requirements (target protocols and required API) are organized as on this page.
2. Agreement that additive `receiveBytes$` is the public shape.
3. Acceptance of multicast / no-replay semantics and framing-on-the-app rules.
4. Capacity to change the read pump without regressing text streams, and to test that bytes arrive without loss or mutation.

### No-go

- Implementing protocols inside the core package.
- Replacing `receive$` or changing text API semantics.
- Making full SessionCore integration a prerequisite for binary receive.
- Shipping bytes without updating Supported data / stream-selection docs and migration notes.
- Shipping without tests that bytes are not lost or mutated, or without text-stream regression tests.

## Out of scope

- Implementing `receiveBytes$` in this documentation change
- Modbus RTU / COBS / SLIP / device-specific APIs
- Polyfills for browsers without Web Serial
- Claiming unverified hardware as supported

## Related guides

- [Supported data (concepts)](./concepts.md#supported-data-text--binary--charset) — current support table
- [Choosing receive$ / lines$ / terminalText$](./stream-selection.md) — text stream selection
- [Communication pattern Recipes](./recipes.md) — pattern index
- [v1 → v2 Migration](./migration-v2.md) — `client.bytes$` removal
- [Browser support and support policy](./browser-support.md) — API availability vs project support
