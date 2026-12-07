# Tasks: mcp-mail-manager

> design.md を AI エージェントが 1 タスクずつ実行できる粒度に分解した実装計画。
> `/sdd develop` はこのファイルの未完了タスクを上から順に実行する。
> すべてのタスクは TDD（Red → Green → Refactor）で進める。

## 進め方の規約

- タスク ID は `T-001` 形式。依存関係は ID で示す。
- 1 タスク = 1 つの検証可能な成果。目安は変更 300 行以内、テスト 1〜5 本。
- タスク完了時にチェックボックスを `[x]` にし、完了日を記入する。
- 設計から外れる必要が出たら、タスクを止めて ADR を起票する。
- 外部境界（IMAP / SMTP / AWS SDK）はインターフェースで抽象化し、ユニットテストではフェイクまたは `aws-sdk-client-mock` を使う。
- 「手動確認」と書かれたタスクは AWS / GitHub / Claude の実環境が必要で、エージェントは手順を整えて人間に依頼する。

## フェーズ 0: 足場

- [x] **T-001: プロジェクト初期化**
  - 目的: TypeScript / vitest / esbuild の土台と npm スクリプト（`test`, `test:smoke`, `build`）を用意する
  - 対応要件: NFR-007
  - 対象ファイル: package.json, tsconfig.json, vitest.config.ts, .gitignore, src/core/.gitkeep, test/unit/smoke.test.ts
  - 最初に書くテスト: `test/unit/smoke.test.ts` で `1 + 1 = 2` を検証するダミーテスト
  - 完了条件: `npm test` が成功する。`npm run test:smoke` が「未実装」ではなく test/smoke ディレクトリを実行する（この時点では 0 件でも可）
  - 依存: なし

- [x] **T-002: CDK 足場と stage コンテキスト**
  - 目的: `cdk deploy --all --context stage=dev|prod` でスタック名 `MailMcp-<stage>` が切り替わる空スタックを作る
  - 対応要件: NFR-003
  - 対象ファイル: infra/bin/app.ts, infra/lib/mail-mcp-stack.ts, cdk.json, test/unit/infra/stack.test.ts
  - 最初に書くテスト: CDK assertions で stage=dev と stage=prod でスタック名が異なり、stage 未指定でエラーになる
  - 完了条件: `npx cdk synth --all --context stage=dev` が成功し、テストが通る
  - 依存: T-001

- [x] **T-003: 正常性テストの足場**
  - 目的: `npm run test:smoke` が `CDK_OUTPUTS_FILE` と `STAGE` を読み、スタック出力を取得できる
  - 対応要件: NFR-006
  - 対象ファイル: test/smoke/outputs.ts, test/smoke/outputs.test.ts
  - 最初に書くテスト: outputs ファイルが無いとき明確なエラーで失敗する / ある場合はスタック `MailMcp-<stage>` の出力オブジェクトを返す
  - 完了条件: ローカルで outputs ファイル（手書き JSON）を与えて実行できる
  - 依存: T-002

- [x] **T-004: CI/CD の有効化（手動確認）**
  - 目的: `.github/workflows/README.md` に従い dev / prod アカウントに OIDC ロールを作り、Repository variables を設定し、develop への push で dev デプロイと main 昇格が動く。3 ワークフローに `npm run build` ステップを追加し（ADR-0005: QEMU / buildx は不要）、OIDC プロバイダとデプロイロール（`iam:CreateServiceLinkedRole` 付き）を CloudFormation で両アカウントに作成し、Repository variables を設定する
  - 対応要件: NFR-003
  - 対象ファイル: .github/workflows/ci.yml, deploy-dev.yml, deploy-prod.yml（build ステップ追加）、infra/bootstrap/github-oidc.yaml（OIDC プロバイダ + デプロイロール）、GitHub / AWS 設定
  - 最初に書くテスト: -（手動確認: deploy-dev が成功し main が更新される）
  - 完了条件: deploy-dev / deploy-prod が green
  - 依存: T-003

## フェーズ 1: コアライブラリ（純粋ロジックと外部境界のラッパ）

- [x] **T-005: メッセージ ID の導出とログの秘匿**
  - 目的: `ids.ts`（Message-ID → 32 桁 hex、無い場合は folder/uidValidity/uid から導出）と `logger.ts`（`password` / `authorization` / `body` / `text` キーを落とす構造化ログ）
  - 対応要件: REQ-001, REQ-052, NFR-008
  - 対象ファイル: src/core/ids.ts, src/core/logger.ts, test/unit/core/ids.test.ts, test/unit/core/logger.test.ts
  - 最初に書くテスト: 同じ Message-ID から同じ id が得られる / Message-ID 無しでフォルダ・UID から導出される / ログ出力に `password` の値が含まれない
  - 完了条件: テスト 4 本が通る
  - 依存: T-001

- [x] **T-006: MIME 解析**
  - 目的: `mime.ts` が生メッセージからヘッダ・テキスト本文（HTML のみならテキスト化）・添付メタ情報を返す
  - 対応要件: REQ-011, REQ-001
  - 対象ファイル: src/core/mime.ts, test/fixtures/*.eml（plain / html-only / attachment / 日本語 ISO-2022-JP）, test/unit/core/mime.test.ts
  - 最初に書くテスト: text/plain フィクスチャで本文が返る / html-only でテキスト化される / 添付付きでファイル名・サイズ・MIME タイプが返り本体は含まれない / ISO-2022-JP の件名が正しくデコードされる
  - 完了条件: テストが通る。`mailparser` を依存に追加
  - 依存: T-005

- [x] **T-007: メッセージ組立（新規・返信・転送）**
  - 目的: `compose.ts` の純粋関数 `buildNew` / `buildReply` / `buildForward` が nodemailer の `Mail.Options` を返す
  - 対応要件: REQ-020, REQ-021, REQ-022
  - 対象ファイル: src/core/compose.ts, test/unit/core/compose.test.ts
  - 最初に書くテスト: 返信で In-Reply-To / References が元 Message-ID を含む / `Re:` が重複しない / 全員返信で自分のアドレスが除かれる / 転送で `Fwd:` と引用本文・添付があった旨が入る / 宛先 0 件・形式不正で例外
  - 完了条件: テスト 5 本が通る。Message-ID は呼出側から渡せる
  - 依存: T-006

- [x] **T-008: 検索条件の組立**
  - 目的: `search.ts` が検索入力（folder / from / to / subject / since / before / unreadOnly / flaggedOnly / limit / cursor）を DynamoDB Query パラメータと部分一致フィルタ関数に変換する
  - 対応要件: REQ-010
  - 対象ファイル: src/core/search.ts, test/unit/core/search.test.ts
  - 最初に書くテスト: 日時未指定で直近 90 日の範囲になる / limit 既定 20・上限 100 / 件名・差出人が大文字小文字を無視した部分一致でフィルタされる / cursor の往復
  - 完了条件: テストが通る
  - 依存: T-005

- [x] **T-009: MailStore（DynamoDB + S3）**
  - 目的: `store.ts` が Message / Folder / SyncState / Scheduled アイテムの読み書きと S3 の生メッセージ Put/Get/Delete を提供する（design.md 4 章のキー設計）
  - 対応要件: REQ-001, REQ-003, REQ-010, REQ-011, NFR-002
  - 対象ファイル: src/core/store.ts, src/core/types.ts, test/unit/core/store.test.ts
  - 最初に書くテスト（`aws-sdk-client-mock`）: putMessage が PK/SK/GSI1/GSI2/ttl を正しく組む / listByDate が GSI2 を降順で Query する / listFolderUids が GSI1 を射影付きで Query する / updateFlags が UpdateItem を発行する / putRaw が `raw/<id>.eml` へ PUT する
  - 完了条件: テスト 5 本が通る
  - 依存: T-005

- [x] **T-010: 設定とシークレット読込（MX からのホスト導出）**
  - 目的: `secrets.ts` が Secrets Manager `mail-mcp/<stage>/mail` の JSON（design.md 5 章。必須は `domain` / `user` / `password`）を型付きで読み、既定値を補い、`imapHost` / `smtpHost` 省略時は `dns.promises.resolveMx(domain)` の優先度最小ホストを使い、ログイン名 `<user>@<domain>` を組み立て、プロセス内でキャッシュする
  - 対応要件: REQ-052
  - 対象ファイル: src/core/secrets.ts, test/unit/core/secrets.test.ts
  - 最初に書くテスト: 必須キー欠落でエラー / `domain` `user` `password` だけの JSON で MX（モック）からホストが導出されログイン名が `user@domain` になる / `imapHost` 指定時は MX を引かない / MX 解決失敗のエラーにパスワードが含まれない / 2 回目の呼出で GetSecretValue と MX 解決が再発行されない
  - 完了条件: テスト 5 本が通る
  - 依存: T-005

- [x] **T-011: ImapSession（imapflow ラッパ）**
  - 目的: `imap.ts` に `ImapSession` インターフェース（listFolders / select / fetchNew / fetchFlags / setFlags / move / append / searchSent）と imapflow 実装を作る。移動は CAPABILITY に MOVE があれば `UID MOVE`、無ければ `UID COPY` + `\Deleted`。EXPUNGE は発行しない
  - 対応要件: REQ-030〜033, REQ-012, REQ-020
  - 対象ファイル: src/core/imap.ts, src/core/imap-fake.ts（テスト用フェイク）, test/unit/core/imap.test.ts, test/unit/core/no-expunge.test.ts
  - 最初に書くテスト: 非対応時（さくら: CAPABILITY に MOVE 無し）に COPY + \Deleted を呼び COPYUID から新 UID を返し EXPUNGE を呼ばない / MOVE 対応時に UID MOVE を呼ぶ / 特殊フォルダを SPECIAL-USE から解決し無ければ設定値（`INBOX.Sent` / `INBOX.Trash`）を使う / ログインのユーザ名にメールアドレス全体を渡す / 静的テスト: `src/` 内に `expunge` を含む呼出が無い
  - 完了条件: テストが通る。`imapflow` を依存に追加
  - 依存: T-010

- [x] **T-012: SmtpSender（nodemailer ラッパ + Sent APPEND）**
  - 目的: `smtp.ts` が Message-ID を採番し、SMTP 送信後に同じ内容を IMAP の Sent フォルダへ APPEND する。SMTP 失敗時は APPEND しない
  - 対応要件: REQ-020
  - 対象ファイル: src/core/smtp.ts, test/unit/core/smtp.test.ts
  - 最初に書くテスト（フェイク transport + フェイク ImapSession）: 送信成功で Sent に同じ Message-ID が APPEND される / SMTP 失敗で APPEND されず例外 / From が設定値固定
  - 完了条件: テスト 3 本が通る。`nodemailer` を依存に追加
  - 依存: T-007, T-011

- [x] **T-013: 予約送信の状態遷移**
  - 目的: `scheduled.ts` が `pending → sending → sent | failed`、`pending → cancelled` を DynamoDB の条件付き更新で行う純粋な遷移関数群を提供する
  - 対応要件: REQ-040〜043
  - 対象ファイル: src/core/scheduled.ts, test/unit/core/scheduled.test.ts
  - 最初に書くテスト: `claimSending` が `status = pending` 条件付きで更新する / 条件失敗時に現在状態を返す / `markSent` / `markFailed` が attempts と error を記録する / 終端状態で ttl（+90 日）が付く
  - 完了条件: テストが通る
  - 依存: T-009

## フェーズ 2: データ層インフラと同期ジョブ

- [x] **T-014: CDK: データ層（DynamoDB / S3 / Secrets Manager）**
  - 目的: `MailTable-<stage>`（GSI1 / GSI2、TTL、PITR、オンデマンド）、生メッセージバケット（SSE-S3、BlockPublicAccess、enforceSSL、365 日ライフサイクル）、`mail-mcp/<stage>/mail` シークレット（プレースホルダ）を定義する
  - 対応要件: NFR-002, NFR-004
  - 対象ファイル: infra/lib/mail-mcp-stack.ts, test/unit/infra/data.test.ts
  - 最初に書くテスト: CDK assertions で TTL 属性 `ttl`、GSI 2 本、S3 のライフサイクル 365 日と BlockPublicAccess、シークレット名
  - 完了条件: テストが通り `cdk synth` が成功する
  - 依存: T-002

- [x] **T-015: 同期: フォルダ列挙と初回判定**
  - 目的: `sync/folders.ts` が全フォルダを列挙し、SyncState の有無 / UIDVALIDITY 変化から「初回（過去 90 日）」「差分」「再取込」を判定し、Folder アイテムの特殊フォルダ属性を保存する
  - 対応要件: REQ-002, REQ-012, REQ-001
  - 対象ファイル: src/sync/folders.ts, test/unit/sync/folders.test.ts
  - 最初に書くテスト: SyncState 無しで初回モードになり SINCE 90 日の検索条件が作られる / UIDVALIDITY 不一致で再取込モード / 一致で lastUid+1 からの差分モード
  - 完了条件: テスト 3 本が通る
  - 依存: T-011, T-009

- [x] **T-016: 同期: 取込フェーズ**
  - 目的: `sync/ingest.ts` が対象 UID を 50 通ずつ取得し（`BODY.PEEK[]`）、S3 と DynamoDB へ保存、50 通ごとに lastUid を進め、時間予算（注入した時計）を超えたら中断する
  - 対応要件: REQ-001, REQ-004
  - 対象ファイル: src/sync/ingest.ts, test/unit/sync/ingest.test.ts
  - 最初に書くテスト: 120 通で 3 バッチに分かれ lastUid が段階的に進む / 同じ Message-ID の再取込で PutItem が同じ PK に上書きされる（重複なし）/ 時間予算超過で中断し、再実行で残りだけ取り込む
  - 完了条件: テスト 3 本が通る
  - 依存: T-015, T-006

- [x] **T-017: 同期: 照合フェーズとフォルダ集計**
  - 目的: `sync/reconcile.ts` がフォルダ内の UID/FLAGS と DynamoDB の既知集合を突き合わせ、フラグ差分を更新し、IMAP に無いメッセージ（他フォルダで再発見されていないもの）を削除し、Folder の total / unread を更新する
  - 対応要件: REQ-003, REQ-012
  - 対象ファイル: src/sync/reconcile.ts, test/unit/sync/reconcile.test.ts
  - 最初に書くテスト: クライアント側で既読になった UID が DynamoDB で seen=true になる / 移動で他フォルダに再登録済みの id は削除されない / 消失した id と \Deleted 付きの id は DynamoDB と S3 から削除される / total・unread が一致する
  - 完了条件: テスト 4 本が通る
  - 依存: T-016

- [x] **T-018: 同期 Lambda ハンドラと CDK（Scheduler rate 15 分）**
  - 目的: `sync/handler.ts` が T-015〜017 を順に実行し、CDK で Lambda（`NodejsFunction`, 512 MB, 15 分, VPC 外）と EventBridge Scheduler の `rate(15 minutes)` を定義する
  - 対応要件: REQ-001, NFR-004
  - 対象ファイル: src/sync/handler.ts, infra/lib/mail-mcp-stack.ts, test/unit/sync/handler.test.ts, test/unit/infra/sync.test.ts
  - 最初に書くテスト: ハンドラが取込未完了なら照合を実行しない / CDK assertions で Scheduler の rate 式、Lambda のロールが S3 Put/Delete と DynamoDB のみを持ち Scheduler 権限を持たない
  - 完了条件: テストが通り、develop への push で dev に同期 Lambda がデプロイされる（Secrets を設定すれば 15 分後に DynamoDB へメールが入る: 手動確認）
  - 依存: T-017, T-014, T-004

## フェーズ 3: MCP サーバと認証

- [x] **T-019: MCP サーバの骨格（ツールなし）**
  - 目的: `mcp/server.ts`（McpServer 構築）と `mcp/main.ts`（`0.0.0.0:8000`、`POST /mcp` ステートレス JSON 応答、`GET /ping`）を作る
  - 対応要件: REQ-050
  - 対象ファイル: src/mcp/server.ts, src/mcp/main.ts, test/unit/mcp/server.test.ts
  - 最初に書くテスト: プロセス内で起動し SDK のクライアントから `initialize` と `tools/list`（空）が成功する / `Mcp-Session-Id` ヘッダ付きの要求が拒否されない / `GET /mcp` が 405
  - 完了条件: テスト 3 本が通る。`@modelcontextprotocol/sdk`, `zod` を依存に追加
  - 依存: T-001

- [x] **T-020: ツール: list_folders / search_messages / get_message**
  - 目的: 閲覧系 3 ツールを zod スキーマ付きで登録し、MailStore と mime.ts を使って応答する
  - 対応要件: REQ-010, REQ-011, REQ-012
  - 対象ファイル: src/mcp/tools/list_folders.ts, search_messages.ts, get_message.ts, test/unit/mcp/tools-read.test.ts
  - 最初に書くテスト: 検索結果に本文が含まれない / 0 件で空一覧 / get_message が存在しない id で `isError` / html-only メールがテキストで返る
  - 完了条件: テスト 4 本が通る
  - 依存: T-019, T-008, T-009, T-006

- [x] **T-021: ツール: send_message / reply_message / forward_message**
  - 目的: 送信系 3 ツールを登録し、compose.ts と SmtpSender で送信する
  - 対応要件: REQ-020, REQ-021, REQ-022
  - 対象ファイル: src/mcp/tools/send_message.ts, reply_message.ts, forward_message.ts, test/unit/mcp/tools-send.test.ts
  - 最初に書くテスト: 宛先不正で送信されず `isError` / 返信元 id が無ければ `isError` / 成功時に messageId が返り Sent への APPEND が呼ばれる
  - 完了条件: テスト 3 本が通る
  - 依存: T-020, T-012

- [x] **T-022: ツール: set_read / set_flagged / move_message / trash_message**
  - 目的: 整理系 4 ツールを登録し、「IMAP 成功 → DynamoDB 更新」の順序を守る
  - 対応要件: REQ-030〜033
  - 対象ファイル: src/mcp/tools/set_read.ts, set_flagged.ts, move_message.ts, trash_message.ts, test/unit/mcp/tools-organize.test.ts
  - 最初に書くテスト: IMAP 失敗時に DynamoDB が更新されず `isError` / 移動先不存在で変更なし / trash_message が Trash フォルダへの move を呼ぶ / 移動後に folder と uid が更新される
  - 完了条件: テスト 4 本が通る
  - 依存: T-020, T-011

- [x] **T-023: ツール: schedule_message / list_scheduled_messages / cancel_scheduled_message**
  - 目的: 予約系 3 ツールを登録し、DynamoDB へ `pending` を書いてから EventBridge Scheduler に `at(<日時>)` の一回限りスケジュールを作る。登録失敗時は `pending` を消す
  - 対応要件: REQ-040, REQ-041
  - 対象ファイル: src/mcp/tools/schedule_message.ts, list_scheduled_messages.ts, cancel_scheduled_message.ts, src/core/scheduler.ts, test/unit/mcp/tools-schedule.test.ts
  - 最初に書くテスト: 過去日時 / 1 年超で `isError` / Scheduler の CreateSchedule 失敗で DynamoDB の予約が削除される / pending 以外の取消で `isError` / 取消で DeleteSchedule が呼ばれ状態が cancelled になる
  - 完了条件: テスト 4 本が通る。`@aws-sdk/client-scheduler` を依存に追加
  - 依存: T-020, T-013

- [x] **T-024: コンテナ化（Dockerfile + esbuild バンドル）**
  - 目的: `npm run build` が `dist/mcp/main.js` を生成し、`docker/Dockerfile`（node:22-slim, ARM64。`dist/mcp/main.js` をコピーするだけ）でイメージが動く。ビルドコンテキストはリポジトリルートで `.dockerignore` により `dist/mcp` と `docker/` に限定する
  - 対応要件: REQ-050
  - 対象ファイル: docker/Dockerfile, .dockerignore, build.mjs（esbuild）, package.json, test/unit/build.test.ts
  - 最初に書くテスト: build 後に `dist/mcp/main.js` が存在し、`node dist/mcp/main.js` を子プロセスで起動して `GET /ping` が 200 を返す
  - 完了条件: テストが通り、ローカルで `npm run build && docker build -f docker/Dockerfile .`（ホストのアーキテクチャ）と `docker run -p 8000:8000` の後 `tools/list` が返る（ARM64 ビルドは ADR-0005 によりデプロイ時に CodeBuild が行う）
  - 依存: T-023

- [x] **T-025: CDK: Cognito（User Pool / ドメイン / アプリクライアント / 正常性テスト用ユーザ）**
  - 目的: セルフサインアップ無効の User Pool、Managed Login ドメイン、公開アプリクライアント（Authorization Code + PKCE、コールバック `http://localhost:8765/callback` と `https://claude.ai/api/mcp/auth_callback`、`USER_PASSWORD_AUTH` 許可）、`AwsCustomResource` で smoke ユーザを作成し Secrets Manager `mail-mcp/<stage>/smoke-user` に生成パスワードを保存する
  - 対応要件: REQ-051, NFR-006
  - 対象ファイル: infra/lib/mail-mcp-stack.ts, test/unit/infra/cognito.test.ts
  - 最初に書くテスト: CDK assertions で `AllowAdminCreateUserOnly` / 2 つのコールバック URL / GenerateSecret=false / smoke-user シークレットの存在
  - 完了条件: テストが通り `cdk synth` が成功する。Outputs に `UserPoolId`, `UserPoolClientId`, `CognitoDomain`, `SmokeUserSecretArn`
  - 依存: T-014

- [x] **T-026: CDK: AgentCore Runtime**
  - 目的: `aws_bedrockagentcore.Runtime`（`@cdklabs/deploy-time-build` の `ContainerImageBuild`（`directory: '.'`, `file: 'docker/Dockerfile'`, `platform: LINUX_ARM64`）でデプロイ時に CodeBuild がビルドしたイメージを `AgentRuntimeArtifact.fromEcrRepository(image.repository, image.imageTag)` で渡す（ADR-0005）、`ProtocolType.MCP`、`RuntimeAuthorizerConfiguration.usingJWT(<Cognito discovery URL>, [<client id>])`、PUBLIC ネットワーク、環境変数 `STAGE` / `TABLE_NAME` / `BUCKET_NAME` / `MAIL_SECRET_ARN` / `SCHEDULE_GROUP`、idle timeout 5 分、実行ロールに DynamoDB R/W・S3 Get・Secrets Get・Scheduler Create/Delete・PassRole）を定義する
  - 対応要件: REQ-050, REQ-051, NFR-004
  - 対象ファイル: infra/lib/mail-mcp-stack.ts, test/unit/infra/agentcore.test.ts
  - 最初に書くテスト: CDK assertions で protocol MCP、discovery URL が User Pool を指す、allowedClients にアプリクライアント ID、実行ロールが S3 Put を持たない、CodeBuild プロジェクトが ARM 環境である
  - 完了条件: テストが通り、develop への push で dev に Runtime がデプロイされ、Cognito の smoke ユーザのトークンで AgentCore 呼出 URL の `tools/list` が成功する（手動確認）。Outputs に `AgentRuntimeArn`
  - 依存: T-024, T-025, T-004

- [x] **T-027: CDK: CloudFront façade と CloudFront Functions**
  - 目的: `infra/functions/viewer-request.js`（well-known 2 本の応答、`/mcp` の URI 書換と `qualifier=DEFAULT` 付与、その他 404）と `viewer-response.js`（401 の `WWW-Authenticate` 上書き）を作り、CloudFront ディストリビューション（オリジン = AgentCore エンドポイント、CachingDisabled、AllViewerExceptHostHeader、許可メソッド ALL）に関連付ける。プレースホルダは synth 時に置換する
  - 対応要件: REQ-051, REQ-050
  - 対象ファイル: infra/functions/viewer-request.js, infra/functions/viewer-response.js, infra/lib/mail-mcp-stack.ts, test/unit/infra/functions.test.ts, test/unit/infra/cloudfront.test.ts
  - 最初に書くテスト: 関数を直接呼び、PRM の `resource` が `<façade>/mcp` / AS メタデータに `code_challenge_methods_supported: ["S256"]` と Cognito の endpoint / `/mcp` の URI が `/runtimes/<encoded ARN>/invocations` に書き換わる / 401 で WWW-Authenticate が上書きされ 200 では変わらない。CDK assertions で 2 関数の関連付けとオリジンドメイン
  - 完了条件: テスト 5 本が通る。Outputs に `McpUrl`（`https://<distribution>.cloudfront.net/mcp`）。dev で well-known 2 本が 200 を返す（手動確認）
  - 依存: T-026

- [x] **T-028: 正常性テスト本体**
  - 目的: `test/smoke/` が Secrets Manager の smoke-user で `InitiateAuth (USER_PASSWORD_AUTH)` のトークンを取り、design.md 9 章のユースケース（無トークン 401 + WWW-Authenticate、well-known 2 本、`initialize` / `tools/list` = 13 ツール、`list_folders` → `search_messages` → `get_message`、`schedule_message`（11 か月後・宛先自分）→ `list_scheduled_messages` → `cancel_scheduled_message`、各呼出の応答時間）を実行する
  - 対応要件: NFR-005, NFR-006, REQ-050, REQ-051
  - 対象ファイル: test/smoke/auth.ts, test/smoke/mcp-client.ts, test/smoke/*.smoke.test.ts
  - 最初に書くテスト: 無トークンで 401 と façade の PRM を指す WWW-Authenticate が返る
  - 完了条件: deploy-dev の正常性テストが green になり main が更新される
  - 依存: T-027, T-003

- [x] **T-029: 認証 E2E（Claude Code からの接続、手動確認）**
  - 目的: `claude mcp add --transport http --client-id <UserPoolClientId> --callback-port 8765 mail <McpUrl>` でブラウザログインが完了し `tools/list` が見えることを確認する。失敗した場合は ADR-0004 を Superseded にして DCR シム案の ADR を起票する
  - 対応要件: REQ-051, REQ-050
  - 対象ファイル: README.md（登録手順）、必要なら .spec/adr/0005-*.md
  - 最初に書くテスト: -（手動確認）
  - 完了条件: Claude Code から `list_folders` が実行できる。手順が README に書かれている
  - 依存: T-028

## フェーズ 4: 予約送信の実行系

- [x] **T-030: scheduled-send Lambda ハンドラ**
  - 目的: `scheduled-send/handler.ts` が `{ scheduleId }` を受け、`claimSending` → SMTP 送信 → Sent APPEND → `markSent`。`sending` で再発火した場合は Sent を Message-ID で検索し、あれば `sent`、無ければ `failed(unknown-delivery)`。SMTP 例外は attempts を加算して再スロー、3 回目で `failed`。`failed` 遷移時に EMF メトリクス `ScheduledSendFailed` を出力
  - 対応要件: REQ-042, REQ-043, NFR-008
  - 対象ファイル: src/scheduled-send/handler.ts, test/unit/scheduled-send/handler.test.ts
  - 最初に書くテスト: 同一 scheduleId の同時 2 発火で SMTP 送信が 1 回 / `sending` で再発火し Sent に無ければ再送せず failed / cancelled では何もしない / 3 回目の失敗で failed とメトリクス出力
  - 完了条件: テスト 4 本が通る
  - 依存: T-013, T-012

- [x] **T-031: CDK: scheduled-send Lambda・Scheduler グループ・アラーム**
  - 目的: scheduled-send Lambda（ロールは DynamoDB の Scheduled アイテムと Secrets のみ、S3 なし）、Scheduler のスケジュールグループ `mail-mcp-<stage>` とターゲット起動ロール（再試行 3 回）、メトリクス `ScheduledSendFailed` のアラームと SNS トピック（メール購読先は context `alarmEmail`）を定義する
  - 対応要件: REQ-042, NFR-004, NFR-008
  - 対象ファイル: infra/lib/mail-mcp-stack.ts, test/unit/infra/scheduled-send.test.ts
  - 最初に書くテスト: CDK assertions でアラームの存在とメトリクス名、Lambda ロールに S3 権限が無い、mcp-server 実行ロールの PassRole がターゲット起動ロールに限定されている
  - 完了条件: テストが通り、dev で `schedule_message`（2 分後・宛先自分）→ 実際に届き Sent にも残る（手動確認）
  - 依存: T-030, T-026

## フェーズ 5: 仕上げ

- [x] **T-032: README と運用手順**
  - 目的: デプロイ後の一回限りの手順（Secrets の値設定、Cognito 開発者ユーザ作成、Claude Code / Desktop への登録、アラームメールの購読確認）、ローカル開発（コンテナ起動、MCP Inspector）、コスト上限の目安を README に書く
  - 対応要件: NFR-001, NFR-006
  - 対象ファイル: README.md
  - 最初に書くテスト: -（ドキュメント。手順どおりに新しい環境で接続できることを手動確認）
  - 完了条件: README の手順だけで prod への登録が完了する
  - 依存: T-029, T-031

## フェーズ 6: 同期の読み取り専用化（ADR-0007）

- [x] **T-033: ImapSession の読み取り専用モード**
  - 目的: `openImapSession(config, { readOnly: true })` で作ったセッションが、全フォルダを `mailboxOpen(path, { readOnly: true })`（= `EXAMINE`）で開く。`ImapSessionFactory` の型に省略可能な第 2 引数 `{ readOnly?: boolean }` を足す。既定（オプション無し）は従来どおり `SELECT`
  - 対応要件: REQ-005
  - 対象ファイル: src/core/imap.ts, test/unit/core/imap.test.ts
  - 最初に書くテスト: `readOnly: true` の `ImapFlowSession` で `select` / `searchUids` / `fetchMessages` / `fetchFlags` を呼ぶと、`mailboxOpen` がすべて `{ readOnly: true }` 付きで呼ばれる / 既定のセッションでは `mailboxOpen` に `readOnly` が付かない（MCP ツール・scheduled-send の挙動を変えない）。本文を `BODY.PEEK[]` で取ること（`fetchAll` のクエリが `source: true`）は既存テストが固定している
  - 完了条件: 新規テスト 2 本と既存テストが通る
  - 依存: なし（T-011 は完了済み）

- [x] **T-034: 同期ジョブを読み取り専用セッションで実行する**
  - 目的: `runSync` が `deps.openImap(config, { readOnly: true })` でセッションを開く（design.md 3.2）
  - 対応要件: REQ-005, REQ-001, REQ-003
  - 対象ファイル: src/sync/handler.ts, test/unit/sync/handler.test.ts
  - 最初に書くテスト: `runSync` が `openImap` を `{ readOnly: true }` で呼ぶ / `FakeImapSession` で次を 2 回続けて実行しても、`calls` に `setFlags` / `move` / `append` が 1 件も現れない: 初回取込、差分取込、照合（既読の変化・消失・`\Deleted` 付きを含む）
  - 完了条件: テスト 2 本が通り、develop への push で dev にデプロイされ、正常性テストを通過して main（prod）へ昇格する
  - 依存: T-033

- [x] **T-035: 実機確認（手動確認）: 同期の前後で新着数・未読数が変わらない**
  - 目的: `scripts/mailbox-status.ts` を作る。stage のシークレットで IMAP に接続し、フォルダを開かない `STATUS INBOX (MESSAGES RECENT UNSEEN)` の結果を `{ messages, recent, unseen }` の JSON で出力する。認証情報は出力しない。実行は `AWS_PROFILE=mail-manager_<stage> npx tsx scripts/mailbox-status.ts <stage>`。これを使い、design.md 9 章の「実機確認」の手順で、prod へのデプロイ後に確認する。エージェントはスクリプトと手順を整え、テストメールの送信と Lambda の手動起動は人間に依頼する
  - 対応要件: REQ-005, REQ-052
  - 対象ファイル: scripts/mailbox-status.ts, test/unit/scripts/mailbox-status.test.ts, .spec/design.md, .spec/requirements.md, .spec/specify.md
  - 最初に書くテスト: imapflow をモックし、出力が `messages` / `recent` / `unseen` の 3 キーだけで、パスワードを含まない / 呼ぶのは `status` だけで、`mailboxOpen` を呼ばない / `status` が false（imapflow は失敗を例外ではなく false で返す）なら 0 件を出さずに例外にする
  - 完了条件: テストが通る。実機確認で同期の前後の `recent` / `unseen` が一致する。対照測定で変化が無いのに同期の後だけ減ることが再現した場合は、design.md 1 章の「さくらのメールボックスの制約」に「Courier は `EXAMINE` でも新着状態を消費する」と追記する。どちらの場合も、requirements.md 4 章と specify.md 9 章の未決事項に結果を記入して閉じる
  - 依存: T-034（prod への昇格後）

## フェーズ 7: 不具合修正（/sdd upgrade v1 のレビューで発見）

- [ ] **T-036: imapflow が返す false を失敗として扱う**
  - 目的: design.md 3.4 の規則（imapflow は一部の失敗を例外ではなく `false` で返す）に `ImapFlowSession` を合わせる。`setFlags` は `messageFlagsAdd` / `messageFlagsRemove` の `false` を無視して成功を返しており、REQ-030 / REQ-033 の「IMAP 更新失敗時は DynamoDB を変更せずエラー」に反する。`move` の `\Deleted` 付与（MOVE 非対応時）も同様。`searchUids` は `search` の `false` を `[]` にするので、初回同期が 0 件のまま完了扱いになりうる。`searchSent` は `false` を「Sent に無い」と読み、予約送信を誤って `failed(unknown-delivery)` にしうる
  - 対応要件: REQ-030, REQ-031, REQ-033, REQ-001, REQ-043
  - 対象ファイル: src/core/imap.ts, test/unit/core/imap.test.ts
  - 最初に書くテスト: `messageFlagsAdd` が false を返すと `setFlags` が例外になる / MOVE 非対応時に `\Deleted` の付与が false なら `move` が例外になる（COPY 済みであることをメッセージに含める）/ `search` が false なら `searchUids` と `searchSent` が例外になる（imap.test.ts の `false → []` の期待を改める）
  - 完了条件: テスト 3 本が通り、整理ツールのテスト（tools-organize）で IMAP 失敗時に DynamoDB が変わらないことが既存テストのとおり保たれる
  - 依存: なし

- [x] **T-037: 検索の日時範囲と差出人・宛先のプレースホルダ衝突を直す**
  - 目的: `buildQuery` が、日時範囲の KeyCondition（`BETWEEN :from AND :to`）と、差出人・宛先の FilterExpression（`contains(fromLower, :from)` / `contains(toLower, :to)`）で同じプレースホルダを共用している。`from` を指定すると日時の下限が差出人の文字列になり、ValidationException か 0 件になる。`to` を指定すると `before` が効かない。日時のプレースホルダ名を分ける
  - 対応要件: REQ-010
  - 対象ファイル: src/core/search.ts, test/unit/core/search.test.ts
  - 最初に書くテスト（再現）: `from` と `to` を指定しても、BETWEEN の値が since / before の ISO 文字列のままで、フィルタの値が小文字化した差出人・宛先になる（search.test.ts の、壊れた値を固定している期待を改める）
  - 完了条件: テストが通り、prod で `search_messages` に `from` を指定して結果が返る（手動確認）
  - 依存: なし

## フェーズ 8: Cognito ネイティブの発見フローと DCR（ADR-0008、Issue #14）

- [x] **T-038: Pre token generation でリダイレクト先の許可リストを強制する**
  - 目的: `src/pre-token/handler.ts` を作る（design.md 3.1b）。V2_0 イベントの `userPoolId` と `callerContext.clientId` で `DescribeUserPoolClient` を呼び（結果はクライアント ID ごとにプロセス内でキャッシュ）、`CallbackURLs` がすべて許可リストに一致すれば、アクセストークンに `mcp_client_allowed: "true"` を足して返す。1 つでも外れれば例外にしてトークンを発行させない
  - 対応要件: REQ-053, REQ-051
  - 対象ファイル: src/pre-token/handler.ts, test/unit/pre-token/handler.test.ts
  - 最初に書くテスト: 許可リスト内のコールバックだけ（`http://localhost:8765/callback`、`http://localhost/callback`、`http://127.0.0.1:53682/cb`、`https://claude.ai/api/mcp/auth_callback`）のクライアントでクレームが付く / `https://evil.example/cb` を 1 つでも含むと例外 / `http://localhost.evil.example/cb`、`https://claude.ai/api/mcp/auth_callback/x`、`http://claude.ai/api/mcp/auth_callback` は不許可 / コールバックが無いクライアントはクレームが付く / 同じクライアントの 2 回目は `DescribeUserPoolClient` を呼ばない
  - 完了条件: テストが通る
  - 依存: なし

- [x] **T-039: ユーザプールに DCR と Pre token generation トリガーを設定する**
  - 目的: UserPool に `featurePlan: ESSENTIALS` を明示し、`DcrConfiguration`（`EnableStatus: Enabled`、`OpenDcrEnabled: true`、`OpenDcrGrantTypes: [code]`（認可コードフロー。値は `OAuthFlowType`）、`AuthenticatedGrantTypes: []`、`AllowedScopes` なし）を `addPropertyOverride` で設定する。T-038 の関数を `NodejsFunction`（ARM64、Node.js 22）で作り、`addTrigger(PRE_TOKEN_GENERATION_CONFIG, fn, LambdaVersion.V2_0)` で関連付ける。関数ロールには `cognito-idp:DescribeUserPoolClient`（リソースは `userpool/*`。プール ARN を参照すると循環するため）だけを付ける
  - 対応要件: REQ-053, NFR-004
  - 対象ファイル: infra/lib/mail-mcp-stack.ts, test/unit/infra/cognito.test.ts
  - 最初に書くテスト: CDK assertions で、`UserPoolTier` が `ESSENTIALS` / `DcrConfiguration` が上の値 / `LambdaConfig.PreTokenGenerationConfig.LambdaVersion` が `V2_0` / 関数ロールの許可が `cognito-idp:DescribeUserPoolClient` だけ
  - 完了条件: テストが通り、`cdk synth --context stage=dev` が成功する
  - 依存: T-038

- [x] **T-040: façade を撤去し、AgentCore Runtime を直接公開する**
  - 目的: CloudFront の Distribution と CloudFront Function、`infra/functions/viewer-request.js` を削除する。AgentCore の認可を `RuntimeAuthorizerConfiguration.usingJWT(<Cognito discovery URL>, undefined, undefined, undefined, [RuntimeCustomClaim.withStringValue('mcp_client_allowed', 'true')])` にする。リソースサーバの識別子と CDK 出力 `McpUrl` を、呼出 URL `https://bedrock-agentcore.<region>.amazonaws.com/runtimes/<URL エンコード ARN>/invocations?qualifier=DEFAULT` にする（ARN は `arn%3A<partition>%3Abedrock-agentcore%3A<region>%3A<account>%3Aruntime%2F<agentRuntimeId>` を `Fn::Join` で組み立てる）
  - 対応要件: REQ-050, REQ-051
  - 対象ファイル: infra/lib/mail-mcp-stack.ts, infra/functions/viewer-request.js（削除）, test/unit/infra/cloudfront.test.ts（削除）, test/unit/infra/functions.test.ts（削除）, test/unit/infra/agentcore.test.ts, test/unit/infra/cognito.test.ts
  - 最初に書くテスト: CDK assertions で、`AWS::CloudFront::*` が 0 個 / Runtime の `CustomJWTAuthorizer` に `AllowedClients` が無く、`CustomClaims` が `mcp_client_allowed` の `EQUALS "true"` 1 つ / リソースサーバの識別子と `McpUrl` 出力が同じ呼出 URL
  - 完了条件: テストが通り、`cdk synth --context stage=dev` が成功する
  - 依存: T-039

- [x] **T-041: 正常性テストを直接公開の形に合わせる**
  - 目的: REQ-051 の正常性テストを、AgentCore と Cognito の発見フローに合わせる（design.md 9 章）。トークン無しの `POST <McpUrl>` が 401 で、`WWW-Authenticate` の `resource_metadata` が指す PRM の `resource` が `McpUrl`、`authorization_servers` が Cognito の issuer / issuer の `openid-configuration` に `S256` と `registration_endpoint` がある。ツール呼出は従来どおり smoke ユーザのトークンで行う（T-038 のトリガーがクレームを付ける）
  - 対応要件: REQ-051, REQ-053, NFR-006
  - 対象ファイル: test/smoke/mcp.smoke.test.ts, test/smoke/mcp-client.ts
  - 最初に書くテスト: 上の正常性テスト。デプロイ前の dev（façade）に対して失敗することを確かめる
  - 完了条件: T-043 のデプロイ後の dev で正常性テストが通る
  - 依存: T-040

- [x] **T-042: ドキュメントを直接公開と DCR に合わせる**
  - 目的: README（仕組み、Claude への登録は URL だけ、DCR クライアントの棚卸し、許可リストにない Web 型クライアントの扱い、トラブルシューティング）、SECURITY.md、`docs/architecture.drawio` / `.svg`、`.spec/templates/design.md`（Cognito の well-known を補う記述）を改める
  - 対応要件: NFR-004
  - 対象ファイル: README.md, SECURITY.md, docs/architecture.drawio, docs/architecture.svg, .spec/templates/design.md
  - 最初に書くテスト: -（文書）
  - 完了条件: façade・`--client-id`・`--callback-port` の記述が残っていない（`grep` で確認）
  - 依存: T-040

- [x] **T-043: dev での検証（一部手動確認）**
  - 目的: 作業ブランチを手元から dev にデプロイし（`npx cdk deploy --all --context stage=dev --profile mail-manager_dev --outputs-file cdk-outputs.json`。`develop` への push は prod まで進むので使わない）、正常性テストを通す。続けて CLI で許可リストを確かめる: open registration で `https://evil.example/cb` のクライアントと `http://localhost/callback` のクライアントを登録し、管理者 API でそれぞれに `ALLOW_USER_PASSWORD_AUTH` を足して smoke ユーザで `InitiateAuth` する。前者はトリガーが拒否し、後者はトークンに `mcp_client_allowed` が付くことを確かめ、作ったクライアントを削除する。最後に、Claude Code（`claude mcp add --transport http mail-dev <McpUrl>`、client ID なし）と claude.ai のカスタムコネクタで、DCR → ログイン → `tools/list` が通ることを人間が確認する
  - 対応要件: REQ-050, REQ-051, REQ-053
  - 対象ファイル: -（dev 環境）
  - 最初に書くテスト: -（T-041 の正常性テスト）
  - 完了条件: 正常性テストが通る / 拒否と許可の両方を CLI で確認 / 人間が Claude Code と claude.ai で接続を確認。リソースサーバ識別子・`resource` 付きの認可コードフロー・DCR のいずれかが通らない場合は、ADR-0008 の選択肢 C に切り替えて ADR を改める
  - 依存: T-041, T-042

## 完了ログ

| タスク | 完了日 | 備考 |
|--------|--------|------|
| T-001 | 2026-09-19 | 依存パッケージは後続タスク分も一括で導入（typescript は 5.x に固定、@types/node は 22 に固定）。`build.mjs` は T-024 で作成。ADR-0005（deploy-time-build 採用）を起票し design.md / T-004 / T-024 / T-026 を同期 |
| T-002 | 2026-09-19 | `resolveStage(app)` を stack ファイルから export。env は region 固定・account は CDK_DEFAULT_ACCOUNT。`cdk synth --all` は CLI 2.1142 で `--all` が無視されるが成功する |
| T-003 | 2026-09-19 | `loadOutputs(env)` は環境変数を注入可能。テストは test/smoke 配下（smoke 実行時にも走るが AWS 不要） |
| T-005 | 2026-09-19 | ids 4 本 + logger 3 本。`redact` は `raw` キーも秘匿対象に追加 |
| T-006 | 2026-09-19 | テスト 5 本。html-only は mailparser が自動で html-to-text 変換する。ISO-2022-JP フィクスチャは encoding-japanese で生成 |
| T-007 | 2026-09-19 | テスト 11 本。`newMessageId(domain)` を compose.ts に置き、smtp / ツールが共用する |
| T-008 | 2026-09-19 | テスト 8 本。大小無視の部分一致は保存時に小文字化した `subjectLower` / `fromLower` / `toLower` に対する `contains` で実現 |
| T-010 | 2026-09-19 | テスト 6 本。`loadMailConfig({ secretId?, client?, resolveMx? })` + `resetMailConfigCache()` |
| T-014 | 2026-09-19 | テスト 6 本。RemovalPolicy は prod=RETAIN / dev=DESTROY（design.md 4 章に追記）。infra テストは `beforeAll` で 1 回だけ synth（autoDeleteObjects のアセットステージングが遅いため） |
| T-019 | 2026-09-19 | テスト 3 本。SDK 1.30 はツール 0 個だと tools/list が -32601 になるためテストは echo ツールを 1 つ登録して検証。`createMcpServer(register?)` / `createHttpServer(register?)` |
| T-009 | 2026-09-19 | テスト 14 本。Folder アイテムにも GSI2（`FOLDER` / name）を付け `listFolders` を Query で実装（design.md 4 章に追記）。DocumentClient は `removeUndefinedValues` |
| T-011 | 2026-09-19 | テスト 12 本 + 静的テスト 1 本。imapflow の `messageMove` は MOVE 非対応時に EXPUNGE するため自前で COPY + \Deleted。`n:*` の結果は `uid >= n` でフィルタ。SPECIAL-USE は `specialUseSource !== 'name'` のみ採用 |
| T-013 | 2026-09-19 | テスト 9 本。条件失敗時の現在状態は再 Get で取得（lib-dynamodb は `ConditionalCheckFailedException.Item` を unmarshall しないため） |
| T-015 | 2026-09-19 | テスト 5 本。初回の途中終了は `uidFrom` 付き initial として再開 |
| T-016 | 2026-09-19 | テスト 5 本。`\\Deleted` 付きはスキップ。時間予算は `clock.remainingMs() < 60 秒` で中断 |
| T-017 | 2026-09-19 | テスト 5 本。削除前に `getMessage` で所属を再確認（GSI1 の結果整合性対策） |
| T-020 | 2026-09-19 | テスト 7 本。nextCursor は `queryMessages` がキーを剥がすため `keys.*` で最後の項目のキーを復元 |
| T-022 | 2026-09-19 | テスト 7 本。共通処理は `src/mcp/tools/organize.ts`。DynamoDB 更新は IMAP 成功直後（セッション内） |
| T-023 | 2026-09-19 | テスト 9 本。`EventBridgeSendScheduler`（at() 式、ActionAfterCompletion=DELETE、再試行 3 回）。宛先検証は `buildNew` を呼ぶだけ |
| T-004 | 2026-09-19 | OIDC ロールは `infra/bootstrap/github-oidc.yaml` で作成（sub は environment 付き・数値 ID 付き形式も許可、smoke-user シークレット読取を付与）。deploy-dev → main 昇格 → deploy-prod が green（run 35429068598） |
| T-012 | 2026-09-19 | テスト 4 本。`SendError.phase` で SMTP 失敗（未送信）と APPEND 失敗（送信済み）を区別 |
| T-021 | 2026-09-19 | テスト 6 本。共通処理は `src/mcp/tools/sending.ts` |
| T-030 | 2026-09-19 | テスト 7 本。同時重複発火は `updatedAt` が 5 分以内の `sending` を「進行中」とみなし何もしない（design.md 3.3 に追記）。SMTP 失敗は `releaseToPending` で pending に戻して再スロー、3 回目で failed |
| T-024 | 2026-09-19 | ビルドテストは `dist/mcp/main.js` を子プロセス起動し tools/list が 13 ツールを返すことを確認。ローカルで `docker build`（amd64, 81 MB）→ `docker run` → /ping 200・tools 13 を確認。ベースイメージは Docker Hub のレート制限を避け `public.ecr.aws/docker/library/node:22-slim` |
| T-018 | 2026-09-19 | ハンドラテスト 3 本 + CDK assertions 3 本。構成は `infra/lib/sync-job.ts`（Scheduler L2 `Schedule` + `LambdaInvoke`、起動ロールは scheduled-send と共用）。dev で確認済み: Secrets 投入後の初回同期で実メールボックスから 3 通が DynamoDB / S3 に入り、Folder の total / unread / lastSyncAt が 15 分周期で更新される |
| T-025 | 2026-09-19 | テスト 5 本。`signInAliases` は username + email（smoke ユーザ名 `smoke` のため）。新 Managed Login には `CfnManagedLoginBranding` が必須。`AdminSetUserPassword` は動的参照でパスワードを渡し `Logging.withDataHidden()` |
| T-026 | 2026-09-19 | テスト 5 本。`RuntimeAuthorizerConfiguration.usingCognito(userPool, [client])`、`AgentRuntimeArtifact.fromEcrRepository(image.repository, image.imageTag)`。`ContainerImageBuild` は `ignoreMode: IgnoreMode.DOCKER` 必須（GLOB だと `.env` 等が入る）。Scheduler グループと起動ロールもここで作成。dev で確認済み: smoke ユーザのトークンで façade 経由の tools/list が 13 ツールを返す（initialize 1.6 秒、各ツール 0.4 秒） |
| T-027 | 2026-09-19 | 関数テスト 7 本 + CDK 3 本。façade 自身の URL は Host ヘッダから実行時に組み立てる。dev 実機で CloudFront がオリジンの 401 に viewer-response を呼ばない（`x-cache: Error from cloudfront`）と判明し、viewer-response を廃止して viewer-request がトークン無し / 期限切れを判定して 401 を返す方式に変更（テスト 9 本 + CDK 3 本）。well-known 2 本は dev で 200 を確認 |
| T-031 | 2026-09-19 | テスト 5 本。構成は `infra/lib/scheduled-send.ts`（タイムアウト 5 分、DynamoDB は `LeadingKeys = SCHED#*` に限定、S3 なし）。SNS 宛先は context `alarmEmail`（cdk.json）。実送信の手動確認は deploy-dev 後 |
| T-032 | 2026-09-19 | README にセットアップ（bootstrap / OIDC / Repository variables）、デプロイ、デプロイ後の一回限りの手順（Secrets、Cognito ユーザ `developer`、Claude 登録、アラーム購読）、ローカル開発、コスト、運用メモを記載。「README の手順だけで prod へ登録できる」の実地確認は人間が行う |
| T-028 | 2026-09-19 | smoke 5 本 + outputs 4 本。deploy-dev（run 35431240064）で green になり main へ昇格。宛先は `smoke-test@example.invalid`（メール設定を読まないため）。判明した 2 件（動的参照が custom resource で解決されない / viewer-response がオリジンの 401 で呼ばれない）は L-0017 / L-0018 |
| ADR-0006 | 2026-09-19 | id = sha256(Message-ID + folder)。移動は新レコード作成 → 旧レコード削除（s3Key は共有、MCP ロールは S3 に書かない）。照合の生メッセージ削除は s3Key で行う。`updateLocation` / `deleteRaw(id)` は削除。テスト 181 本 |
| lastSyncAt 追加 | 2026-09-19 | REQ-012 を更新し、`list_folders` の応答に同期時刻 `lastSyncAt` を追加（件数がスナップショットであることをモデルが説明できるように）。テスト 1 本更新 |
| 実機テスト修正 | 2026-09-19 | Claude Desktop での手順 1〜6（2026-09-19）で判明した不具合 3 件を TDD で修正: 自分→自分のメールへの返信で宛先が空になる（REQ-021 どおり元 From へ）/ 存在しないフォルダへの移動が「uid not found」になる（imapflow が false を返すため移動先の存在確認を追加）/ タグ無し text/html のみのメールで本文が空（html-to-text で変換）。設計上の制約 2 件（同一 Message-ID の複数フォルダ、list_folders の件数は 15 分周期の同期スナップショット）はユーザ判断待ち |
| T-029 | 2026-09-19 | Claude Desktop（claude.ai カスタムコネクタ、client ID 入力、シークレット無し）で prod に接続できることを人間が確認。初回は Cognito が `resource` を拒否して失敗し、リソースサーバ登録（ADR-0004 訂正、L-0020）で解消。Claude Code（`--callback-port 8765`）はブラウザのあるマシンで別途確認 |
| T-033 | 2026-10-31 | テスト 3 本（readOnly で全メソッドが EXAMINE / 既定は SELECT のまま / `openImapSession` が readOnly を渡す）。`fakeClient.mailboxOpen` が第 1 引数しか記録せず Red が実装後も残ったため、全引数を記録するよう修正（L-0024）。レビューで ADR-0007・design.md 3.4 の「EXAMINE でサーバが STORE を拒否する」は誤りと判明し訂正（imapflow は黙って捨てる。COPY は禁止されない。L-0025）。全 32 ファイル / 189 テスト通過 |
| T-034 | 2026-10-31 | テスト 2 本（`openImap` を `{ readOnly: true }` で呼ぶ / 2 回の同期で初回・差分・照合を通して setFlags・move・append が 0 回、かつ既読反映・削除・新着取込が起きる）。push 前に origin/develop の Dependabot 更新（TypeScript 7.0.2、@types/node 26）へ rebase し、全 189 テスト・tsc・build・synth を確認。deploy-dev（run 41168650308、承認後）→ main 昇格 → deploy-prod（run 41168918851）とも正常性テスト込みで成功 |
| T-035 | 2026-10-31 | テスト 3 本（3 キーのみ・パスワード無し / `status` だけで `mailboxOpen` 無し / `status` の false で例外）。実機確認はユーザの許可を得て Claude が Gmail から `contact@` 宛てにテストメールを送信。04:37 到着後、同期なしで約 12 分（33 回）`recent=1` / `unseen=8` のまま（対照）。dev 同期 Lambda の手動起動（INBOX 1 通取込、5 フォルダ照合）後も `recent=1` / `unseen=8`。DynamoDB（dev）に件名一致・`seen=false` で取込済み。Courier は `EXAMINE` で `\Recent` を保つ。requirements.md 4 章・specify.md 9 章の未決事項を閉じ、design.md 1 章に事実を追記 |
| T-037 | 2026-10-31 | 再現テスト 1 本（式中のプレースホルダを値に解決し、範囲とフィルタが別の値を見ることを確かめる）と既存テスト 1 本の名前を更新。日時を `:since` / `:before` に分離。dev の実テーブルへの読み取り Query で修正前の ValidationException と修正後の正常応答を確認。prod の `search_messages` を smoke ユーザで直接呼び、修正前（`from` 指定で ValidationException、`to` + `before` で before が効かない）と修正後（`from` で 5 件、`from` + `before` で 4 件・最新 9/21）を確認（deploy-prod run 41172773516）。全 190 テスト通過（L-0026） |
| T-038 | 2026-12-07 | テスト 10 本（許可リスト内 4 種でクレーム付与と DescribeUserPoolClient の引数 / 許可リスト外 6 種（別ホスト、`localhost.<別ドメイン>`、claude.ai のパス違い・http、https の localhost、URL でない文字列）で例外 / コールバック無しで許可 / 2 回目は API を呼ばない / 拒否も 2 回目まで維持）。Red（モジュール無し）→ Green |
| T-039 | 2026-12-07 | テスト 3 本（Essentials + DcrConfiguration（AllowedScopes 無し）/ V2_0 トリガーと ARM64・Node.js 22 の関数 / 関数ロールのインラインポリシーは DescribeUserPoolClient だけ）。`OpenDcrGrantTypes` の値は `OAuthFlowType`（`code`）で、`authorization_code` ではないことを AWS SDK の型定義で確認し、spec を訂正。`cdk synth --context stage=dev` 成功（CDK 同梱の CFN スキーマが古く DcrConfiguration は警告。実 CloudFormation の `describe-type` には存在）。pre-token のバンドルは 2.4 KB（SDK はランタイム同梱を使う） |
| T-040 | 2026-12-07 | テスト 3 本を更新・追加（CustomJWTAuthorizer は AllowedClients / AllowedAudience 無しで CustomClaims = `mcp_client_allowed` EQUALS `"true"` / CloudFront リソース 0 個 / リソースサーバ識別子 = `McpUrl` 出力 = 大文字パーセントエンコードの呼出 URL）。cloudfront.test.ts・functions.test.ts・viewer-request.js を削除し、孤児の import と `distribution` を除去。dev の PRM の `resource` が同じ表記（`%3A` / `%2F`、`?qualifier=DEFAULT`）であることを curl で確認。tsc・`cdk synth --context stage=dev` 成功 |
| T-042 | 2026-12-07 | README（仕組み・出力・Claude への登録は URL だけ・許可リストと Web 型クライアント・DCR に対応しないクライアント・旧 URL からの移行・DCR クライアントの棚卸し・トラブルシューティング 2 行）、SECURITY.md の対象範囲、構成図（CloudFront → Lambda pre-token、矢印のラベル。drawio CLI で SVG を図データ埋め込みで再出力し、PNG で目視確認）、`.spec/templates/design.md` の Cognito の知見（2026-11 の DCR 対応、PRM、許可リスト、循環参照）を更新。grep の残りは README の移行注意（「CloudFront 経由の URL」）と AWS CLI の `--client-id` 引数だけで、いずれも意図どおり |
| T-041 | 2026-12-07 | REQ-051 の 2 本を書き換え（401 の `resource_metadata` から PRM を引き、`resource` = McpUrl・`authorization_servers` = Cognito の issuer / issuer の `openid-configuration` に S256 と `registration_endpoint`）。デプロイ前の dev（façade）で 2 本とも失敗（Red）、作業ブランチを手元から dev にデプロイした後は正常性テスト 9 本すべて通過（smoke ユーザのトークンにトリガーがクレームを付け、AgentCore が受け入れる） |
| T-043 | 2026-12-07 | `cdk diff` で User Pool・Runtime が置換されないことを確認してから、手元から dev にデプロイ（`--outputs-file` は prod の出力を消さないようスクラッチに出力）。CLI 確認: open registration で `https://evil.example/cb` と `http://localhost/callback` のクライアントを登録（どちらも 201）。管理者 API で `ALLOW_USER_PASSWORD_AUTH` を足し（Update は未指定項目を既定値に戻すので、既存設定を保って渡し、コールバックが残ることを確認）smoke ユーザで InitiateAuth → 前者は `PreTokenGenerationV2_0 failed ... is not allowed`、後者はアクセストークンに `mcp_client_allowed: "true"` が付き、そのトークンで MCP の `initialize` が 200。作った 2 クライアントは削除。人間が dev に URL だけで接続し（client ID なし、DCR）、ログイン → ツール呼出ができることを確認（案内は claude.ai のカスタムコネクタ。dev の `developer` は仮パスワード失効のため招待メールを再送）。prod への反映は develop へのマージで行う |
