import { fractionToZoom, type CameraController } from '@pocketrts/input';
import { mountCompass, mountHoldButton, mountJoystick, mountPress, mountSlider } from '@pocketrts/input/controls/kit';

interface PadActions {
  north(): void;
  find(): void;
  follow(): void;
}

const element = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const pad = element('#camera-pad');
const track = element('#track');

export function mountPad(camera: CameraController, actions: PadActions) {
  const pressedClass = 'held';
  pad.hidden = false;
  const stick = mountJoystick(element('#stick'), { knob: element('#stick i'), pressedClass });
  const zoom = mountSlider(element('#zoom'), {
    track: element('#zoom span'), handle: element('#zoom i'), pressedClass,
    text: value => `${Math.round(fractionToZoom(value, camera.minZoom, camera.maxZoom) * 100)}%`,
    change: value => camera.setZoomFraction(value),
  });
  const compass = mountCompass(element('#compass'), {
    needle: element('#compass svg'), pressedClass, reset: actions.north,
  });
  const turn = (selector: string, dir: 1 | -1) => mountHoldButton(element(selector), {
    pressedClass, start: () => camera.pressTurn(dir), end: () => camera.releaseTurn(dir),
  });
  const step = (selector: string, amount: number) => mountPress(element(selector), {
    pressedClass, tap: () => zoom.nudge(amount),
  });
  function followed(on: boolean): void {
    track.setAttribute('aria-pressed', String(on));
  }
  const controls = [
    stick, zoom, compass, turn('#left', -1), turn('#right', 1), step('#wider', -0.125), step('#closer', 0.125),
    mountPress(track, {
      pressedClass, tap: actions.find,
      hold() {
        actions.follow();
        followed(true);
      },
    }),
  ];

  return {
    followed,
    /** Before the camera's own update. */
    update(): void {
      // Read every frame, so that a stick held through camera.release() keeps panning.
      camera.holdPan('stick', stick.value.x, stick.value.y);
      zoom.sync(camera.zoomFraction);
      compass.update(camera.rig.yaw ?? 0);
    },
    dispose(): void {
      for (const control of controls) control.dispose();
      camera.holdPan('stick', 0, 0);
      followed(false);
      pad.hidden = true;
    },
  };
}
