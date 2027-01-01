# 制御信号と asyncDispose — 設計判断

本ページは、制御信号（DTR / RTS）と `[Symbol.asyncDispose]` に関する**設計判断**の記録です。v5.x ではどちらも採用しません。公開 API・実装・Examples は現状のままにします。制御信号の代替 API はなく、破棄は `await session.dispose()` です。

Parent: [#697](https://github.com/gurezo/web-serial-rxjs/issues/697) · Issue: [#701](https://github.com/gurezo/web-serial-rxjs/issues/701) · 関連: [#555](https://github.com/gurezo/web-serial-rxjs/issues/555) · [#474](https://github.com/gurezo/web-serial-rxjs/issues/474) · [#655](https://github.com/gurezo/web-serial-rxjs/issues/655) · [API の概念 – `dispose()`](./concepts.md#dispose-promisevoid) · [v3 移行ガイド – signals](./migration-v3.md#signals-等の-native-web-serial-operation) · [v5 への移行 – 完了条件](./migration-v5.md#完了条件) · [Framework 別 session ライフサイクル](./framework-session-lifecycle.md)

## 推奨判断（現状）

**v5.x では、制御信号 API と `[Symbol.asyncDispose]` を採用しない。公開 API・実装・Examples は現状のままにする。**

| 判断 | 状態 |
| --- | --- |
| `setSignals$` / `getSignals$`（DTR / RTS 等） | **見送り** |
| `[Symbol.asyncDispose]` | **見送り** |
| 正規の破棄 | **維持する。** `dispose(): Promise<void>` |
| `SerialPort` の再公開 | **採らない** |
| `ESNext.Disposable` を公開型の前提にする | **採らない** |
| 実装 | **しない。** 本 Issue は判断の記録のみ |

親 Issue [#697](https://github.com/gurezo/web-serial-rxjs/issues/697) の分割方針は「検討項目は判断のみ」です。[#555](https://github.com/gurezo/web-serial-rxjs/issues/555) の方針（コア API を安易に増やさない）とも整合します。2 つは独立した機能ですが、どちらも今回は見送りです。

## 現行の代替

### 制御信号

`SerialPort` は公開していません。`getCurrentPort()` 削除後、利用者はセッション経由で生のポートを操作できません（[#474](https://github.com/gurezo/web-serial-rxjs/issues/474)）。

- `getSignals()` / `setSignals()` など、raw port 経由でのみ可能だった操作には、現時点で `SerialSession` 上の代替 API がありません — [v3 移行ガイド](./migration-v3.md#signals-等の-native-web-serial-operation)
- Arduino のリセットなどで DTR / RTS を使う用途は、このライブラリの公開面では実行できません
- ハードウェアフロー制御（RTS/CTS）で書き込みが止まる場合は、手動の RTS 操作ではなく `send$` の `signal` / `timeoutMs` を使います — [書き込みタイムアウトと中断](./send-timeout-abort-design.md)

代替 API がないことは事実ですが、対象デバイスとユースケースが具体的な需要は未確認です。需要確認前にコア API を増やしません。

### 破棄

正規の破棄は `dispose(): Promise<void>` です。呼び出した時点で始まり、ポートと read pump の解放が終わると resolve します。

```typescript
await session.dispose();
```

- `async` にできない cleanup hook では、`void session.dispose()` でも破棄は始まります
- 非推奨の `dispose$()` は購読したときだけ同じ破棄に接続します
- `[Symbol.asyncDispose]` は未収録なので、`await using` は使えません — [v5 への移行](./migration-v5.md#完了条件)

`await using` は利便性です。現行の `dispose()` でセッション破棄はできます。現行 API で解決できない要件にはなっていません。

```mermaid
flowchart TD
  needSignals[DTR / RTS を操作したい]
  noApi[現行: SerialSession に代替 API なし]
  deferredSignals["#701: 制御信号は見送り"]
  needDispose[セッションを破棄したい]
  currentDispose["現行: await session.dispose()"]
  deferredDispose["#701: asyncDispose は見送り"]
  needSignals --> noApi
  needSignals --> deferredSignals
  needDispose --> currentDispose
  needDispose --> deferredDispose
```

## 見送りの理由

### 制御信号（DTR / RTS）

| 観点 | 判断 |
| --- | --- |
| 既存 API で DTR / RTS を操作できるか | **できない。** `SerialPort` は非公開。代替 API もない |
| 対象デバイスとユースケースが具体的な需要 | **未確認。** 一般的な Arduino リセット用途だけではコア API 追加の根拠にしない（[#555](https://github.com/gurezo/web-serial-rxjs/issues/555)） |
| 公開形状 | **未確定。** `setSignals$` / `getSignals$`、Promise、入力信号（CTS / DSR 等）の範囲を決めずに足さない |
| 未接続・破棄後のエラー | **未確定。** `PORT_NOT_OPEN` / `SESSION_DISPOSED` のどちらを、どの状態で使うかを決めずに公開しない |
| `SerialPort` 境界 | **維持する。** 公開面は辞書型のみ。`SerialPort` クラスは出さない（[#474](https://github.com/gurezo/web-serial-rxjs/issues/474)、[#659](https://github.com/gurezo/web-serial-rxjs/issues/659)） |
| ハードウェアフロー制御 | **別契約。** RTS/CTS で止まった書き込みは `send$` の timeout / abort で扱う |

`setSignals()` / `getSignals()` 自体は Web Serial の正規 API です。採用を見送る理由は、ブラウザ API が使えないことではなく、需要とエラー契約が固まるまでこのライブラリの公開面を増やさないことです。

### `[Symbol.asyncDispose]`

| 観点 | 判断 |
| --- | --- |
| 既存 API で破棄できるか | **できる。** `await session.dispose()` |
| `await using` がブロッカーになる具体的な利用要件 | **未確認。** 利便性だけではコア API 追加の根拠にしない |
| 必要性 | **後回し。** [#655](https://github.com/gurezo/web-serial-rxjs/issues/655) は「必要性が出てから検討（最初から必須にしない）」 |
| TypeScript の `lib` | **影響がある。** リポジトリの `lib` は `es2020` + `dom`。consumer smoke test は `ES2022` + `DOM`。公開型に `[Symbol.asyncDispose]` を載せると `ESNext.Disposable` が必要になる |
| consumer 型チェック | **未検証のまま足さない。** `skipLibCheck` なしの consumer が Disposable 型を持たない場合の影響を、採用前に確認する |
| v5 移行ガイド | **維持する。** 「`[Symbol.asyncDispose]` はこのリリースには含まれません」 |

## 採らない案

| 案 | 判断 |
| --- | --- |
| `setSignals$` / `getSignals$` を v5.x で追加する | **見送り。** 採用時の候補としては残す。今回は公開しない |
| `[Symbol.asyncDispose]()` が `dispose()` を返す実装を今入れる | **見送り。** 追加自体は小さいが、需要と TypeScript `lib` の影響が先 |
| 生の `SerialPort` を再公開し、利用者が `setSignals()` を直接呼ぶ | **採らない。** ライフサイクル管理を迂回できる（[#474](https://github.com/gurezo/web-serial-rxjs/issues/474)） |
| `await using` のために公開インターフェイスへ Disposable を載せる | **採らない。** consumer の `lib` 設定を今は変えない |
| 入力信号（CTS / DSR / RI / DCD）まで同時に公開する | **見送り。** 出力信号の需要すら未確認 |

Issue [#701](https://github.com/gurezo/web-serial-rxjs/issues/701) が示した候補形状:

```typescript
session.setSignals$({ dataTerminalReady: false, requestToSend: false }): Observable<void>;
session.getSignals$(): Observable<SerialInputSignals>;

[Symbol.asyncDispose](): Promise<void> {
  return this.dispose();
}
```

この形状は採用時の候補です。v5.x の公開 API には含めません。`dispose()` の意味も変えません。

## 将来採用するときの条件

実装を検討する前に、対象機能について次がすべて真であること。本ページだけで実装をマージしてはいけません。

### 制御信号

1. 対象デバイスとユースケースが具体的な利用要件がある
2. 加算的 API で、`SerialPort` を公開しない
3. 公開形状（`setSignals$` / `getSignals$`、対象信号、入力信号を含むか）を先に決める
4. 未接続・切断中・破棄後のエラー契約を先に決める
5. ハードウェアフロー制御による書き込み停止は、現行の `send$` timeout / abort 契約と混同しない
6. Guide と API Reference に公開形状とエラー契約を書いてから実装する

### `[Symbol.asyncDispose]`

1. `await using` が必要になる具体的な利用要件がある
2. `[Symbol.asyncDispose]` は `dispose()` と同じ破棄に接続し、完了条件を変えない
3. ライブラリと consumer の TypeScript `lib`（`ESNext.Disposable` など）への影響を確認する
4. `skipLibCheck` なしの consumer 型チェックが壊れないことを確認する
5. Guide と API Reference に記載してから実装する

採用する場合でも、`dispose()` が正規の破棄であること、破棄後は同じインスタンスを再利用しない現行契約は維持します。

## go / no-go チェックリスト

| 観点 | 現状の評価 |
| --- | --- |
| 既存 API で DTR / RTS を操作できるか | **いいえ — 代替なし** |
| 制御信号の具体的な利用要件があるか | **いいえ — 未確認** |
| 制御信号の公開形状とエラー契約が決まっているか | **いいえ** |
| 既存 `dispose()` で破棄できるか | **はい** |
| `await using` がブロッカーになる具体的要件があるか | **いいえ — 未確認** |
| `[Symbol.asyncDispose]` を consumer の `lib` を変えずに公開できるか | **いいえ — `ESNext.Disposable` の影響あり** |
| `SerialPort` を公開せずに済むか | **現行境界は維持** |
| 本ページだけで実装をマージしてよいか | **いいえ — 見送り** |

### No-go

- 具体的な利用要件なしでの `setSignals$` / `getSignals$` 追加
- 未接続・破棄後のエラー契約が未決のままの制御信号公開
- `SerialPort` の再公開
- 具体的な利用要件なしでの `[Symbol.asyncDispose]` 追加
- consumer の TypeScript `lib` 影響を確認しないままの Disposable 公開
- `dispose()` の完了条件や再利用契約の変更

## 対象外

- `setSignals$` / `getSignals$` の実装
- `[Symbol.asyncDispose]` の実装と `ESNext.Disposable` の追加
- `SerialPort` の再公開
- Examples / Fake `SerialSession` の変更
- 許可済みポートへの再接続（[#700](https://github.com/gurezo/web-serial-rxjs/issues/700)）— [設計判断](./getports-reconnect-design.md)

## 関連ガイド

- [API の概念 – `dispose()`](./concepts.md#dispose-promisevoid) — 現行の破棄契約
- [Framework 別 session ライフサイクル](./framework-session-lifecycle.md) — `disconnect$` と `dispose()` の使い分け
- [v3 移行ガイド – signals](./migration-v3.md#signals-等の-native-web-serial-operation) — raw port 操作の代替なし
- [v5 への移行 – 完了条件](./migration-v5.md#完了条件) — `[Symbol.asyncDispose]` 未収録
- [`send$()` 書き込みタイムアウトと中断 — 設計判断](./send-timeout-abort-design.md) — RTS/CTS で止まった書き込み
- [許可済みポートへの再接続 — 設計判断](./getports-reconnect-design.md) — 同じ親 Issue の見送り記録
