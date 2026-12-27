# バイナリ受信 API — 設計判断

本ページは、v5.x のバイナリ受信 API（`receiveBytes$`）に関する**設計判断**の記録です。現行リリースで公開の `Uint8Array` 受信ストリームを追加するものではありません。実装と、バイト欠落・変形がないこと／テキスト系ストリームの回帰テストは、本設計メモとは**別 Issue・別 PR**です。

Parent: [#555](https://github.com/gurezo/web-serial-rxjs/issues/555) · Issue: [#635](https://github.com/gurezo/web-serial-rxjs/issues/635) · 先行設計: [#545](https://github.com/gurezo/web-serial-rxjs/issues/545) · 関連: [対応範囲](./concepts.md#対応範囲テキスト--バイナリ--文字コード) · [receive$ / lines$ / terminalText$ の選び方](./stream-selection.md) · [v1 → v2 マイグレーション](./migration-v2.md)

## 推奨判断（現状）

**v5.x では、`receive$: Observable<string>` を維持したまま、加算的な `receiveBytes$: Observable<Uint8Array>` を追加する方式を採る。公開 API の実装は本ページでは行わない。**

| 判断 | 状態 |
| --- | --- |
| 採用する公開形状 | 加算的 `receiveBytes$: Observable<Uint8Array>`。`receive$` / `lines$` / `terminalText$` は変えない |
| 現行リリースで公開 API にバイナリ受信を追加する | **しない**（実装は別 PR） |
| `receive$` の型変更、または全機能のバイト列ベース化 | **保留**（具体的な利用要件が出るまで） |
| SessionCore への全面統合 | **不採用** |
| 現行の対応範囲を明文化する | 済み（[対応範囲](./concepts.md#対応範囲テキスト--バイナリ--文字コード)、[#540](https://github.com/gurezo/web-serial-rxjs/issues/540)） |
| 実装 | 本設計メモとは**別 Issue・別 PR**。バイト列が欠落・変形なく届くことと、テキスト系ストリームの回帰テストを伴う |

先行設計 [#545](https://github.com/gurezo/web-serial-rxjs/issues/545) は、具体的な需要が確認されるまで追加を見送る判断を記録していました。v5.x の [#635](https://github.com/gurezo/web-serial-rxjs/issues/635) は、その preferred 形状（加算的 `receiveBytes$`）を採用方針として確定し、`receive$` の型変更と SessionCore 全面統合を切り分けます。

親 Issue [#555](https://github.com/gurezo/web-serial-rxjs/issues/555) の方針（コア API を安易に増やさない）とも整合します。プロトコル実装はコアに置かず、バイトストリームだけを加算します。

## 利用要件

実装 PR の前に、対象プロトコルと必要な API を次のとおり整理します。

| 要件 | 必要なもの | 現行 API |
| --- | --- | --- |
| 改行／プロンプトのテキストプロトコル、シェル、ログ | `lines$` / `receive$` / `terminalText$` | 足りる |
| デコード済みチャンク上のカスタム**テキスト**フレーミング | `receive$` 上の RxJS 合成 | 足りる |
| 任意オクテット、不正な UTF-8 を保持する | `TextDecoder` **より前**のワイヤバイト | 現行 pump では不可。不正 UTF-8 は U+FFFD に置き換わる |
| Modbus RTU、COBS、SLIP、独自**バイナリ**フレーム | 未フレーミングの `Uint8Array` チャンク。フレーミングは利用側 | バイナリ受信は非対応。プロトコル実装はコアの対象外 |
| UTF-8 以外の文字コード（例: Shift_JIS） | ワイヤバイトとアプリ側デコード | **非対応**。バイト先行でもアプリ側デコードが必要 |

必要な公開 API:

```typescript
readonly receiveBytes$: Observable<Uint8Array>;
```

- 未フレーミングのバイトチャンクを emit する。チャンク境界はプロトコルフレームではない
- hot / 無 replay。遅れて購読した consumer は過去チャンクを見逃す（`receive$` と同じ）
- テキストで足りる用途は、現行の 3 ストリームのまま使う

デコード済み文字列の再エンコード（`new TextEncoder().encode(chunk)`）は、元のワイヤバイトを**復元しない**。不正 UTF-8 やバイナリプロトコルでは損失がある。`receiveBytes$` の代替にしてはいけません。

## 現状の挙動

本ライブラリは **UTF-8 テキスト中心**です。現行リリースの公開 API と実行時の動作は、実装 PR が入るまで変わりません。

- 内部の read pump は `port.readable`（`ReadableStream<Uint8Array>`）を読み、直後にストリーミング `TextDecoder`（UTF-8、`fatal: false`、`stream: true`）でデコードする
- `receive$` / `lines$` / `terminalText$` はいずれも、そのデコード済みチャンク由来の `Observable<string>`
- バイナリ**送信**（`send$(Uint8Array)`）は対応、バイナリ**受信**は非対応。バイナリについては送受信が非対称
- ドキュメントや JSDoc で言う `receive$` の **「raw」は行未分割のデコード済みテキスト**であり、ワイヤ上の生バイトではない

公開のエンコーディングオプションやバイトストリームは、現状ありません。バイナリ受信が README で対象外と明記されているため、これは不具合ではなく、v5.x で扱う新機能です。

## 採らない案

| 案 | 判断 |
| --- | --- |
| `receive$` の型を `Uint8Array` に変える | **保留。** 既存テキスト API への影響が大きい |
| `receiveBytes$` を基本ストリームにし、`receive$` を `encoding` オプションによる派生にする | **保留。** 全機能のバイト列ベース化は、具体的な利用要件が出るまで行わない |
| SessionCore クラスへの全面統合 | **不採用。** 依存数の多さだけでは改修の根拠として不十分で、巨大クラス化のリスクがある |
| コアパッケージ内での Modbus / COBS / SLIP 実装 | **採らない。** フレーミングは利用側の責務 |
| `receive$` チャンクの `TextEncoder.encode` でワイヤバイトを復元する | **採らない。** ロスレスではない |

内部依存の整理は、[#650](https://github.com/gurezo/web-serial-rxjs/issues/650)（fatal teardown の待機）など、具体的な問題を解決するのに必要な範囲で小さく行います。バイナリ受信のために SessionCore へ寄せることはしません。

## 追加方式がテキスト API に影響しない設計

加算方式では、既存の `receive$` / `lines$` / `terminalText$` の削除や意味変更をしません。既存アプリはバイトを購読しなくても動作します。

```mermaid
flowchart LR
  portReadable["port.readable Uint8Array"]
  readPump["read pump"]
  bytesFanout["将来: receiveBytes$"]
  decoder["TextDecoder UTF-8"]
  textStreams["receive$ / lines$ / terminalText$"]
  portReadable --> readPump
  readPump --> bytesFanout
  readPump --> decoder
  decoder --> textStreams
```

実装 PR が従う内部形状:

1. 同一の read loop で `Uint8Array` を読む。テキスト用とバイト用で別々に `getReader()` を持たない
2. デコード**前**に、コピーした（または所有権を明記した）バイトを `receiveBytes$` へ multicast する
3. **その後**に既存テキスト経路用の `TextDecoder` を実行する（`receive$` → `lines$` / `terminalText$`）
4. `lines$` と terminal の挙動は変えない。テキスト経路はデコード済みチャンクのまま

バイナリを先に `TextDecoder` へ通し、あとからオクテットを復元しようとするのは誤りです。

実装する場合の受け入れ:

- バイト列が欠落・変形なく届く
- `receive$` / `lines$` / `terminalText$` の回帰テストがある
- 対応範囲／選び方／マイグレーションを更新する

## 技術論点

### チャンク境界と `ReadableStream` の read サイズ

Web Serial が渡す `Uint8Array` のサイズはブラウザ／OS 側の都合であり、**アプリプロトコルのフレーム境界ではない**。

- 1 論理フレームが多数の read にまたがることがある
- 1 回の read に複数フレームや途中フレームが含まれることがある
- 将来の `receiveBytes$` も **未フレーミングのバイトチャンク** を emit する。長さ前置・CRC・COBS などのフレーミングは利用側の責務 — `receive$` の「チャンク境界に依存しない」と同じ（[選び方](./stream-selection.md#チャンク境界に依存しない)）

### 同一 read loop からの fan-out

ポートの `readable` は**1 本**で、アクティブな reader も実質 1 つです。テキスト用とバイト用で別々に `getReader()` を持つことはできません。

バイトはデコード**前**に取る必要があります。詳細は [追加方式がテキスト API に影響しない設計](#追加方式がテキスト-api-に影響しない設計) を参照してください。

### 遅い購読者とバッファ増大

現行の受信経路はデコード済みテキストを multicast `Subject` で流します。pump は読み続け、Web Serial への Observable バックプレッシャーはありません。遅い `receive$` 購読者が `reader.read()` を止めません。

バイトストリームも同じ緊張関係を継承します。

- 遅い／遅い購読者に追いつかせるための無制限バッファはメモリ増大のリスクがある
- 1 人の遅いバイト購読者のために read loop を止めると、テキスト UI を含む**全** consumer が停滞する

**実装時の preferred 方針:** pump 駆動の multicast を維持し、**無制限 replay は約束しない**。遅れて購読した consumer は過去チャンクを見逃す（`receive$` と同じ）。過負荷の実例が出てから明示的な上限／破棄／エラー方針を検討する。RxJS だけで TCP 風バックプレッシャーを約束しない。

### `receive$` / `lines$` / `terminalText$` との関係

| ストリーム | 役割 |
| --- | --- |
| `receive$` | 未フレーミングの UTF-8 **デコード済み**チャンク |
| `lines$` | テキスト経路由来の改行区切り文字列 |
| `terminalText$` | `receive$` の表示向け畳み込み |
| `receiveBytes$`（v5.x で追加予定） | 未フレーミングの**ワイヤ** `Uint8Array` — 並列の opt-in。**置換ではない** |

`receive$` をバイトへ置き換えたり意味を変えたりしない。テキストストリームは安定に保ち、バイト API は加算的であること。

## 加算的スケッチ

例示のみ — **未実装**:

```typescript
interface SerialSession {
  readonly receive$: Observable<string>;
  readonly lines$: Observable<string>;
  readonly terminalText$: Observable<string>;
  /** 仮 — 本リリースには存在しない */
  readonly receiveBytes$: Observable<Uint8Array>;
}
```

将来の実装 PR 向け制約:

- **加算的 / opt-in:** 既存アプリはバイトを購読しなくても動作する
- **非破壊:** `receive$` / `lines$` / `terminalText$` の削除や意味変更をしない
- **デコード順:** bytes の fan-out のあとで `TextDecoder`
- **コアにプロトコルヘルパを置かない**（Modbus / COBS / SLIP は対象外 — 親 [#555](https://github.com/gurezo/web-serial-rxjs/issues/555)）
- **SessionCore へ全面統合しない**
- **別 PR** とテスト。本設計ページだけでは API コードのマージ承認にはならない

任意の後続案（これも実装 PR の範囲外）: バイトのみ利用時にテキストデコードを止めるオプション、明示的バッファ上限。加算的 `receiveBytes$` の初回実装には不要です。

## v1 `client.bytes$` との互換

v1 は `client.bytes$` を公開していました。v2+ で削除され、いまもバイナリ受信 API はありません。[v2 への移行](./migration-v2.md) を参照してください。

| 方針 | 判断 |
| --- | --- |
| 互換のため `bytes$` 名をそのまま復活 | 不要。v2 マイグレーションで削除済みと記載済み |
| `receive$` チャンクへの `TextEncoder.encode` | **非推奨** — ワイヤバイトを復元しない |
| 加算的 `receiveBytes$` | v5.x の採用形状。設計なしの v1 意味の暗黙復活はしない |

将来バイト API を出す場合、マイグレーション注記は本ページと `migration-v2.md` を指し、デコード済み文字列からのロスレス往復を主張しないこと。

## go / no-go チェックリスト

実装 PR を進めるときに使う表です。

| 観点 | 現状の評価 |
| --- | --- |
| 対象プロトコルと必要な API が整理されているか | **はい**（本ページの利用要件） |
| 公開形状として加算的 `receiveBytes$` に合意できるか | **はい**（[#635](https://github.com/gurezo/web-serial-rxjs/issues/635)） |
| `receive$` / `lines$` / `terminalText$` との責務が整理されているか | **はい**（本ページ） |
| 同一 loop の fan-out（デコード前の bytes）が理解されているか | **はい** |
| 追加方式で既存テキスト API に影響がない設計か | **はい** |
| 遅い購読者／バッファ方針が述べられているか | **はい**（無制限を約束しない） |
| 破壊的変更なしの加算 API が可能か | **はい** |
| `receive$` の型変更や全機能のバイト列化が必要か | **いいえ — 保留** |
| SessionCore 全面統合が必要か | **いいえ — 不採用** |
| 本ページだけで実装をマージしてよいか | **いいえ — 実装は別 PR** |

### Go（実装 PR）

実装を進める前に、次がすべて真であること:

1. 利用要件（対象プロトコル、必要な API）が本ページどおり整理されている
2. 公開形状として加算的 `receiveBytes$` に合意できる
3. multicast・無 replay・フレーミングはアプリ側、という規則を受け入れる
4. テキストストリームを退行させずに read pump を変更し、バイトの欠落・変形なしとテキスト回帰をテストできる

### No-go

- コアパッケージ内でのプロトコル実装
- `receive$` の置換や、テキスト API の意味変更
- SessionCore への全面統合をバイナリ受信の前提にすること
- 対応範囲／選び方／マイグレーションの更新なしでのバイト API 出荷
- バイトの欠落・変形テスト、またはテキスト系ストリームの回帰テストなしでの出荷

## 対象外

- 本ドキュメント変更での `receiveBytes$` 実装
- Modbus RTU / COBS / SLIP / デバイス専用 API
- Web Serial 非対応ブラウザ向け Polyfill
- 未検証ハードウェアを対応済みと称すること

## 関連ガイド

- [対応範囲（concepts）](./concepts.md#対応範囲テキスト--バイナリ--文字コード) — 現行の対応表
- [receive$ / lines$ / terminalText$ の選び方](./stream-selection.md) — テキストストリームの選択
- [通信パターン別 Recipes](./recipes.md) — パターン索引
- [v1 → v2 マイグレーション](./migration-v2.md) — `client.bytes$` 削除
- [ブラウザサポートと公式サポート方針](./browser-support.md) — API 実装状況と公式サポート
