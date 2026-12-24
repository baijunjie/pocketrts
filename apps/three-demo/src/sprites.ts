/** The battlefield's sprites: rings under units, bars and names over them, camp smoke and arrows in flight. */
import type { UnitDraw } from '@pocketrts/three';
import type { Sprite, SpriteDraw } from '@pocketrts/three/sprites/core';
import { SpriteKit } from '@pocketrts/three/sprites/kit';
import * as THREE from 'three';

const PUFFS = 48, ARROWS = 90, FLIGHT = 2.6;
const CAMPS = [[-14, -9], [11, -13], [15, 8]] as const;
const DARK = new THREE.Color(0x10181a), HEALTHY = new THREE.Color(0x5fd068), HURT = new THREE.Color(0xf0a23c);
const DUST = new THREE.Color(0xd8d2c8);

/** What the battlefield tells about a unit it draws */
export interface MarkedUnit {
  id: number;
  label: string;
  level?: number;
}

export class BattleSprites {
  /** Starts small so that names enlarge the atlas while the page runs */
  readonly kit = new SpriteKit({ atlas: { size: 64, maxSize: 2048 } });
  readonly show = { bars: true, effects: true };
  /** Sprites in the atlas */
  drawn = 0;
  /** Changes with the atlas's picture */
  revision = 0;
  private readonly names = new Map<number, Sprite>();
  /** Names waiting for a unit to come into view */
  pending = 0;
  /** No room for another name */
  full = false;
  /** Stretched to bars, so it is large enough for the filtered edge to stay narrow */
  private readonly white = this.sprite(64, 16, 1, c => {
    c.fillStyle = '#fff';
    c.fillRect(0, 0, 64, 16);
  });
  private readonly ring = this.sprite(32, 32, 1, c => {
    c.strokeStyle = '#fff';
    c.lineWidth = 3;
    c.beginPath();
    c.arc(16, 16, 13, 0, Math.PI * 2);
    c.stroke();
  });
  private readonly puff = this.sprite(32, 32, 1, c => {
    const glow = c.createRadialGradient(16, 16, 0, 16, 16, 16);
    glow.addColorStop(0, 'rgba(255,255,255,1)');
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = glow;
    c.fillRect(0, 0, 32, 32);
  });
  private readonly arrow = this.sprite(32, 6, 2, c => {
    c.fillStyle = '#6d4c2f';
    c.fillRect(3, 2.4, 24, 1.2);
    c.fillStyle = '#e9ecee';
    c.fill(new Path2D('M26 1 L32 3 L26 5 Z'));
    c.fillStyle = '#f4e6c8';
    c.fill(new Path2D('M0 0.5 H7 L9 3 L7 5.5 H0 L2 3 Z'));
  });
  // One object per kind of sprite, so no field set for one kind leaks into another
  private readonly flat: SpriteDraw = { sprite: this.ring, mode: 'ground', x: 0, y: 0.03, z: 0 };
  private readonly bar: SpriteDraw = { sprite: this.white, mode: 'camera', x: 0, y: 0, z: 0 };
  private readonly name: SpriteDraw = { sprite: this.white, mode: 'screen', x: 0, y: 0, z: 0, anchorY: 1.3 };
  private readonly smoke: SpriteDraw = { sprite: this.puff, mode: 'camera', x: 0, y: 0, z: 0, tint: DUST };
  private readonly missile = { sprite: this.arrow, mode: 'axis', x: 0, y: 0, z: 0, width: 1.5, height: 0.28, axis: { x: 0, y: 0, z: 0 } } satisfies SpriteDraw;
  private readonly puffs = Array.from({ length: PUFFS * CAMPS.length }, () => ({ x: 0, y: 0, z: 0, age: 0, depth: 0 }));

  private sprite(width: number, height: number, scale: number, draw: (c: CanvasRenderingContext2D) => void): Sprite {
    const sprite = this.kit.add(width, height, scale, draw);
    this.drawn++;
    this.revision++;
    return sprite;
  }

  /** Drops requests beyond the armies' unnamed units; returns whether more names can be asked for. */
  capNames(armies: { units: MarkedUnit[] }[]): boolean {
    let unnamed = 0;
    for (const { units } of armies) for (const unit of units) if (!this.names.has(unit.id)) unnamed++;
    this.pending = Math.min(this.pending, unnamed);
    return !this.full && this.pending < unnamed;
  }

  /** Names the next units that come into view. */
  nameMore(count: number): void {
    this.pending += count;
  }

  begin(): void {
    this.kit.begin();
  }

  unit(unit: MarkedUnit, d: UnitDraw, height: number): void {
    const { world, ground, overlay } = this.kit.layers;
    const scale = d.scale ?? 1, top = d.y + (height + 0.35) * scale;
    if (this.show.bars) {
      const health = 0.2 + 0.8 * ((unit.id * 0.618) % 1);
      Object.assign(this.flat, { x: d.x, z: d.z, width: 1.7 * scale, height: 1.7 * scale, tint: d.tint, opacity: 0.85 });
      ground.add(this.flat);
      Object.assign(this.bar, { x: d.x, y: top, z: d.z, width: 1.3, height: 0.2, tint: DARK, opacity: 0.8, anchorX: 0.5 });
      world.add(this.bar);
      // Anchored so that the shorter bar starts at the same left edge
      Object.assign(this.bar, { width: 1.2 * health, height: 0.11, tint: health > 0.5 ? HEALTHY : HURT, opacity: 1, anchorX: 0.5 / health });
      world.add(this.bar);
    }
    let name = this.names.get(unit.id);
    if (!name && this.pending > 0) {
      try {
        name = this.label(unit.label);
        this.names.set(unit.id, name);
        this.pending--;
      } catch {
        // The army can have more names than the atlas holds; the rest go without
        this.full = true;
        this.pending = 0;
      }
    }
    if (name) overlay.add(Object.assign(this.name, { sprite: name, x: d.x, y: top + 0.2, z: d.z }));
  }

  end(t: number, camera: THREE.Camera, width: number, height: number): void {
    if (this.show.effects) {
      this.drawSmoke(t, camera);
      this.drawArrows(t);
    }
    this.kit.end(width, height);
  }

  dispose(): void {
    this.kit.dispose();
  }

  private label(text: string): Sprite {
    const width = text.length * 6.6 + 10;
    return this.sprite(width, 17, 2, c => {
      c.fillStyle = 'rgba(16,24,26,0.78)';
      c.fillRect(0, 0, width, 17);
      c.fillStyle = '#fff6d6';
      c.font = '600 11px system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(text, width / 2, 9, width - 6);
    });
  }

  /** Translucent puffs overlap in the order they are added, so the far ones go first. */
  private drawSmoke(t: number, camera: THREE.Camera): void {
    const { elements: e } = camera.matrixWorldInverse;
    this.puffs.forEach((p, i) => {
      const [x, z] = CAMPS[i % CAMPS.length], age = (t / 5 + i / this.puffs.length * 7.3) % 1;
      p.age = age;
      p.x = x + Math.sin(i * 2.4) * 0.35 + age * age * 3.2;
      p.y = 0.3 + age * 6.5;
      p.z = z + Math.cos(i * 1.7) * 0.35;
      p.depth = e[2] * p.x + e[6] * p.y + e[10] * p.z;
    });
    this.puffs.sort((a, b) => a.depth - b.depth);
    for (const { x, y, z, age } of this.puffs) {
      const size = 0.7 + age * 2.6;
      this.kit.layers.world.add(Object.assign(this.smoke, { x, y, z, width: size, height: size, opacity: 0.34 * Math.min(1, age * 8) * (1 - age) }));
    }
  }

  /** Volleys both ways on parabolas. The arrow lies along its velocity. */
  private drawArrows(t: number): void {
    const d = this.missile, gravity = 9.8;
    for (let i = 0; i < ARROWS; i++) {
      const side = i % 2 ? 1 : -1, age = (t + (i % 6) * 0.045 + Math.floor(i / 30) * 0.9) % FLIGHT;
      const z = ((i * 7.31) % 16) - 8, vx = side * 28 / FLIGHT, vy = gravity * FLIGHT / 2;
      d.x = side * -14 + vx * age;
      d.y = 1.2 + vy * age - gravity * age * age / 2;
      d.z = z;
      d.axis.x = vx;
      d.axis.y = vy - gravity * age;
      this.kit.layers.world.add(d);
    }
  }
}
