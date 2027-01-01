# 許可済みポートへの再接続 — 設計判断

本ページは、`navigator.serial.getPorts()` を使った許可済みポートへの再接続に関する**設計判断**の記録です。v5.x では採用しません。現行の再接続は、ユーザー操作から `connect$()` を再度購読し、ポート選択ダイアログで同じポートを選び直します。

Parent: [#697](https://github.com/gurezo/web-serial-rxjs/issues/697) · Issue: [#700](https://github.com/gurezo/web-serial-rxjs/issues/700) · 関連: [#555](https://github.com/gurezo/web-serial-rxjs/issues/555) · [API の概念 – `connect$`](./concepts.md#connect-observablevoid) · [タイムアウト・キャンセル・再試行](./timeout-cancel-retry.md) · [トラブルシューティング – 再接続に失敗する](./troubleshooting.md#再接続に失敗する)

## 推奨判断（現状）

**v5.x では、`navigator.serial.getPorts()` による許可済みポート再接続を採用しない。公開 API・実装・Examples は現状のままにする。**

| 判断 | 状態 |
| --- | --- |
| `getPorts()` による許可済みポート再接続 | **見送り** |
| 引数なし `connect$()` の意味 | **維持する。** 毎回 `navigator.serial.requestPort()` でポートを選ぶ |
| コアの自動再接続 | **追加しない** |
| `SerialPort` の公開、または `getPorts()` 結果の受け渡し | **採らない** |
| 削除済み `PORT_NOT_AVAILABLE` の復活 | **採らない** |
| 実装 | **しない。** 本 Issue は判断の記録のみ |

親 Issue [#697](https://github.com/gurezo/web-serial-rxjs/issues/697) の分割方針は「検討項目は判断のみ」です。[#555](https://github.com/gurezo/web-serial-rxjs/issues/555) の方針（コア API を安易に増やさない）とも整合します。

## 現行の接続と再接続

`connect$()` は購読時に `navigator.serial.requestPort()` を呼び、ユーザーがポートを選びます。成功するとポートを開き、内部の read pump を起動します。

- 切断（`disconnect$`）後も、同じ `SerialSession` で再度 `connect$()` を購読できます
- fatal エラー後も、セッションが `'error'` なら `connect$()` で再接続できます
- どちらの場合も、ブラウザのポート選択ダイアログが再度出ます。ユーザーが同じポートを選び直します
- `requestPort()` はユーザー操作（ボタンクリックなど）から呼ぶ必要があります。そうでないとブラウザはダイアログを開きません
- ライブラリは自動再接続しません。再試行方針はアプリ側の RxJS 合成です — [タイムアウト・キャンセル・再試行](./timeout-cancel-retry.md)

ダイアログの再表示は不便ですが、既存の `connect$()` 再購読で再接続できます。現行 API で解決できない要件にはなっていません。

```mermaid
flowchart TD
  reconnect[再接続したい]
  current["現行: connect$ が requestPort"]
  picker[ユーザーがポートを選び直す]
  deferred["#700: getPorts 再接続は見送り"]
  reconnect --> current --> picker
  reconnect --> deferred
```

## 見送りの理由

| 観点 | 判断 |
| --- | --- |
| 既存 API で再接続できるか | **できる。** `disconnect$` 後、または `'error'` から `connect$()` を再購読する |
| ピッカー再表示がブロッカーになる具体的な利用要件 | **未確認。** 不便さだけではコア API 追加の根拠にしない（[#555](https://github.com/gurezo/web-serial-rxjs/issues/555)） |
| ユーザー操作なしの再接続 | **現行契約と衝突しやすい。** `getPorts()` はユーザー操作なしで呼べる。ダイアログなし再接続を許すかは未決のまま API を足さない |
| 0 台・複数台の挙動 | **未確定。** ダイアログへ戻すか、エラーにするかを決めずに公開形状だけ足さない |
| エラー契約 | **未確定。** ポート取得失敗は現行どおり `PORT_OPEN_FAILED` または `OPERATION_CANCELLED` |
| `SerialPort` 境界 | **維持する。** 公開面は辞書型のみ。`SerialPort` クラスは出さない（[#659](https://github.com/gurezo/web-serial-rxjs/issues/659)） |
| `PORT_NOT_AVAILABLE` | **復活しない。** v5 で削除済み。実際の emit 経路ができるまで戻さない（[v5 への移行](./migration-v5.md#削除した-deprecated-api)、履歴は [v3 移行ガイド §8](./migration-v3.md#8-serialerrorcode-runtime-emission-監査)） |
| `connect$` のキャンセル・競合 | **現行を維持する。** `requestPort()` は abort できない。購読解除後の古い結果は世代で捨てる |

`getPorts()` 自体は、許可済みポートをユーザー操作なしで列挙できる Web Serial の正規 API です。採用を見送る理由は、ブラウザ API が使えないことではなく、このライブラリの公開面と再接続契約を今は増やさないことです。

## 採らない案

| 案 | 判断 |
| --- | --- |
| `connect$({ port: 'previously-granted', filter })` を v5.x で追加する | **見送り。** 採用時の候補としては残す。今回は公開しない |
| 許可済みが 1 台ならダイアログを省略し、0 台・複数台は `requestPort()` に戻す | **見送り。** 0 台・複数台とユーザー操作の契約が先 |
| 許可済みが 1 台に絞れなければエラーにする | **見送り。** エラー契約と `PORT_NOT_AVAILABLE` の扱いが先 |
| 利用者が `navigator.serial.getPorts()` を直接呼び、得た `SerialPort` をライブラリへ渡す | **採らない。** 現状 `SerialSession` はポートの受け渡しを公開していない。`SerialPort` を公開面に出すことになる |
| ページ読み込み時や fatal エラー後にコアが自動再接続する | **採らない。** 自動再接続はコアの対象外のまま |
| 削除済み `PORT_NOT_AVAILABLE` を戻して 0 台を表す | **採らない。** emit 経路がないコードは戻さない |

Issue [#700](https://github.com/gurezo/web-serial-rxjs/issues/700) が示した候補形状:

```typescript
session.connect$({
  port: 'previously-granted',
  filter: (info) => info.usbVendorId === 0x2341,
});
// 許可済みが 1 台に絞れなければ従来どおり requestPort
```

この形状は採用時の候補です。v5.x の公開 API には含めません。引数なし `connect$()` の意味も変えません。

## 将来採用するときの条件

実装を検討する前に、次がすべて真であること。本ページだけで実装をマージしてはいけません。

1. ピッカー再表示がブロッカーになる具体的な利用要件がある
2. 加算的 opt-in で、引数なし `connect$()` の意味を変えない
3. 0 台・複数台の挙動、ユーザー操作の要否、エラー契約を先に決める
4. 既存の `connect$` キャンセル・世代管理（`requestPort()` は abort できない）と整合する
5. 常時オンの自動再接続は対象外のまま
6. `SerialPort` を公開せず、削除済み `PORT_NOT_AVAILABLE` を安易に戻さない
7. Guide に公開形状、0 台・複数台、エラー契約を書いてから実装する

採用する場合でも、`connect$` の購読解除、`disconnect$`、`dispose()` が進行中の接続試行を捨てる現行契約は維持します。

## go / no-go チェックリスト

| 観点 | 現状の評価 |
| --- | --- |
| 既存 `connect$()` で再接続できるか | **はい** |
| ピッカー再表示がブロッカーになる具体的要件があるか | **いいえ — 未確認** |
| 0 台・複数台の挙動が決まっているか | **いいえ** |
| ユーザー操作なしの再接続を許すかが決まっているか | **いいえ** |
| エラー契約が決まっているか | **いいえ** |
| `SerialPort` を公開せずに済むか | **現行境界は維持** |
| 本ページだけで実装をマージしてよいか | **いいえ — 見送り** |

### No-go

- 具体的な利用要件なしでの `getPorts()` 再接続 API 追加
- 0 台・複数台、ユーザー操作、エラー契約が未決のままの公開
- `SerialPort` の公開、または利用者が得たポートをセッションへ渡す API
- コアの自動再接続
- 削除済み `PORT_NOT_AVAILABLE` の復活
- 引数なし `connect$()` の意味変更

## 対象外

- `connect$` へのオプション追加
- `navigator.serial.getPorts()` の呼び出し実装
- `PORT_NOT_AVAILABLE` の復活
- Examples / Fake `SerialSession` の変更
- 制御信号（DTR / RTS）と `[Symbol.asyncDispose]`（[#701](https://github.com/gurezo/web-serial-rxjs/issues/701)）— [設計判断](./signals-async-dispose-design.md)

## 関連ガイド

- [API の概念 – `connect$`](./concepts.md#connect-observablevoid) — 現行の接続契約
- [タイムアウト・キャンセル・再試行](./timeout-cancel-retry.md) — コア自動再接続なし
- [トラブルシューティング – 再接続に失敗する](./troubleshooting.md#再接続に失敗する) — 切断後・破棄後の確認
- [通信パターン別 Recipes – 再接続ポリシー](./recipes.md#再接続ポリシー) — アプリ側の再接続
- [v5 への移行 – 削除した deprecated API](./migration-v5.md#削除した-deprecated-api) — `PORT_NOT_AVAILABLE` 削除
- [v3 移行ガイド §8](./migration-v3.md#8-serialerrorcode-runtime-emission-監査) — `getPorts` 未実装だった頃の監査記録
