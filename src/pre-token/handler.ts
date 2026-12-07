/**
 * Pre token generation（V2_0）Lambda（design.md 3.1b、ADR-0008）。
 * DCR で誰でも登録できるクライアントのうち、リダイレクト先がすべて許可リストに入るものにだけトークンを発行させる（REQ-053）。
 * 許可したクライアントのアクセストークンに `mcp_client_allowed: "true"` を付け、AgentCore の JWT 認可がこれを要求する。
 */
import { CognitoIdentityProviderClient, DescribeUserPoolClientCommand } from '@aws-sdk/client-cognito-identity-provider';

/** V2_0 イベントのうち、この関数が使う部分 */
export interface PreTokenEvent {
  version: string;
  triggerSource: string;
  userPoolId: string;
  callerContext: { clientId: string };
  request: Record<string, unknown>;
  response: {
    claimsAndScopeOverrideDetails: {
      accessTokenGeneration?: { claimsToAddOrOverride?: Record<string, string> };
    } | null;
  };
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);
const EXACT_CALLBACKS = new Set(['https://claude.ai/api/mcp/auth_callback']);

/** ループバック（http、任意のポートとパス）か、完全一致の Web コールバックか */
function isAllowedCallback(url: string): boolean {
  if (EXACT_CALLBACKS.has(url)) return true;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export function createHandler(cognito: CognitoIdentityProviderClient): (event: PreTokenEvent) => Promise<PreTokenEvent> {
  // DCR の登録は登録者が更新できない（RFC 7592 非対応）ので、クライアント ID ごとの判定をキャッシュする
  const allowed = new Map<string, boolean>();

  return async (event) => {
    const { clientId } = event.callerContext;
    let ok = allowed.get(clientId);
    if (ok === undefined) {
      const out = await cognito.send(new DescribeUserPoolClientCommand({ UserPoolId: event.userPoolId, ClientId: clientId }));
      ok = (out.UserPoolClient?.CallbackURLs ?? []).every(isAllowedCallback);
      allowed.set(clientId, ok);
    }
    if (!ok) throw new Error(`client ${clientId} is not allowed: callback URL outside the allowlist`);
    event.response.claimsAndScopeOverrideDetails = {
      accessTokenGeneration: { claimsToAddOrOverride: { mcp_client_allowed: 'true' } },
    };
    return event;
  };
}

/** Lambda のエントリ */
export const handler = createHandler(new CognitoIdentityProviderClient({}));
