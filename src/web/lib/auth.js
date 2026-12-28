/**
 * In Azure, App Service authentication signs people in with Entra ID and passes who they are in
 * headers that it sets itself. Elsewhere there is one local user, reachable only from this computer.
 */
export function authentication(env) {
  const hosted = Boolean(env.WEBSITE_SITE_NAME);
  // Without App Service authentication, anyone could send those headers.
  const protectedByPlatform = env.WEBSITE_AUTH_ENABLED?.toLowerCase() === 'true';

  const user = (request) => {
    if (!hosted) {
      const host = (request.headers.host ?? '').replace(/:\d+$/, '');
      return ['localhost', '127.0.0.1', '[::1]'].includes(host)
        ? { id: env.LOCAL_USER_ID || 'local', name: 'Local user', local: true }
        : null;
    }
    let claims = [];
    try {
      claims = JSON.parse(Buffer.from(request.headers['x-ms-client-principal'] ?? '', 'base64')).claims ?? [];
    } catch {
      // No principal header, so the request is not signed in.
    }
    const claim = (...types) => claims.find((c) => types.includes(c.typ))?.val;
    const id = claim('oid', 'http://schemas.microsoft.com/identity/claims/objectidentifier')
      ?? request.headers['x-ms-client-principal-id'];
    return id ? { id, name: claim('name') ?? request.headers['x-ms-client-principal-name'] ?? '', local: false } : null;
  };

  return {
    ready: !hosted || protectedByPlatform,
    middleware(request, response, next) {
      if (hosted && !protectedByPlatform) return response.status(503).json({ error: 'Sign-in is not configured.' });
      request.user = user(request);
      if (!request.user) return response.status(401).json({ error: 'Sign in first.' });
      next();
    },
  };
}
