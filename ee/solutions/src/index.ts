import { Hono } from 'hono';
import type { BreezeExtensionV1, ExtensionRuntimeContext } from '@breeze/extension-sdk';
import { createHuduRoutes } from './huduRoutes';
import { createSolutionsRoutes, type SolutionsDb } from './routes';

const solutionsExtension: BreezeExtensionV1 = {
  register(registrar, context: ExtensionRuntimeContext) {
    const app = new Hono();
    const db = context.db as unknown as SolutionsDb;
    app.route('/', createSolutionsRoutes(db));
    app.route('/', createHuduRoutes(db, context.secrets));
    app.onError((error, c) => {
      const hostResponse = context.errorResponse?.(error, c);
      if (hostResponse) return hostResponse;
      context.log('error', `solutions unhandled error ${c.req.method} ${c.req.path}`);
      return c.json({ error: 'internal error' }, 500);
    });
    registrar.mountRoute(app);
    context.log('info', 'solutions extension registered');
  },
};

export default solutionsExtension;
