# 高度な使用方法

`SerialSession` は意図的に小さな公開面に絞られています。応用パターンの大半は、`receive$` と `send$` の上に普通の RxJS オペレータを組み合わせることで表現できます。API の全体像は先に[SerialSession の概要](./overview.md#serialsessionの全体像)と[クイックスタート](./quick-start.md)を読み、本ページは概要で省いた**行フレーミング・派生ストリーム・リカバリ**のレシピに絞ります。通信目的からの索引は [通信パターン別 Recipes](./recipes.md) を参照してください。`receive$` / `lines$` / `terminalText$` の選び方は [receive$ / lines$ / terminalText$ の選び方](./stream-selection.md) を参照してください。**コマンド送信後の応答待ち**（`lines$` / `receive$`、待ち→送信、`concatMap` 直列化）は専用の [Request / Response レシピ](./request-response.md) を参照してください。ライフサイクルは `state$` の `state.status` narrowing を優先してください。操作の失敗はその Observable の `error`、セッション起因の失敗は `errors$` の `error.is()` で扱います — [v5 への移行](./migration-v5.md) を参照。DI やテスト用 Fake で具象実装を差し替える場合は、[差し替え可能な公開契約](./concepts.md#差し替え可能な公開契約decision-536)と [Fake SerialSession による実機なしテスト](./testing.md) を参照してください。

本ページは [Issue #228](https://github.com/gurezo/web-serial-rxjs/issues/228) で列挙したパターンに対応します。**`lines$`** は `SerialSession` の組み込みとして用意されています。接続 UI には **`state$`** narrowing を優先してください。**`sendLine`・`readUntil`・`waitForState`** などは、引き続きコア API の上に組み立てるパターンです（専用の追加 export はありません）。USB OTG シリアルコンソールの実例として [CHIRIMEN PiZeroWebSerialConsole](https://github.com/chirimen-oh/PiZeroWebSerialConsole) があります。同アプリの読み書きループを `SerialSession` で書き直すときも、ここでのレシピがそのまま使えます。

## 行単位のフレーミング（組み込み `lines$` と `receive$` 上のカスタム分割）

**通常は** 組み込みの **`lines$`** で十分です（改行区切りの1行が都度1件 emit）。**`receive$`** は従来どおり、デコーダが返す **未フレーミングの UTF-8 チャンク**（デコード済みテキスト。ワイヤ上の生バイトではない）をそのまま流します。組み込み `lines$` とは異なる区切り文字や正規化が必要なときだけ `scan` などでフレーミングします。

```typescript
import { filter, map, scan } from 'rxjs';
import { createSerialSession } from '@gurezo/web-serial-rxjs';

const session = createSerialSession({ baudRate: 115200 });
session.connect$().subscribe();

// カスタムフレーミング（組み込み `lines$` では足りない場合のみ）
const customLines$ = session.receive$.pipe(
  scan(
    (acc, chunk) => {
      const combined = acc.buffer + chunk;
      const parts = combined.split('\n');
      return { buffer: parts.pop() ?? '', lines: parts };
    },
    { buffer: '', lines: [] as string[] },
  ),
  filter((s) => s.lines.length > 0),
  map((s) => s.lines),
);

customLines$
  .subscribe((lines) => lines.forEach((line) => console.log('行:', line)));
```

組み込みシェルでよく使う `\r\n` も、既定の `lines$` 側で扱います。上のパターンは、独自の分割ルールが必要なとき専用です。

**プロンプトや改行なしのデータ:** `lines$` は改行が揃うまで emit しません。デバイスが **改行（`\n` / `\r\n`）なし**でプロンプトや行の途中だけを送る場合は、`lines$` を待たず **`receive$` でバッファを積み上げる**（下の「readUntil パターン」）方が向いています。

## 接続中フラグ（`state$` narrowing）

ボタンの有効／無効など「接続済みかどうか」だけが欲しい場合も、**`state$`** を canonical API として使います。`state.status === SerialSessionStatus.Connected` で narrowing すれば、TypeScript が connected state の型情報を保持します。boolean だけ必要な UI では `state$` から derive してください。

```typescript
import { distinctUntilChanged, map } from 'rxjs';
import { SerialSessionStatus } from '@gurezo/web-serial-rxjs';

const isConnected$ = session.state$.pipe(
  map((state) => state.status === SerialSessionStatus.Connected),
  distinctUntilChanged(),
);

isConnected$.subscribe((isOpen) => {
  // 操作の有効化など
});
```

上記のローカル `isConnected$` は **`state$` から derive したもの**であり、`SerialSession` のメンバーではありません。多段階の UI では下記の [state$ 駆動の UI](#state-駆動の-ui) のように `state$` 全体を使う方が分かりやすいです。

RxJS pipeline 内で `portInfo` など connected 専用フィールドにアクセスする場合は、`filter()` と `isConnectedSessionState` を組み合わせてください。inline の status 比較では TypeScript の narrowing は行われません。

```typescript
import { filter } from 'rxjs';
import { isConnectedSessionState } from '@gurezo/web-serial-rxjs';

session.state$
  .pipe(filter(isConnectedSessionState))
  .subscribe((state) => {
    console.log(state.portInfo);
  });
```

## 1 行送信（`sendLine` / `sendLine$` 相当）

対話シェルでは CRLF 終端の 1 行を期待することが多いです。ライブラリに API を増やさず、`send$` の薄いラッパーにします。

```typescript
const sendLine = (line: string) => session.send$(`${line}\r\n`);

sendLine('ls -al').subscribe({
  error: (error) => console.error('送信失敗:', error),
});
```

相手が LF のみを期待する UART プロトコルなら `\n` に置き換えます。いずれも文字列は同様に UTF-8 エンコードされます。

## 順序保証のある送信

`send$` は内部 FIFO キューで直列化済みなので、並行購読でも呼び出し順に配送されます。

```typescript
import { from, concatMap } from 'rxjs';

const commands = ['help\n', 'status\n', 'version\n'];
from(commands)
  .pipe(concatMap((cmd) => session.send$(cmd)))
  .subscribe({
    error: (error) => console.error('コマンド失敗:', error),
  });
```

## readUntil パターン（`readUntil$` / プロンプト待ち）

行待ち・送信エラーとタイムアウトの区別・`concatMap` 直列化を含む正式な Request / Response Recipe は **[Request / Response レシピ](./request-response.md)** を参照してください。以下は `receive$` のプロンプト待ちの短い入門です。

`receive$` は**チャンク**単位であり、メッセージ単位ではありません。**readUntil** はバッファに蓄積したテキストが述語（区切り・正規表現・プロンプト）を満たすまで待ちます。`receive$` はホットで過去チャンクを後から購読しただけでは再現されないため、相手がすぐ応答するなら **`send$` する前に `receive$` 側の待ち受けを開始**してください。

```typescript
import { firstValueFrom, scan, filter, map, take, timeout } from 'rxjs';

async function readUntil(
  predicate: (buffer: string) => boolean,
  options: { timeoutMs?: number } = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const match$ = session.receive$.pipe(
    scan((buffer, chunk) => buffer + chunk, ''),
    filter(predicate),
    map((buffer) => buffer),
    take(1),
    timeout(timeoutMs),
  );
  return firstValueFrom(match$);
}

const sendLine = (line: string) => session.send$(`${line}\r\n`);

// 例: ログインプロンプトを待ってから資格情報を送る（説明用）
await readUntil((buf) => /login:\s*$/im.test(buf));
await firstValueFrom(sendLine('pi'));
await readUntil((buf) => /password:\s*$/im.test(buf));
await firstValueFrom(sendLine('raspberry'));
```

**コマンド送信＋プロンプト待ち**も同じ蓄積パイプラインです。先に購読（`firstValueFrom` で Promise を取得）してから送ります。

```typescript
async function query(cmd: string, prompt = /device>\s$/): Promise<string> {
  const response$ = session.receive$.pipe(
    scan((buffer, chunk) => buffer + chunk, ''),
    filter((buffer) => prompt.test(buffer)),
    map((buffer) => buffer),
    take(1),
    timeout(5000),
  );
  const responsePromise = firstValueFrom(response$);
  await firstValueFrom(session.send$(cmd));
  return responsePromise;
}
```

## waitForState

`connect$` や `disconnect$` のあと、特定のライフサイクル status（例: `SerialSessionStatus.Connected` や `SerialSessionStatus.Idle`）が立つまで **await** したい場合があります。`state$` に `filter`・`take(1)`・必要なら `timeout` を載せます。

```typescript
import { filter, take, firstValueFrom, timeout } from 'rxjs';
import { SerialSessionStatus } from '@gurezo/web-serial-rxjs';

async function waitForState(
  target: (typeof SerialSessionStatus)[keyof typeof SerialSessionStatus],
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  await firstValueFrom(
    session.state$.pipe(
      filter((s) => s.status === target),
      take(1),
      timeout(timeoutMs),
    ),
  );
}

// 例: connect$ 成功後はすでに 'connected' だが、他の非同期処理との整合や
// タイムアウトを明示したいときに使う
await firstValueFrom(session.connect$());
await waitForState(SerialSessionStatus.Connected, { timeoutMs: 5000 });
```

## state$ 駆動の UI

真偽値を自分で追うのではなく、UI 遷移は `state$` で駆動します。

```typescript
import { SerialSessionStatus } from '@gurezo/web-serial-rxjs';

session.state$.subscribe((state) => {
  switch (state.status) {
    case SerialSessionStatus.Idle:
      showConnectButton();
      break;
    case SerialSessionStatus.Connecting:
    case SerialSessionStatus.Disconnecting:
      showSpinner();
      break;
    case SerialSessionStatus.Connected:
      showSendUi(state.portInfo);
      break;
    case SerialSessionStatus.Error:
      showErrorBanner(state.error);
      break;
    case SerialSessionStatus.Unsupported:
      showUnsupportedBanner();
      break;
  }
});
```

## 一元化されたエラーハンドリング

`errors$` はセッション起因のエラーチャネルです。`connect$` / `send$` / `disconnect$` の失敗はその購読の `error` にだけ出ます。fatal のとき `state.error` はその `SerialError` と同一インスタンスです。

```typescript
import { SerialErrorCode } from '@gurezo/web-serial-rxjs';

session.errors$.subscribe((error) => {
  if (error.is(SerialErrorCode.READ_FAILED)) {
    // 致命的エラー — session はすでに 'error' 状態でポートもテアダウン済み
    console.error(error.context.cause);
    session.disconnect$().subscribe();
  }
});
```

## 致命的エラー時の再接続

致命的エラーは `state$` を `{ status: 'error', error }` に遷移させるので、再接続ポリシーは素直に書けます。**回数制限**を付け、`dispose()` 後は再接続しない方針を優先してください — [タイムアウト・キャンセル・再試行](./timeout-cancel-retry.md) を参照。`SerialErrorCode` ごとの判断は [エラー Recovery Matrix](./troubleshooting.md#エラー-recovery-matrix) を使ってください。以下は最小スケッチです。`retry({ count })`、`OPERATION_CANCELLED` の除外、`status === 'disposed'` での停止を加えてください。

```typescript
import { filter, concatMap } from 'rxjs';
import { SerialSessionStatus } from '@gurezo/web-serial-rxjs';

session.state$
  .pipe(
    filter((state) => state.status === SerialSessionStatus.Error),
    concatMap(() => session.disconnect$()),
    concatMap(() => session.connect$()),
  )
  .subscribe({
    error: (error) => console.error('再接続失敗:', error),
  });
```

## フレームワーク統合

各 example は典型的な統合例を示しています。**`disconnect$()` と `dispose()` をいつ呼ぶか**、**subscription をどこで解除するか**（Angular / React / Vue / Svelte / Vanilla TS）は [Framework 別 session ライフサイクル](./framework-session-lifecycle.md) を参照してください。

Live apps: [Examples](../../examples/)。
