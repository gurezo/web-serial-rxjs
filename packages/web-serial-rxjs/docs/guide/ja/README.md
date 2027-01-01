# 日本語 Guide

`@gurezo/web-serial-rxjs` の利用方法を説明する手書き Markdown Guide です。公開 API の型・引数・戻り値の網羅的な仕様は [英語 TypeDoc API Reference](../../api/modules.html) を参照してください。

canonical なドキュメント構成は [ARCHITECTURE.ja.md](https://github.com/gurezo/web-serial-rxjs/blob/main/packages/web-serial-rxjs/docs/ARCHITECTURE.ja.md) を参照してください。

このページが唯一の全件索引です。まず Getting Started を読み、目的に応じて How-to、Reference、設計メモ、Project を開いてください。

## Getting Started

最初に読むページです。

| ドキュメント | 用途 |
| --- | --- |
| **[概要](./overview.md)** | 公開面の早見表、機能概要、最小サンプル |
| **[クイックスタート](./quick-start.md)** | インストールから切断までの基本フロー |
| **[Framework 別 session ライフサイクル](./framework-session-lifecycle.md)** | framework 別の `disconnect$` / `dispose()` タイミングと subscription 解除 |

## How-to

やりたい通信からページを探します。

| ドキュメント | 用途 |
| --- | --- |
| **[receive$ / lines$ / terminalText$ / receiveBytes$ の選び方](./stream-selection.md)** | 受信ストリームの判断ガイド |
| **[通信パターン別 Recipes](./recipes.md)** | パターン → Guide / Recipe 索引（デバイス互換の保証ではない） |
| **[高度な使用方法](./advanced-usage.md)** | 応用パターンと RxJS レシピ |
| **[Request / Response](./request-response.md)** | コマンド送信後の応答待ち（コア `request$` なし） |
| **[タイムアウト・キャンセル・再試行](./timeout-cancel-retry.md)** | タイムアウト、破棄時キャンセル、回数制限付き再試行（コア自動再試行なし） |
| **[トラブルシューティング](./troubleshooting.md)** | よくある問題の確認手順、Recovery Matrix、報告時の情報 |
| **[実機なしテスト](./testing.md)** | 制御可能な Fake `SerialSession`、Vitest / Angular / React 例（npm 非同梱） |

## Reference

生成された API ドキュメントと、利用時に参照する概念の補足です。

| ドキュメント | 用途 |
| --- | --- |
| **[英語 TypeDoc API Reference](../../api/modules.html)** | 公開 API の型・引数・戻り値の網羅的な仕様 |
| **[API の概念と設計メモ](./concepts.md)** | オプション・エラーコード・型の表形式補足、差し替え可能な `SerialSession` 契約、[対応範囲](./concepts.md#対応範囲テキスト--バイナリ--文字コード) |
| **[バイナリ受信 API — 設計判断](./binary-receive-design.md)** | 加算的 `receiveBytes$` の設計記録 |
| **[`send$()` 書き込みタイムアウトと中断 — 設計判断](./send-timeout-abort-design.md)** | timeout / abort 後の書き込み・キュー・ポート契約 |
| **[許可済みポートへの再接続 — 設計判断](./getports-reconnect-design.md)** | `getPorts()` 再接続の見送り記録 |
| **[制御信号と asyncDispose — 設計判断](./signals-async-dispose-design.md)** | DTR / RTS と `[Symbol.asyncDispose]` の見送り記録 |

## Project

サポート方針、リリース方針、移行ガイドです。

| ドキュメント | 用途 |
| --- | --- |
| **[ブラウザサポートと公式サポート方針](./browser-support.md)** | API 実装状況と公式サポート / 未検証の区別 |
| **[バージョンサポートとリリース方針](./version-support.md)** | SemVer、非推奨、サポート範囲（LTS なし） |
| **[Bundler / framework 互換性の検証方針](./bundler-compatibility.md)** | CI と Examples の区別、ESM / RxJS / 型（全 bundler matrix なし） |
| **[Bundle size と tree-shaking](./bundle-size.md)** | library-only サイズのスナップショットと再現可能な測定 |
| **[Verified environment 掲載基準](./verified-environment.md)** | 実機結果掲載時の最低検証項目（デバイスカタログなし） |
| **[v4 → v5 マイグレーション](./migration-v5.md)** | v5 の契約変更。エラー通知、`dispose()`、削除した deprecated API |
| **[v3 → v4 マイグレーション](./migration-v4.md)** | Phase 1+2 公開 API 整理の統合ガイド |
| **[v2 → v3 マイグレーション](./migration-v3.md)** | v3 canonical API への移行手順 |
| **[v1 → v2 マイグレーション](./migration-v2.md)** | v1 廃止 API の置き換え |
| **[Phase 5（アーカイブ）](./archive/migration-phase5.md)** | 旧 v1 ドキュメントの参照用 |

## 関連リンク

- **モノレポ [README.ja.md](https://github.com/gurezo/web-serial-rxjs/blob/main/README.ja.md)** — サンプルアプリ索引、貢献、ブラウザサポート
- **English Guide** — [English Guide 索引](../en/README.md)
- **ドキュメントトップ** — [../../index.html](../../index.html)
- **英語 TypeDoc API Reference** — [../../api/modules.html](../../api/modules.html)
- **親 Issue** — [#453](https://github.com/gurezo/web-serial-rxjs/issues/453)（ドキュメント構成整備）

## Canonical API の要点

- **`state$`** — 接続ライフサイクルの canonical source。`state.status` と `SerialSessionStatus` で分岐し、connected 時は `state.portInfo` を利用する
- **`errors$`** — 接続後の read pump、予期しない切断、`LINE_BUFFER_OVERFLOW`。操作の失敗は各 Observable の `error`
- **`dispose()`** — セッション破棄。呼び出した時点で始まり、ポートと read pump の解放で resolve する。非推奨の `dispose$()` は購読するまで実行されない
- **`isWebSerialSupported()`** — トップレベルの同期 feature detection（セッションメソッドではない。サポート保証ではない）— [ブラウザサポート](./browser-support.md) を参照
- Phase 1+2 で削除された API（`destroy$`、`isConnected$`、`portInfo$`、`getPortInfo()`、`getCurrentPort()`、`receiveReplay$`、`isBrowserSupported()`）は [v4 への移行](./migration-v4.md) を参照
