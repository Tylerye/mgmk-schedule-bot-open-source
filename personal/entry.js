import { WorkerEntrypoint } from "cloudflare:workers";
import { runReserved } from "./worker.js";
export { default } from "./worker.js";

// Only the local dispatcher supplies props and a one-use RPC capability.
// The normal fetch entry point cannot request or redeem a slot.
export class Background extends WorkerEntrypoint {
  async deliver(take) {
    if (!this.ctx.props?.group) throw Error("Internal delivery only");
    return runReserved(this.env, this.ctx, await take());
  }
}
