<script lang="ts">
  import Icon, { type IconName } from './Icon.svelte';
  import { i18n } from './i18n.svelte';
  import { GlassSurface } from './liquid-glass';
  import { macosBackdrop, macosSheet } from './motion';

  export type ThemeMode = 'system' | 'light' | 'dark';
  export type ThemePreset = 'cursor' | 'codex' | 'antigravity';
  export type ThemeAccent = 'default' | 'orange' | 'graphite' | 'emerald' | 'indigo';
  export type ThemeContrast = 'default' | 'strong';

  export interface AppearanceState {
    mode: ThemeMode;
    preset: ThemePreset;
    accent: ThemeAccent;
    contrast: ThemeContrast;
  }

  interface Props {
    value: AppearanceState;
    resolvedTheme: 'light' | 'dark';
    onChange: (next: AppearanceState) => void;
    onClose: () => void;
  }

  let { value, resolvedTheme, onChange, onClose }: Props = $props();

  const modes: Array<{ id: ThemeMode; icon: IconName }> = [
    { id: 'system', icon: 'monitor' },
    { id: 'light', icon: 'sun' },
    { id: 'dark', icon: 'moon' },
  ];

  const presets: ThemePreset[] = ['cursor', 'codex', 'antigravity'];
  const accents: ThemeAccent[] = ['default', 'orange', 'graphite', 'emerald', 'indigo'];

  const modeLabel = (m: ThemeMode) =>
    m === 'system'
      ? i18n.t.appearanceModeSystem
      : m === 'light'
        ? i18n.t.appearanceModeLight
        : i18n.t.appearanceModeDark;

  const presetLabel = (p: ThemePreset) =>
    p === 'cursor'
      ? i18n.t.appearancePresetCursor
      : p === 'codex'
        ? i18n.t.appearancePresetCodex
        : i18n.t.appearancePresetAntigravity;

  const accentLabel = (a: ThemeAccent) =>
    a === 'default'
      ? i18n.t.appearanceAccentDefault
      : a === 'orange'
        ? i18n.t.appearanceAccentOrange
        : a === 'graphite'
          ? i18n.t.appearanceAccentGraphite
          : a === 'emerald'
            ? i18n.t.appearanceAccentEmerald
            : i18n.t.appearanceAccentIndigo;

  const isDefault = $derived(
    value.mode === 'system' &&
      value.preset === 'cursor' &&
      value.accent === 'default' &&
      value.contrast === 'default'
  );

  function update(patch: Partial<AppearanceState>) {
    onChange({ ...value, ...patch });
  }

  function resetAll() {
    onChange({ mode: 'system', preset: 'cursor', accent: 'default', contrast: 'default' });
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onClose()} />

<div class="ap-backdrop" role="presentation" transition:macosBackdrop={{ duration: 170 }} onclick={onClose}>
  <div class="ap-sheet" transition:macosSheet={{ y: -8, scale: 0.96, duration: 210 }}>
    <GlassSurface
      variant="menu"
      class="ap-card"
      shadow="float"
      role="dialog"
      ariaLabel={i18n.t.appearanceTitle}
      tabindex={-1}
      onclick={(e) => e.stopPropagation()}
    >
      <header class="ap-head">
        <div class="ap-head-text">
          <h2 class="ap-title">{i18n.t.appearanceTitle}</h2>
          <p class="ap-sub">{i18n.t.appearanceSubtitle}</p>
        </div>
        <div class="ap-head-actions">
          {#if !isDefault}
            <button class="ap-reset" onclick={resetAll}>{i18n.t.appearanceReset}</button>
          {/if}
          <button class="ap-close" onclick={onClose} aria-label={i18n.t.closeError}>
            <Icon name="close" size={14} />
          </button>
        </div>
      </header>

      <div class="ap-body">
        <div class="ap-row">
          <span class="ap-label">{i18n.t.appearanceTheme}</span>
          <div class="ap-seg" role="radiogroup" aria-label={i18n.t.appearanceTheme}>
            {#each modes as m (m.id)}
              <button
                type="button"
                role="radio"
                aria-checked={value.mode === m.id}
                class="ap-seg-btn {value.mode === m.id ? 'is-active' : ''}"
                onclick={() => update({ mode: m.id })}
              >
                <Icon name={m.icon} size={14} />
                <span>{modeLabel(m.id)}</span>
              </button>
            {/each}
          </div>
        </div>

        <div class="ap-section">
          <span class="ap-label">{i18n.t.appearancePreset}</span>
          <div class="ap-presets" role="radiogroup" aria-label={i18n.t.appearancePreset}>
            {#each presets as p (p)}
              <button
                type="button"
                role="radio"
                aria-checked={value.preset === p}
                class="ap-preset-card {value.preset === p ? 'is-active' : ''}"
                onclick={() => update({ preset: p })}
              >
                <div class="ap-preview" data-theme={resolvedTheme} data-preset={p}>
                  <div class="ap-prev-side">
                    <span class="ap-prev-bar is-short"></span>
                    <span class="ap-prev-bar"></span>
                    <span class="ap-prev-bar is-dim"></span>
                  </div>
                  <div class="ap-prev-main">
                    <span class="ap-prev-bubble"></span>
                    <span class="ap-prev-line"></span>
                    <span class="ap-prev-line is-short"></span>
                    <span class="ap-prev-dot"></span>
                  </div>
                </div>
                <span class="ap-preset-name">{presetLabel(p)}</span>
              </button>
            {/each}
          </div>
        </div>

        <div class="ap-row">
          <span class="ap-label">{i18n.t.appearanceAccent}</span>
          <div class="ap-accents" role="radiogroup" aria-label={i18n.t.appearanceAccent}>
            {#each accents as a (a)}
              <button
                type="button"
                role="radio"
                aria-checked={value.accent === a}
                class="ap-swatch is-{a} {value.accent === a ? 'is-active' : ''}"
                title={accentLabel(a)}
                aria-label={accentLabel(a)}
                onclick={() => update({ accent: a })}
              >
                <span class="ap-swatch-fill"></span>
              </button>
            {/each}
          </div>
        </div>

        <div class="ap-row">
          <span class="ap-label">{i18n.t.appearanceContrast}</span>
          <div class="ap-seg" role="radiogroup" aria-label={i18n.t.appearanceContrast}>
            <button
              type="button"
              role="radio"
              aria-checked={value.contrast === 'default'}
              class="ap-seg-btn {value.contrast === 'default' ? 'is-active' : ''}"
              onclick={() => update({ contrast: 'default' })}
            >
              {i18n.t.appearanceContrastDefault}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={value.contrast === 'strong'}
              class="ap-seg-btn {value.contrast === 'strong' ? 'is-active' : ''}"
              onclick={() => update({ contrast: 'strong' })}
            >
              {i18n.t.appearanceContrastStrong}
            </button>
          </div>
        </div>
      </div>
    </GlassSurface>
  </div>
</div>

<style>
  .ap-backdrop {
    position: fixed;
    inset: 0;
    background: var(--scrim);
    -webkit-backdrop-filter: blur(6px);
    backdrop-filter: blur(6px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    z-index: var(--z-modal);
  }
  .ap-sheet { width: min(468px, 100%); }
  .ap-sheet :global(.ap-card) {
    border-radius: var(--radius-xl);
    padding: 18px 20px 20px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .ap-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .ap-head-text { display: flex; flex-direction: column; gap: 2px; }
  .ap-title {
    font-size: var(--fs-h2);
    line-height: var(--lh-h2);
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--text-primary);
  }
  .ap-sub {
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-muted);
  }
  .ap-head-actions { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .ap-reset {
    height: 28px;
    padding: 0 10px;
    border-radius: 8px;
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    font-weight: 500;
    color: var(--text-secondary);
  }
  .ap-reset:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .ap-close {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
  }
  .ap-close:hover { background: var(--bg-surface-hover); color: var(--text-primary); }

  .ap-body { display: flex; flex-direction: column; gap: 16px; }
  .ap-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
  }
  .ap-section { display: flex; flex-direction: column; gap: 9px; }
  .ap-label {
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-primary);
    flex-shrink: 0;
  }

  .ap-seg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    border-radius: 10px;
    background: var(--glass-track-bg);
    border: 1px solid var(--border);
  }
  .ap-seg-btn {
    height: 28px;
    padding: 0 10px;
    border-radius: 7px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-secondary);
  }
  .ap-seg-btn:hover { color: var(--text-primary); }
  .ap-seg-btn.is-active {
    background: var(--bg-active);
    color: var(--text-primary);
    box-shadow: var(--active-row-shadow);
  }

  .ap-presets {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }
  .ap-preset-card {
    padding: 6px 6px 8px;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--bg-surface);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    transition: border-color 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
  }
  .ap-preset-card:hover { border-color: var(--border-strong); background: var(--bg-surface-hover); }
  .ap-preset-card.is-active {
    border-color: var(--accent);
    background: var(--bg-active);
  }
  .ap-preview {
    width: 100%;
    height: 58px;
    border-radius: 8px;
    overflow: hidden;
    display: grid;
    grid-template-columns: 32% 68%;
    border: 1px solid var(--border);
    background: var(--bg-canvas);
  }
  .ap-prev-side {
    background: var(--bg-sidebar);
    border-right: 1px solid var(--border);
    padding: 8px 6px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .ap-prev-bar {
    height: 4px;
    width: 100%;
    border-radius: 999px;
    background: var(--text-muted);
    opacity: 0.45;
  }
  .ap-prev-bar.is-short { width: 65%; opacity: 0.72; }
  .ap-prev-bar.is-dim { width: 82%; opacity: 0.28; }
  .ap-prev-main {
    position: relative;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    background: var(--bg-canvas);
  }
  .ap-prev-bubble {
    align-self: flex-end;
    width: 48%;
    height: 10px;
    border-radius: 6px;
    background: var(--bg-user-bubble);
    border: 1px solid var(--border);
  }
  .ap-prev-line {
    width: 82%;
    height: 4px;
    border-radius: 999px;
    background: var(--text-primary);
    opacity: 0.55;
  }
  .ap-prev-line.is-short { width: 54%; opacity: 0.32; }
  .ap-prev-dot {
    position: absolute;
    right: 7px;
    bottom: 7px;
    width: 14px;
    height: 5px;
    border-radius: 999px;
    background: var(--accent);
  }
  .ap-preset-name {
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-primary);
  }

  .ap-accents { display: inline-flex; align-items: center; gap: 8px; }
  .ap-swatch {
    width: 24px;
    height: 24px;
    padding: 3px;
    border-radius: 50%;
    border: 1px solid var(--border-strong);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .ap-swatch.is-active {
    border-color: transparent;
    box-shadow: 0 0 0 2px var(--bg-elevated), 0 0 0 4px var(--text-primary);
  }
  .ap-swatch-fill { width: 100%; height: 100%; border-radius: 50%; display: block; }
  .ap-swatch.is-default .ap-swatch-fill { background: var(--swatch-default); }
  .ap-swatch.is-orange .ap-swatch-fill { background: var(--swatch-orange); }
  .ap-swatch.is-graphite .ap-swatch-fill { background: var(--swatch-graphite); }
  .ap-swatch.is-emerald .ap-swatch-fill { background: var(--swatch-emerald); }
  .ap-swatch.is-indigo .ap-swatch-fill { background: var(--swatch-indigo); }
</style>
