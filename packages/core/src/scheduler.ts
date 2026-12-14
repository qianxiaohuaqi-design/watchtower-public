import type { MonitorTask, Store, TaskFile } from './types.js';
import type { MonitorEngine } from './monitor-engine.js';

export class MonitorScheduler {
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly taskStore: Store<TaskFile>,
    private readonly engine: MonitorEngine,
  ) {}

  async start(): Promise<void> {
    this.stop();
    const taskFile = await this.taskStore.load();
    for (const task of taskFile.tasks.filter((item) => item.enabled)) {
      this.schedule(task);
    }
  }

  stop(): void {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
  }

  private schedule(task: MonitorTask): void {
    const intervalMs = Math.max(1_000, task.schedule.intervalMs);
    const timer = setInterval(() => {
      void this.engine.runOnce(task.id);
    }, intervalMs);
    timer.unref?.();
    this.timers.set(task.id, timer);
  }
}

