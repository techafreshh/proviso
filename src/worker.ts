import { createApp } from "./http/app.ts";

export interface Env {
  DB?: D1Database;
}

export default createApp();
