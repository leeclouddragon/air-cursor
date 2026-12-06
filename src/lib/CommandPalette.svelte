<script lang="ts">
  // Cmd+K Liquid Glass Spotlight Command Palette.
  import { i18n } from './i18n.svelte';
  import { GlassSurface } from './liquid-glass';
  import { macosBackdrop, macosSheet } from './motion';
  import Icon from './Icon.svelte';

  export interface PaletteItem {
    id: string;
    group: string;
    label: string;
    meta?: string;
    run: () => void;
  }

  interface Props {
    items: PaletteItem[];
    query: string;
    onClose: () => void;
  }

  let { items, query = $bindable(), onClose }: Props = $props();
  let index = $state(0);
  let inputEl: HTMLInputElement | undefined = $state();

  $effect(() => {
    void query;
    index = 0;
  });

  $effect(() => {
    window.requestAnimationFrame(() => inputEl?.focus());
  });

  function runItem(item: PaletteItem) {
    onClose();
    item.run();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') return onClose();
    if (!items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      index = (index + 1) % items.length;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      index = (index - 1 + items.length) % items.length;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runItem(items[Math.min(index, items.length - 1)]);
    }
  }
</script>

<div class="palette-backdrop" role="presentation" transition:macosBackdrop={{ duration: 200 }} onclick={onClose}>
  <div class="palette-sheet" transition:macosSheet={{ y: -12, scale: 0.94, duration: 250 }}>
    <GlassSurface
      class="palette-box"
      shadow="float"
      role="dialog"
      ariaLabel={i18n.t.paletteAria}
      tabindex={-1}
      onclick={(e) => e.stopPropagation()}
      onkeydown={onKeydown}
    >
      <div class="palette-input-row">
        <Icon name="search" size={16} class="palette-search-ico" />
        <input
          bind:this={inputEl}
          class="palette-input"
          type="text"
          bind:value={query}
          placeholder={i18n.t.palettePlaceholder}
        />
      </div>
      <div class="palette-list">
        {#if items.length === 0}
          <div class="palette-empty">{i18n.t.paletteEmpty}</div>
        {:else}
          {#each items as item, idx (item.id)}
            <button
              class="palette-item {idx === Math.min(index, items.length - 1) ? 'active' : ''}"
              onclick={() => runItem(item)}
            >
              <span class="palette-tag">{item.group}</span>
              <span class="palette-label">{item.label}</span>
              {#if item.meta}
                <span class="palette-meta mono">{item.meta}</span>
              {/if}
            </button>
          {/each}
        {/if}
      </div>
    </GlassSurface>
  </div>
</div>

<style>
  .palette-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.22); display: flex; align-items: flex-start; justify-content: center; padding-top: 14vh; z-index: 100; }
  .palette-sheet { width: min(560px, calc(100% - 32px)); }
  .palette-sheet :global(.palette-box) { border-radius: 18px; overflow: hidden; display: flex; flex-direction: column; }
  .palette-input-row { display: flex; align-items: center; gap: 10px; padding: 0 16px; border-bottom: 1px solid var(--border); }
  .palette-input-row :global(.palette-search-ico) { color: var(--text-muted); }
  .palette-input { width: 100%; padding: 14px 0; border: none; background: transparent; color: var(--text-primary); font-size: var(--fs-content); line-height: var(--lh-content); outline: none; }
  .palette-input::placeholder { color: var(--text-faint); }
  .palette-list { max-height: 360px; overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 2px; }
  .palette-empty { padding: 20px; text-align: center; color: var(--text-muted); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .palette-item { width: 100%; padding: 8px 10px; border-radius: 9px; display: flex; align-items: center; gap: 10px; text-align: left; color: var(--text-primary); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .palette-item:hover, .palette-item.active { background: var(--bg-surface-hover); }
  .palette-tag { font-size: var(--fs-code); line-height: var(--lh-code); padding: 1px 7px; border-radius: 5px; background: var(--bg-surface); color: var(--text-muted); flex-shrink: 0; }
  .palette-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .palette-meta { font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-muted); flex-shrink: 0; }
</style>
