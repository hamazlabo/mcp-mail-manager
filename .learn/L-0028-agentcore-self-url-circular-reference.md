---
id: L-0028
date: 2026-12-07
task: T-040
category: tech
status: new
promoted_to:
promoted_in:
---

# AgentCore Runtime の JWT 認可に自分の呼出 URL（aud）は書けない。DCR ではクライアント ID も列挙できないので、Pre token generation のクレームで判定する

## 事象

façade を撤去して AgentCore の呼出 URL を MCP の URL にするとき、MCP 仕様どおりに `aud` を検証しようとした。呼出 URL にはデプロイ時に決まるランタイム ID が入るので、Runtime 自身の `allowedAudience` に書くと CloudFormation の循環参照になる。同じ URL を識別子とするリソースサーバのスコープを、DcrConfiguration の `AllowedScopes` に書く場合も、ユーザプール ↔ ランタイムで循環する。`allowedClients` は DCR で増えるクライアント ID を列挙できない。Pre token generation の関数ロールにプール ARN を書くと、「プール → 関数 → ポリシー → プール」と循環する。

dev の AgentCore が返す PRM の `resource` は、ARN を大文字でパーセントエンコード（`%3A` / `%2F`）し、`?qualifier=DEFAULT` を付けた URL だった。Cognito のリソースサーバ識別子は、この文字列と完全一致させる必要がある（L-0020）。

## 知見

- Pre token generation（V2_0）でリダイレクト先の許可リストを満たすクライアントのアクセストークンにだけクレームを付け、AgentCore の `customClaims` で必須にする。クレームが付かない経路のトークンは拒否される（fail-closed）。
- 関数ロールのリソースは `userpool/*` にする。
- 呼出 URL は `Fn::Join` で組み立て（`arn%3A${Partition}%3Abedrock-agentcore%3A${Region}%3A${Account}%3Aruntime%2F${AgentRuntimeId}`）、リソースサーバと `McpUrl` 出力で同じ値を使う。

## 適用先候補

- .spec/templates/design.md（MCP の OAuth 2.1）
