import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { mcpServer } from './server.js';

const MAX_BODY = 15 * 1024 * 1024;

/**
 * The /mcp endpoint. Agents send a personal access token made on the web page, so it sits
 * outside App Service authentication. Each request is handled on its own, without sessions.
 */
export function mcpEndpoint({ service, messaging, tokens, log = console }) {
  const handler = createMcpHandler(
    ({ authInfo }) => mcpServer({
      service, messaging, ownerId: authInfo.extra.ownerId, agent: authInfo.clientId,
      canWrite: authInfo.scopes.includes('write'), log,
    }),
    { legacy: 'stateless', maxRequestBodySize: MAX_BODY, onerror: (error) => log.error('MCP request failed.', error) },
  );
  const node = toNodeHandler(handler, { maxRequestBodySize: MAX_BODY });

  return async (request, response) => {
    // A browser on another site sends its Origin, which stops it reaching a local server.
    const origin = request.get('origin');
    if (origin && URL.parse(origin)?.host !== request.get('host')) {
      return response.status(403).json({ error: 'Requests from other sites are not allowed.' });
    }
    const token = /^Bearer (\S+)$/i.exec(request.get('authorization') ?? '')?.[1];
    const user = await tokens.verify(token);
    if (!user) {
      return response.status(401).set('WWW-Authenticate', 'Bearer realm="my-contact"')
        .json({ error: 'Send an access token made under AI access.' });
    }
    request.auth = {
      token,
      clientId: user.name,
      scopes: user.scope === 'write' ? ['read', 'write'] : ['read'],
      expiresAt: Math.floor(Date.parse(user.expiresAt) / 1000),
      extra: { ownerId: user.ownerId },
    };
    await node(request, response);
  };
}
