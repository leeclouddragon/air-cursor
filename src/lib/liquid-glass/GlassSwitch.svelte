<script lang="ts">
  // Svelte 5 native port of Liquid Glass `Switch` (MIT — bilalgursen/liquid-glass).
  // Authentic draggable & flickable Apple Liquid Glass switch whose frosted knob
  // swells into a clear refractive optical droplet as it glides across the track.
  import { drawTrack, scaleOptics } from './controls/draw';
  import {
    PRESS,
    pressedLens,
    saturate,
    sliderOptics,
    stepSpring,
    type Spring,
  } from './controls/physics';
  import { getGlassRuntime, type GlassViewHandle, type GlassViewSpec } from './controls/runtime';

  interface Props {
    checked?: boolean;
    onChange?: (checked: boolean) => void;
    color?: string;
    size?: 'sm' | 'md' | 'lg';
    disabled?: boolean;
    ariaLabel?: string;
    lensScale?: number;
    refraction?: number;
    knobBounce?: number;
  }

  let {
    checked = false,
    onChange,
    color = '#2b8cff',
    size = 'sm',
    disabled = false,
    ariaLabel,
    lensScale = 1.55,
    refraction = 26,
    knobBounce = 0.3,
  }: Props = $props();

  const TRACK = { w: 137, h: 60 };
  const KNOB = { w: 81, h: 51 };
  const PAD = (TRACK.h - KNOB.h) / 2;
  const MARGIN = { x: 60, top: 50, bottom: 130 };
  const heights = { sm: 21, md: 26, lg: 34 };
  const FLICK = { speed: 0.11, window: 80 };

  const unit = $derived(heights[size] / TRACK.h);
  const w = $derived(TRACK.w * unit);
  const h = $derived(TRACK.h * unit);
  const travel = TRACK.w - KNOB.w - PAD * 2;

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let handle: GlassViewHandle | null = null;

  const sim = {
    pos: { x: 0, v: 0 } as Spring,
    press: { x: 0, v: 0 } as Spring,
    pressed: false,
    dragPos: null as number | null,
    on: false,
    initialized: false,
  };

  let drag: {
    id: number;
    startX: number;
    startPos: number;
    moved: boolean;
    trail: { x: number; t: number }[];
  } | null = null;

  $effect(() => {
    sim.on = checked;
    if (!sim.initialized) {
      sim.initialized = true;
      sim.pos.x = checked ? 1 : 0;
    }
    handle?.invalidate();
  });

  function buildSpec(): GlassViewSpec {
    const u = unit;
    const ww = w;
    const hh = h;
    const col = color;
    const ls = lensScale;
    const refr = refraction;
    const bounce = knobBounce;
    return {
      width: (TRACK.w + MARGIN.x * 2) * u,
      height: (TRACK.h + MARGIN.top + MARGIN.bottom) * u,
      unit: u,
      cursorLight: true,
      step(dt, reduced) {
        const target = sim.dragPos ?? (sim.on ? 1 : 0);
        if (reduced) {
          sim.pos = { x: target, v: 0 };
          sim.press = { x: sim.pressed ? 1 : 0, v: 0 };
          return false;
        }
        const travelling = sim.dragPos === null && Math.abs(sim.pos.x - target) > 0.08;
        const a =
          sim.dragPos !== null
            ? stepSpring(sim.pos, target, 40, 1, dt)
            : stepSpring(sim.pos, target, 15, 1 - bounce, dt);
        const b = stepSpring(
          sim.press,
          sim.pressed || travelling ? 1 : 0,
          PRESS.omega,
          PRESS.zeta,
          dt
        );
        return a || b;
      },
      draw(bg, _fg, tokens) {
        drawTrack(bg, {
          x: MARGIN.x * u,
          y: (MARGIN.top + TRACK.h / 2) * u,
          length: ww,
          height: hh,
          fillEnd: (MARGIN.x + TRACK.w) * u,
          track: tokens.track,
          accent: col || tokens.accent,
          fillOpacity: saturate(sim.pos.x),
        });
        const k = (KNOB.h * ls) / 120;
        const o = { ...scaleOptics(sliderOptics, k), refraction: refr, cornerRadius: 999 };
        const lens = pressedLens(
          sim.press.x,
          KNOB,
          { w: KNOB.w * ls, h: KNOB.h * ls },
          1,
          o
        );
        return {
          ...lens,
          x: MARGIN.x + PAD + KNOB.w / 2 + sim.pos.x * travel,
          y: MARGIN.top + TRACK.h / 2,
          stretchX: 1,
          stretchY: 1,
          shiftX: 0,
          frostCenter: '#ffffff',
          frostEdge: '#e9ebef',
        };
      },
    };
  }

  $effect(() => {
    const canvas = canvasEl;
    if (!canvas) return;
    let disposed = false;
    getGlassRuntime()
      .then((runtime) => runtime.createView(canvas, buildSpec))
      .then((view) => {
        if (disposed) view.dispose();
        else {
          handle = view;
          handle.invalidate();
        }
      })
      .catch(() => {
        // graceful fallback handled by button styling
      });
    return () => {
      disposed = true;
      handle?.dispose();
      handle = null;
    };
  });

  function localX(e: PointerEvent) {
    return e.clientX - (e.currentTarget as HTMLElement).getBoundingClientRect().left;
  }

  function onPointerDown(e: PointerEvent) {
    if (disabled || e.button !== 0 || drag) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    sim.pressed = true;
    const lx = localX(e);
    drag = {
      id: e.pointerId,
      startX: lx,
      startPos: checked ? 1 : 0,
      moved: false,
      trail: [{ x: lx, t: e.timeStamp }],
    };
    handle?.invalidate();
  }

  function onPointerMove(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    const lx = localX(e);
    drag.trail.push({ x: lx, t: e.timeStamp });
    while (drag.trail.length > 2 && e.timeStamp - drag.trail[0].t > FLICK.window) {
      drag.trail.shift();
    }
    const dx = lx - drag.startX;
    if (!drag.moved && Math.abs(dx) < 3) return;
    drag.moved = true;
    sim.dragPos = saturate(drag.startPos + dx / (travel * unit));
    handle?.invalidate();
  }

  function onPointerUp(e: PointerEvent) {
    if (drag && e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    sim.pressed = false;
    if (!d) return;
    if (e.type === 'pointercancel') {
      sim.dragPos = null;
      handle?.invalidate();
      return;
    }
    const first = d.trail[0];
    const span = e.timeStamp - first.t;
    const speed = span > 0 && span <= FLICK.window * 2 ? (localX(e) - first.x) / span : 0;
    const next = !d.moved
      ? !checked
      : Math.abs(speed) >= FLICK.speed
        ? speed > 0
        : (sim.dragPos ?? 0) > 0.5;
    sim.dragPos = null;
    handle?.invalidate();
    if (next !== checked) {
      onChange?.(next);
    }
  }

  function onKeydown(e: KeyboardEvent) {
    if (disabled) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      onChange?.(!checked);
    }
  }
</script>

<span
  role="switch"
  tabindex={disabled ? -1 : 0}
  aria-checked={checked}
  aria-label={ariaLabel}
  aria-disabled={disabled}
  class="lg-switch"
  style="width: {w}px; height: {h}px;"
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onpointercancel={onPointerUp}
  onclick={(e) => e.stopPropagation()}
  onkeydown={onKeydown}
>
  <canvas
    bind:this={canvasEl}
    aria-hidden="true"
    class="lg-switch-canvas"
    style="left: {-MARGIN.x * unit}px; top: {-MARGIN.top * unit}px; width: {(TRACK.w + MARGIN.x * 2) * unit}px; height: {(TRACK.h + MARGIN.top + MARGIN.bottom) * unit}px;"
  ></canvas>
</span>

<style>
  .lg-switch {
    position: relative;
    display: inline-block;
    flex-shrink: 0;
    border-radius: 999px;
    cursor: pointer;
    touch-action: none;
    outline: none;
  }

  .lg-switch:focus-visible {
    box-shadow: 0 0 0 2px var(--accent);
  }

  .lg-switch[aria-disabled='true'] {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .lg-switch-canvas {
    position: absolute;
    pointer-events: none;
    max-width: none;
  }
</style>
