# web-serial-rxjs

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/gurezo/web-serial-rxjs)

<p align="center">
  <img src="./assets/icon/web-serial-rxjs-icon.png" alt="web-serial-rxjs プロジェクトアイコン" width="512" />
</p>

Web Serial API を最小限の Session 指向 RxJS API でラップする TypeScript ライブラリです。公開 API は単一の `SerialSession` を提供し、アプリケーション側は `state$`（canonical lifecycle state）/ `errors$`（セッション起因のエラー）/ `receive$` / `lines$` を購読するだけで UI を駆動できます。BehaviorSubject による状態再構築・read loop・送信キューの自前実装は一切不要です。

**主な対象読者:** この README は主に**ライブラリ利用者**向けです（インストール、接続、サンプル、Guide）。コントリビュータ・メンテナは [貢献](#貢献) および [CONTRIBUTING.ja.md](CONTRIBUTING.ja.md) から始めてください。短い [npm パッケージ README](packages/web-serial-rxjs/README.ja.md) は `@gurezo/web-serial-rxjs` と一緒に公開される利用者向け索引です。このリポジトリ README はモノレポのハブ（`apps/` のサンプル、貢献、開発ツール案内）です。

## 目次

- [機能](#機能)
- [対応フレームワーク](#対応フレームワーク)
- [ブラウザサポート](#ブラウザサポート)
- [インストール](#インストール)
- [SerialSession の全体像](#serialsessionの全体像)
- [ドキュメント](#ドキュメント)
- [サンプル](#サンプル)
- [マイグレーション](#マイグレーション)
- [トラブルシューティング](#トラブルシューティング)
- [貢献](#貢献)
- [開発ツール](#開発ツール)
- [開発とリリース戦略](#開発とリリース戦略)
- [プロジェクトアイコンについて](#プロジェクトアイコンについて)
- [セキュリティ](#セキュリティ)
- [ライセンス](#ライセンス)
- [リンク](#リンク)

## 機能

- **Session 指向のリアクティブ API**: 1 つの `SerialSession` が `state$`（canonical lifecycle discriminated union）/ `errors$`（セッション起因のエラー）/ `receive$` / `lines$` と `connect$` / `disconnect$` / `dispose$` / `send$` を公開
- **UTF-8 テキストストリーム**: `receive$` は内部でストリーミング `TextDecoder` を用いてデコード済み。マルチバイト文字がチャンクにまたがっても正しく結合されます。本ライブラリは **テキスト中心**です。ワイヤバイトは加算的な `receiveBytes$` で受け取れます。UTF-8 以外の文字コードとプロトコルフレーミングは利用側です（バイナリ**送信**の `send$(Uint8Array)` は対応）。詳細は [パッケージ README の対応範囲表](packages/web-serial-rxjs/README.ja.md#対応範囲テキスト--バイナリ--文字コード) と [Guide の概念](packages/web-serial-rxjs/docs/guide/ja/concepts.md#対応範囲テキスト--バイナリ--文字コード) を参照してください
- **順序保証された送信キュー**: 並行する `send$` 呼び出しも内部キューで FIFO 処理され、呼び出し順に書き込まれます
- **排他的なエラー通知**: 操作の失敗は `connect$` / `send$` / `disconnect$` の subscriber だけ。接続後の read pump、予期しない切断、`LINE_BUFFER_OVERFLOW` は `errors$`
- **明示的なライフサイクル**: `state$` は `status` を持つ discriminated union（`idle` / `connecting` / `connected` / `disconnecting` / `unsupported` / `error` / `disposed`）を emit するので、`state.status` で narrowing し `state.portInfo` などにアクセスできます
- **TypeScript サポート**: 完全な TypeScript 型定義を同梱
- **フレームワーク非依存**: 任意の JavaScript/TypeScript フレームワークまたはバニラ JavaScript で利用可能

## 対応フレームワーク

このライブラリはフレームワーク非依存で、以下の環境で利用できます。

- Angular
- React
- Svelte
- Vanilla JavaScript / TypeScript

## ブラウザサポート

この節では、**Web Serial API の実装状況**（ブラウザが提供するもの）と、本プロジェクトの**公式サポート方針**（動作確認・保証の範囲）を分けて記載します。

### Web Serial API の実装状況

`navigator.serial` が存在する環境では、本ライブラリは Web Serial API を利用できます。デスクトップでの典型的な対応は次のとおりです。

- **Chrome** 89+
- **Edge** 89+
- **Opera** 75+
- **Firefox** 151+

**Safari** は現時点で Web Serial API を**実装していません**。多くの**モバイル**ブラウザにも `navigator.serial` がなく、API が無い場合は `isWebSerialSupported()` が `false` を返します。

### プロジェクトの公式サポート方針

**公式サポート**の対象は、上記のデスクトップブラウザ（Chrome 89+、Edge 89+、Opera 75+、Firefox 151+）です。

**モバイル**ブラウザは**未検証**であり、**公式サポート対象外**です。未検証は「ライブラリが拒否する」ことと同一ではありません。モバイルで Web Serial が公開され、セキュアコンテキストであれば feature detection が成功する場合もありますが、動作は保証しません。

### `isWebSerialSupported()`

`connect$` を呼ぶ前の **feature detection**（`navigator.serial` の有無）には `isWebSerialSupported()` が使えます（同期的に `boolean` を返します）。これは**互換性や公式サポートの保証ではありません**。セキュアコンテキスト（HTTPS または localhost）は別条件です。

Guide の詳細: [ブラウザサポートと公式サポート方針](packages/web-serial-rxjs/docs/guide/ja/browser-support.md)。

## インストール

npm または pnpm を使用してパッケージをインストールします：

```bash
npm install @gurezo/web-serial-rxjs
# または
pnpm add @gurezo/web-serial-rxjs
```

### ピア依存関係

このライブラリは RxJS をピア依存関係として必要とします：

```bash
npm install rxjs
# または
pnpm add rxjs
```

**最小要件バージョン**: RxJS ^7.8.0

## SerialSession の全体像

機能一覧と **`SerialSession` 早見表**、**`SerialSessionState` 表**、**最小サンプル**の正本は次のパッケージドキュメントにあります。

- **[SerialSession の概要](packages/web-serial-rxjs/docs/guide/ja/overview.md)**（[English](packages/web-serial-rxjs/docs/guide/en/overview.md)）

npm の [`@gurezo/web-serial-rxjs` README](packages/web-serial-rxjs/README.ja.md) は短い目次に留め、初回接続の手順は [クイックスタート](packages/web-serial-rxjs/docs/guide/ja/quick-start.md) を参照してください。

**`receive$`** と **`lines$`** をいつ使うか（ターミナル表示・バッファと、改行区切りログ・解析の違い）は [パッケージ README](packages/web-serial-rxjs/README.ja.md) の「`receive$` と `lines$`」にまとめています。

## ドキュメント

ドキュメントは **Guide**（使い方。日本語・英語の手書き Markdown）と **API Reference**（英語 TypeDoc。TypeScript JSDoc から生成）に分離します。canonical な構成は [ドキュメント構成](packages/web-serial-rxjs/docs/ARCHITECTURE.ja.md)（[English](packages/web-serial-rxjs/docs/ARCHITECTURE.md)）に定義しています。

**公開ドキュメントサイト:** [gurezo.net/web-serial-rxjs](https://gurezo.net/web-serial-rxjs/)

**役割分担:** [npm パッケージ README](packages/web-serial-rxjs/README.ja.md) はパッケージ同梱の短い利用者向け索引、**このリポジトリ README** はモノレポのサンプル・貢献入口・開発ツール案内です。

| ドキュメント | 用途 |
| --- | --- |
| **この README** | モノレポのハブ：機能要約、サンプル、貢献導線。 |
| **[npm パッケージ README](packages/web-serial-rxjs/README.ja.md)** | `@gurezo/web-serial-rxjs` と同梱される短い利用者向け索引。 |
| **[日本語 Guide（公開サイト）](https://gurezo.net/web-serial-rxjs/guide/ja/README.html)** | Getting Started の読み順と一覧（公開サイト）。 |
| **[English Guide（公開サイト）](https://gurezo.net/web-serial-rxjs/guide/en/README.html)** | Getting Started reading order and full index on the published site. |
| **[API Reference（公開サイト）](https://gurezo.net/web-serial-rxjs/api/index.html)** | 英語 TypeDoc API Reference（公開サイト）。 |
| **[日本語 Guide 索引](packages/web-serial-rxjs/docs/guide/ja/README.md)** | Getting Started の読み順と一覧（ソース）。 |
| **[SerialSession の概要](packages/web-serial-rxjs/docs/guide/ja/overview.md)** | 公開面・`SerialSessionState` 早見、最小サンプル。 |
| **[クイックスタート](packages/web-serial-rxjs/docs/guide/ja/quick-start.md)** | 最短でポートを開いて購読するところまで。 |
| **[高度な使用方法](packages/web-serial-rxjs/docs/guide/ja/advanced-usage.md)** | 行フレーミング、擬似リクエスト／レスポンス、リカバリ。 |
| **[トラブルシューティング](packages/web-serial-rxjs/docs/guide/ja/troubleshooting.md)** | Web Serial / セッションのよくある問題と自己解決手順。 |
| **[バージョンサポートとリリース方針](packages/web-serial-rxjs/docs/guide/ja/version-support.md)** | SemVer、非推奨、サポート範囲（LTS なし）。 |
| **[Bundler / framework 互換性の検証方針](packages/web-serial-rxjs/docs/guide/ja/bundler-compatibility.md)** | CI と Example build の区別、ESM / RxJS / 型（全 matrix なし）。 |
| **[Bundle size と tree-shaking](packages/web-serial-rxjs/docs/guide/ja/bundle-size.md)** | library-only サイズのスナップショットと再現可能な測定。 |
| **[Verified environment 掲載基準](packages/web-serial-rxjs/docs/guide/ja/verified-environment.md)** | 実機結果を掲載する場合の最低項目（デバイスカタログではない）。 |
| **[API の概念と設計メモ](packages/web-serial-rxjs/docs/guide/ja/concepts.md)** | オプション、`SerialSessionState`、`SerialError` の表形式補足。 |
| **[v4 → v5 マイグレーション](packages/web-serial-rxjs/docs/guide/ja/migration-v5.md)** | 破壊的変更。エラー通知、`dispose()`、削除した deprecated API。 |
| **[v3 → v4 マイグレーション](packages/web-serial-rxjs/docs/guide/ja/migration-v4.md)** | Phase 1+2 の削除（`receiveReplay$`、`isBrowserSupported()`、オプション整理）。 |
| **[v2 → v3 マイグレーション](packages/web-serial-rxjs/docs/guide/ja/migration-v3.md)** | `state$` discriminated union、`SerialSessionStatus`、`context.cause`。 |
| **[v1 → v2 マイグレーション](packages/web-serial-rxjs/docs/guide/ja/migration-v2.md)** | 削除された v1 API からの対応表。 |

## サンプル

Framework Examples は各スタックでの **`SerialSession` の配線方法**を示すデモです。**対応デバイス一覧ではありません**。Example が build できることは、**全 bundler / framework の互換性保証でもありません**。通信パターン（行プロトコル、コマンド／応答、タイムアウトなど）を探す場合は [Recipes 索引](packages/web-serial-rxjs/docs/guide/ja/recipes.md) を使ってください。CI で検証している範囲と ESM / RxJS の最低要件は [Bundler / framework 互換性の検証方針](packages/web-serial-rxjs/docs/guide/ja/bundler-compatibility.md) を参照してください。将来の実機検証一覧の基準は [Verified environment 掲載基準](packages/web-serial-rxjs/docs/guide/ja/verified-environment.md) を参照してください。

**まずはこちら:** [Vanilla TypeScript](apps/example-vanilla-ts/)（Recommended / まずはこちら）— UI フレームワークなしで、TypeScript と RxJS からライブラリ API を試せます。

- **[Vanilla TypeScript](apps/example-vanilla-ts/)** — 推奨の開始地点（TypeScript + RxJS、フレームワークなし）
- **[Vanilla JavaScript](apps/example-vanilla-js/)** — TypeScript / UI フレームワークなしで同じ接続フローを確認
- **[Angular](apps/example-angular/)** — Service 経由で SerialSession を配線
- **[React](apps/example-react/)** — カスタムフック（`useSerialSession`）
- **[Vue](apps/example-vue/)** — Vue 3 Composition API（composable）
- **[Svelte](apps/example-svelte/)** — Svelte Store

対話デモ: [https://gurezo.net/web-serial-rxjs/examples/](https://gurezo.net/web-serial-rxjs/examples/)。

各サンプルは **connect・受信（ターミナル表示は `\r` を保持するため `receive$` で連結）・send・disconnect** の最小動作確認用です。**`lines$`** は改行区切りログや解析向けであり、対話的シェル出力のミラーには **`receive$`** を使ってください。行フレーミングや応用パターンの詳細は [高度な使用方法](https://github.com/gurezo/web-serial-rxjs/blob/main/packages/web-serial-rxjs/docs/guide/ja/advanced-usage.md) に集約しています。

各例には、セットアップと使用方法の説明を含む README が含まれています。

## マイグレーション

旧メジャーバージョンからのアップグレード:

- [v4 → v5 マイグレーション](packages/web-serial-rxjs/docs/guide/ja/migration-v5.md)（[English](packages/web-serial-rxjs/docs/guide/en/migration-v5.md)）
- [v3 → v4 マイグレーション](packages/web-serial-rxjs/docs/guide/ja/migration-v4.md)（[English](packages/web-serial-rxjs/docs/guide/en/migration-v4.md)）
- [v2 → v3 マイグレーション](packages/web-serial-rxjs/docs/guide/ja/migration-v3.md)（[English](packages/web-serial-rxjs/docs/guide/en/migration-v3.md)）
- [v1 → v2 マイグレーション](packages/web-serial-rxjs/docs/guide/ja/migration-v2.md)（[English](packages/web-serial-rxjs/docs/guide/en/migration-v2.md)）

## トラブルシューティング

Web Serial / セッションのよくある問題と自己解決手順:

- [トラブルシューティング（日本語 Guide）](packages/web-serial-rxjs/docs/guide/ja/troubleshooting.md)（[English](packages/web-serial-rxjs/docs/guide/en/troubleshooting.md)）

## 貢献

貢献を歓迎します！詳細については、[貢献ガイド](CONTRIBUTING.ja.md)を参照してください：

- 開発環境のセットアップ
- コードスタイルガイドライン
- コミットメッセージの規約
- プルリクエストのプロセス
- リリースプロセス

英語版の貢献ガイドは [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

リリース手順については、[RELEASING.ja.md](RELEASING.ja.md)（または英語版は [RELEASING.md](RELEASING.md)）を参照してください。

## 開発ツール

このリポジトリでの AI 支援開発について:

- **MCP サーバー**（Nx、Angular CLI、Svelte）と設定 — CONTRIBUTING.ja.md の [AI アシスタント（MCP）](CONTRIBUTING.ja.md#5-ai-アシスタントmcp--任意) を参照
- **Cursor rules / skills / agents** — CONTRIBUTING.ja.md の [Cursor Rules / Skills](CONTRIBUTING.ja.md#6-cursor-rules--skills--任意) を参照

English: see the same sections in [CONTRIBUTING.md](CONTRIBUTING.md).

## 開発とリリース戦略

このプロジェクトは **trunk-based 開発**に従います。`main` は常にリリース可能、作業は短命の `feature/*` / `fix/*` / `docs/*` プルリクエスト経由、リリースは Git タグ（例: `v1.0.0`）です。

- 貢献の詳細: [CONTRIBUTING.ja.md](CONTRIBUTING.ja.md)
- リリース手順: [RELEASING.ja.md](RELEASING.ja.md)
- バージョンサポート / リリース方針（Guide）: [日本語](packages/web-serial-rxjs/docs/guide/ja/version-support.md) · [English](packages/web-serial-rxjs/docs/guide/en/version-support.md)
- Bundler / framework 互換性の検証方針（Guide）: [日本語](packages/web-serial-rxjs/docs/guide/ja/bundler-compatibility.md) · [English](packages/web-serial-rxjs/docs/guide/en/bundler-compatibility.md)
- Bundle size / tree-shaking（Guide）: [日本語](packages/web-serial-rxjs/docs/guide/ja/bundle-size.md) · [English](packages/web-serial-rxjs/docs/guide/en/bundle-size.md)
- Verified environment 掲載基準（Guide）: [日本語](packages/web-serial-rxjs/docs/guide/ja/verified-environment.md) · [English](packages/web-serial-rxjs/docs/guide/en/verified-environment.md)

## プロジェクトアイコンについて

このプロジェクトのアイコンには、[RxJS](https://rxjs.dev/) のロゴから着想を得たデザインに、
Web Serial を表すシリアルコネクタのモチーフを組み合わせたものを使用しています。

このアイコンは、本ライブラリが Web Serial API を RxJS ベースで扱うための
ライブラリであることを示す目的でのみ使用しています。

本プロジェクトは **[ReactiveX](http://reactivex.io/) / [RxJS](https://rxjs.dev/) 公式とは関係のない独立したオープンソースプロジェクト** であり、
公式な提携・承認・スポンサー関係はありません。

## セキュリティ

脆弱性を非公開で報告する方法は、[セキュリティポリシー](SECURITY.ja.md)（[English](SECURITY.md)）を参照してください。脆弱性の詳細を公開の Issue に投稿しないでください。

## ライセンス

このプロジェクトは MIT ライセンスの下で公開されています。詳細は [LICENSE](LICENSE) ファイルを参照してください。

## リンク

- **ドキュメント**: [https://gurezo.net/web-serial-rxjs/](https://gurezo.net/web-serial-rxjs/)
- **GitHub リポジトリ**: [https://github.com/gurezo/web-serial-rxjs](https://github.com/gurezo/web-serial-rxjs)
- **イシュー**: [https://github.com/gurezo/web-serial-rxjs/issues](https://github.com/gurezo/web-serial-rxjs/issues)
- **セキュリティポリシー**: [SECURITY.ja.md](SECURITY.ja.md)（[English](SECURITY.md)）
- **Web Serial API 仕様**: [https://wicg.github.io/serial/](https://wicg.github.io/serial/)
