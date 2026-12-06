<script lang="ts">
  // Lightweight macOS image preview lightbox for user attachments & tool-generated images.
  import { onDestroy, onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import { i18n } from './i18n.svelte';
  import { folderName } from './helpers';
  import { loadImageDataUrl } from './ipc';
  import { GlassSurface } from './liquid-glass';
  import { macosBackdrop, macosSheet } from './motion';

  interface Props {
    path: string;
    onClose: () => void;
    onOpenLocalPath?: (path: string) => void;
  }

  let { path, onClose, onOpenLocalPath }: Props = $props();
  let src = $state<string | null>(null);
  let failed = $state(false);
  let zoomed = $state(false);

  $effect(() => {
    const current = path;
    src = null;
    failed = false;
    zoomed = false;
    void loadImageDataUrl(current).then((dataUrl) => {
      if (path !== current) return;
      if (dataUrl) src = dataUrl;
      else failed = true;
    });
  });

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  }

  onMount(() => window.addEventListener('keydown', onKey));
  onDestroy(() => window.removeEventListener('keydown', onKey));
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="lightbox-backdrop" role="presentation" transition:macosBackdrop={{ duration: 180 }} onclick={onClose}>
  <div
    class="lightbox-shell"
    role="dialog"
    aria-modal="true"
    aria-label={folderName(path)}
    tabindex="-1"
    transition:macosSheet={{ duration: 220 }}
    onclick={(e) => e.stopPropagation()}
  >
    <GlassSurface variant="menu" class="lightbox-card" shadow="float">
      <div class="lightbox-head">
        <span class="lightbox-name mono" title={path}>{folderName(path)}</span>
        <div class="lightbox-actions">
          {#if onOpenLocalPath && !path.startsWith('data:')}
            <button class="lightbox-btn" onclick={() => onOpenLocalPath?.(path)}>
              <span>{i18n.t.openOriginal}</span>
              <Icon name="arrow-up-right" size={12} />
            </button>
          {/if}
          <button class="lightbox-close" aria-label={i18n.t.closeLightbox} onclick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>
      <div class="lightbox-stage">
        {#if src}
          <button type="button" class="lightbox-img-wrap {zoomed ? 'is-zoomed' : ''}" onclick={() => (zoomed = !zoomed)}>
            <img class="lightbox-img" {src} alt={folderName(path)} />
          </button>
        {:else if failed}
          <div class="lightbox-fallback">
            <Icon name="image" size={16} />
            <span class="mono">{path}</span>
          </div>
        {:else}
          <div class="lightbox-loading">{i18n.t.loadingPreview}</div>
        {/if}
      </div>
    </GlassSurface>
  </div>
</div>

<style>
  .lightbox-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-lightbox);
    background: var(--scrim);
    -webkit-backdrop-filter: blur(6px);
    backdrop-filter: blur(6px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 36px;
  }
  .lightbox-shell {
    max-width: min(920px, 92vw);
    max-height: 88vh;
    display: flex;
  }
  .lightbox-shell :global(.lightbox-card) {
    border-radius: var(--radius-xl);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    max-height: 88vh;
    min-width: 320px;
  }
  .lightbox-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 12px 10px 16px;
    border-bottom: 1px solid var(--border);
  }
  .lightbox-name {
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .lightbox-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .lightbox-btn {
    height: 26px;
    padding: 0 9px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-strong);
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    color: var(--text-secondary);
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .lightbox-btn:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }
  .lightbox-close {
    width: 26px;
    height: 26px;
    border-radius: var(--radius-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
  }
  .lightbox-close:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }
  .lightbox-stage {
    padding: 16px;
    background: var(--bg-code);
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: auto;
    overscroll-behavior: contain;
    min-height: 200px;
  }
  .lightbox-img-wrap {
    padding: 0;
    display: inline-flex;
    cursor: zoom-in;
    border-radius: var(--radius-md);
  }
  .lightbox-img-wrap.is-zoomed {
    cursor: zoom-out;
  }
  .lightbox-img {
    max-width: 100%;
    max-height: calc(88vh - 86px);
    object-fit: contain;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    display: block;
  }
  .lightbox-img-wrap.is-zoomed .lightbox-img {
    max-width: none;
    max-height: none;
  }
  .lightbox-fallback,
  .lightbox-loading {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--text-muted);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    padding: 32px;
  }
</style>
