import { createApp } from "./http/app.ts";
import { type D1DatabaseLike, D1Store } from "./store/d1.ts";
import { MemoryStore } from "./store/memory.ts";

export interface Env {
  DB?: D1Database;
}

export default {
  async fetch(request: Request, env?: Env) {
    const store = env?.DB ? new D1Store(env.DB as unknown as D1DatabaseLike) : new MemoryStore();
    return createApp({ store }).fetch(request, env);
  },
};
