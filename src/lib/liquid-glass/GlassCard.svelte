<script lang="ts">
  // Svelte 5 native port of Liquid Glass `GlassCard` (MIT — bilalgursen/liquid-glass).
  // Renders a frosted refractive glass surface whose edges bend live content underneath
  // with crisp studio shadows and automatic dark/light adaptation.
  import type { Snippet } from 'svelte';
  import GlassLayer from './GlassLayer.svelte';
  import {
    CARD_DARK_DEFAULTS,
    CARD_OPTICS,
    type GlassMaterial,
    type GlassOptics,
  } from './types';

  interface Props {
    children?: Snippet;
    material?: GlassMaterial;
    tint?: number;
    blur?: number;
    live?: boolean;
    optics?: GlassOptics;
    class?: string;
    role?: string;
    tabindex?: number;
    ariaLabel?: string;
    shadow?: 'card' | 'float' | 'none';
    onclick?: (e: MouseEvent) => void;
    onkeydown?: (e: KeyboardEvent) => void;
  }

  let {
    children,
    material = 'clear',
    tint,
    blur = 4,
    live = false,
    optics,
    class: className = '',
    role,
    tabindex,
    ariaLabel,
    shadow = 'card',
    onclick,
    onkeydown,
  }: Props = $props();

  const LIGHT_TINT = 0.78;

  const mergedOptics = $derived<GlassOptics>({
    ...CARD_OPTICS,
    bendDepth: 0.52,
    bendCurve: 14,
    borderColor: '#ffffff',
    borderAlpha: 0.88,
    borderWidth: 0.85,
    outlineColor: '#000000',
    outlineAlpha: 0.075,
    outlineWidth: 0.6,
    light: 0.18,
    rim: 0.6,
    cursorLight: true,
    ...optics,
    dark: {
      tintColor: CARD_DARK_DEFAULTS.tintColor,
      tint: tint ?? CARD_DARK_DEFAULTS.tint,
      borderColor: optics?.borderColor ?? CARD_DARK_DEFAULTS.borderColor,
      borderAlpha: optics?.borderAlpha ?? CARD_DARK_DEFAULTS.borderAlpha,
      outlineColor: optics?.outlineColor ?? CARD_DARK_DEFAULTS.outlineColor,
      outlineAlpha: optics?.outlineAlpha ?? CARD_DARK_DEFAULTS.outlineAlpha,
      ...optics?.dark,
    },
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_no_noninteractive_tabindex -->
<div
  data-glass-host=""
  class="lg-card lg-shadow-{shadow} {className}"
  {role}
  tabindex={role ? tabindex : undefined}
  aria-label={ariaLabel}
  {onclick}
  {onkeydown}
>
  <GlassLayer
    {material}
    tint={tint ?? LIGHT_TINT}
    {blur}
    {live}
    swell={false}
    pull={false}
    optics={mergedOptics}
  />
  <span aria-hidden="true" class="lg-card-shadow"></span>
  {@render children?.()}
</div>

<style>
  .lg-card {
    position: relative;
    isolation: isolate;
    background: var(--glass-fallback-bg);
    border: 1px solid var(--glass-fallback-border);
    -webkit-backdrop-filter: blur(16px) saturate(155%);
    backdrop-filter: blur(16px) saturate(155%);
  }

  .lg-card-shadow {
    pointer-events: none;
    position: absolute;
    inset: 0;
    border-radius: inherit;
    z-index: -2;
  }

  .lg-shadow-card > .lg-card-shadow {
    box-shadow: var(--glass-shadow-card);
  }

  .lg-shadow-float > .lg-card-shadow {
    box-shadow: var(--glass-shadow-float);
  }

  .lg-shadow-none > .lg-card-shadow {
    box-shadow: none;
  }
</style>
