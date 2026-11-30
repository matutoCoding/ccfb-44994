/** Worker 客户端封装：带请求序号与最新结果回调 */
import { MeshRequest, MeshResponse } from '../core/geometry/meshPipeline';

export class MeshWorkerClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, (res: MeshResponse) => void>();

  constructor() {
    this.worker = new Worker(new URL('./meshWorker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<MeshResponse>) => {
      const cb = this.pending.get(ev.data.requestId);
      if (cb) {
        this.pending.delete(ev.data.requestId);
        cb(ev.data);
      }
    };
    this.worker.onerror = (err) => {
      for (const [id, cb] of this.pending) {
        cb({ requestId: id, ok: false, error: err.message });
      }
      this.pending.clear();
    };
  }

  run(req: Omit<MeshRequest, 'requestId'>): Promise<MeshResponse> {
    const requestId = ++this.seq;
    return new Promise((resolve) => {
      this.pending.set(requestId, resolve);
      this.worker!.postMessage({ ...req, requestId } satisfies MeshRequest);
    });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}
