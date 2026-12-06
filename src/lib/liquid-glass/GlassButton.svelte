<script lang="ts">
  // Svelte 5 native port of Liquid Glass `GlassButton` (MIT — bilalgursen/liquid-glass).
  // Swells organically under the pointer with out-of-phase liquid springs, grows when
  // pressed, stretches elastically when dragged, and tracks specular rim light.
  import type { Snippet } from 'svelte';
  import GlassLayer from './GlassLayer.svelte';
  import type { GlassMaterial, GlassOptics } from './types';

  interface Props {
    children?: Snippet;
    material?: GlassMaterial;
    tint?: number;
    blur?: number;
    pull?: boolean;
    swell?: boolean;
    pulse?: number;
    disabled?: boolean;
    title?: string;
    ariaLabel?: string;
    type?: 'button' | 'submit' | 'reset';
    class?: string;
    optics?: GlassOptics;
    onclick?: (e: MouseEvent) => void;
  }

  let {
    children,
    material = 'clear',
    tint = 0.56,
    blur = 2,
    pull = true,
    swell = true,
    pulse = 0,
    disabled = false,
    title,
    ariaLabel,
    type = 'button',
    class: className = '',
    optics,
    onclick,
  }: Props = $props();

  const mergedOptics = $derived<GlassOptics>({
    borderColor: '#ffffff',
    borderAlpha: 0.74,
    borderWidth: 0.8,
    outlineColor: '#000000',
    outlineAlpha: 0.065,
    outlineWidth: 0.55,
    shadow: 0.32,
    rim: 0.65,
    light: 0.26,
    saturation: 1.25,
    ...optics,
    dark: {
      tintColor: '#222226',
      tint: 0.72,
      borderColor: '#ffffff',
      borderAlpha: 0.13,
      outlineColor: '#000000',
      outlineAlpha: 0.26,
      ...optics?.dark,
    },
  });
</script>

<button
  {type}
  {disabled}
  {title}
  aria-label={ariaLabel}
  data-glass-host=""
  class="lg-btn lg-btn-{material} {className}"
  {onclick}
>
  <GlassLayer
    {material}
    {tint}
    {blur}
    {pull}
    {swell}
    {pulse}
    {disabled}
    optics={material === 'clear' ? mergedOptics : optics}
  />
  {@render children?.()}
</button>

<style>
  .lg-btn {
    position: relative;
    isolation: isolate;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    user-select: none;
    white-space: nowrap;
  }

  .lg-btn-clear {
    background: var(--glass-btn-bg);
    border: 1px solid var(--glass-fallback-border);
    box-shadow: var(--glass-shadow-subtle);
  }
</style>
