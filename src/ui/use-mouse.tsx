import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ComponentProps } from 'react';
import { Box, measureElement, useStdin, useStdout, type DOMElement } from 'ink';
import type { PointerEvent, WheelEvent } from './mouse-input.js';

type Point = { x: number; y: number };
type Handlers = {
  onPress?: ((point: Point) => void) | undefined;
  onDrag?: ((point: Point) => void) | undefined;
  onHover?: ((hovered: boolean) => void) | undefined;
  onPressed?: ((pressed: boolean) => void) | undefined;
};
type Regions = Map<DOMElement, { current: Handlers }>;
export const MouseRegions = createContext<Regions | null>(null);

/** Ink measures the rendered boxes, including padding and resize. */
export function MouseRegion({ onPress, onDrag, onHover, onPressed, ...props }: Omit<ComponentProps<typeof Box>, 'ref'> & Handlers) {
  const regions = useContext(MouseRegions);
  const handlers = useRef<Handlers>({});
  handlers.current = { onPress, onDrag, onHover, onPressed };
  const enabled = Boolean(onPress || onDrag || onHover || onPressed);
  const register = useCallback((node: DOMElement | null) => {
    if (!regions || !node || !enabled) return;
    regions.set(node, handlers);
    return () => { regions.delete(node); };
  }, [regions, enabled]);
  return <Box {...props} ref={register} />;
}

export function useTerminalMouse(onWheel: (event: WheelEvent) => void, enabled: boolean): Regions {
  const { stdin } = useStdin();
  const { stdout } = useStdout();
  const regions = useMemo<Regions>(() => new Map(), []);
  const wheel = useRef(onWheel);
  wheel.current = onWheel;
  useEffect(() => {
    if (!enabled || process.env.INK_SCREEN_READER === 'true') return;
    let pressed: DOMElement | null = null;
    let hovered: DOMElement | null = null;
    const scroll = (event: WheelEvent): void => { if (!event.shift) wheel.current(event); };
    const hover = (node: DOMElement | null): void => {
      if (hovered === node) return;
      if (hovered) regions.get(hovered)?.current.onHover?.(false);
      hovered = node;
      if (hovered) regions.get(hovered)?.current.onHover?.(true);
    };
    const release = (): DOMElement | null => {
      const node = pressed;
      pressed = null;
      if (node) regions.get(node)?.current.onPressed?.(false);
      return node;
    };
    const pointer = (event: PointerEvent): void => {
      if (event.shift || event.alt || event.ctrl) {
        hover(null);
        if (event.phase === 'down' || event.phase === 'up') release();
        return;
      }
      if (event.phase === 'drag') {
        const handler = pressed && regions.get(pressed)?.current.onDrag;
        if (pressed && handler) {
          const box = measureElement(pressed);
          handler({ x: event.x - box.x, y: event.y - box.y });
        }
        return;
      }
      let hit: DOMElement | null = null;
      let point = { x: 0, y: 0 };
      for (const node of regions.keys()) {
        const box = measureElement(node);
        point = { x: event.x - box.x, y: event.y - box.y };
        if (point.x >= 0 && point.y >= 0 && point.x < box.width && point.y < box.height) { hit = node; break; }
      }
      hover(hit);
      if (event.phase === 'down') {
        release();
        pressed = hit;
        if (hit) {
          const handler = regions.get(hit)?.current;
          handler?.onPressed?.(true);
          handler?.onDrag?.(point);
        }
      } else if (event.phase === 'up') {
        const previous = release();
        if (hit && hit === previous) regions.get(hit)?.current.onPress?.(point);
      }
    };
    stdin.on('ohmycli:wheel', scroll);
    stdin.on('ohmycli:pointer', pointer);
    const tty = Boolean((stdout as NodeJS.WriteStream).isTTY);
    if (tty) stdout.write('\u001b[?1003h\u001b[?1006h');
    return () => {
      stdin.off('ohmycli:wheel', scroll);
      stdin.off('ohmycli:pointer', pointer);
      hover(null);
      release();
      if (tty) stdout.write('\u001b[?1003l\u001b[?1006l');
    };
  }, [stdin, stdout, enabled, regions]);
  return regions;
}
