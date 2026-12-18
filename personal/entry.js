import { WorkerEntrypoint } from "cloudflare:workers";
import { runReserved } from "./worker.js";
export { default } from "./worker.js";

// Only the local dispatcher supplies props and a one-use RPC capability.
// The normal fetch entry point cannot request or redeem a slot.
export class Background extends WorkerEntrypoint {
  async deliver(take, failed) {
    if (!this.ctx.props?.group) throw Error("Internal delivery only");
    const target = await take();
    try {
      return await runReserved(this.env, this.ctx, target, failed);
    } finally {
      // Unlike the take parameter, its result can keep an RPC session alive
      // through a nested dueSlot stub. Release it after the last edit.
      target[Symbol.dispose]?.();
    }
  }
}
