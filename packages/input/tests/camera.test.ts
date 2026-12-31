import { describe, expect, it } from 'vitest';
import { CameraController, GestureRecognizer, pinchStep, type CameraRig, type FollowEnd, type PinchStep } from '../src/index.js';
import { toScreen, topDown } from './rigs.js';

const close = (a: { x: number; y: number }, b: { x: number; y: number }, digits = 6) => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
};

/** A pinch step for fingers moving from `a0`, `b0` to `a1`, `b1`. */
const step = (a0: [number, number], b0: [number, number], a1: [number, number], b1: [number, number]): PinchStep =>
  pinchStep({ x: a0[0], y: a0[1] }, { x: b0[0], y: b0[1] }, { x: a1[0], y: a1[1] }, { x: b1[0], y: b1[1] });

describe('CameraController: zoom anchors on a free camera', () => {
  for (const yaw of [undefined, 0.7]) {
    const label = yaw === undefined ? 'fixed orientation' : 'turned camera';

    it(`keeps the ground under the mouse while wheel-zooming (${label})`, () => {
      const rig = topDown({ yaw }), cam = new CameraController(rig, { rotate: yaw !== undefined });
      const g = rig.toWorld(620, 150);
      cam.wheel({ deltaX: 0, deltaY: -120, deltaMode: 0, wheelDeltaY: 120 }, 620, 150, 0);
      expect(rig.zoom).toBeGreaterThan(1);
      close(toScreen(rig, g), { x: 620, y: 150 });
    });

    it(`keeps the ground under the fingers' midpoint while pinching and panning (${label})`, () => {
      const rig = topDown({ yaw }), cam = new CameraController(rig, { rotate: yaw !== undefined });
      const g = rig.toWorld(300, 400);
      cam.pinchStart();
      // Fingers spread from 100 apart to 200 apart and their midpoint moves 50 right and 20 down
      cam.pinch(step([250, 400], [350, 400], [250, 420], [450, 420]));
      expect(rig.zoom).toBeCloseTo(2);
      close(toScreen(rig, g), { x: 350, y: 420 });
      cam.pinchEnd();
    });

    it(`zooms about the centre for the zoom keys and the slider (${label})`, () => {
      const rig = topDown({ yaw }), cam = new CameraController(rig);
      const c = rig.toWorld(400, 300);
      cam.holdZoom(1);
      cam.update(0.5);
      cam.holdZoom(0);
      expect(rig.zoom).toBeCloseTo(Math.exp(0.75));
      close(rig.toWorld(400, 300), c);
      cam.setZoomFraction(0);
      expect(rig.zoom).toBeCloseTo(cam.minZoom);
      expect(cam.zoomFraction).toBe(0);
      close(rig.toWorld(400, 300), c);
    });
  }

  it('keeps the zoom within its range', () => {
    const rig = topDown(), cam = new CameraController(rig, { minZoom: 0.5, maxZoom: 2 });
    cam.zoomCenter(100);
    expect(rig.zoom).toBe(2);
    cam.pinch(step([0, 0], [100, 0], [0, 0], [1, 0]));
    expect(rig.zoom).toBe(0.5);
  });

  it('lets the camera bounds win over the anchor', () => {
    const rig = topDown({ x: 0, y: 0 }), cam = new CameraController(rig);
    cam.zoomAt(0, 0, 2);
    expect(rig.x).toBe(0);
    expect(rig.y).toBe(0);
  });
});

describe('CameraController: a fixed-orientation camera', () => {
  it('pans and anchors two-finger pinches but never turns or tilts', () => {
    const rig = topDown(), cam = new CameraController(rig);
    const g = rig.toWorld(200, 200);
    cam.pinchStart();
    // Fingers twist a quarter turn while moving apart
    cam.pinch(step([150, 200], [250, 200], [200, 150], [200, 250]));
    expect(rig.yaw).toBeUndefined();
    expect(rig.pitch).toBeUndefined();
    close(toScreen(rig, g), { x: 200, y: 200 });
    // A pure two-finger drag moves the ground with the fingers
    const h = rig.toWorld(200, 200);
    cam.pinch(step([200, 150], [200, 250], [260, 110], [260, 210]));
    close(toScreen(rig, h), { x: 260, y: 160 });
    cam.orbit(50, 50);
    cam.pressTurn(1);
    cam.update(1);
    cam.reset();
    expect(rig.yaw).toBeUndefined();
    expect(rig.pitch).toBeUndefined();
  });

  it('ignores twisting fingers with twist off, but still anchors the zoom', () => {
    const rig = topDown({ yaw: 0 }), cam = new CameraController(rig, { rotate: true });
    cam.twist = false;
    const g = rig.toWorld(400, 300);
    cam.pinch(step([350, 300], [450, 300], [400, 200], [400, 400]));
    expect(rig.yaw).toBe(0);
    close(toScreen(rig, g), { x: 400, y: 300 });
    cam.twist = true;
    cam.pinch(step([400, 200], [400, 400], [300, 300], [500, 300]));
    expect(rig.yaw).toBeCloseTo(-Math.PI / 2);
    close(toScreen(rig, g), { x: 400, y: 300 });
  });
});

describe('CameraController: following', () => {
  function following(yaw?: number) {
    const rig = topDown({ yaw }), ends: FollowEnd[] = [];
    const cam = new CameraController(rig, { rotate: true, onFollowEnd: r => ends.push(r) });
    let unit: { x: number; y: number } | null = { x: 5000, y: 5000 };
    cam.follow(() => unit);
    cam.update(0.1);
    return { rig, cam, ends, gone: () => (unit = null) };
  }

  it('keeps following a still target through pure zooms and turns, the centre staying on it', () => {
    const { rig, cam, ends } = following(0);
    cam.wheel({ deltaX: 0, deltaY: 100, deltaMode: 1 }, 700, 100, 0);
    expect(rig.zoom).toBeLessThan(1);
    cam.pinch(step([600, 100], [700, 100], [550, 100], [750, 100]));
    cam.pressTurn(1);
    cam.update(0.2);
    cam.releaseTurn(1);
    cam.update(1);
    expect(rig.zoom).not.toBe(1);
    expect(rig.yaw).not.toBe(0);
    expect(cam.following).toBe(true);
    expect(ends).toEqual([]);
    close(rig.toWorld(400, 300), { x: 5000, y: 5000 });
  });

  it('hands control back when the player pans', () => {
    for (const panIt of [
      (cam: CameraController) => { cam.holdPan('keys', 1, 0); cam.update(0.1); },
      (cam: CameraController) => cam.wheel({ deltaX: 12.5, deltaY: 3.5, deltaMode: 0 }, 400, 300, 0),
      (cam: CameraController) => { cam.holdPan('stick', 0, -0.5); cam.update(0.1); },
      (cam: CameraController) => cam.pinch(step([300, 300], [400, 300], [300, 340], [400, 340])),
      (cam: CameraController) => cam.focus(10, 10),
    ]) {
      const { cam, ends } = following();
      panIt(cam);
      expect(cam.following).toBe(false);
      expect(ends).toEqual(['moved']);
    }
  });

  it('closes in on a moving target and ends when it is gone', () => {
    const rig = topDown(), ends: FollowEnd[] = [];
    const cam = new CameraController(rig, { onFollowEnd: r => ends.push(r) });
    let target: { x: number; y: number } | null = { x: 6000, y: 5000 };
    cam.follow(() => target);
    for (let i = 0; i < 120; i++) cam.update(1 / 60);
    expect(rig.x).toBeGreaterThan(5900);
    target = null;
    cam.update(1 / 60);
    expect(ends).toEqual(['lost']);
    cam.follow(() => ({ x: 0, y: 0 }));
    cam.stopFollow();
    expect(ends).toEqual(['lost', 'stopped']);
  });
});

describe('CameraController: exclusive finger pinches', () => {
  function setup(rotate = true) {
    const rig = topDown({ yaw: 0 }), ends: FollowEnd[] = [];
    const cam = new CameraController(rig, { pinchMode: 'exclusive', rotate, onFollowEnd: r => ends.push(r) });
    const g = new GestureRecognizer({
      pinchStart: () => cam.pinchStart(),
      pinch: s => cam.pinch(s),
      pinchEnd: () => cam.pinchEnd(),
    });
    return { rig, cam, ends, g };
  }

  function pair(rotate = true) {
    const input = setup(rotate);
    input.g.down(1, 350, 300);
    input.g.down(2, 450, 300);
    return input;
  }

  it('zooms alone through a later twist', () => {
    const { rig, g } = pair();
    g.move(1, 325, 295);
    g.move(2, 475, 305);
    expect(rig.zoom).toBeCloseTo(Math.hypot(150, 10) / 100);
    expect(rig.yaw).toBe(0);
    g.move(1, 315, 260);
    expect(rig.yaw).toBe(0);
    g.move(2, 485, 340);
    expect(rig.zoom).toBeCloseTo(Math.hypot(170, 80) / 100);
    expect(rig).toMatchObject({ x: 5000, y: 5000, yaw: 0 });
  });

  it('turns alone through later spreading, then chooses again after a lift', () => {
    const { rig, g } = pair();
    g.move(1, 350, 275);
    g.move(2, 450, 325);
    expect(rig.yaw).toBeCloseTo(Math.atan2(50, 100));
    g.move(1, 320, 240);
    expect(rig.zoom).toBe(1);
    g.move(2, 480, 360);
    expect(rig.yaw).toBeCloseTo(Math.atan2(120, 160));
    expect(rig).toMatchObject({ x: 5000, y: 5000, zoom: 1 });
    g.up(2, 480, 360);
    g.down(3, 420, 240);
    g.move(1, 300, 240);
    g.move(3, 440, 240);
    expect(rig.zoom).toBeCloseTo(1.4);
    expect(rig.yaw).toBeCloseTo(Math.atan2(120, 160));
  });

  it('pans alone through later spreading and twisting', () => {
    const { rig, g } = pair();
    g.move(1, 380, 302);
    g.move(2, 480, 298);
    expect(rig).toMatchObject({ x: 4970, y: 5000, zoom: 1, yaw: 0 });
    g.move(1, 380, 280);
    g.move(2, 540, 320);
    expect(rig).toMatchObject({ x: 4940, y: 5000, zoom: 1, yaw: 0 });
  });

  it('waits through jitter and repeated one-sided reports before applying the full pan', () => {
    const { rig, g } = pair();
    for (const dx of [14, 20, 26]) {
      g.move(2, 450 + dx, 300);
      expect(rig).toMatchObject({ x: 5000, y: 5000, zoom: 1, yaw: 0 });
    }
    g.move(1, 376, 300);
    expect(rig).toMatchObject({ x: 4974, y: 5000, zoom: 1, yaw: 0 });
  });

  it.each(['zoom', 'turn'])('keeps the initial off-centre anchor for a %s even after drift', action => {
    const { cam, rig } = setup();
    const anchor = rig.toWorld(200, 150);
    cam.pinchStart();
    if (action === 'zoom') {
      cam.pinch(step([150, 150], [250, 150], [125, 145], [285, 155]));
      cam.pinch(step([125, 145], [285, 155], [220, 100], [380, 220]));
      expect(rig.zoom).toBeCloseTo(2);
      expect(rig.yaw).toBe(0);
    } else {
      cam.pinch(step([150, 150], [250, 150], [160, 120], [240, 180]));
      cam.pinch(step([160, 120], [240, 180], [300, 60], [300, 260]));
      expect(rig.zoom).toBe(1);
      expect(rig.yaw).toBeCloseTo(Math.PI / 2);
    }
    close(rig.toWorld(200, 150), anchor);
  });

  it.each(['rotate', 'twist'])('excludes disabled %s from the choice', setting => {
    const { cam, rig, g } = pair(setting !== 'rotate');
    if (setting === 'twist') cam.twist = false;
    g.move(1, 350, 275);
    g.move(2, 450, 325);
    expect(rig).toMatchObject({ zoom: 1, yaw: 0 });
    g.move(1, 320, 240);
    g.move(2, 480, 360);
    expect(rig.zoom).toBeCloseTo(2);
    expect(rig.yaw).toBe(0);
  });

  it('counts both fingers across simultaneous and separate reports', () => {
    const { rig, cam } = setup();
    cam.pinchStart();
    cam.pinch(step([350, 300], [450, 300], [355, 300], [455, 300]));
    cam.pinch(step([355, 300], [455, 300], [358, 300], [455, 300]));
    expect(rig.x).toBe(5000);
    cam.pinch(step([358, 300], [455, 300], [358, 300], [458, 300]));
    expect(rig).toMatchObject({ x: 4992, zoom: 1, yaw: 0 });
  });

  it('keeps waiting when a stationary frame follows a one-sided report', () => {
    const { rig, cam } = setup();
    cam.pinchStart();
    cam.pinch(step([350, 300], [450, 300], [350, 300], [476, 300]));
    cam.pinch(step([350, 300], [476, 300], [350, 300], [476, 300]));
    expect(rig).toMatchObject({ x: 5000, zoom: 1, yaw: 0 });
    cam.pinch(step([350, 300], [476, 300], [376, 300], [476, 300]));
    expect(rig).toMatchObject({ x: 4974, zoom: 1, yaw: 0 });
  });

  it('pans when separate reports briefly reverse the fingers', () => {
    const { rig, g } = pair();
    g.move(1, 460, 300);
    g.move(2, 560, 300);
    expect(rig).toMatchObject({ x: 4890, zoom: 1, yaw: 0 });
  });

  it('compares turn travel at the original finger spacing and filters angular jitter', () => {
    const { cam, rig } = setup();
    cam.pinchStart();
    // The turn starts above 0.04 radians but moves each fingertip only three screen units.
    cam.pinch(step([350, 300], [450, 300], [350, 297], [450, 303]));
    expect(rig).toMatchObject({ zoom: 1, yaw: 0 });
    // About eight units of pan beat the six-unit arc at the original radius of 50.
    cam.pinch(step([350, 297], [450, 303], [358, 294], [458, 306]));
    expect(rig).toMatchObject({ x: 4992, y: 5000, zoom: 1, yaw: 0 });
  });

  it('pauses a locked turn when twist is disabled without switching to zoom', () => {
    const { rig, cam, g } = pair();
    g.move(1, 350, 275);
    g.move(2, 450, 325);
    cam.twist = false;
    g.move(1, 320, 240);
    g.move(2, 480, 360);
    expect(rig.yaw).toBeCloseTo(Math.atan2(50, 100));
    expect(rig.zoom).toBe(1);
    cam.twist = true;
    g.move(2, 480, 400);
    expect(rig.yaw).toBeCloseTo(Math.atan2(50, 100) + Math.PI / 4 - Math.atan2(120, 160));
    expect(rig.zoom).toBe(1);
  });

  it('filters jitter and waits for both reports of a pan along the finger line', () => {
    const { rig, g } = setup();
    g.down(1, 200, 300);
    g.down(2, 400, 300);
    for (let i = 0; i < 5; i++) {
      g.move(1, 202, 301);
      g.move(2, 399, 299);
      g.move(1, 200, 300);
      g.move(2, 400, 300);
    }
    g.move(2, 399, 300);
    g.move(1, 240, 300);
    expect(rig).toMatchObject({ x: 5000, y: 5000, zoom: 1, yaw: 0 });
    g.move(2, 440, 300);
    expect(rig.x).toBeCloseTo(4960);
    expect(rig.zoom).toBe(1);
    g.move(1, 180, 300);
    expect(rig.zoom).toBe(1);
    g.move(2, 500, 300);
    expect(rig.x).toBeCloseTo(4960);
    expect(rig.zoom).toBe(1);
  });

  it('waits for the other finger after inward jitter and repeated reports from the first', () => {
    const { rig, g } = setup();
    g.down(1, 200, 300);
    g.down(2, 400, 300);
    g.move(1, 204, 300);
    g.move(2, 396, 300);
    g.move(1, 220, 300);
    expect(rig).toMatchObject({ x: 5000, zoom: 1 });
    g.move(1, 221, 300);
    expect(rig).toMatchObject({ x: 5000, zoom: 1 });
    g.move(2, 420, 300);
    expect(rig.x).toBeCloseTo(4979.5);
    expect(rig.zoom).toBe(1);
  });

  it('waits for both fingers even after sustained one-sided motion', () => {
    const { rig, g } = setup();
    g.down(1, 200, 300);
    g.down(2, 400, 300);
    for (let i = 1; i <= 5; i++) g.move(2, 400 + i * 20, 301);
    expect(rig).toMatchObject({ x: 5000, y: 5000, zoom: 1, yaw: 0 });
    g.move(1, 180, 299);
    expect(rig.zoom).toBeCloseTo(Math.hypot(320, 2) / 200);
  });

  it('locks a staggered spread to its starting anchor until cancellation, even as both fingers drift', () => {
    const { rig, g } = setup();
    const anchor = rig.toWorld(300, 200);
    g.down(1, 200, 200);
    g.down(2, 400, 200);
    g.move(2, 470, 200);
    expect(rig).toMatchObject({ x: 5000, y: 5000, zoom: 1 });
    g.move(1, 170, 200);
    expect(rig.zoom).toBeCloseTo(1.5);
    close(rig.toWorld(300, 200), anchor);
    g.move(1, 270, 200);
    close(rig.toWorld(300, 200), anchor);
    g.move(2, 570, 200);
    close(rig.toWorld(300, 200), anchor);
    g.cancel();
    g.down(1, 200, 200);
    g.down(2, 400, 200);
    g.move(1, 200, 230);
    g.move(2, 400, 230);
    close(rig.toWorld(300, 230), anchor);
  });

  it('keeps following through zoom drift and ends it once a new pan exceeds followBreak', () => {
    const { rig, cam, ends } = setup();
    cam.follow(() => ({ x: 5000, y: 5000 }));
    cam.pinchStart();
    cam.pinch(step([100, 200], [300, 200], [130, 200], [230, 200]));
    cam.pinch(step([130, 200], [230, 200], [230, 200], [330, 200]));
    expect(rig.zoom).toBeCloseTo(0.5);
    close(rig, { x: 5000, y: 5000 });
    expect(cam.following).toBe(true);
    cam.pinchEnd();
    cam.pinchStart();
    cam.pinch(step([100, 200], [300, 200], [110, 200], [310, 200]));
    expect(cam.following).toBe(true);
    cam.pinch(step([110, 200], [310, 200], [120, 200], [320, 200]));
    expect(ends).toEqual(['moved']);
    expect(rig.x).toBeCloseTo(4980);
  });

  it('accumulates slow zoom steps and ignores subsequent twists', () => {
    const { rig, cam } = setup();
    cam.pinchStart();
    for (let i = 0; i < 10; i++) {
      cam.pinch(step([300 - i, 300], [500 + i, 300], [299 - i, 300], [501 + i, 300]));
    }
    expect(rig.zoom).toBeCloseTo(1.1);
    cam.pinch(step([290, 300], [510, 300], [400, 190], [400, 410]));
    expect(rig.yaw).toBe(0);
  });

  it('keeps following through a turn and ignores spreading until release', () => {
    const { rig, cam } = setup();
    cam.follow(() => ({ x: 5000, y: 5000 }));
    cam.pinchStart();
    cam.pinch(step([200, 200], [400, 200], [300, 100], [300, 300]));
    cam.pinch(step([300, 100], [300, 300], [350, 80], [350, 320]));
    expect(rig.yaw).toBeCloseTo(Math.PI / 2);
    expect(rig.zoom).toBe(1);
    close(rig, { x: 5000, y: 5000 });
    expect(cam.following).toBe(true);
    cam.release();
    cam.pinchStart();
    cam.pinch(step([200, 200], [400, 200], [180, 200], [420, 200]));
    expect(rig.zoom).toBeCloseTo(1.2);
    expect(cam.following).toBe(true);
  });

  it('uses the configured slop with hand-built steps that omit pointer measurements', () => {
    const rig = topDown(), cam = new CameraController(rig, { pinchMode: 'exclusive', pinchSlop: 12 });
    cam.pinchStart();
    cam.pinch({ x0: 400, y0: 300, x1: 410, y1: 300, scale: 1.1, rotation: 0 });
    expect(rig).toMatchObject({ x: 5000, zoom: 1 });
    cam.pinch({ x0: 410, y0: 300, x1: 410, y1: 300, scale: 1.1, rotation: 0 });
    expect(rig.zoom).toBeCloseTo(1.21);
    expect(rig.x).toBeCloseTo(5000);
  });

  it('leaves trackpad zoom and scrolling immediate after an undecided pinch', () => {
    const { rig, cam } = setup();
    cam.pinchStart();
    cam.pinch(step([100, 200], [300, 200], [101, 200], [302, 200]));
    cam.pinchEnd();
    cam.trackpadPinchStart();
    cam.trackpadPinchChange(1.02, 400, 300);
    cam.trackpadPinchEnd();
    expect(rig.zoom).toBeCloseTo(1.02);
    expect(cam.wheel({ deltaX: 1, deltaY: 0, deltaMode: 0 }, 400, 300, 0)).toBe('pan');
    expect(rig.x).toBeGreaterThan(5000);
  });
});

describe('CameraController: one source per pinch', () => {
  it('ignores Ctrl+wheel while a gesture-event pinch is in progress', () => {
    const rig = topDown(), cam = new CameraController(rig);
    cam.hoverAt(400, 300);
    cam.trackpadPinchStart();
    cam.trackpadPinchChange(1.5, 400, 300);
    expect(cam.wheel({ deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true }, 400, 300, 0)).toBe('ignored');
    cam.trackpadPinchChange(2, 400, 300);
    expect(rig.zoom).toBeCloseTo(2);
    cam.trackpadPinchEnd();
    expect(cam.wheel({ deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true }, 400, 300, 1)).toBe('pinch');
    expect(rig.zoom).toBeCloseTo(2 * Math.exp(0.1));
  });

  it('lets fingers drive a pinch alone when Safari also reports it as gesture events', () => {
    const rig = topDown(), cam = new CameraController(rig);
    cam.pinchStart();
    cam.trackpadPinchStart();
    cam.pinch(step([300, 300], [400, 300], [250, 300], [450, 300]));
    cam.trackpadPinchChange(2, 400, 300);
    expect(rig.zoom).toBeCloseTo(2);
    cam.pinchEnd();
    cam.trackpadPinchChange(3, 400, 300);
    cam.trackpadPinchEnd();
    expect(rig.zoom).toBeCloseTo(2);
  });

  it('stops a gesture-event pinch once fingers take over, using fingersDown', () => {
    const rig = topDown();
    let fingers = false;
    const cam = new CameraController(rig, { fingersDown: () => fingers });
    cam.trackpadPinchStart();
    cam.trackpadPinchChange(1.5, 400, 300);
    fingers = true;
    cam.trackpadPinchChange(3, 400, 300);
    expect(rig.zoom).toBeCloseTo(1.5);
    cam.trackpadPinchEnd();
    cam.trackpadPinchStart();
    fingers = false;
    cam.trackpadPinchChange(3, 400, 300);
    expect(rig.zoom).toBeCloseTo(1.5);
  });
});

describe('CameraController: wheel', () => {
  it('zooms for a mouse wheel, pans for a trackpad scroll, orbits with Alt', () => {
    const rig = topDown({ yaw: 0 }), cam = new CameraController(rig, { rotate: true, tilt: true });
    rig.pitch = 0.8;
    expect(cam.wheel({ deltaX: 0, deltaY: 100, deltaMode: 0, wheelDeltaY: -120 }, 400, 300, 0)).toBe('zoom');
    expect(rig.zoom).toBeCloseTo(Math.exp(-0.15));
    const c = rig.toWorld(400, 300);
    // A later burst: a trackpad scroll moves the view like a page
    expect(cam.wheel({ deltaX: 0, deltaY: 30, deltaMode: 0, wheelDeltaY: -90 }, 400, 300, 1)).toBe('pan');
    close(rig.toWorld(400, 270), c);
    expect(cam.wheel({ deltaX: -10, deltaY: 20, deltaMode: 0, altKey: true }, 400, 300, 1.1)).toBe('orbit');
    expect(rig.yaw).toBeCloseTo(-0.06);
    expect(rig.pitch).toBeCloseTo(0.8 - 0.08);
  });

  it('keeps a burst a trackpad through its inertial tail', () => {
    const rig = topDown(), cam = new CameraController(rig);
    expect(cam.wheel({ deltaX: 2, deltaY: 8, deltaMode: 0 }, 400, 300, 0)).toBe('pan');
    expect(cam.wheel({ deltaX: 0, deltaY: 4, deltaMode: 0 }, 400, 300, 0.05)).toBe('pan');
    expect(rig.zoom).toBe(1);
  });
});

describe('CameraController: pan speed', () => {
  it('defaults to one view height a second, following the view size', () => {
    const rig = topDown(), cam = new CameraController(rig);
    cam.holdPan('keys', 1, 0);
    cam.update(0.5);
    expect(rig.x).toBeCloseTo(5300);
    (rig as { height: number }).height = 1000;
    cam.update(0.5);
    expect(rig.x).toBeCloseTo(5800);
  });

  it('takes a number or a function of the view size, and can be changed later for keys and edge alike', () => {
    const rig = topDown(), cam = new CameraController(rig, { panSpeed: (w, h) => w + h });
    cam.holdPan('stick', 0, 0.5);
    cam.update(0.1);
    expect(rig.y).toBeCloseTo(5070);
    cam.holdPan('stick', 0, 0);
    cam.panSpeed = 200;
    cam.hoverAt(799, 300);
    cam.update(1);
    expect(rig.x).toBeCloseTo(5200);
  });
});

describe('CameraController: edge scrolling', () => {
  it('scrolls while the mouse is at an edge, not while a button is down', () => {
    const rig = topDown(), cam = new CameraController(rig, { panSpeed: 100 });
    cam.hoverAt(799, 300);
    cam.update(1);
    expect(rig.x).toBeCloseTo(5100);
    cam.hoverAt(799, 300, true);
    cam.update(1);
    expect(rig.x).toBeCloseTo(5100);
    cam.hoverAt(799, 300);
    cam.update(1, { edge: false });
    cam.edgeScroll = false;
    cam.update(1);
    expect(rig.x).toBeCloseTo(5100);
  });

  it('keeps scrolling the way the mouse left the page until it comes back', () => {
    const rig = topDown(), cam = new CameraController(rig, { panSpeed: 100 });
    cam.hoverAt(400, 40);
    cam.leave(400, 40, 3, -20);
    cam.update(1);
    expect(rig.y).toBeCloseTo(4900);
    expect(rig.x).toBe(5000);
    cam.hoverAt(400, 300);
    cam.update(1);
    expect(rig.y).toBeCloseTo(4900);
    // Leaving from the middle (switching windows) does not scroll
    cam.leave(400, 300, 5, 5);
    cam.update(1);
    expect(rig.y).toBeCloseTo(4900);
  });

  it('stops when the mouse is forgotten (a finger lifted at the edge) and resumes with the mouse', () => {
    const rig = topDown(), cam = new CameraController(rig, { panSpeed: 100 });
    cam.hoverAt(0, 300);
    cam.hoverEnd();
    cam.update(1);
    expect(rig.x).toBe(5000);
    cam.hoverAt(0, 300);
    cam.update(1);
    expect(rig.x).toBeCloseTo(4900);
  });
});

describe('CameraController: turning', () => {
  it('turns while a key is held and completes a step for a tap', () => {
    const rig = topDown({ yaw: 0 }), cam = new CameraController(rig, { rotate: true });
    cam.pressTurn(1);
    cam.update(1);
    cam.releaseTurn(1);
    expect(rig.yaw).toBeCloseTo(1.5);
    cam.pressTurn(-1);
    cam.update(0.1);
    cam.releaseTurn(-1);
    for (let i = 0; i < 120; i++) cam.update(1 / 60);
    expect(rig.yaw).toBeCloseTo(1.5 - Math.PI / 4);
    // Two quick taps make two steps
    cam.pressTurn(1);
    cam.releaseTurn(1);
    cam.update(1 / 60);
    cam.pressTurn(1);
    cam.releaseTurn(1);
    for (let i = 0; i < 120; i++) cam.update(1 / 60);
    expect(rig.yaw).toBeCloseTo(1.5 + Math.PI / 4);
  });

  it('resets turn and tilt to the home orientation', () => {
    const rig = topDown({ yaw: 0.3 }), cam = new CameraController(rig, { rotate: true, tilt: true, homePitch: 0.8 });
    rig.pitch = 0.5;
    cam.orbit(100, 50);
    expect(rig.yaw).toBeCloseTo(0.3 - 0.6);
    expect(rig.pitch).toBeCloseTo(0.7);
    cam.reset();
    expect(rig.yaw).toBe(0.3);
    expect(rig.pitch).toBe(0.8);
  });
});

describe('CameraController: smooth reset', () => {
  const homeYaw = 0.4, homePitch = 0.8;
  const options = { rotate: true, tilt: true, homeYaw, homePitch };

  function start() {
    const rig = topDown({ yaw: 1 });
    rig.pitch = 0.5;
    const cam = new CameraController(rig, options);
    cam.reset(true);
    cam.update(1 / 60);
    expect(rig.yaw).toBeGreaterThan(homeYaw);
    expect(rig.yaw).toBeLessThan(1);
    expect(rig.pitch).toBeGreaterThan(0.5);
    expect(rig.pitch).toBeLessThan(homePitch);
    return { cam, rig };
  }

  it.each([1, -2])('takes the shortest turn after %i full turns and eases both axes together', laps => {
    const target = homeYaw + laps * 2 * Math.PI, offset = -Math.sign(laps) * 0.6;
    const rig = topDown({ yaw: target + offset, zoom: 2 });
    rig.pitch = 1.1;
    const cam = new CameraController(rig, options);
    cam.reset(true);
    expect(rig.yaw).toBe(target + offset);
    expect(rig.pitch).toBe(1.1);
    cam.update(0.1);
    expect(rig.yaw).toBeCloseTo(target + offset * Math.exp(-1.2), 9);
    expect(rig.pitch).toBeCloseTo(homePitch + 0.3 * Math.exp(-1.2), 9);
    for (let i = 0; i < 60; i++) cam.update(1 / 60);
    expect(rig.yaw).toBe(target);
    expect(rig.pitch).toBe(homePitch);
    expect(rig.zoom).toBe(2);
  });

  it('keeps taking the short path when the rig wraps yaw at zero', () => {
    const circle = 2 * Math.PI;
    const rig = topDown({ yaw: circle - 0.1 });
    rig.clamp = () => { if (rig.yaw! >= circle) rig.yaw! -= circle; };
    const cam = new CameraController(rig, { rotate: true, homeYaw });
    cam.reset(true);
    for (let i = 0; i < 60; i++) {
      cam.update(1 / 60);
      expect(Math.cos(rig.yaw! - homeYaw)).toBeGreaterThan(Math.cos(0.5));
    }
    expect(rig.yaw).toBe(homeYaw);
  });

  it('finishes at a pitch limit even when home lies beyond it', () => {
    const rig = topDown({ yaw: 1 });
    rig.pitch = 0.5;
    rig.clamp = () => { rig.pitch = Math.min(0.7, rig.pitch!); };
    const cam = new CameraController(rig, options);
    cam.reset(true);
    for (let i = 0; i < 60; i++) cam.update(1 / 60);
    expect(rig.yaw).toBe(homeYaw);
    expect(rig.pitch).toBe(0.7);
    rig.pitch = 0.6;
    cam.update(0.1);
    expect(rig.pitch).toBe(0.6);
  });

  it('restores the exact home angles immediately with false, cancelling the animation', () => {
    const { cam, rig } = start();
    cam.reset(false);
    expect(rig.yaw).toBe(homeYaw);
    expect(rig.pitch).toBe(homePitch);
    rig.yaw = 1;
    cam.update(1);
    expect(rig.yaw).toBe(1);
  });

  it.each(['held', 'tapped'])('replaces a %s turn, including a later key release', kind => {
    const rig = topDown({ yaw: homeYaw }), cam = new CameraController(rig, options);
    cam.pressTurn(1);
    cam.update(0.1);
    if (kind === 'tapped') cam.releaseTurn(1);
    const before = rig.yaw!;
    cam.reset(true);
    cam.update(1 / 60);
    expect(rig.yaw).toBeGreaterThan(homeYaw);
    expect(rig.yaw).toBeLessThan(before);
    cam.releaseTurn(1);
    for (let i = 0; i < 60; i++) cam.update(1 / 60);
    expect(rig.yaw).toBe(homeYaw);
  });

  it('starts a new tap at the current yaw and lets a tilt coexist with that tap', () => {
    const { cam, rig } = start();
    const yaw = rig.yaw!, pitch = rig.pitch!;
    cam.pressTurn(1);
    cam.releaseTurn(1);
    cam.tilt(0.1);
    cam.update(0.1);
    expect(rig.yaw).toBeCloseTo(yaw + Math.PI / 4, 9);
    expect(rig.pitch).toBeCloseTo(pitch + 0.1, 9);
  });

  it.each(['turn', 'tilt', 'twist', 'release'])('stops both axes on %s', action => {
    const { cam, rig } = start();
    const yaw = rig.yaw!, pitch = rig.pitch!;
    if (action === 'turn') cam.turn(0.2);
    if (action === 'tilt') cam.tilt(0.2);
    if (action === 'twist') {
      cam.pinchStart();
      cam.pinch({ x0: 400, y0: 300, x1: 400, y1: 300, rotation: 0.2, scale: 1 });
      cam.pinchEnd();
    }
    if (action === 'release') cam.release();
    cam.update(1);
    expect(rig.yaw).toBe(yaw + (action === 'turn' || action === 'twist' ? 0.2 : 0));
    expect(rig.pitch).toBe(pitch + (action === 'tilt' ? 0.2 : 0));
  });

  it.each([[true, false], [false, true], [false, false]])('respects rotate=%s and tilt=%s', (rotate, tilt) => {
    const rig = topDown({ yaw: 1 });
    rig.pitch = 0.5;
    const cam = new CameraController(rig, { ...options, rotate, tilt });
    cam.reset(true);
    cam.update(0.1);
    if (rotate) expect(rig.yaw).toBeGreaterThan(homeYaw);
    else expect(rig.yaw).toBe(1);
    if (tilt) expect(rig.pitch).toBeLessThan(homePitch);
    else expect(rig.pitch).toBe(0.5);
    for (let i = 0; i < 60; i++) cam.update(1 / 60);
    expect(rig.yaw).toBe(rotate ? homeYaw : 1);
    expect(rig.pitch).toBe(tilt ? homePitch : 0.5);
  });
});

describe('CameraController: focus and release', () => {
  it('focuses on the densest cluster, and leaves the camera for an empty list', () => {
    const rig = topDown(), cam = new CameraController(rig);
    expect(cam.focusOn([], [], [], 300)).toBe(false);
    expect(rig.x).toBe(5000);
    const xs = [1000, 1010, 1020, 1005, 8000], ys = [2000, 2010, 1990, 2000, 8000];
    expect(cam.focusOn(xs, ys, [0, 1, 2, 3, 4], 300)).toBe(true);
    close(rig.toWorld(400, 300), { x: 1008.75, y: 2000 });
  });

  it('drops held input on release and starts again from the camera as it is', () => {
    const rig = topDown(), cam = new CameraController(rig, { panSpeed: 100 });
    cam.holdPan('stick', 1, 0);
    cam.holdZoom(1);
    cam.hoverAt(0, 0);
    cam.update(1);
    const x = rig.x, zoom = rig.zoom;
    cam.release();
    cam.update(1);
    expect(rig.x).toBe(x);
    expect(rig.zoom).toBe(zoom);
  });
});

describe('CameraController: driven by GestureRecognizer', () => {
  /** A followed still target at the world point under the centre, and a recognizer feeding the controller. */
  function wired() {
    const rig = topDown(), ends: FollowEnd[] = [];
    const cam = new CameraController(rig, { onFollowEnd: r => ends.push(r) });
    cam.follow(() => ({ x: 5000, y: 5000 }));
    const g = new GestureRecognizer({
      pinchStart: () => cam.pinchStart(),
      pinch: s => cam.pinch(s),
      pinchEnd: () => cam.pinchEnd(),
    }, {});
    return { rig, cam, ends, g };
  }

  it('keeps following while fingers spread one at a time', () => {
    const { rig, cam, ends, g } = wired();
    g.down(1, 300, 300);
    g.down(2, 500, 300);
    for (let i = 1; i <= 20; i++) {
      g.move(1, 300 - 5 * i, 300);
      g.move(2, 500 + 5 * i, 300);
    }
    g.up(1, 200, 300);
    g.up(2, 600, 300);
    expect(rig.zoom).toBeCloseTo(2);
    expect(cam.following).toBe(true);
    expect(ends).toEqual([]);
    close(rig.toWorld(400, 300), { x: 5000, y: 5000 });
  });

  it('ends following and pans for a slow two-finger drag', () => {
    const { rig, cam, ends, g } = wired();
    g.down(1, 300, 300);
    g.down(2, 500, 300);
    for (let i = 1; i <= 100; i++) {
      g.move(1, 300 + 3 * i, 300);
      g.move(2, 500 + 3 * i, 300);
    }
    expect(ends).toEqual(['moved']);
    expect(cam.following).toBe(false);
    expect(rig.x).toBeLessThan(5000 - 250);
  });
});

describe('CameraController: more anchors and sources', () => {
  it('ignores Ctrl+wheel while fingers pinch or are down', () => {
    const rig = topDown();
    let fingers = false;
    const cam = new CameraController(rig, { fingersDown: () => fingers });
    cam.pinchStart();
    expect(cam.wheel({ deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true }, 100, 100, 0)).toBe('ignored');
    cam.pinchEnd();
    fingers = true;
    expect(cam.wheel({ deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true }, 100, 100, 0)).toBe('ignored');
    expect(rig.zoom).toBe(1);
  });

  it('anchors trackpad pinches and Ctrl+wheel at the mouse, off centre', () => {
    const rig = topDown({ yaw: 0.4 }), cam = new CameraController(rig, { rotate: true });
    const g = rig.toWorld(120, 500);
    cam.trackpadPinchStart();
    cam.trackpadPinchChange(1.7, 120, 500);
    cam.trackpadPinchEnd();
    close(toScreen(rig, g), { x: 120, y: 500 });
    const h = rig.toWorld(700, 80);
    cam.wheel({ deltaX: 0, deltaY: 30, deltaMode: 0, ctrlKey: true }, 700, 80, 0);
    expect(rig.zoom).toBeCloseTo(1.7 * Math.exp(-0.3));
    close(toScreen(rig, h), { x: 700, y: 80 });
  });

  it('ends following when the mouse scrolls at the edge', () => {
    const rig = topDown(), ends: FollowEnd[] = [];
    const cam = new CameraController(rig, { onFollowEnd: r => ends.push(r) });
    cam.follow(() => ({ x: 5000, y: 5000 }));
    cam.hoverAt(0, 300);
    cam.update(0.1);
    expect(ends).toEqual(['moved']);
  });

  it('keeps the anchors on a rig that zooms and turns about its corner', () => {
    // `x`, `y` is the ground at the view's top-left corner, and the rig zooms and turns about that corner
    const rig: CameraRig = {
      x: 1000, y: 1000, zoom: 1, yaw: 0, width: 800, height: 600,
      toWorld(sx, sy) {
        const a = -(this.yaw ?? 0), c = Math.cos(a), s = Math.sin(a), ox = sx / this.zoom, oy = sy / this.zoom;
        return { x: this.x + ox * c - oy * s, y: this.y + ox * s + oy * c };
      },
    };
    const cam = new CameraController(rig, { rotate: true });
    const g = rig.toWorld(250, 450);
    cam.zoomAt(250, 450, 1.8);
    const now = rig.toWorld(250, 450);
    close(now, g);
    const mid = rig.toWorld(400, 300);
    cam.follow(() => mid);
    cam.zoomCenter(0.6);
    cam.turn(0.9);
    cam.pinch(step([350, 300], [450, 300], [330, 300], [470, 300]));
    expect(cam.following).toBe(true);
    close(rig.toWorld(400, 300), mid);
    cam.reset(true);
    for (let i = 0; i < 60; i++) {
      cam.update(1 / 60);
      close(rig.toWorld(400, 300), mid);
    }
    expect(rig.yaw).toBe(0);
    expect(cam.following).toBe(true);
  });
});
