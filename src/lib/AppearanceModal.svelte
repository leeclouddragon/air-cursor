<script lang="ts">
  // Unified Cursor/Codex-styled Settings Modal (Appearance, Customizations, Automations, General).
  import Icon, { type IconName } from './Icon.svelte';
  import CliIcon from './CliIcon.svelte';
  import { i18n } from './i18n.svelte';
  import { cliGroupName, folderName, formatRelTime, shortPath } from './helpers';
  import { GlassSurface, GlassSwitch } from './liquid-glass';
  import { macosBackdrop, macosSheet } from './motion';
  import type { AutomationJob, CliInfo, CliType, CustomizationItem, RuntimeInfo } from './types';

  export type ThemeMode = 'system' | 'light' | 'dark';
  export type ThemePreset = 'cursor' | 'codex' | 'antigravity';
  export type ThemeAccent = 'default' | 'orange' | 'graphite' | 'emerald' | 'indigo';
  export type ThemeContrast = 'default' | 'strong';
  export type StreamWidth = 'compact' | 'standard' | 'wide';
  export type SettingsTab = 'appearance' | 'customizations' | 'automations' | 'general';

  export interface AppearanceState {
    mode: ThemeMode;
    preset: ThemePreset;
    accent: ThemeAccent;
    contrast: ThemeContrast;
    width?: StreamWidth;
    notifications?: boolean;
  }

  interface Props {
    value: AppearanceState;
    resolvedTheme: 'light' | 'dark';
    initialTab?: SettingsTab;
    projectDir?: string;
    runtimeInfo?: RuntimeInfo | null;
    clis?: CliInfo[];
    customizations?: CustomizationItem[];
    automations?: AutomationJob[];
    onChange: (next: AppearanceState) => void;
    onOpenLocalPath?: (path: string) => void;
    onSaveAutomation?: (job: AutomationJob) => void;
    onDeleteAutomation?: (id: string) => void;
    onRunAutomation?: (id: string) => void;
    onClose: () => void;
  }

  let {
    value,
    resolvedTheme,
    initialTab = 'appearance',
    projectDir = '',
    runtimeInfo = null,
    clis = [],
    customizations = [],
    automations = [],
    onChange,
    onOpenLocalPath,
    onSaveAutomation,
    onDeleteAutomation,
    onRunAutomation,
    onClose,
  }: Props = $props();

  let tab = $state<SettingsTab>('appearance');
  let newName = $state('');
  let newPrompt = $state('');
  let newInterval = $state(60);
  let newCli = $state<CliType>('codex');

  $effect(() => {
    tab = initialTab;
  });

  const presets: ThemePreset[] = ['cursor', 'codex', 'antigravity'];
  const accents: ThemeAccent[] = ['default', 'orange', 'graphite', 'emerald', 'indigo'];
  const tabs = $derived<Array<{ id: SettingsTab; label: string }>>([
    { id: 'appearance', label: i18n.t.settingsTabAppearance },
    { id: 'customizations', label: i18n.t.settingsTabCustomizations },
    { id: 'automations', label: i18n.t.settingsTabAutomations },
    { id: 'general', label: i18n.t.settingsTabGeneral },
  ]);

  const presetLabel = (p: ThemePreset) =>
    p === 'cursor' ? i18n.t.appearancePresetCursor : p === 'codex' ? i18n.t.appearancePresetCodex : i18n.t.appearancePresetAntigravity;
  const accentLabel = (a: ThemeAccent) =>
    a === 'orange' ? i18n.t.appearanceAccentOrange : a === 'graphite' ? i18n.t.appearanceAccentGraphite : a === 'emerald' ? i18n.t.appearanceAccentEmerald : a === 'indigo' ? i18n.t.appearanceAccentIndigo : i18n.t.appearanceAccentDefault;

  const currentWidth = $derived<StreamWidth>(value.width ?? 'standard');
  const notifyEnabled = $derived(value.notifications !== false);
  const isDefault = $derived(
    value.mode === 'system' && value.preset === 'cursor' && value.accent === 'default' && value.contrast === 'default' && currentWidth === 'standard'
  );

  const groupedCust = $derived.by(() => {
    const groups: Array<{ title: string; items: CustomizationItem[] }> = [
      { title: i18n.t.custGroupRules, items: customizations.filter((c) => c.kind === 'rule') },
      { title: i18n.t.custGroupMcp, items: customizations.filter((c) => c.kind === 'mcp') },
      { title: i18n.t.custGroupSkills, items: customizations.filter((c) => c.kind === 'skill') },
    ];
    return groups.filter((g) => g.items.length > 0);
  });

  function update(patch: Partial<AppearanceState>) {
    onChange({ ...value, ...patch });
  }

  function resetAll() {
    onChange({ ...value, mode: 'system', preset: 'cursor', accent: 'default', contrast: 'default', width: 'standard' });
  }

  function submitAutomation() {
    const name = newName.trim();
    const prompt = newPrompt.trim();
    if (!name || !prompt || !onSaveAutomation) return;
    onSaveAutomation({
      id: '',
      name,
      prompt,
      project_dir: projectDir,
      cli_type: newCli,
      interval_minutes: newInterval,
      enabled: true,
      last_run_at: Date.now(),
      last_task_id: null,
      created_at: Date.now(),
    });
    newName = '';
    newPrompt = '';
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onClose()} />

{#snippet segRow<T extends string>(
  label: string,
  current: T,
  opts: Array<{ id: T; label: string; icon?: IconName }>,
  onPick: (id: T) => void
)}
  <div class="ap-row">
    <span class="ap-label">{label}</span>
    <div class="ap-seg" role="radiogroup" aria-label={label}>
      {#each opts as o (o.id)}
        <button
          type="button"
          role="radio"
          aria-checked={current === o.id}
          class="ap-seg-btn {current === o.id ? 'is-active' : ''}"
          onclick={() => onPick(o.id)}
        >
          {#if o.icon}<Icon name={o.icon} size={14} />{/if}
          <span>{o.label}</span>
        </button>
      {/each}
    </div>
  </div>
{/snippet}

<div class="ap-backdrop" role="presentation" transition:macosBackdrop={{ duration: 170 }} onclick={onClose}>
  <div class="ap-sheet" transition:macosSheet={{ y: -8, scale: 0.96, duration: 210 }}>
    <GlassSurface
      variant="menu"
      class="ap-card"
      shadow="float"
      role="dialog"
      ariaLabel={i18n.t.settingsLabel}
      tabindex={-1}
      onclick={(e) => e.stopPropagation()}
    >
      <header class="ap-head">
        <div class="ap-tabs" role="tablist">
          {#each tabs as t (t.id)}
            <button role="tab" aria-selected={tab === t.id} class="ap-tab {tab === t.id ? 'is-active' : ''}" onclick={() => (tab = t.id)}>
              {t.label}
            </button>
          {/each}
        </div>
        <div class="ap-head-actions">
          {#if tab === 'appearance' && !isDefault}
            <button class="ap-reset" onclick={resetAll}>{i18n.t.appearanceReset}</button>
          {/if}
          <button class="ap-close" onclick={onClose} aria-label={i18n.t.closeError}>
            <Icon name="close" size={14} />
          </button>
        </div>
      </header>

      <div class="ap-body">
        {#if tab === 'appearance'}
          {@render segRow(
            i18n.t.appearanceTheme,
            value.mode,
            [
              { id: 'system', label: i18n.t.appearanceModeSystem, icon: 'monitor' },
              { id: 'light', label: i18n.t.appearanceModeLight, icon: 'sun' },
              { id: 'dark', label: i18n.t.appearanceModeDark, icon: 'moon' },
            ],
            (mode) => update({ mode })
          )}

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
                    <div class="ap-prev-side"></div>
                    <div class="ap-prev-main"><span class="ap-prev-dot"></span></div>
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

          {@render segRow(
            i18n.t.appearanceContrast,
            value.contrast,
            [
              { id: 'default', label: i18n.t.appearanceContrastDefault },
              { id: 'strong', label: i18n.t.appearanceContrastStrong },
            ],
            (contrast) => update({ contrast })
          )}

          {@render segRow(
            i18n.t.appearanceWidth,
            currentWidth,
            [
              { id: 'compact', label: i18n.t.widthCompact },
              { id: 'standard', label: i18n.t.widthStandard },
              { id: 'wide', label: i18n.t.widthWide },
            ],
            (width) => update({ width })
          )}
        {:else if tab === 'customizations'}
          {#if groupedCust.length === 0}
            <div class="ap-empty">{i18n.t.custEmpty}</div>
          {:else}
            <div class="ap-scroll-list">
              {#each groupedCust as grp (grp.title)}
                <div class="ap-group-head">{grp.title}</div>
                {#each grp.items as item (`${item.kind}:${item.source}:${item.name}`)}
                  <button class="ap-cust-row" title={item.path} onclick={() => onOpenLocalPath?.(item.path)}>
                    <span class="ap-cust-main">
                      <span class="ap-cust-name">{item.name}</span>
                      <span class="ap-cust-desc">{item.description ?? ''}</span>
                    </span>
                    <span class="ap-cust-tag mono">{item.source}</span>
                  </button>
                {/each}
              {/each}
            </div>
          {/if}
        {:else if tab === 'automations'}
          <div class="ap-auto-form">
            <input class="ap-input" type="text" value={newName} oninput={(e) => (newName = e.currentTarget.value)} placeholder={i18n.t.autoTitlePlaceholder} />
            <input class="ap-input" type="text" value={newPrompt} oninput={(e) => (newPrompt = e.currentTarget.value)} placeholder={i18n.t.autoPromptPlaceholder} />
            <div class="ap-auto-bar">
              <select class="ap-select" onchange={(e) => (newCli = e.currentTarget.value as CliType)} aria-label={i18n.t.popAgent}>
                <option value="codex" selected={newCli === 'codex'}>Codex</option>
                <option value="claude" selected={newCli === 'claude'}>Claude Code</option>
                <option value="agy" selected={newCli === 'agy'}>Antigravity</option>
              </select>
              <select class="ap-select" onchange={(e) => (newInterval = Number(e.currentTarget.value))} aria-label={i18n.t.settingsTabAutomations}>
                {#each [15, 60, 360, 1440] as mins (mins)}
                  <option value={String(mins)} selected={newInterval === mins}>{i18n.t.autoEvery(mins)}</option>
                {/each}
              </select>
              <button class="btn-allow ap-add-btn" disabled={!newName.trim() || !newPrompt.trim()} onclick={submitAutomation}>
                {i18n.t.autoAdd}
              </button>
            </div>
          </div>

          <div class="ap-scroll-list">
            {#if automations.length === 0}
              <div class="ap-empty">{i18n.t.autoEmpty}</div>
            {:else}
              {#each automations as job (job.id)}
                <div class="ap-auto-row">
                  <div class="ap-auto-info">
                    <div class="ap-auto-top">
                      <CliIcon type={job.cli_type} size={14} />
                      <span class="ap-cust-name">{job.name}</span>
                      <span class="ap-cust-tag mono">{i18n.t.autoEvery(job.interval_minutes)}</span>
                    </div>
                    <div class="ap-cust-desc">
                      {job.project_dir ? `${folderName(job.project_dir)} · ` : ''}{job.prompt}
                      {#if job.last_run_at} · {formatRelTime(job.last_run_at)}{/if}
                    </div>
                  </div>
                  <div class="ap-auto-acts">
                    <button class="ap-mini-btn" title={i18n.t.autoRunNow} onclick={() => { onRunAutomation?.(job.id); onClose(); }}>
                      <Icon name="bolt" size={12} />
                    </button>
                    <GlassSwitch checked={job.enabled} ariaLabel={job.name} onChange={(enabled) => onSaveAutomation?.({ ...job, enabled })} />
                    <button class="ap-mini-btn" title={i18n.t.removeAria} onclick={() => onDeleteAutomation?.(job.id)}>
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                </div>
              {/each}
            {/if}
          </div>
        {:else}
          <div class="ap-row">
            <div class="ap-head-text">
              <span class="ap-label">{i18n.t.genNotifyLabel}</span>
              <span class="ap-sub">{i18n.t.genNotifyDesc}</span>
            </div>
            <GlassSwitch checked={notifyEnabled} ariaLabel={i18n.t.genNotifyLabel} onChange={(notifications) => update({ notifications })} />
          </div>

          {#if runtimeInfo}
            <button class="ap-cli-row ap-channel-row" title={i18n.t.openInFinder} onclick={() => onOpenLocalPath?.(runtimeInfo.data_dir)}>
              <span class="ap-cli-left">
                <span class="ap-cust-name">{i18n.t.genChannelLabel}</span>
                <span class="ap-cust-tag mono {runtimeInfo.channel === 'dev' ? 'is-dev' : ''}">{runtimeInfo.channel === 'dev' ? i18n.t.channelDev : i18n.t.channelRelease} v{runtimeInfo.version}</span>
              </span>
              <span class="ap-cli-path mono">{shortPath(runtimeInfo.data_dir)}</span>
            </button>
          {/if}

          <div class="ap-section">
            <span class="ap-label">{i18n.t.genClisLabel}</span>
            <div class="ap-cli-list">
              {#each clis.filter((c) => c.cli_type !== 'grok_build') as c (c.cli_type)}
                <div class="ap-cli-row">
                  <div class="ap-cli-left">
                    <CliIcon type={c.cli_type} size={16} />
                    <span class="ap-cust-name">{cliGroupName(c.cli_type)}</span>
                    <span class="ap-cust-tag mono">{c.version ?? ''}</span>
                  </div>
                  <span class="ap-cli-path mono">{c.available ? (c.binary_path ?? 'OK') : i18n.t.notInstalled}</span>
                </div>
              {/each}
            </div>
          </div>
        {/if}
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
  .ap-sheet { width: min(540px, 100%); }
  .ap-sheet :global(.ap-card) {
    border-radius: var(--radius-xl);
    padding: 14px 18px 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    max-height: min(620px, 84vh);
  }
  .ap-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--border);
  }
  .ap-tabs { display: flex; align-items: center; gap: 2px; min-width: 0; overflow-x: auto; }
  .ap-tab {
    height: 28px;
    padding: 0 10px;
    border-radius: var(--radius-md);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-muted);
    white-space: nowrap;
  }
  .ap-tab:hover { color: var(--text-primary); background: var(--bg-surface-hover); }
  .ap-tab.is-active { background: var(--bg-active); color: var(--text-primary); box-shadow: var(--active-row-shadow); }
  .ap-head-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .ap-sub { font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-muted); }
  .ap-head-actions { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .ap-reset { height: 28px; padding: 0 10px; border-radius: var(--radius-md); font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--text-secondary); }
  .ap-reset:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .ap-close { width: 28px; height: 28px; border-radius: var(--radius-md); display: inline-flex; align-items: center; justify-content: center; color: var(--text-muted); }
  .ap-close:hover { background: var(--bg-surface-hover); color: var(--text-primary); }

  .ap-body { display: flex; flex-direction: column; gap: 15px; overflow-y: auto; overscroll-behavior: contain; }
  .ap-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
  .ap-section { display: flex; flex-direction: column; gap: 9px; }
  .ap-label { font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-primary); flex-shrink: 0; }
  .ap-empty { padding: 26px 8px; text-align: center; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-muted); }

  .ap-seg { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border-radius: 10px; background: var(--glass-track-bg); border: 1px solid var(--border); }
  .ap-seg-btn { height: 28px; padding: 0 10px; border-radius: 7px; display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-secondary); }
  .ap-seg-btn:hover { color: var(--text-primary); }
  .ap-seg-btn.is-active { background: var(--bg-active); color: var(--text-primary); box-shadow: var(--active-row-shadow); }

  .ap-presets { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
  .ap-preset-card { padding: 6px 6px 8px; border-radius: var(--radius-lg); border: 1px solid var(--border); background: var(--bg-surface); display: flex; flex-direction: column; align-items: center; gap: 7px; }
  .ap-preset-card:hover { border-color: var(--border-strong); background: var(--bg-surface-hover); }
  .ap-preset-card.is-active { border-color: var(--accent); background: var(--bg-active); }
  .ap-preview { width: 100%; height: 58px; border-radius: var(--radius-md); overflow: hidden; display: grid; grid-template-columns: 32% 68%; border: 1px solid var(--border); background: var(--bg-canvas); }
  .ap-prev-side { position: relative; background: var(--bg-sidebar); border-right: 1px solid var(--border); }
  .ap-prev-side::before { content: ''; position: absolute; left: 6px; top: 8px; width: 55%; height: 4px; border-radius: 999px; background: var(--text-muted); opacity: 0.55; box-shadow: 0 9px 0 var(--text-muted), 0 18px 0 var(--text-faint); }
  .ap-prev-main { position: relative; background: var(--bg-canvas); }
  .ap-prev-main::before { content: ''; position: absolute; right: 8px; top: 8px; width: 44%; height: 10px; border-radius: var(--radius-sm); background: var(--bg-user-bubble); border: 1px solid var(--border); }
  .ap-prev-main::after { content: ''; position: absolute; left: 8px; top: 24px; width: 72%; height: 4px; border-radius: 999px; background: var(--text-primary); opacity: 0.45; box-shadow: 0 9px 0 var(--text-muted); }
  .ap-prev-dot { position: absolute; right: 7px; bottom: 7px; width: 14px; height: 5px; border-radius: 999px; background: var(--accent); }
  .ap-preset-name { font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-primary); }

  .ap-accents { display: inline-flex; align-items: center; gap: 8px; }
  .ap-swatch { width: 24px; height: 24px; padding: 3px; border-radius: 50%; border: 1px solid var(--border-strong); display: inline-flex; align-items: center; justify-content: center; }
  .ap-swatch.is-active { border-color: transparent; box-shadow: 0 0 0 2px var(--bg-elevated), 0 0 0 4px var(--text-primary); }
  .ap-swatch-fill { width: 100%; height: 100%; border-radius: 50%; display: block; }
  .ap-swatch.is-default .ap-swatch-fill { background: var(--swatch-default); }
  .ap-swatch.is-orange .ap-swatch-fill { background: var(--swatch-orange); }
  .ap-swatch.is-graphite .ap-swatch-fill { background: var(--swatch-graphite); }
  .ap-swatch.is-emerald .ap-swatch-fill { background: var(--swatch-emerald); }
  .ap-swatch.is-indigo .ap-swatch-fill { background: var(--swatch-indigo); }

  .ap-scroll-list { display: flex; flex-direction: column; gap: 5px; max-height: 400px; padding-bottom: 4px; overflow-y: auto; overscroll-behavior: contain; }
  .ap-group-head { padding: 6px 4px 2px; font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--text-faint); }
  .ap-cust-row { width: 100%; padding: 7px 10px; border-radius: var(--radius-md); border: 1px solid var(--border); background: var(--bg-surface); display: flex; align-items: center; justify-content: space-between; gap: 10px; text-align: left; }
  .ap-cust-row:hover { background: var(--bg-surface-hover); border-color: var(--border-strong); }
  .ap-cust-main { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .ap-cust-name { font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ap-cust-desc { font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ap-cust-desc:empty, .ap-cust-tag:empty { display: none; }
  .ap-cust-tag { font-size: var(--fs-code); line-height: var(--lh-code); padding: 1px 6px; border-radius: var(--radius-xs); background: var(--bg-elevated-subtle); color: var(--text-secondary); flex-shrink: 0; }

  .ap-auto-form { display: flex; flex-direction: column; gap: 7px; padding: 10px; border-radius: var(--radius-lg); border: 1px solid var(--border); background: var(--bg-surface); }
  .ap-input { width: 100%; height: 32px; padding: 0 10px; border-radius: var(--radius-md); border: 1px solid var(--border-strong); background: var(--bg-code); color: var(--text-primary); font-size: var(--fs-ui); line-height: var(--lh-ui); outline: none; }
  .ap-input:focus-visible { border-color: var(--accent); }
  .ap-auto-bar { display: flex; align-items: center; gap: 7px; }
  .ap-select { height: 28px; padding: 0 8px; border-radius: var(--radius-md); border: 1px solid var(--border-strong); background: var(--bg-code); color: var(--text-primary); font-size: var(--fs-code); line-height: var(--lh-code); }
  .ap-add-btn { margin-left: auto; height: 28px; padding: 0 12px; border-radius: var(--radius-md); font-size: var(--fs-code); line-height: var(--lh-code); }
  .ap-auto-row { padding: 8px 10px; border-radius: var(--radius-md); border: 1px solid var(--border); background: var(--bg-surface); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .ap-auto-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .ap-auto-top { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .ap-auto-acts { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .ap-mini-btn { width: 24px; height: 24px; border-radius: var(--radius-sm); display: inline-flex; align-items: center; justify-content: center; color: var(--text-muted); }
  .ap-mini-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }

  .ap-cli-list { display: flex; flex-direction: column; gap: 6px; }
  .ap-cli-row { padding: 8px 10px; border-radius: var(--radius-md); border: 1px solid var(--border); background: var(--bg-surface); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .ap-cli-left { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
  .ap-cli-path { font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 240px; }
  .ap-channel-row { width: 100%; text-align: left; }
  .ap-channel-row:hover { background: var(--bg-surface-hover); border-color: var(--border-strong); }
  .ap-cust-tag.is-dev { color: var(--amber); }
</style>
