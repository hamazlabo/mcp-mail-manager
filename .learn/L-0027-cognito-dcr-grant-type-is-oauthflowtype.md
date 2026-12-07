---
id: L-0027
date: 2026-12-07
task: T-039
category: pitfall
status: new
promoted_to:
promoted_in:
---

# Cognito の DcrConfiguration の grant type は OAuthFlowType（`code`）で、RFC 7591 の `authorization_code` ではない。CDK 同梱スキーマには DcrConfiguration が無い

## 事象

ADR-0008 と task.md は、RFC 7591 の語彙で `OpenDcrGrantTypes: [authorization_code]` と書いていた。AWS SDK（C++ の `DcrConfigurationType.h`）の型を見ると、`OpenDcrGrantTypes` / `AuthenticatedGrantTypes` の要素は `OAuthFlowType`（`code` / `implicit` / `client_credentials`）だった。CloudFormation のリソーススキーマ（`describe-type`）では、要素は enum 無しの String で、synth では誤りに気づけない。aws-cdk-lib 2.270 の L1 には `DcrConfiguration` が無いので `addPropertyOverride` で書く。`cdk synth` は CDK 同梱の古い CFN スキーマで検証するので、「Additional properties are not allowed ('DcrConfiguration' was unexpected)」という警告を出す（エラーではない）。手元の @aws-sdk/client-cognito-identity-provider 3.1136 と AWS CLI 2.39 のモデルにも DCR の型は無かった。

## 知見

リリース直後の AWS 機能をプロパティ上書きで書くときは、値の語彙を RFC ではなく SDK の型（言語を問わず最新の SDK ドキュメント）で確かめる。CFN スキーマが String しか言わないときは、デプロイ時に初めて失敗する。synth の「Additional properties」警告は CDK 同梱スキーマの古さによるもので、実際のスキーマは `aws cloudformation describe-type --type RESOURCE --type-name <型>` で確かめる。

## 適用先候補

- .spec/templates/design.md（MCP の OAuth 2.1: DCR の設定値）
- CLAUDE.md
