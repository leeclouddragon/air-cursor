<script lang="ts">
  // Unified macOS Tahoe Liquid Glass Surface (replaces GlassCard + GlassButton + GlassLayer).
  // Combines native 120Hz GPU backdrop-filter refraction with our shared WebGL2 SDF bevel & specular rim.
  import type { Snippet } from 'svelte';
  import { getGlassRenderer, type GlassTarget } from './shader';

  interface Props {
    as?: 'div' | 'button';
    variant?: 'card' | 'menu' | 'pill' | 'orb' | 'tinted';
    shadow?: 'card' | 'float' | 'subtle' | 'none';
    interactive?: boolean;
    disabled?: boolean;
    type?: 'button' | 'submit' | 'reset';
    role?: string;
    tabindex?: number;
    title?: string;
    ariaLabel?: string;
    class?: string;
    children?: Snippet;
    onclick?: (e: MouseEvent) => void;
    onmousedown?: (e: MouseEvent) => void;
    onkeydown?: (e: KeyboardEvent) => void;
  }

  let {
    as = 'div',
    variant = 'card',
    shadow = 'card',
    interactive = as === 'button',
    disabled = false,
    type = 'button',
    role,
    tabindex,
    title,
    ariaLabel,
    class: className = '',
    children,
    onclick,
    onmousedown,
    onkeydown,
  }: Props = $props();

  const useRim = $derived(variant !== 'menu');
  let hostEl: HTMLElement | undefined = $state();
  let canvasEl: HTMLCanvasElement | undefined = $state();

  $effect(() => {
    const host = hostEl;
    const canvas = canvasEl;
    if (!useRim || !host || !canvas) return;

    const renderer = getGlassRenderer();
    const target: GlassTarget = {
      host,
      canvas,
      dirty: true,
      hover: 0,
      press: 0,
      px: 0,
      py: 0,
      tinted: variant === 'tinted',
    };
    renderer.add(target);

    const mark = () => {
      target.dirty = true;
      renderer.wake();
    };

    const ro = new ResizeObserver(mark);
    ro.observe(host);

    const onMove = (e: PointerEvent) => {
      const r = host.getBoundingClientRect();
      target.px = e.clientX - r.left - r.width / 2;
      target.py = e.clientY - r.top - r.height / 2;
      target.hover = 1;
      mark();
    };
    const onLeave = () => {
      target.hover = 0;
      target.press = 0;
      mark();
    };
    const onDown = () => {
      if (disabled) return;
      target.press = 1;
      mark();
    };
    const onUp = () => {
      target.press = 0;
      mark();
    };

    host.addEventListener('pointermove', onMove, { passive: true });
    host.addEventListener('pointerleave', onLeave, { passive: true });
    if (interactive) {
      host.addEventListener('pointerdown', onDown, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
    }

    return () => {
      ro.disconnect();
      renderer.remove(target);
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
      host.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
    };
  });
</script>

{#if as === 'button'}
  <button
    bind:this={hostEl}
    {type}
    {disabled}
    {title}
    aria-label={ariaLabel}
    class="lg-surface lg-{variant} lg-sh-{shadow} {interactive ? 'lg-act' : ''} {className}"
    {onclick}
    {onmousedown}
    {onkeydown}
  >
    {#if useRim}<canvas bind:this={canvasEl} class="lg-rim" aria-hidden="true"></canvas>{/if}
    {@render children?.()}
  </button>
{:else}
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_no_noninteractive_tabindex -->
  <div
    bind:this={hostEl}
    {role}
    tabindex={role ? tabindex : undefined}
    {title}
    aria-label={ariaLabel}
    class="lg-surface lg-{variant} lg-sh-{shadow} {className}"
    {onclick}
    {onmousedown}
    {onkeydown}
  >
    {#if useRim}<canvas bind:this={canvasEl} class="lg-rim" aria-hidden="true"></canvas>{/if}
    {@render children?.()}
  </div>
{/if}

<style>
  .lg-surface {
    position: relative;
    isolation: isolate;
    border: 1px solid var(--border-strong);
  }

  .lg-card {
    background: var(--bg-composer);
  }

  .lg-menu {
    background: var(--bg-elevated);
    box-shadow: var(--shadow-popover);
    overflow: hidden;
  }

  .lg-pill,
  .lg-orb {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--glass-btn-bg);
    border-color: var(--glass-fallback-border);
    -webkit-backdrop-filter: blur(18px) saturate(150%);
    backdrop-filter: blur(18px) saturate(150%);
    user-select: none;
    white-space: nowrap;
  }

  .lg-tinted {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-color: transparent;
    user-select: none;
    white-space: nowrap;
  }

  .lg-act {
    transition:
      transform 180ms var(--ease-spring-crisp),
      background-color 140ms ease,
      color 140ms ease,
      border-color 140ms ease,
      box-shadow 160ms ease;
  }

  .lg-act:active:not(:disabled) {
    transform: scale(0.96);
  }

  .lg-sh-card {
    box-shadow: var(--glass-shadow-card);
  }

  .lg-sh-float {
    box-shadow: var(--shadow-popover);
  }

  .lg-sh-subtle {
    box-shadow: var(--glass-shadow-subtle);
  }

  .lg-sh-none {
    box-shadow: none;
  }

  .lg-rim {
    position: absolute;
    inset: -1px;
    width: calc(100% + 2px);
    height: calc(100% + 2px);
    border-radius: inherit;
    pointer-events: none;
    z-index: 2;
  }

  @media (prefers-reduced-motion: reduce) {
    .lg-act {
      transition: none;
    }
    .lg-act:active:not(:disabled) {
      transform: none;
    }
  }
</style>
