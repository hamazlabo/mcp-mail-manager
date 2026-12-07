import { CognitoIdentityProviderClient, DescribeUserPoolClientCommand } from '@aws-sdk/client-cognito-identity-provider';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { createHandler, type PreTokenEvent } from '../../../src/pre-token/handler';

const cognitoMock = mockClient(CognitoIdentityProviderClient);
const cognito = new CognitoIdentityProviderClient({});

function event(clientId: string): PreTokenEvent {
  return {
    version: '2',
    triggerSource: 'TokenGeneration_Authentication',
    userPoolId: 'ap-northeast-1_pool',
    callerContext: { clientId },
    request: {},
    response: { claimsAndScopeOverrideDetails: null },
  };
}

function withCallbacks(callbackURLs: string[] | undefined) {
  cognitoMock.on(DescribeUserPoolClientCommand).resolves({ UserPoolClient: { ClientId: 'c', CallbackURLs: callbackURLs } });
}

const claim = { mcp_client_allowed: 'true' };

describe('pre-token の許可リスト（REQ-053）', () => {
  beforeEach(() => cognitoMock.reset());

  it('許可リスト内のコールバックだけを持つクライアントのアクセストークンにクレームを付ける', async () => {
    withCallbacks([
      'http://localhost:8765/callback',
      'http://localhost/callback',
      'http://127.0.0.1:53682/cb',
      'https://claude.ai/api/mcp/auth_callback',
    ]);
    const out = await createHandler(cognito)(event('c1'));
    expect(out.response.claimsAndScopeOverrideDetails?.accessTokenGeneration?.claimsToAddOrOverride).toEqual(claim);
    expect(cognitoMock.commandCalls(DescribeUserPoolClientCommand)[0].args[0].input).toEqual({
      UserPoolId: 'ap-northeast-1_pool',
      ClientId: 'c1',
    });
  });

  it.each([
    'https://evil.example/cb',
    'http://localhost.evil.example/cb',
    'https://claude.ai/api/mcp/auth_callback/x',
    'http://claude.ai/api/mcp/auth_callback',
    'https://localhost/callback',
    'not a url',
  ])('許可リスト外のコールバック %s を 1 つでも含むと例外にする', async (bad) => {
    withCallbacks(['http://localhost:8765/callback', bad]);
    await expect(createHandler(cognito)(event('c1'))).rejects.toThrow(/not allowed/);
  });

  it('コールバックが無いクライアント（リダイレクトしない）にはクレームを付ける', async () => {
    withCallbacks(undefined);
    const out = await createHandler(cognito)(event('c1'));
    expect(out.response.claimsAndScopeOverrideDetails?.accessTokenGeneration?.claimsToAddOrOverride).toEqual(claim);
  });

  it('同じクライアントの 2 回目は DescribeUserPoolClient を呼ばない', async () => {
    withCallbacks(['http://localhost:8765/callback']);
    const handler = createHandler(cognito);
    await handler(event('c1'));
    const out = await handler(event('c1'));
    expect(out.response.claimsAndScopeOverrideDetails?.accessTokenGeneration?.claimsToAddOrOverride).toEqual(claim);
    expect(cognitoMock.commandCalls(DescribeUserPoolClientCommand)).toHaveLength(1);
  });

  it('許可されなかったクライアントは 2 回目も例外にする', async () => {
    withCallbacks(['https://evil.example/cb']);
    const handler = createHandler(cognito);
    await expect(handler(event('c1'))).rejects.toThrow(/not allowed/);
    await expect(handler(event('c1'))).rejects.toThrow(/not allowed/);
  });
});
