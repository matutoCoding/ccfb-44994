/**
 * Worker client: posts a cut request, coalesces rapid requests while a compute
 * is in flight (so dragging a lead never queues dozens of full recomputes).
 */
import CutWorker from '../workers/cut.worker?worker';
import type { WorkerRequest, WorkerResponse } from '../workers/cut.worker';
import type { PipelineInput, PipelineResult } from '../core/pipeline';

export class CutClient {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, { resolve: (r: PipelineResult) => void; reject: (e: Error) => void }>();
  private queued: { input: PipelineInput; resolve: (r: PipelineResult) => void; reject: (e: Error) => void } | null = null;
  private inFlight = 0;

  constructor() {
    this.worker = new CutWorker();
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => this.onMessage(ev.data);
    this.worker.onerror = (ev) => {
      for (const p of this.pending.values()) p.reject(new Error(ev.message || 'worker error'));
      this.pending.clear();
    };
  }

  /** Run the cut pipeline. Rapid successive calls keep only the latest. */
  cut(input: PipelineInput): Promise<PipelineResult> {
    return new Promise((resolve, reject) => {
      this.queued = { input, resolve, reject };
      this.pump();
    });
  }

  private pump(): void {
    if (this.inFlight > 0 || !this.queued) return;
    const job = this.queued;
    this.queued = null;
    const id = ++this.seq;
    this.inFlight++;
    this.pending.set(id, { resolve: job.resolve, reject: job.reject });
    const msg: WorkerRequest = { type: 'cut', id, input: job.input };
    this.worker.postMessage(msg);
  }

  private onMessage(msg: WorkerResponse): void {
    if (msg.type === 'cut' || msg.type === 'cut-error') {
      this.inFlight = Math.max(0, this.inFlight - 1);
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.type === 'cut') p?.resolve(msg.result);
      else p?.reject(new Error(msg.message));
      this.pump();
    }
  }

  dispose(): void {
    this.worker.terminate();
    this.pending.clear();
    this.queued = null;
  }
}

/** Synchronous fallback used when module workers are unavailable. */
export async function cutSync(input: PipelineInput): Promise<PipelineResult> {
  const { runPipeline } = await import('../core/pipeline');
  return runPipeline(input);
}
