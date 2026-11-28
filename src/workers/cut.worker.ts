/// <reference lib="webworker" />
/**
 * Lead-cutting worker. The heavy geometry (arrangement, offsetting, validation)
 * runs here so the canvas stays at 60 fps while the designer drags a line.
 */
import { runPipeline, type PipelineInput, type PipelineResult } from '../core/pipeline';

export type WorkerRequest =
  | { type: 'cut'; id: number; input: PipelineInput }
  | { type: 'ping' };

export type WorkerResponse =
  | { type: 'cut'; id: number; result: PipelineResult }
  | { type: 'cut-error'; id: number; message: string }
  | { type: 'pong' };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type === 'ping') {
    ctx.postMessage({ type: 'pong' } satisfies WorkerResponse);
    return;
  }
  if (msg.type === 'cut') {
    try {
      const result = runPipeline(msg.input);
      ctx.postMessage({ type: 'cut', id: msg.id, result } satisfies WorkerResponse);
    } catch (err) {
      ctx.postMessage({
        type: 'cut-error',
        id: msg.id,
        message: err instanceof Error ? err.message : String(err),
      } satisfies WorkerResponse);
    }
  }
};
