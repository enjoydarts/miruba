import { resolve } from "node:path";
import { Miniflare } from "miniflare";
import type { D1Database } from "../src/database.ts";

export const REPLAY_ID = "00000000-0000-4000-8000-000000000001";
export const LIVE_LOCAL_ID = "00000000-0000-4000-8000-000000000002";
export type Mode = "replay" | "live";

export async function withLocalD1<T>(mode: Mode, work: (db: D1Database) => Promise<T>): Promise<T> {
  const id = mode === "replay" ? REPLAY_ID : LIVE_LOCAL_ID;
  const stateDir = resolve(process.env.MIRUBA_STATE_DIR ?? ".cloudflare/state", "v3");
  const mf = new Miniflare({
    resourcePersistencePath: stateDir,
    isolatedResourcePersistencePath: stateDir,
    unsafeEnableSharedStorage: true,
    workers: [{
      config: {
        name: mode === "replay" ? "miruba-replay" : "miruba-live",
        compatibilityDate: "2026-12-08",
        compatibilityFlags: [],
        env: { DB: { type: "d1", id } },
        manifest: {
          mainModule: "admin.mjs",
          modules: { "admin.mjs": { type: "esm", contents: "export default {fetch(){return new Response(null,{status:404})}}" } },
        },
      },
    }],
  });
  try { return await work(await mf.getD1Database("DB", mode === "replay" ? "miruba-replay" : "miruba-live")); }
  finally { await mf.dispose(); }
}
