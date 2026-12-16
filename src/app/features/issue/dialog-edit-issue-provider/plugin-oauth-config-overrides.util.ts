import { OAuthFlowConfig } from '@super-productivity/plugin-api';
import { IssueLog } from '../../../core/log';

/**
 * Apply a plugin's user-supplied OAuth overrides (clientId / clientSecret / redirectUri)
 * from its synced pluginConfig.oauthOverrides onto the plugin's declared oauthConfig.
 *
 * WARNING: a clientSecret read here comes from the synced IssueProvider.pluginConfig
 * (op-log + backups; may be unencrypted on some sync backends) — like existing provider
 * passwords (Jira/CalDAV/Nextcloud), and unlike OAuth tokens which are kept local-only.
 * Plugins that expose a clientSecret field should warn users in the field help text and use
 * only credentials documented as non-confidential (installed/native-app style).
 *
 * NOTE: a custom redirectUri applies only to the desktop loopback flow. In the web build a
 * custom clientId (+ clientSecret) is used as the web client; native platforms (which never
 * call this with isElectron=false and a web origin) keep their platform client.
 */
export const applyPluginOAuthOverrides = (
  oauthConfig: OAuthFlowConfig,
  pluginConfig: Record<string, unknown> | undefined,
  isElectron: boolean,
): OAuthFlowConfig => {
  const overrides = (pluginConfig?.['oauthOverrides'] ?? {}) as Record<string, unknown>;
  const clientId =
    typeof overrides['clientId'] === 'string' ? overrides['clientId'].trim() : '';
  const clientSecret =
    typeof overrides['clientSecret'] === 'string' ? overrides['clientSecret'].trim() : '';
  const redirectUri =
    typeof overrides['redirectUri'] === 'string' ? overrides['redirectUri'].trim() : '';

  if (!isElectron) {
    if (redirectUri) {
      IssueLog.warn(
        'A custom OAuth redirect URI applies only to the desktop loopback flow and is ignored on this platform.',
      );
    }
    // Web build: an own "Web application" client (id + secret) makes the plugin
    // usable in the browser. The secret then lives in the browser and in the synced
    // plugin config, which is acceptable only for the user's own Google Cloud client.
    if (!clientId) {
      return oauthConfig;
    }
    return {
      ...oauthConfig,
      clientId,
      webClientId: clientId,
      clientSecret: clientSecret || undefined,
    };
  }

  return {
    ...oauthConfig,
    ...(clientId ? { clientId } : {}),
    ...(clientSecret ? { clientSecret } : {}),
    ...(redirectUri ? { redirectUri } : {}),
  };
};
