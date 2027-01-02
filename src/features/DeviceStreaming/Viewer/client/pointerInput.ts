import { normalizeViewPoint, type ViewerInput } from '@lobechat/electron-client-ipc/streaming';

// A Simulator gets touches (one finger); the main display gets a mouse with every button and hover.
const MOUSE_BUTTONS: Record<number, 'left' | 'middle' | 'right'> = {
  0: 'left',
  1: 'middle',
  2: 'right',
};
const WHEEL_LINE_PX = 16;

export type PointLocator = (
  event: { clientX: number; clientY: number },
  clamp: boolean,
) => { x: number; y: number } | undefined;
const MODIFIER_CODE = /^(Alt|Control|Meta|Shift)(Left|Right)$|^CapsLock$|^Fn$/;
const MODIFIER_FLAGS = [
  ['Meta', 'metaKey'],
  ['Shift', 'shiftKey'],
  ['Alt', 'altKey'],
  ['Control', 'ctrlKey'],
] as const;

/**
 * Turns pointer, wheel and key events on the stream canvas into viewer input. Coordinates are 0..1
 * of the picture; moves are coalesced to one per animation frame. Returns the detach function.
 */
export const attachPointerInput = (
  canvas: HTMLCanvasElement,
  deps: {
    /** Whether the main display is streamed: mouse semantics instead of touch. */
    isDisplay: () => boolean;
    locate?: () => PointLocator | undefined;
    /** Whether a touch source still takes the wheel: an Android phone scrolls with it. */
    scrollsWithWheel?: () => boolean;
    /** `capsLock`: the lock's state, sent with the keys of a real key event. */
    sendInput: (input: ViewerInput, capsLock?: boolean) => void;
  },
) => {
  const { isDisplay, locate, scrollsWithWheel = () => false, sendInput } = deps;
  let activePointer: number | undefined;
  let pendingMove: ViewerInput | undefined;
  /** Keys pressed into the stream: the streamed Mac keeps them down until it gets their keyup. */
  const held = new Set<string>();

  const releaseKeysHeldWithMeta = () => {
    for (const code of held) {
      if (MODIFIER_CODE.test(code)) continue;
      held.delete(code);
      sendInput({ code, phase: 'up', t: 'key' });
    }
  };

  // A modifier pressed before the picture had focus (⌘` into this window) never sent its keydown
  // here, and synthesized keystrokes send none at all: each event's own flags are the truth.
  const syncModifiers = (event: KeyboardEvent | MouseEvent) => {
    for (const [name, flag] of MODIFIER_FLAGS) {
      if (event instanceof KeyboardEvent && event.code.startsWith(name)) continue;
      const sides = [`${name}Left`, `${name}Right`].filter((code) => held.has(code));
      if (event[flag] && sides.length === 0) {
        held.add(`${name}Left`);
        sendInput({ code: `${name}Left`, phase: 'down', t: 'key' });
      } else if (!event[flag] && sides.length > 0) {
        if (name === 'Meta') releaseKeysHeldWithMeta();
        for (const code of sides) {
          held.delete(code);
          sendInput({ code, phase: 'up', t: 'key' });
        }
      }
    }
  };

  const toPoint = (event: MouseEvent, clamp: boolean) => {
    if (canvas.width === 0) return undefined;
    const locator = locate?.();
    if (locator) return locator(event, clamp);
    return normalizeViewPoint(
      { x: event.clientX, y: event.clientY },
      canvas.getBoundingClientRect(),
      canvas,
      { clamp },
    );
  };

  const queueMove = (input: ViewerInput) => {
    if (!pendingMove) {
      requestAnimationFrame(() => {
        if (pendingMove) sendInput(pendingMove);
        pendingMove = undefined;
      });
    }
    pendingMove = input;
  };

  const onPointerDown = (event: PointerEvent) => {
    const point = toPoint(event, false);
    if (!point) return;
    canvas.focus();
    if (isDisplay()) {
      const button = MOUSE_BUTTONS[event.button];
      if (!button) return;
      canvas.setPointerCapture(event.pointerId);
      pendingMove = undefined;
      syncModifiers(event);
      sendInput({ button, phase: 'down', t: 'mouse', ...point });
      return;
    }
    if (activePointer !== undefined) return;
    activePointer = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    sendInput({ phase: 'down', points: [point], t: 'touch' });
  };

  const onPointerMove = (event: PointerEvent) => {
    if (isDisplay()) {
      // While a button is held the drag may leave the picture and must end at its edge.
      const point = toPoint(event, event.buttons !== 0);
      if (point) queueMove({ t: 'mouse-move', ...point });
      return;
    }
    if (event.pointerId !== activePointer) return;
    const point = toPoint(event, true);
    if (point) queueMove({ phase: 'move', points: [point], t: 'touch' });
  };

  const onPointerEnd = (event: PointerEvent) => {
    const point = toPoint(event, true);
    if (isDisplay()) {
      const button = MOUSE_BUTTONS[event.button];
      pendingMove = undefined;
      if (button && point) sendInput({ button, phase: 'up', t: 'mouse', ...point });
      return;
    }
    if (event.pointerId !== activePointer) return;
    activePointer = undefined;
    pendingMove = undefined;
    if (point) sendInput({ phase: 'up', points: [point], t: 'touch' });
  };

  const onContextMenu = (event: Event) => event.preventDefault();

  const onWheel = (event: WheelEvent) => {
    if (!isDisplay() && !scrollsWithWheel()) return;
    event.preventDefault();
    const point = toPoint(event, true);
    if (!point) return;
    const scale =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? WHEEL_LINE_PX
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? canvas.clientHeight
          : 1;
    sendInput({ dx: event.deltaX * scale, dy: event.deltaY * scale, t: 'wheel', ...point });
  };

  const onKey = (event: KeyboardEvent) => {
    const down = event.type === 'keydown';
    // A Mac's Caps Lock says on and off rather than pressed: the state lets a PC's follow it.
    const capsLock = event.getModifierState?.('CapsLock');
    // macOS sends no keyup for a key released while ⌘ is down, so letting go of ⌘ releases them.
    if (
      !down &&
      (event.code === 'MetaLeft' || event.code === 'MetaRight') &&
      held.has(event.code)
    ) {
      releaseKeysHeldWithMeta();
    }
    // A key pressed into the stream is released there wherever focus has moved since.
    if (!down && held.delete(event.code)) {
      event.preventDefault();
      sendInput({ code: event.code, phase: 'up', t: 'key' }, capsLock);
      return;
    }
    // Keys go to the stream while the picture (or nothing) has focus; a focused picker or menu
    // in the title bar, including its popups, keeps its own keys.
    if (event.target !== canvas && event.target !== document.body) return;
    // The Simulator repeats a held key itself; macOS does not repeat injected keys, so the
    // viewer's own repeats are forwarded for the display.
    if (event.repeat && !isDisplay()) return;
    event.preventDefault();
    syncModifiers(event);
    if (down) held.add(event.code);
    sendInput({ code: event.code, phase: down ? 'down' : 'up', t: 'key' }, capsLock);
  };

  /** A window that loses focus never sees the keyups, so everything still held is let go. */
  const releaseHeld = () => {
    for (const code of held) sendInput({ code, phase: 'up', t: 'key' });
    held.clear();
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerEnd);
  canvas.addEventListener('pointercancel', onPointerEnd);
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onKey);
  window.addEventListener('blur', releaseHeld);

  return {
    /** A new source starts with no finger down, no queued move and no key held. Held keys are
     * released to the current source first: a refused switch keeps it streaming. */
    reset: () => {
      activePointer = undefined;
      pendingMove = undefined;
      releaseHeld();
    },
    detach: () => {
      releaseHeld();
      window.removeEventListener('blur', releaseHeld);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerEnd);
      canvas.removeEventListener('pointercancel', onPointerEnd);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    },
  };
};
