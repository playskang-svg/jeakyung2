import base from '../../worker.js';
import { notify } from '../../api/do/hub-client.js';
export { PresenceHub } from '../../worker.js';
export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    if (u.pathname === '/__notify') {
      const uid = u.searchParams.get('uid');
      const n = await notify(env, uid, { id: 'n1', user_id: uid, title: 'hi' });
      return Response.json({ n });
    }
    return base.fetch(req, env, ctx);
  },
};
