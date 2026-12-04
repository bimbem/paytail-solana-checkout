import { createPayTailHandler } from './core/router.ts';
import type { WorkerRuntimeEnv } from './core/types.ts';

const handlePayTailRequest = createPayTailHandler();

export default {
  async fetch(
    request: Request,
    env: WorkerRuntimeEnv,
    ctx: ExecutionContext,
  ): Promise<Response> {
    return handlePayTailRequest(request, env, ctx);
  },
} satisfies ExportedHandler<WorkerRuntimeEnv>;
