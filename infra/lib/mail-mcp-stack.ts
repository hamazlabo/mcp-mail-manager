import { ContainerImageBuild } from '@cdklabs/deploy-time-build';
import { App, ArnFormat, Aws, CfnOutput, Duration, IgnoreMode, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as agentcore from 'aws-cdk-lib/aws-bedrockagentcore';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as cr from 'aws-cdk-lib/custom-resources';
import { Construct } from 'constructs';
import { ScheduledSend } from './scheduled-send';
import { SyncJob } from './sync-job';

export type Stage = 'dev' | 'prod';
const STAGES: readonly string[] = ['dev', 'prod'];

/** 憲法 1 章: リージョンは ap-northeast-1 を既定とする。 */
export const REGION = 'ap-northeast-1';

/** 正常性テスト用 Cognito ユーザ（パスワードは Secrets Manager `mail-mcp/<stage>/smoke-user`） */
export const SMOKE_USERNAME = 'smoke';

export interface MailMcpStackProps extends StackProps {
  stage: Stage;
}

/** `--context stage=dev|prod` を検証して返す。未指定・不正はエラー。 */
export function resolveStage(app: App): MailMcpStackProps {
  const stage = app.node.tryGetContext('stage');
  if (typeof stage !== 'string' || !STAGES.includes(stage)) {
    throw new Error(
      `context "stage" must be one of [${STAGES.join(', ')}] (got: ${String(stage)}). ` +
        'Run: npx cdk deploy --all --context stage=dev',
    );
  }
  return { stage: stage as Stage };
}

export class MailMcpStack extends Stack {
  /** DynamoDB 単一テーブル（design.md 4 章） */
  readonly table: dynamodb.Table;
  /** 生メッセージ (RFC 5322) バケット */
  readonly bucket: s3.Bucket;
  /** IMAP / SMTP 認証情報。値は人間が設定する（design.md 5 章） */
  readonly mailSecret: secretsmanager.Secret;
  /** OAuth 2.1 認可サーバ（ADR-0004） */
  readonly userPool: cognito.UserPool;
  readonly userPoolClient: cognito.UserPoolClient;
  readonly userPoolDomain: cognito.UserPoolDomain;
  /** 正常性テスト用ユーザのパスワード */
  readonly smokeUserSecret: secretsmanager.Secret;
  /** MCP サーバのコンテナイメージ（デプロイ時に CodeBuild が ARM64 でビルド: ADR-0005） */
  readonly image: ContainerImageBuild;
  /** MCP サーバ本体（ADR-0001） */
  readonly runtime: agentcore.Runtime;
  /** 予約送信スケジュールのグループ名 `mail-mcp-<stage>` */
  readonly scheduleGroupName: string;
  /** EventBridge Scheduler がターゲット（scheduled-send Lambda）を起動するロール。invoke 権限は T-031 で付与 */
  readonly schedulerRole: iam.Role;
  /** scheduled-send Lambda の ARN（関数名の規約から先に決める。T-031 が同名で作る） */
  readonly scheduledSendFunctionArn: string;

  constructor(scope: Construct, props: MailMcpStackProps) {
    super(scope, `MailMcp-${props.stage}`, {
      ...props,
      stackName: `MailMcp-${props.stage}`,
      env: { region: REGION, account: process.env.CDK_DEFAULT_ACCOUNT },
    });
    const { stage } = props;
    const isProd = stage === 'prod';
    const removalPolicy = isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    this.table = new dynamodb.Table(this, 'MailTable', {
      tableName: `MailTable-${stage}`,
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy,
    });
    // GSI1: フォルダ内 UID 集合（同期の照合）。射影は照合に要る属性のみ
    this.table.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.INCLUDE,
      nonKeyAttributes: ['id', 'uid', 'seen', 'flagged'],
    });
    // GSI2: 受信日時順の一覧 / 予約一覧
    this.table.addGlobalSecondaryIndex({
      indexName: 'GSI2',
      partitionKey: { name: 'GSI2PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'GSI2SK', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    this.bucket = new s3.Bucket(this, 'RawBucket', {
      bucketName: `mail-mcp-raw-${stage}-${Aws.ACCOUNT_ID}`,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: false,
      lifecycleRules: [{ expiration: Duration.days(365) }],
      removalPolicy,
      autoDeleteObjects: !isProd,
    });

    this.mailSecret = new secretsmanager.Secret(this, 'MailSecret', {
      secretName: `mail-mcp/${stage}/mail`,
      description: 'IMAP / SMTP credentials (domain, user, password, optional hosts). Set the value manually.',
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ domain: 'example.net', user: 'someone' }),
        generateStringKey: 'password',
      },
    });

    new CfnOutput(this, 'MailSecretArn', { value: this.mailSecret.secretArn });
    new CfnOutput(this, 'TableName', { value: this.table.tableName });
    new CfnOutput(this, 'BucketName', { value: this.bucket.bucketName });

    // ---- Cognito（ADR-0004: セルフサインアップ無効、公開クライアント + PKCE、Managed Login）----
    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: `mail-mcp-${stage}`,
      selfSignUpEnabled: false,
      // ユーザ名でも email でもサインインできる（smoke ユーザは固定ユーザ名、開発者は email）
      signInAliases: { username: true, email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      passwordPolicy: {
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      // DCR と V2_0 の Pre token generation は Essentials 以上が必要（ADR-0008）
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      removalPolicy,
    });
    // DCR（open registration、認可コードフローのみ）。aws-cdk-lib 2.270 の L1 に無いので上書きで書く。
    // AllowedScopes にリソースサーバのスコープを書くとランタイムと循環するため指定しない（ADR-0008）
    (this.userPool.node.defaultChild as cognito.CfnUserPool).addPropertyOverride('DcrConfiguration', {
      EnableStatus: 'Enabled',
      OpenDcrEnabled: true,
      OpenDcrGrantTypes: ['code'],
      AuthenticatedGrantTypes: [],
    });
    // リダイレクト先の許可リストを満たすクライアントにだけトークンを発行させる（REQ-053、design.md 3.1b）
    const preToken = new NodejsFunction(this, 'PreTokenFn', {
      functionName: `mail-mcp-${stage}-pre-token`,
      entry: 'src/pre-token/handler.ts',
      handler: 'handler',
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(5),
      bundling: { format: OutputFormat.CJS, target: 'node22' },
      logGroup: new LogGroup(this, 'PreTokenLogs', {
        retention: RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    // リソースはプール ARN を参照すると「プール → 関数 → ポリシー → プール」と循環するのでワイルドカードにする
    preToken.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cognito-idp:DescribeUserPoolClient'],
        resources: [this.formatArn({ service: 'cognito-idp', resource: 'userpool', resourceName: '*' })],
      }),
    );
    this.userPool.addTrigger(cognito.UserPoolOperation.PRE_TOKEN_GENERATION_CONFIG, preToken, cognito.LambdaVersion.V2_0);
    this.userPoolClient = this.userPool.addClient('AppClient', {
      userPoolClientName: `mail-mcp-${stage}`,
      generateSecret: false,
      // USER_PASSWORD_AUTH は正常性テスト（InitiateAuth）用
      authFlows: { userPassword: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: ['http://localhost:8765/callback', 'https://claude.ai/api/mcp/auth_callback'],
      },
      preventUserExistenceErrors: true,
    });
    const domainPrefix = `mail-mcp-${stage}-${Aws.ACCOUNT_ID}`;
    this.userPoolDomain = this.userPool.addDomain('Domain', {
      cognitoDomain: { domainPrefix },
      managedLoginVersion: cognito.ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    });
    // 新しい Managed Login はブランディング設定が必須（Cognito 既定のデザインを使う）
    const branding = new cognito.CfnManagedLoginBranding(this, 'ManagedLoginBranding', {
      userPoolId: this.userPool.userPoolId,
      clientId: this.userPoolClient.userPoolClientId,
      useCognitoProvidedValues: true,
    });
    branding.node.addDependency(this.userPoolDomain);

    // 正常性テスト用ユーザ: パスワードを生成して Secrets Manager に置き、AdminCreateUser → AdminSetUserPassword。
    // 動的参照 {{resolve:secretsmanager:...}} はカスタムリソースでは解決されない（CloudFormation の制約）ため、
    // GetSecretValue を別のカスタムリソースで呼び、その応答（GetAtt SecretString）を渡す。
    // CFN の組込関数では JSON のキーを取り出せないので、パスワードは生の文字列で保存する
    this.smokeUserSecret = new secretsmanager.Secret(this, 'SmokeUserPasswordSecret', {
      secretName: `mail-mcp/${stage}/smoke-user-password`,
      description: `Password of the Cognito user "${SMOKE_USERNAME}" for npm run test:smoke`,
      generateSecretString: { excludeCharacters: '"\'\\/@ ', passwordLength: 24 },
    });
    const readSmokePassword: cr.AwsSdkCall = {
      service: '@aws-sdk/client-secrets-manager',
      action: 'GetSecretValueCommand',
      parameters: { SecretId: this.smokeUserSecret.secretArn },
      physicalResourceId: cr.PhysicalResourceId.of(`mail-mcp-${stage}-smoke-user-password-read`),
      // 値をハンドラのログに出さない
      logging: cr.Logging.withDataHidden(),
    };
    const smokePasswordRead = new cr.AwsCustomResource(this, 'SmokeUserPasswordRead', {
      onCreate: readSmokePassword,
      onUpdate: readSmokePassword,
      policy: cr.AwsCustomResourcePolicy.fromStatements([
        new iam.PolicyStatement({ actions: ['secretsmanager:GetSecretValue'], resources: [this.smokeUserSecret.secretArn] }),
      ]),
      installLatestAwsSdk: false,
    });
    const cognitoAdmin = cr.AwsCustomResourcePolicy.fromStatements([
      new iam.PolicyStatement({
        actions: ['cognito-idp:AdminCreateUser', 'cognito-idp:AdminSetUserPassword'],
        resources: [this.userPool.userPoolArn],
      }),
    ]);
    const createSmokeUser: cr.AwsSdkCall = {
      service: '@aws-sdk/client-cognito-identity-provider',
      action: 'AdminCreateUserCommand',
      parameters: {
        UserPoolId: this.userPool.userPoolId,
        Username: SMOKE_USERNAME,
        MessageAction: 'SUPPRESS',
        UserAttributes: [
          { Name: 'email', Value: 'smoke@example.invalid' },
          { Name: 'email_verified', Value: 'true' },
        ],
      },
      physicalResourceId: cr.PhysicalResourceId.of(`mail-mcp-${stage}-smoke-user`),
      ignoreErrorCodesMatching: 'UsernameExistsException',
    };
    const smokeUser = new cr.AwsCustomResource(this, 'SmokeUser', {
      onCreate: createSmokeUser,
      onUpdate: createSmokeUser,
      policy: cognitoAdmin,
      installLatestAwsSdk: false,
    });
    const setSmokePassword: cr.AwsSdkCall = {
      service: '@aws-sdk/client-cognito-identity-provider',
      action: 'AdminSetUserPasswordCommand',
      parameters: {
        UserPoolId: this.userPool.userPoolId,
        Username: SMOKE_USERNAME,
        Password: smokePasswordRead.getResponseField('SecretString'),
        Permanent: true,
      },
      physicalResourceId: cr.PhysicalResourceId.of(`mail-mcp-${stage}-smoke-user-password`),
      // パスワードをハンドラのログに出さない
      logging: cr.Logging.withDataHidden(),
    };
    const smokePassword = new cr.AwsCustomResource(this, 'SmokeUserPassword', {
      onCreate: setSmokePassword,
      onUpdate: setSmokePassword,
      policy: cognitoAdmin,
      installLatestAwsSdk: false,
    });
    smokePassword.node.addDependency(smokeUser);

    new CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: this.userPoolClient.userPoolClientId });
    new CfnOutput(this, 'CognitoDomain', { value: `${domainPrefix}.auth.${REGION}.amazoncognito.com` });
    new CfnOutput(this, 'SmokeUserSecretArn', { value: this.smokeUserSecret.secretArn });

    // ---- EventBridge Scheduler（ADR-0003: 予約送信の一回限りスケジュール）----
    this.scheduleGroupName = `mail-mcp-${stage}`;
    new scheduler.CfnScheduleGroup(this, 'ScheduleGroup', { name: this.scheduleGroupName });
    this.schedulerRole = new iam.Role(this, 'SchedulerRole', {
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com'),
      description: 'EventBridge Scheduler target role for scheduled-send',
    });
    this.scheduledSendFunctionArn = this.formatArn({
      service: 'lambda',
      resource: 'function',
      resourceName: `mail-mcp-${stage}-scheduled-send`,
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
    });

    // ---- AgentCore Runtime（ADR-0001 / ADR-0005）----
    this.image = new ContainerImageBuild(this, 'McpImage', {
      directory: '.',
      file: 'docker/Dockerfile',
      platform: Platform.LINUX_ARM64,
      // .dockerignore（`*` + `!dist/mcp` + `!docker`）を Docker の意味論で解釈させる。
      // 既定の GLOB では `*` がドットファイルに掛からず .env / .git がアセットに入ってしまう
      ignoreMode: IgnoreMode.DOCKER,
    });
    this.runtime = new agentcore.Runtime(this, 'McpRuntime', {
      runtimeName: `mail_mcp_${stage}`,
      description: 'mcp-mail-manager MCP server',
      agentRuntimeArtifact: agentcore.AgentRuntimeArtifact.fromEcrRepository(this.image.repository, this.image.imageTag),
      protocolConfiguration: agentcore.ProtocolType.MCP,
      networkConfiguration: agentcore.RuntimeNetworkConfiguration.usingPublicNetwork(),
      // JWT 検証はプラットフォームが行う（discovery URL = User Pool の openid-configuration）。
      // DCR のクライアント ID は列挙できず、自分の呼出 URL を aud に書くと循環するので、pre-token が付けるクレームで判定する（ADR-0008）
      authorizerConfiguration: agentcore.RuntimeAuthorizerConfiguration.usingJWT(
        `https://cognito-idp.${REGION}.amazonaws.com/${this.userPool.userPoolId}/.well-known/openid-configuration`,
        undefined,
        undefined,
        undefined,
        [agentcore.RuntimeCustomClaim.withStringValue('mcp_client_allowed', 'true')],
      ),
      environmentVariables: {
        STAGE: stage,
        TABLE_NAME: this.table.tableName,
        BUCKET_NAME: this.bucket.bucketName,
        MAIL_SECRET_ARN: this.mailSecret.secretArn,
        SCHEDULE_GROUP: this.scheduleGroupName,
        SCHEDULER_ROLE_ARN: this.schedulerRole.roleArn,
        SCHEDULED_SEND_FUNCTION_ARN: this.scheduledSendFunctionArn,
      },
      lifecycleConfiguration: { idleRuntimeSessionTimeout: Duration.minutes(5) },
    });
    // 実行ロール（design.md 7 章）: DynamoDB R/W、S3 Get、Secrets Get、Scheduler はグループ限定、PassRole は起動ロール限定
    const mcpRole = this.runtime.role;
    this.table.grantReadWriteData(mcpRole);
    this.bucket.grantRead(mcpRole);
    this.mailSecret.grantRead(mcpRole);
    mcpRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['scheduler:CreateSchedule', 'scheduler:DeleteSchedule', 'scheduler:GetSchedule'],
        resources: [this.formatArn({ service: 'scheduler', resource: 'schedule', resourceName: `${this.scheduleGroupName}/*` })],
      }),
    );
    mcpRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['iam:PassRole'],
        resources: [this.schedulerRole.roleArn],
        conditions: { StringEquals: { 'iam:PassedToService': 'scheduler.amazonaws.com' } },
      }),
    );

    new CfnOutput(this, 'AgentRuntimeArn', { value: this.runtime.agentRuntimeArn });

    // ---- バッチ: 予約送信 Lambda + failed アラーム（T-031）、同期 Lambda + rate(15 minutes)（T-018）----
    new ScheduledSend(this, 'ScheduledSend', {
      stage,
      table: this.table,
      mailSecret: this.mailSecret,
      schedulerRole: this.schedulerRole,
      alarmEmail: this.node.tryGetContext('alarmEmail'),
    });
    new SyncJob(this, 'Sync', {
      stage,
      table: this.table,
      bucket: this.bucket,
      mailSecret: this.mailSecret,
      schedulerRole: this.schedulerRole,
    });

    // ---- MCP の URL = AgentCore の呼出 URL（ADR-0008）----
    // 401 と PRM は AgentCore が、AS メタデータ（S256・registration_endpoint）は Cognito が配る。
    // ARN のパーセントエンコードは PRM の resource と同じ大文字表記にする
    const mcpUrl =
      `https://bedrock-agentcore.${REGION}.amazonaws.com/runtimes/` +
      `arn%3A${Aws.PARTITION}%3Abedrock-agentcore%3A${REGION}%3A${Aws.ACCOUNT_ID}%3Aruntime%2F${this.runtime.agentRuntimeId}` +
      '/invocations?qualifier=DEFAULT';

    // MCP クライアント（claude.ai / Claude Code）は authorize / token に resource=<McpUrl>（RFC 8707）を付ける。
    // Cognito は resource を登録済みリソースサーバの識別子と照合し、未登録だと token 交換が invalid_grant になる（ADR-0004）
    new cognito.UserPoolResourceServer(this, 'McpResourceServer', {
      userPool: this.userPool,
      identifier: mcpUrl,
      userPoolResourceServerName: 'mcp',
      scopes: [new cognito.ResourceServerScope({ scopeName: 'access', scopeDescription: 'MCP access' })],
    });

    new CfnOutput(this, 'McpUrl', { value: mcpUrl });
  }
}
