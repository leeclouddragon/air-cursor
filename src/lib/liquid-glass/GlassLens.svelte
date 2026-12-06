<script lang="ts">
  // Spring-gliding Liquid Glass segmented lens (0% idle CPU, zero vertical bounce in `compact` mode).
  import { SPRING, SpringValue } from '../motion';
  import { getGlassRenderer, type GlassTarget } from './shader';

  interface Props {
    value: string | number | null;
    disabled?: boolean;
    compact?: boolean;
  }

  let { value, disabled = false, compact = false }: Props = $props();

  let pillEl: HTMLSpanElement | undefined = $state();
  let canvasEl: HTMLCanvasElement | undefined = $state();
  let visible = $state(false);
  let gliding = $state(false);
  let x = $state(0);
  let y = $state(0);
  let w = $state(0);
  let h = $state(0);

  let syncFn: ((animate: boolean) => void) | null = null;
  let initialized = false;

  $effect(() => {
    const pill = pillEl;
    const canvas = canvasEl;
    const root = pill?.parentElement;
    if (!pill || !canvas || !root || disabled) return;

    const renderer = getGlassRenderer();
    const target: GlassTarget = {
      host: pill,
      canvas,
      dirty: true,
      hover: 0,
      press: 0,
      px: 0,
      py: 0,
      tinted: false,
    };
    renderer.add(target);

    let settledCount = 0;
    const checkSettled = (s: boolean) => {
      if (!s) return;
      settledCount++;
      if (settledCount >= 2) {
        gliding = false;
        target.hover = 0;
        target.dirty = true;
        renderer.wake();
      }
    };

    const sx = new SpringValue(0, SPRING.CRISP, (v, s) => {
      x = v;
      checkSettled(s);
    });
    const sw = new SpringValue(0, SPRING.CRISP, (v, s) => {
      w = v;
      target.dirty = true;
      renderer.wake();
      checkSettled(s);
    });

    const measure = () => {
      const sel = root.querySelector<HTMLElement>('[aria-checked="true"], [aria-selected="true"]');
      if (!sel) return null;
      const a = root.getBoundingClientRect();
      const b = sel.getBoundingClientRect();
      if (b.width < 2 || b.height < 2) return null;
      return { x: b.left - a.left, y: b.top - a.top, w: b.width, h: b.height };
    };

    const sync = (animate: boolean) => {
      const box = measure();
      if (!box) return;
      y = box.y;
      h = box.h;
      visible = true;
      if (!animate || !initialized) {
        initialized = true;
        sx.jump(box.x);
        sw.jump(box.w);
        target.dirty = true;
        renderer.wake();
        return;
      }
      settledCount = 0;
      gliding = true;
      target.hover = 1;
      target.dirty = true;
      renderer.wake();
      sx.setTarget(box.x);
      sw.setTarget(box.w);
    };

    syncFn = sync;
    sync(false);

    const ro = new ResizeObserver(() => sync(false));
    ro.observe(root);

    return () => {
      ro.disconnect();
      sx.cancel();
      sw.cancel();
      renderer.remove(target);
      syncFn = null;
    };
  });

  $effect(() => {
    void value;
    window.requestAnimationFrame(() => syncFn?.(true));
  });
</script>

<span
  bind:this={pillEl}
  aria-hidden="true"
  class="lg-lens {gliding && !compact ? 'is-swell' : ''}"
  style="opacity: {visible ? 1 : 0}; transform: translate3d({x.toFixed(2)}px, {y.toFixed(2)}px, 0); width: {w.toFixed(2)}px; height: {h.toFixed(2)}px;"
>
  <canvas bind:this={canvasEl} class="lg-lens-rim"></canvas>
</span>

<style>
  .lg-lens {
    position: absolute;
    top: 0;
    left: 0;
    border-radius: 999px;
    background: var(--glass-highlight-bg);
    box-shadow: var(--active-row-shadow);
    pointer-events: none;
    z-index: 1;
    transition: box-shadow 180ms ease;
    will-change: transform, width;
  }

  .lg-lens.is-swell {
    box-shadow: var(--glass-shadow-subtle);
  }

  .lg-lens-rim {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border-radius: inherit;
    pointer-events: none;
  }
</style>
