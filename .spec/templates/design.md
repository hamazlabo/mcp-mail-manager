# Design: {{システム名}}

> requirements.md の各要件をどう実現するかの技術仕様。
> 憲法（AWS 前提 / サーバレス優先 / TDD）に従う。憲法から外れる判断は ADR を参照する。

## 1. アーキテクチャ概要

{{全体構成図。Mermaid で記述する}}

```mermaid
flowchart LR
  Client --> APIGW[API Gateway]
  APIGW --> Lambda
  Lambda --> DDB[(DynamoDB)]
```

## 2. 技術スタック

| レイヤ | 選定 | 選定理由 | 検討した代替案 |
|--------|------|----------|----------------|
| 言語 / ランタイム | {{}} | {{}} | {{}} |
| コンピュート | {{Lambda など}} | {{}} | {{}} |
| データストア | {{DynamoDB など}} | {{}} | {{}} |
| IaC | {{AWS CDK など}} | {{}} | {{}} |
| テスト | {{フレームワーク}} | {{}} | {{}} |

## 3. コンポーネント設計

### 3.1 {{コンポーネント名}}

- **責務**: {{}}
- **対応要件**: REQ-xxx, REQ-yyy
- **インターフェース**: {{入出力・API シグネチャ}}
- **依存**: {{}}

## 4. データモデル

{{テーブル定義・キー設計・アクセスパターン}}

| テーブル | PK | SK | 属性 | アクセスパターン |
|----------|----|----|------|------------------|
| {{}} | {{}} | {{}} | {{}} | {{}} |

## 5. API / インターフェース定義

| メソッド | パス | 入力 | 出力 | 対応要件 |
|----------|------|------|------|----------|
| {{}} | {{}} | {{}} | {{}} | REQ-xxx |

## 6. エラーハンドリング

| 状況 | 振る舞い | 対応要件 |
|------|----------|----------|
| {{}} | {{}} | {{}} |

## 7. セキュリティ

- 認証・認可: {{IAM / Cognito など}}
- MCP の OAuth 2.1（Cognito を認可サーバにする場合のみ）:
  - Cognito は 2026-11 から DCR（RFC 7591。Essentials 以上、Managed Login 必須）と CIMD に対応し、`openid-configuration` に `code_challenge_methods_supported: ["S256"]` と、DCR を有効にすると `registration_endpoint` が載る。RFC 8414 の `/.well-known/oauth-authorization-server` は返さない（MCP クライアントは OIDC discovery も試す）。自作の well-known やプロキシは置かない。
  - AgentCore Runtime は 401 と PRM（`resource` = 呼出 URL、`authorization_servers` = Cognito の issuer）を自分で返す。自前のサーバで PRM を返す場合も、`authorization_servers` は Cognito の issuer にする。
  - MCP サーバの URL（PRM の `resource`。パーセントエンコードの大小やクエリまで完全一致）を識別子にしたリソースサーバを登録する。未登録だと、authorize に `resource` を付けたフローの token 交換が `invalid_grant` になる。検証は well-known の確認で終えず、`resource` 付きの認可コードフローを token 交換まで通す。
  - open DCR では、誰でもリダイレクト先を決めてクライアントを作れる。ログイン状態はプール内で共有され、同意画面も無いので、攻撃者のクライアントに認可コードを渡されうる。Pre token generation（V2_0）でクライアントの `CallbackURLs` を許可リストと照合し、通ったクライアントのアクセストークンにだけクレームを付け、MCP サーバ側でそのクレームを必須にする（fail-closed）。`OpenDcrGrantTypes` の値は `OAuthFlowType`（`code`）で、`client_credentials` は入れない。
  - AgentCore の `allowedAudience` に自分の呼出 URL を書くと、ランタイム ID がデプロイ時に決まるため循環参照になる。`allowedClients` は DCR のクライアントを列挙できない。
- シークレット管理: {{Secrets Manager / SSM}}
- 最小権限: {{}}

## 8. コスト概算

| リソース | 想定利用量 | 月額概算 (USD) |
|----------|-----------|----------------|
| {{}} | {{}} | {{}} |
| **合計** | | {{}} |

## 9. テスト戦略

- ユニット (`npm test`): {{対象・モック方針}}
- 統合: {{DynamoDB Local / LocalStack / テストスタック}}
- 正常性テスト (`npm run test:smoke`): デプロイ後に dev / prod へ実行する。対象ユースケース:
  - {{REQ-xxx: 主要ユースケース 1}}
  - {{REQ-xxx: 主要ユースケース 2}}

### 環境とデプロイ経路

| stage | AWS アカウント | トリガ | 昇格条件 |
|-------|----------------|--------|----------|
| dev | {{account id}} | `develop` への push | 正常性テスト通過で `main` へ fast-forward |
| prod | {{account id}} | `main` 更新 | Environment `production` の承認 {{あり / なし}} |

CDK は `--context stage=<dev|prod>` でスタック名とパラメータを切り替える。詳細は `.github/workflows/README.md`。

## 10. 要件トレーサビリティ

| 要件 ID | 実現コンポーネント | 検証方法 |
|---------|-------------------|----------|
| REQ-001 | {{}} | {{}} |

## 11. 関連 ADR

- [ADR-0001](../adr/0001-{{slug}}.md): {{タイトル}}
