<script lang="ts">
  // Cmd+K Grouped Spotlight Command Palette (razor-aligned section layout, single active highlight).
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
    onQuery: (q: string) => void;
    onClose: () => void;
  }

  let { items, query, onQuery, onClose }: Props = $props();
  let index = $state(0);
  let inputEl: HTMLInputElement | undefined = $state();
  let listEl: HTMLDivElement | undefined = $state();

  $effect(() => {
    void query;
    index = 0;
  });

  $effect(() => {
    window.requestAnimationFrame(() => inputEl?.focus());
  });

  function scrollActive() {
    window.requestAnimationFrame(() => {
      listEl?.querySelector<HTMLElement>('.active')?.scrollIntoView({ block: 'nearest' });
    });
  }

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
      scrollActive();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      index = (index - 1 + items.length) % items.length;
      scrollActive();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runItem(items[Math.min(index, items.length - 1)]);
    }
  }
</script>

<div class="palette-backdrop" role="presentation" transition:macosBackdrop={{ duration: 170 }} onclick={onClose}>
  <div class="palette-sheet" transition:macosSheet={{ y: -10, scale: 0.96, duration: 210 }}>
    <GlassSurface
      variant="menu"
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
          value={query}
          oninput={(e) => onQuery(e.currentTarget.value)}
          placeholder={i18n.t.palettePlaceholder}
        />
      </div>
      <div class="palette-list-wrap">
        <div class="palette-list" role="listbox" bind:this={listEl}>
          {#if items.length === 0}
            <div class="palette-empty">{i18n.t.paletteEmpty}</div>
          {:else}
            {#each items as item, idx (item.id)}
              {@const isActive = idx === Math.min(index, items.length - 1)}
              {#if idx === 0 || items[idx - 1].group !== item.group}
                <div class="palette-group-head {idx > 0 ? 'has-sep' : ''}">{item.group}</div>
              {/if}
              <button
                type="button"
                role="option"
                aria-selected={isActive}
                class="palette-item {isActive ? 'active' : ''}"
                onmouseenter={() => (index = idx)}
                onmousedown={(e) => e.preventDefault()}
                onclick={() => runItem(item)}
              >
                <span class="palette-label">{item.label}</span>
                {#if item.meta}
                  <span class="palette-meta mono">{item.meta}</span>
                {/if}
              </button>
            {/each}
          {/if}
        </div>
        <div class="palette-bottom-fade" aria-hidden="true"></div>
      </div>
    </GlassSurface>
  </div>
</div>

<style>
  .palette-backdrop { position: fixed; inset: 0; background: var(--scrim); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); display: flex; align-items: flex-start; justify-content: center; padding-top: 14vh; z-index: var(--z-modal); }
  .palette-sheet { width: min(560px, calc(100% - 32px)); }
  .palette-sheet :global(.palette-box) { border-radius: var(--radius-xl); overflow: hidden; display: flex; flex-direction: column; }
  .palette-input-row { display: flex; align-items: center; gap: 10px; padding: 0 16px; border-bottom: 1px solid var(--border); }
  .palette-input-row :global(.palette-search-ico) { color: var(--text-muted); }
  .palette-input { width: 100%; padding: 13px 0; border: none; background: transparent; color: var(--text-primary); font-size: var(--fs-content); line-height: var(--lh-content); letter-spacing: -0.01em; outline: none; }
  .palette-input::placeholder { color: var(--text-faint); }
  .palette-list-wrap { position: relative; }
  .palette-list { max-height: 368px; overflow-y: auto; overscroll-behavior: contain; scroll-padding-block: 8px; padding: 6px 6px 14px; display: flex; flex-direction: column; gap: 1px; }
  .palette-bottom-fade { position: absolute; left: 0; right: 0; bottom: 0; height: 16px; pointer-events: none; background: linear-gradient(to top, var(--bg-elevated) 10%, transparent 100%); }
  .palette-group-head { padding: 5px 10px 3px; font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--text-faint); user-select: none; }
  .palette-group-head.has-sep { margin-top: 4px; padding-top: 8px; border-top: 1px solid var(--border); }
  .palette-empty { padding: 24px; text-align: center; color: var(--text-muted); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .palette-item { width: 100%; min-height: 34px; padding: 6px 10px; border-radius: 10px; display: flex; align-items: center; gap: 12px; text-align: left; color: var(--text-primary); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .palette-item.active { background: var(--bg-surface-hover); }
  .palette-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .palette-meta { font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-faint); flex-shrink: 0; }
  .palette-item.active .palette-meta { color: var(--text-muted); }
</style>
