# Choosing `receive$`, `lines$`, `terminalText$`, or `receiveBytes$`

`SerialSession` exposes three receive-side text streams and an additive byte stream. Pick by **what you want to do**, not by which name sounds “raw.” This page is the decision guide; for option tables and formal contracts, see [API concepts](./concepts.md) and the [TypeDoc API Reference](modules.html).

Parent: [#555](https://github.com/gurezo/web-serial-rxjs/issues/555) · Issue: [#559](https://github.com/gurezo/web-serial-rxjs/issues/559) · Related: [Communication pattern Recipes](./recipes.md)

## Quick comparison

| Goal | Recommend |
| --- | --- |
| Read newline-delimited logs | `lines$` |
| Read JSON Lines | `lines$` |
| Handle decoder chunks as they arrive | `receive$` |
| Handle display control that uses `\r` | `receive$` or `terminalText$` |
| Bind terminal-style text to a UI | `terminalText$` |
| Receive raw `Uint8Array` (wire bytes) | `receiveBytes$` |

## Responsibilities at a glance

| Stream | Role |
| --- | --- |
| `receive$` | UTF-8 **decoded chunks** from the read pump. Not line-aligned. Preserves `\r` and other control characters. **Not** wire bytes. |
| `lines$` | Complete lines framed with `\n`, `\r\n`, and lone interior `\r`. For logs, one-line replies, and parsers. |
| `terminalText$` | Cumulative **display** text derived from `receive$`. Folds `\r` redraws; by default strips ANSI for plain-text UIs. Equivalent to `createTerminalBuffer(receive$).text$`. |
| `receiveBytes$` | Unframed wire `Uint8Array` chunks taken **before** decode. Not a replacement for `receive$`. Framing stays in the application. |

All four are driven by the same `connect$` read pump. The pump itself is **not** subscription-lazy. What a late subscriber receives depends on the stream:

<a id="subscription-replay-contract"></a>

## Subscription and replay contract

Issue: [#634](https://github.com/gurezo/web-serial-rxjs/issues/634)

| Stream | Temperature | Replay to a late subscriber | When the subscriber count is 0 | Reset |
| --- | --- | --- | --- | --- |
| `receive$` | Hot. The pump pushes with or without subscribers | None | Chunks that arrive in the gap are dropped | Completes on `dispose()` |
| `receiveBytes$` | Hot. The pump pushes with or without subscribers | None | Chunks that arrive in the gap are dropped | Completes on `dispose()` |
| `lines$` | Hot | Emitted lines are not replayed | The incomplete tail stays in the session line buffer. That buffer does not follow the subscriber count | Disconnect and teardown drop the incomplete tail. Completes on `dispose()` |
| `terminalText$` | Hot multicast only while at least one subscriber remains | The latest folded value, and only while another subscriber is still connected | Drops the folded state and the upstream `receive$` subscription. Chunks that arrive in the gap are not folded | When the subscriber count returns to 0. If `receive$` completes while subscribed, `terminalText$` completes too |

`maxLines` / `maxChars` on `terminalText$` apply only while a subscription is active. If you keep the session and drop the last `terminalText$` subscription, the next subscription starts empty. To keep the display, hold that subscription outside the component, or keep the latest string in the app. A subscription that starts after `dispose()` with no subscriber left completes without replaying the previous text.

## Do not depend on chunk boundaries

`receive$` and `receiveBytes$` emissions follow the browser’s `ReadableStream` read sizes (text also follows the streaming `TextDecoder`) — **not** your protocol’s message boundaries.

- A single logical line may arrive as several `receive$` chunks.
- One `receive$` chunk may contain several complete lines (those complete lines also appear on `lines$`).
- Never treat “one chunk == one command reply” unless you add your own framing on top of `receive$`.

For custom delimiters beyond the built-in line buffer, compose on `receive$` — see [Advanced Usage – Line framing](./advanced-usage.md#line-framing-built-in-vs-custom-framing-on-).

## When to use `lines$`

Use **`lines$`** when the device speaks a **newline-framed** text protocol:

- Log lines and status lines
- JSON Lines (`\n`-delimited JSON objects)
- Command replies that end with `\n` or `\r\n` (for example `OK`)

Incomplete tails (no terminator yet) stay in an internal buffer and are **not** emitted until a line completes. The incomplete tail is capped by `SerialSessionOptions.lineBuffer` (default `maxChars: 1_048_576`); overflow discards leading tail data and emits non-fatal `LINE_BUFFER_OVERFLOW` on `errors$` without disconnecting.

**Avoid** feeding `lines$` into a terminal widget that must preserve `\r` redraws — the line buffer may treat interior `\r` as a boundary and break progress/shell output.

## When to use `receive$`

Use **`receive$`** when you need **unframed decoded text**:

- Custom framing (non-newline delimiters, regex splits, batching)
- Prompts or terminators **without** a trailing newline
- Inspecting control characters, including `\r`, as the peer sent them
- Building your own terminal pipeline (or feeding `createTerminalBuffer` yourself)

In docs and JSDoc, **“raw” on `receive$` means unframed decoded text chunks**, not raw wire bytes and not a `Uint8Array` stream. See [What “raw” means on `receive$`](./concepts.md#what-raw-means-on).

## When to use `terminalText$`

Use **`terminalText$`** when you want a **single string** suitable for a terminal-like viewport (`<textarea>`, log panel, etc.):

- Folds carriage-return redraws (`\r`) while keeping normal newline behavior
- By default strips ANSI escape sequences (`stripAnsi: true`); set `SerialSessionOptions.terminalBuffer.stripAnsi` to `false` to keep escapes in the display stream
- Bounded by `terminalBuffer` (`maxLines` / `maxChars`; defaults 10,000 lines and 1,048,576 characters). The limits apply only while a subscription is active

Prefer `terminalText$` for display binding. Dropping the last subscription drops the display history. See [Subscription and replay contract](#subscription-replay-contract). Prefer `receive$` when you need the undecorated chunk stream (raw escapes, custom folding, or non-display consumers).

## When to use `receiveBytes$`

Use **`receiveBytes$`** when you need raw wire bytes:

- Preserve invalid UTF-8 or arbitrary octets
- Frame Modbus RTU / COBS / SLIP or another binary protocol in the application
- Decode a non-UTF-8 charset in application code

`receiveBytes$` is **hot** with **no replay**. Chunk boundaries are not protocol frames. Re-encoding a `receive$` chunk with `new TextEncoder().encode(chunk)` does **not** recover original wire bytes. Uses that already fit text stay on `receive$` / `lines$` / `terminalText$`.

Supported data: [Supported data](./concepts.md#supported-data-text-binary--charset). Design decision: [Binary receive API — design decision](./binary-receive-design.md) ([#635](https://github.com/gurezo/web-serial-rxjs/issues/635), implementation [#698](https://github.com/gurezo/web-serial-rxjs/issues/698)).

## Related guides

- [Communication pattern Recipes](./recipes.md) — pattern → Guide index
- [SerialSession overview](./overview.md#serialsession-at-a-glance) — public surface map
- [Quick Start](./quick-start.md) — shortest path with `lines$`
- [Advanced Usage](./advanced-usage.md) — custom framing on `receive$`
- [Request / Response recipes](./request-response.md) — wait on `lines$` or `receive$`, then send
- [Timeout / cancel / retry](./timeout-cancel-retry.md) — deadlines around waits
- [API concepts – Supported data](./concepts.md#supported-data-text-binary--charset) — text / binary / charset scope
- [Binary receive API — design decision](./binary-receive-design.md) — design record for additive `receiveBytes$`
