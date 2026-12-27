# `send$()` 書き込みタイムアウトと中断 — 設計判断

本ページは、`send$()` の書き込みタイムアウトと中断に関する**契約の記録**です。現行リリースで公開 API を追加するものではありません。実装と「書き込みが返らない」テスト（A-9）は、本設計メモとは**別 Issue・別 PR**です。

Issue: [#657](https://github.com/gurezo/web-serial-rxjs/issues/657) · 関連: [#633](https://github.com/gurezo/web-serial-rxjs/issues/633)（エラー通知契約） · [タイムアウト・キャンセル・再試行](./timeout-cancel-retry.md) · [API の概念 – `send$`](./concepts.md#senddata-string--uint8array-observablevoid)

## 推奨判断（現状）

**timeout / abort 後の書き込み、キュー、ポートの状態を、次の契約として確定する。公開 API の実装は本ページでは行わない。**

| 判断 | 状態 |
| --- | --- |
| 現行の `send$` 契約（unsubscribe は実行中 write を止めない） | **維持する** |
| RxJS の `timeout` / `takeUntil` だけで書き込みを中断する | **しない** |
| `timeoutMs` だけ足し、書き込み自体は止めない | **採らない** |
| 将来の公開形状 | 加算的 opt-in: `send$(data, { signal?, timeoutMs? })` |
| timeout / abort 後のポート | abort 成功時は `'connected'` のまま。abort 失敗時だけ fatal teardown |
| 実装 | 本設計メモとは**別 Issue・別 PR**。A-9 テストを伴う |

## 現状の挙動

現行の `send$` は次のとおりです。本ページの確定契約は、この現行挙動を**置き換えません**。将来の `signal` / `timeoutMs` が実装されるまで、公開 API と実行時の動作は変わりません。

- `writeToPort` は `writer.write()` を無期限に待つ
- 並行する `send$` は内部 FIFO キューで呼び出し順に直列化される
- キュー待ちの unsubscribe（`takeUntil` や RxJS の `timeout` を含む）は、その送信をスキップする
- すでに `writer.write()` が始まっている送信は、subscriber への `next` / `error` / `complete` だけが止まり、書き込み自体は中断されない
- 後続の `send$` は、実行中 write の完了を待つ
- `disconnect$`、`dispose()`、および `'connected'` へ進む `connect$` は、まだ始まっていない送信を破棄する。実行中 write は中断しない
- 書き込み失敗は `WRITE_FAILED` として `send$` の subscriber だけに出る。`errors$` には出ない。`state$` は変えない（non-fatal）

ハードウェアフロー制御（RTS/CTS）で相手が止まると、`writer.write()` が返らず、キュー全体が止まる可能性があります。現行 API には、この待ちに上限を付けて書き込み自体を止める手段がありません。

Web Serial に書き込みタイムアウトはありません。`writable.abort()` は送信バッファを破棄し、その writable ストリームを閉じます。ポート自体は open のまま残り得ます。abort 後に `port.writable` を再度読むと、新しいストリームが作られ得ます。

## 採らない案

| 案 | 判断 |
| --- | --- |
| `timeoutMs` を追加するだけ | **採らない。** 待ちは切れても `writer.write()` は止まらず、キューの後続も待たされる |
| RxJS の `timeout` / unsubscribe で実行中 write を abort する | **採らない。** 購読解除と書き込み中止は別の操作として残す |
| timeout / abort を常に fatal とし、ポートを解放する | **採らない。** abort が成功し writable を再取得できるなら、セッションは続けられる |
| 削除済みの `OPERATION_TIMEOUT` を戻す | **採らない。** v5 で削除済み（[#658](https://github.com/gurezo/web-serial-rxjs/issues/658)） |
| `OPERATION_CANCELLED` を送信 abort に流用する | **採らない。** この code はポート選択キャンセル専用のままにする |

## 確定する契約

実装 PR は、次の契約に従います。現行リリースの `send$(data)` は、この節の将来 API が実装されるまで変わりません。

### 公開 API（実装は別 PR）

```typescript
session.send$(data, {
  signal?: AbortSignal;
  timeoutMs?: number;
});
```

- 第 2 引数は任意。既存の `send$(data)` は互換のまま
- デフォルトのタイムアウトは設けない（opt-in）
- `timeoutMs` と `signal` は、キュー待ちと実行中の両方に効く
- すでに abort 済みの `signal`、または不正な `timeoutMs` の扱いは、実装 PR で入力検証として決める。本ページでは「購読時点で失敗し、書き込みを始めない」ことを求める
- RxJS の unsubscribe / `timeout` / `takeUntil` は現行どおり。実行中の書き込みは中断しない

### timeout / abort 後の状態

| 時点 | unsubscribe / RxJS `timeout` | `signal` / `timeoutMs` |
| --- | --- | --- |
| キュー待ち | その送信はポートへ書かれない。subscriber へは通知しない | 書き込みは始めない。その subscriber だけが失敗する。後続は FIFO のまま進む |
| 実行中 | subscriber 通知だけが止まる。書き込みは中断されない。後続はその完了を待つ | その write の `writer.abort()` を呼ぶ。後続は abort の settle を待ってから進む |

実行中の `signal` / `timeoutMs` について:

- abort が成功し、`port.writable` を再取得できるなら、セッションは `'connected'` のまま
- abort が失敗する、または writable が使えない場合は fatal teardown。`state$` は `'error'`。ポートと read pump を解放する
- abort は送信バッファを捨てる。途中まで届いたバイトがあり得る。自動再送はしない
- `disconnect$` / `dispose()` は現行どおり、実行中 write を abort しない。本契約の対象は `send$` の `signal` / `timeoutMs` に限る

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

### エラー

- 削除済みの `OPERATION_TIMEOUT` は戻さない
- 実装時に加算する候補: `WRITE_TIMEOUT`（`timeoutMs`）、`WRITE_ABORTED`（`signal`）
- どちらも abort 成功時は non-fatal。`send$` の subscriber だけに出し、`errors$` には出さない（[#633](https://github.com/gurezo/web-serial-rxjs/issues/633)）
- fatal teardown になった場合だけ、既存の fatal 経路（`state$` の `'error'`、必要なら `errors$`）に乗せる
- `OPERATION_CANCELLED` はポート選択キャンセル専用のままにする

## unsubscribe と書き込み中止の違い

購読解除と、実際の書き込み中止は別です。

- `unsubscribe()`、`takeUntil`、RxJS の `timeout` は購読を止める。キュー待ちならその送信は書かれない。実行中なら通知だけが止まり、`writer.write()` は続く
- 将来の `send$(data, { signal, timeoutMs })` は、キュー待ちなら書き込みを始めず subscriber を失敗させ、実行中なら `writer.abort()` で書き込みを止める

アプリが「待ちを打ち切る」だけなら、現行の RxJS `timeout` で足ります。ハードウェアフロー制御などで止まった書き込みを解放し、キューの後続を進める必要がある場合は、実装後の `signal` / `timeoutMs` を使います。

## 実装する場合の受け入れ条件

実装 PR は、少なくとも次を満たします。

- 上記の公開形状、キュー、ポート、エラー契約がドキュメントとテストで一致する
- **A-9:** `writer.write()` が返らないケースをテストする。timeout / abort 後に、その subscriber、キューの後続、`state$`、ポートが本ページの契約どおりであること
- abort 成功時にセッションが `'connected'` のまま後続 `send$` が進むこと
- abort 失敗時に fatal teardown になること
- unsubscribe が実行中 write を abort しない現行契約を退行させないこと
- Fake `SerialSession` と examples の `send$` 互換を壊さないこと（第 2 引数は任意）

本設計ページだけでは、API コードのマージ承認にはなりません。

## 対象外

- 本ドキュメント変更での `send$` 第 2 引数、`writer.abort()`、キュー変更
- `WRITE_TIMEOUT` / `WRITE_ABORTED` の追加
- A-9 テストの追加
- `disconnect$` / `dispose()` による実行中 write の abort
- コアの自動再試行・自動再送
- examples / Fake `SerialSession` の API 変更

## 関連ガイド

- [タイムアウト・キャンセル・再試行](./timeout-cancel-retry.md) — RxJS による待ちの上限。実行中 write は中断しない
- [API の概念 – `send$`](./concepts.md#senddata-string--uint8array-observablevoid) — 現行の送信契約
- [Request / Response](./request-response.md) — 応答待ちのタイムアウトと送信失敗の区別
- [v5 への移行](./migration-v5.md) — エラー通知契約と、削除した `OPERATION_TIMEOUT`
- [トラブルシューティング – エラー Recovery Matrix](./troubleshooting.md#エラー-recovery-matrix) — 失敗後の推奨操作
