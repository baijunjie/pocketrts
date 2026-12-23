import type { MatchSimulation } from '@pocketrts/lockstep/kit';
import type { Command, World } from './world.js';

interface Slot {
  commands: Command[];
  checkpoint?: number;
}

/**
 * A virtual worker. A batch posted this tick runs on the next tick of the lab clock. The page can stop delivering
 * replies to simulate a busy worker, without introducing wall time or thread scheduling into a repeatable run.
 */
export class Simulation implements MatchSimulation {
  frame = 0;
  busy = false;
  onChecksum: MatchSimulation['onChecksum'] = null;
  private slots: Slot[] = [];

  constructor(private world: World, private source: { take(): Command[] | null }) {}

  step(): boolean {
    const commands = this.source.take();
    if (!commands) return false;
    this.slots.push({ commands });
    return true;
  }

  checkpoint(label: number): void {
    this.slots.at(-1)!.checkpoint = label;
  }

  flush(): void {
    this.busy = true;
  }

  deliver(): void {
    if (!this.busy) return;
    const sums: [number, number][] = [];
    for (const { commands, checkpoint } of this.slots) {
      this.world.step(commands);
      this.frame++;
      if (checkpoint !== undefined) sums.push([checkpoint, this.world.checksum()]);
    }
    this.slots = [];
    this.busy = false;
    for (const [label, value] of sums) this.onChecksum?.(label, value);
  }

  async save() {
    this.deliver();
    return { slot: this.world.slot, data: this.world.save() };
  }

  async restore(data: Uint8Array): Promise<void> {
    this.deliver();
    this.world.restore(data);
  }
}
