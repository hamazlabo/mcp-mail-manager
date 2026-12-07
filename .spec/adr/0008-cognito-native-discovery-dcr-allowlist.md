# ADR-0008: façade を撤去し、Cognito ネイティブの発見フローと DCR（open registration）に、リダイレクト先の許可リストを組み合わせる

- **日付**: 2026-12-07
- **ステータス**: Accepted
- **関連要件**: REQ-050, REQ-051, NFR-001, NFR-004
- **関連憲法条項**: 1. AWS 前提（認証・認可は Cognito）、2. サーバレス優先
- **置き換える ADR**: [ADR-0001](0001-mcp-hosting-agentcore-runtime.md) の決定 2（CloudFront の façade）、[ADR-0004](0004-oauth-cognito-preregistered-client.md) の façade の well-known と、client ID によるトークンの束縛
- **関連 Issue**: hamazlabo/mcp-mail-manager#14

## 文脈 (Context)

ADR-0001 / ADR-0004 は、Cognito の OIDC メタデータに `code_challenge_methods_supported` が無く Claude Code が失敗することを理由に、CloudFront の façade で well-known を自作した。2026-12-07 に実機で次を確認した。

- dev プールの `<issuer>/.well-known/openid-configuration` に `code_challenge_methods_supported: ["S256"]` が載っている。
- AgentCore Runtime はトークン無しの要求に `401` と `WWW-Authenticate: Bearer resource_metadata="<呼出 URL>/.well-known/oauth-protected-resource?qualifier=DEFAULT"` を返す。PRM の `authorization_servers` は Cognito の issuer、`resource` は呼出 URL（`?qualifier=DEFAULT` 付き）。
- façade の `/.well-known/oauth-authorization-server` は、`issuer` に Cognito の issuer を書いたまま façade のホストから配っており、RFC 8414 §3.3 に反している。

2026-11-19 に Cognito は DCR（RFC 7591）と CIMD に対応した（Essentials / Plus）。DCR を有効にすると、`openid-configuration` に `registration_endpoint` が載る。利用者は社内など限られた人が自分でデプロイして使う前提で、クライアントの任意登録を許容すると判断した（2026-12-07）。

open registration には次のリスクがある。登録する側がリダイレクト URI を自由に決められ、Cognito のログイン状態はプール内の全クライアントで共有され、同意画面が無い。そのため、攻撃者が自分のリダイレクト先でクライアントを登録し、利用者に認可 URL を踏ませると、認可コードとトークンが攻撃者に渡る（Cognito の DCR ドキュメントの注意、MCP 仕様の Confused Deputy と同じ仕組み）。利用者は対策として、リダイレクト先の許可リストを選んだ（2026-12-07、Issue #14 の対策 ii）。

もう 1 つ制約がある。AgentCore の呼出 URL にはデプロイ時に決まるランタイム ID が入る。ランタイム自身の JWT 認可に `allowedAudience` = 自分の呼出 URL を書くと、CloudFormation の循環参照になる。DcrConfiguration の `AllowedScopes` に、この URL を識別子とするリソースサーバのスコープを書く場合も、ユーザプール ↔ ランタイムで循環する。

## 決定 (Decision)

1. **façade を撤去する。** CloudFront の Distribution と CloudFront Function を削除し、Claude には AgentCore の呼出 URL（`https://bedrock-agentcore.<region>.amazonaws.com/runtimes/<URL エンコード ARN>/invocations?qualifier=DEFAULT`）を登録する。CDK 出力 `McpUrl` はこの URL にする。発見フロー（401 → PRM → AS メタデータ）は AgentCore と Cognito がそれぞれ自分で配る。
2. **リソースサーバの識別子を呼出 URL にする。** Claude が送る `resource`（= PRM の `resource`）と完全に一致させる（L-0020）。
3. **DCR を open registration で有効にする。** `DcrConfiguration` は `EnableStatus: Enabled`、`OpenDcrEnabled: true`、`OpenDcrGrantTypes: [code]`（認可コードフロー。値は `OAuthFlowType`）、`AuthenticatedGrantTypes: []` とする。`AllowedScopes` は指定しない（循環を避ける。登録クライアントは `openid` などの標準スコープだけを持つ）。`featurePlan: ESSENTIALS` を明示する。aws-cdk-lib 2.270 の L1 に `DcrConfiguration` が無いので `addPropertyOverride` で書く。
4. **リダイレクト先の許可リストを Pre token generation トリガー（V2_0）で強制する。**
   - トリガーは、要求元クライアント（`callerContext.clientId`）の `CallbackURLs` を `DescribeUserPoolClient` で読む。すべてが許可リストに一致するときだけ、アクセストークンにクレーム `mcp_client_allowed: "true"` を付ける。一致しないものがあれば例外を投げ、トークンを発行させない。
   - 許可リストは、ループバック（`http://localhost` / `http://127.0.0.1`、任意のポートとパス）と `https://claude.ai/api/mcp/auth_callback`。
5. **AgentCore の JWT 認可は、`allowedClients` をやめてクレームで判定する。** `usingJWT(<Cognito discovery URL>, customClaims: [mcp_client_allowed == "true"])`。トリガーが呼ばれない経路があってもクレームが付かないので、トークンは拒否される（fail-closed）。
6. 事前登録のアプリクライアントは残す。DCR に対応しないクライアントと、正常性テスト（`USER_PASSWORD_AUTH`）が使う。そのコールバックは許可リストの範囲内なので、トリガーを通る。

## 検討した選択肢

| 選択肢 | 利点 | 欠点 | コスト影響 |
|--------|------|------|------------|
| A: façade 撤去 + DCR + 許可リスト（トリガー）+ クレーム判定（採用） | 自作のメタデータが無くなり、RFC 8414 違反も解消する。クライアントの手入力が不要。攻撃者のクライアントにはトークンが出ない。fail-closed | `aud` を AgentCore で検証できない（循環のため）。許可リストにないクライアント（ChatGPT など Web 型）は使えない。Lambda が 1 つ増える | Lambda 無料枠内 |
| B: A と同じだが、`aud` を `allowedAudience` で検証 | MCP 仕様の audience 検証どおり | ランタイム自身の URL を自分の認可に書けない（循環参照）。デプロイ後に `UpdateAgentRuntime` で書き換えるカスタムリソースが要り、CloudFormation と実体がずれる | 0 |
| C: façade を残し、PRM の `authorization_servers` だけ Cognito に向ける | URL が短い。RFC 8414 違反は解消 | 自作の 401 判定と URI 書換が残る。`aud` は同じく循環（関数コードがランタイム ARN を含む） | 0 |
| D: DCR + 通知のみ（Issue #14 の対策 i） | 実装が最小 | 攻撃を防げない。気づく前にメールを読まれうる | 0 |
| E: CIMD のみ（DCR なし） | 受け入れるクライアントを URL で絞れる | Claude が CIMD を選ぶのはメタデータに `token_endpoint_auth_methods_supported: none` がある場合だけで、Cognito が満たすか未確認。Claude 以外が使えない | 0 |
| F: open registration に AWS WAF のレート制限を付ける | 登録の濫用（クォータ 10,000 の枯渇）を抑えられる | Web ACL の固定費で NFR-001（月 5 USD）を圧迫する。許可リストがあるので登録だけでは害が無い | 約 6 USD / 月 |

## 結果 (Consequences)

- 良い点: CloudFront・CloudFront Function・synth 時のプレースホルダ置換が無くなる。発見フローが MCP 仕様どおりになる。Claude Code は `claude mcp add --transport http <McpUrl>` だけ、claude.ai は URL を入れるだけで接続できる見込み。デプロイから CloudFront の反映待ちが消える。
- 悪い点 / トレードオフ:
  - 登録 URL が長くなり、AWS アカウント ID とランタイム ID を含む。URL が変わるので、既存の利用者はコネクタを登録し直す。
  - トークンの `aud` を検証しない。ユーザプールはこの MCP サーバ専用で、トークンを受け付ける条件は「許可リストを通ったクライアントに発行された」ことになる。
  - open registration は誰でもクライアントを作れるので、クォータ（10,000）を使い切られうる。その場合も既存クライアントは使えるが、新規登録ができなくなる。`ListUserPoolClients`（`ClientType: DCR`）で棚卸しする。
  - 許可リストにない Web 型クライアントを使うには、許可リストへの追加（コード変更）が要る。
- 検証が必要な点（dev で確かめ、失敗したら選択肢 C に切り替えて本 ADR を改める）: 呼出 URL（クエリ付き）をリソースサーバ識別子にできること、`resource` 付きの認可コードフローが通ること、Claude Code / claude.ai が DCR で接続できること、許可リスト外のクライアントにトークンが出ないこと。
- dev での検証結果（2026-12-07）: CloudFormation は `DcrConfiguration`・`UserPoolTier: ESSENTIALS`・V2_0 トリガー・クエリ付きのリソースサーバ識別子をすべて受け付けた（User Pool と Runtime は置換なし）。正常性テスト 9 本が通過（PRM の `resource` = McpUrl、`authorization_servers` = issuer、`openid-configuration` に `registration_endpoint`、smoke ユーザでのツール呼出）。CLI で、許可リスト外のクライアントは登録できてもトークンが出ず、許可リスト内のクライアントのトークンは AgentCore に受け入れられることを確認した。人間が dev に URL だけで接続し、DCR → ログイン → ツール呼出ができることを確認した。
- 憲法との関係: 準拠。
