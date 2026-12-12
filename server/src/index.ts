import { serve } from "./api.ts";
import type { Env } from "./env.ts";
import { runScheduled } from "./scheduler.ts";

export default {
  fetch: serve,
  async scheduled(controller, env) {
    try {
      const result = await runScheduled(env, controller.scheduledTime);
      if (result.sent) console.log({ event: "collection", scheduled: controller.scheduledTime, ...result });
    } catch {
      console.error({ event: "collection_failed", scheduled: controller.scheduledTime });
      throw new Error("Scheduled market collection failed");
    }
  },
} satisfies ExportedHandler<Env>;
