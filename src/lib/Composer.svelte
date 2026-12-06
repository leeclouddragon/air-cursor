<script lang="ts">
  // Floating Liquid Glass Composer Capsule + Slash Menu + 4-page Config Popover.
  import { i18n } from './i18n.svelte';
  import { cliLabel, folderName, formatEffort } from './helpers';
  import { GlassSurface, GlassSwap, GlassSwitch } from './liquid-glass';
  import { macosPageSlide, macosPop, macosPopover } from './motion';
  import CliIcon from './CliIcon.svelte';
  import Icon from './Icon.svelte';
  import type { CliInfo, CliType, TaskSummary } from './types';

  export interface SlashCmd {
    cmd: string;
    desc: string;
    run: () => void;
  }

  interface Props {
    draftText: string;
    pendingAttachments: string[];
    currentDir: string | null;
    activeTask: TaskSummary | null;
    currentCliType: CliType;
    activeCliInfo: CliInfo | null;
    visibleClis: CliInfo[];
    currentModelId: string | null;
    currentModelLabel: string;
    activeModelEfforts: string[];
    currentEffort: string | null;
    currentFastMode: boolean;
    sending: boolean;
    showCliMenu: boolean;
    slashCommands: SlashCmd[];
    onSend: () => void;
    onStop: () => void;
    onDirClick: () => void;
    onApplyConfig: (patch: { model?: string | null; effort?: string | null; fast_mode?: boolean }) => void;
    onSelectCli: (cli: CliType) => void;
    onAttachFiles: (files: FileList) => void;
    onPasteFiles: (files: FileList) => void;
  }

  let {
    draftText = $bindable(),
    pendingAttachments = $bindable(),
    currentDir,
    activeTask,
    currentCliType,
    activeCliInfo,
    visibleClis,
    currentModelId,
    currentModelLabel,
    activeModelEfforts,
    currentEffort,
    currentFastMode,
    sending,
    showCliMenu = $bindable(),
    slashCommands,
    onSend,
    onStop,
    onDirClick,
    onApplyConfig,
    onSelectCli,
    onAttachFiles,
    onPasteFiles,
  }: Props = $props();

  type MenuPage = 'root' | 'model' | 'effort' | 'agent';
  let page = $state<MenuPage>('root');
  let slideDir = $state<1 | -1>(1);
  let slashIndex = $state(0);
  let textareaEl: HTMLTextAreaElement | undefined = $state();
  let fileInputEl: HTMLInputElement | undefined = $state();

  const models = $derived(activeCliInfo?.models ?? []);

  export function focus() {
    window.requestAnimationFrame(() => {
      autoResize();
      textareaEl?.focus();
    });
  }

  export function resetHeight() {
    if (textareaEl) textareaEl.style.height = '26px';
  }

  function autoResize() {
    if (!textareaEl) return;
    if (!draftText) return (textareaEl.style.height = '26px');
    const prev = textareaEl.style.transition;
    textareaEl.style.transition = 'none';
    textareaEl.style.height = '26px';
    textareaEl.style.height = `${Math.min(184, Math.max(26, textareaEl.scrollHeight))}px`;
    void textareaEl.offsetHeight;
    textareaEl.style.transition = prev;
  }

  function go(next: MenuPage) {
    if (next === page) return;
    slideDir = next === 'root' ? -1 : 1;
    page = next;
  }

  $effect(() => {
    if (!showCliMenu) page = 'root';
  });

  function onKeydown(e: KeyboardEvent) {
    if (slashCommands.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        slashIndex = (slashIndex + 1) % slashCommands.length;
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        slashIndex = (slashIndex - 1 + slashCommands.length) % slashCommands.length;
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        slashCommands[Math.min(slashIndex, slashCommands.length - 1)]?.run();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      onSend();
    }
  }

  function onPaste(e: ClipboardEvent) {
    if (e.clipboardData?.files?.length) {
      e.preventDefault();
      onPasteFiles(e.clipboardData.files);
    }
  }
</script>

<footer class="composer-dock">
  <div class="composer-col">
    {#if slashCommands.length > 0}
      <div class="slash-wrap" transition:macosPopover={{ origin: 'bottom left', y: 6, duration: 200 }}>
        <GlassSurface class="slash-menu" shadow="float" role="menu">
          {#each slashCommands as item, idx}
            <button
              class="slash-item {idx === Math.min(slashIndex, slashCommands.length - 1) ? 'active' : ''}"
              onclick={() => item.run()}
            >
              <span class="slash-cmd mono">{item.cmd}</span>
              <span class="slash-desc">{item.desc}</span>
            </button>
          {/each}
        </GlassSurface>
      </div>
    {/if}

    {#if pendingAttachments.length > 0}
      <div class="attach-strip" transition:macosPop={{ y: 4, scale: 0.95, duration: 180 }}>
        {#each pendingAttachments as att, idx}
          <span class="att-pill mono" title={att}>
            <span>{folderName(att)}</span>
            <button
              class="att-remove"
              aria-label={i18n.t.removeAria}
              onclick={() => (pendingAttachments = pendingAttachments.filter((_, i) => i !== idx))}
            >
              <Icon name="close" size={10} />
            </button>
          </span>
        {/each}
      </div>
    {/if}

    <GlassSurface class="pill-box" shadow="card">
      <input
        type="file"
        multiple
        hidden
        bind:this={fileInputEl}
        onchange={(e) => {
          const inp = e.currentTarget as HTMLInputElement;
          if (inp.files?.length) onAttachFiles(inp.files);
          inp.value = '';
        }}
      />

      <textarea
        bind:this={textareaEl}
        class="composer-input"
        rows="1"
        bind:value={draftText}
        oninput={autoResize}
        onpaste={onPaste}
        onkeydown={onKeydown}
        placeholder={currentDir ? i18n.t.composerPlaceholderReady : i18n.t.composerPlaceholderNoDir}
      ></textarea>

      <div class="pill-toolbar">
        <div class="pill-left">
          <button class="pill-plus" title={i18n.t.attachTitle} aria-label={i18n.t.attachAria} onclick={() => fileInputEl?.click()}>
            <Icon name="plus" size={14} />
          </button>

          <button
            class="dir-chip mono"
            title={activeTask ? i18n.t.openDirInFinder : i18n.t.switchProjectFolder}
            onclick={onDirClick}
          >
            <span>{currentDir ? folderName(currentDir) : i18n.t.chooseDir}</span>
            {#if !activeTask}<Icon name="chevron-down" size={11} />{/if}
          </button>
        </div>

        <div class="pill-right">
          <div class="cli-select-wrap">
            <button
              class="cli-select-btn {showCliMenu ? 'is-open' : ''}"
              title={i18n.t.switchEngine}
              onclick={(e) => {
                e.stopPropagation();
                showCliMenu = !showCliMenu;
              }}
            >
              <CliIcon type={currentCliType} size={13.5} />
              <span class="cli-btn-model"><GlassSwap text={currentModelLabel} /></span>
              {#if currentEffort}
                <span class="cli-btn-effort"><GlassSwap text={formatEffort(currentEffort)} /></span>
              {/if}
              {#if currentFastMode}<Icon name="bolt" size={11} class="cli-btn-fast" />{/if}
              <Icon name="chevron-down" size={11} class="cli-chev {showCliMenu ? 'is-open' : ''}" />
            </button>

            {#if showCliMenu}
              <div class="cfg-popover-wrap" transition:macosPopover={{ origin: 'bottom right', y: 8, duration: 220 }}>
                <GlassSurface
                  class="cfg-popover"
                  shadow="float"
                  role="menu"
                  tabindex={-1}
                  onclick={(e) => e.stopPropagation()}
                  onkeydown={(e) => e.key === 'Escape' && (showCliMenu = false)}
                >
                  {#key page}
                    <div class="cfg-page" in:macosPageSlide={{ direction: slideDir, duration: 170 }}>
                      {#if page === 'root'}
                        {#if activeCliInfo?.supports_fast}
                          <div
                            class="cfg-row"
                            role="button"
                            tabindex="0"
                            onclick={() => onApplyConfig({ fast_mode: !currentFastMode })}
                            onkeydown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onApplyConfig({ fast_mode: !currentFastMode });
                              }
                            }}
                          >
                            <span class="cfg-label">{i18n.t.popFast}</span>
                            <GlassSwitch
                              checked={currentFastMode}
                              ariaLabel={i18n.t.popFast}
                              onChange={(next) => onApplyConfig({ fast_mode: next })}
                            />
                          </div>
                        {/if}

                        {#if activeModelEfforts.length > 0}
                          <button class="cfg-row" onclick={() => go('effort')}>
                            <span class="cfg-label">{i18n.t.popEffort}</span>
                            <span class="cfg-val">
                              <span>{formatEffort(currentEffort)}</span>
                              <Icon name="chevron-right" size={11} class="cfg-chev-ico" />
                            </span>
                          </button>
                        {/if}

                        {#if models.length > 0}
                          <button class="cfg-row" onclick={() => go('model')}>
                            <span class="cfg-label">{i18n.t.popModel}</span>
                            <span class="cfg-val">
                              <span class="cfg-val-text">{currentModelLabel}</span>
                              <Icon name="chevron-right" size={11} class="cfg-chev-ico" />
                            </span>
                          </button>
                        {/if}

                        <div class="cfg-divider"></div>

                        <button class="cfg-row" onclick={() => go('agent')}>
                          <span class="cfg-label">{i18n.t.popAgent}</span>
                          <span class="cfg-val">
                            <CliIcon type={currentCliType} size={13} />
                            <span>{activeCliInfo ? activeCliInfo.label : cliLabel(currentCliType)}</span>
                            <Icon name="chevron-right" size={11} class="cfg-chev-ico" />
                          </span>
                        </button>
                      {:else}
                        <button class="cfg-back" onclick={() => go('root')}>
                          <Icon name="chevron-left" size={11} />
                          <span>{page === 'model' ? i18n.t.popModel : page === 'effort' ? i18n.t.popEffort : i18n.t.popAgent}</span>
                        </button>
                        <div class="cfg-sublist">
                          {#if page === 'model'}
                            {#each models as m (m.id)}
                              <button
                                class="cfg-opt {currentModelId === m.id ? 'selected' : ''}"
                                onclick={() => {
                                  onApplyConfig({ model: m.id });
                                  go('root');
                                }}
                              >
                                <span class="cfg-opt-label">{m.label}</span>
                                {#if currentModelId === m.id}<Icon name="check" size={12} />{/if}
                              </button>
                            {/each}
                          {:else if page === 'effort'}
                            {#each activeModelEfforts as eff (eff)}
                              <button
                                class="cfg-opt {currentEffort === eff ? 'selected' : ''}"
                                onclick={() => {
                                  onApplyConfig({ effort: eff });
                                  go('root');
                                }}
                              >
                                <span class="cfg-opt-label">{formatEffort(eff)}</span>
                                {#if currentEffort === eff}<Icon name="check" size={12} />{/if}
                              </button>
                            {/each}
                          {:else}
                            {#each visibleClis as c (c.cli_type)}
                              <button
                                class="cfg-opt {currentCliType === c.cli_type ? 'selected' : ''}"
                                disabled={!c.available}
                                onclick={() => {
                                  showCliMenu = false;
                                  onSelectCli(c.cli_type);
                                }}
                              >
                                <span class="cli-menu-left">
                                  <CliIcon type={c.cli_type} size={13.5} />
                                  <span>{c.label}</span>
                                </span>
                                <span class="cfg-agent-right">
                                  {#if !c.available}<span class="cli-mb">{i18n.t.notInstalled}</span>{/if}
                                  {#if currentCliType === c.cli_type}<Icon name="check" size={12} />{/if}
                                </span>
                              </button>
                            {/each}
                          {/if}
                        </div>
                      {/if}
                    </div>
                  {/key}
                </GlassSurface>
              </div>
            {/if}
          </div>

          {#if activeTask?.status === 'running'}
            <GlassSurface as="button" variant="tinted" shadow="subtle" class="pill-send pill-stop" title={i18n.t.stopTitle} ariaLabel={i18n.t.stopTitle} onclick={onStop}>
              <Icon name="stop" size={11} />
            </GlassSurface>
          {:else}
            <GlassSurface
              as="button"
              variant="tinted"
              shadow="subtle"
              class="pill-send"
              title={sending ? i18n.t.sendStarting : i18n.t.sendTitle}
              ariaLabel={i18n.t.sendTitle}
              disabled={sending || !draftText.trim()}
              onclick={onSend}
            >
              <Icon name="arrow-up" size={14} />
            </GlassSurface>
          {/if}
        </div>
      </div>
    </GlassSurface>
  </div>
</footer>

<style>
  .composer-dock { position: absolute; left: 0; right: 0; bottom: 0; padding: 0 28px 18px; pointer-events: none; z-index: 22; }
  .composer-col { max-width: var(--stream-max-width); margin: 0 auto; width: 100%; display: flex; flex-direction: column; gap: 7px; pointer-events: auto; }
  .attach-strip { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 6px; }
  .att-pill { display: inline-flex; align-items: center; gap: 5px; padding: 3px 10px; border-radius: 999px; background: var(--glass-fallback-bg); border: 1px solid var(--border-strong); color: var(--text-secondary); font-size: var(--fs-meta); line-height: var(--lh-meta); }
  .att-remove { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 50%; color: var(--text-muted); }
  .att-remove:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .composer-col :global(.pill-box) { border-radius: 22px; padding: 13px 12px 10px 15px; display: flex; flex-direction: column; gap: 9px; }
  .composer-input { width: 100%; height: 26px; max-height: 184px; resize: none; border: none; outline: none; background: transparent; color: var(--text-primary); font-size: var(--fs-body); line-height: var(--lh-body); letter-spacing: var(--ls-body); padding: 0 2px; transition: height 180ms var(--ease-spring-crisp); }
  .composer-input::placeholder { color: var(--text-faint); }
  .pill-toolbar, .pill-left, .pill-right { display: flex; align-items: center; gap: 6px; }
  .pill-toolbar { justify-content: space-between; gap: 8px; }
  .pill-plus { width: 28px; height: 28px; border-radius: 50%; background: var(--bg-btn-subtle); color: var(--text-secondary); display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .pill-plus:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .dir-chip, .cli-select-btn { height: 30px; padding: 0 10px; border-radius: 999px; display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-ui); line-height: var(--lh-ui); white-space: nowrap; }
  .dir-chip { color: var(--text-muted); }
  .dir-chip:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .cli-select-wrap { position: relative; }
  .cli-select-btn { color: var(--text-primary); gap: 6px; }
  .cli-select-btn:hover, .cli-select-btn.is-open { background: var(--bg-surface-hover); }
  .cli-btn-model { font-weight: 500; }
  .cli-btn-effort { color: var(--text-muted); font-weight: 400; }
  .cli-select-btn :global(.cli-btn-fast) { color: var(--amber); }
  .cli-select-btn :global(.cli-chev) { color: var(--text-faint); transition: transform 240ms var(--ease-spring-crisp); }
  .cli-select-btn :global(.cli-chev.is-open) { transform: rotate(180deg); }
  .cfg-popover-wrap { position: absolute; right: 0; bottom: 68px; z-index: 45; }
  .cfg-popover-wrap :global(.cfg-popover) { width: 276px; padding: 6px; border-radius: 16px; overflow: hidden; }
  .cfg-page { display: flex; flex-direction: column; gap: 2px; }
  .cfg-row, .cfg-opt { width: 100%; height: 34px; padding: 0 10px; border-radius: 9px; display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-primary); text-align: left; cursor: pointer; }
  .cfg-row { height: 36px; }
  .cfg-row:hover, .cfg-opt:hover:not(:disabled), .cfg-opt.selected { background: var(--bg-surface-hover); }
  .cfg-opt.selected { font-weight: 500; }
  .cfg-label { flex-shrink: 0; }
  .cfg-val { display: inline-flex; align-items: center; gap: 5px; color: var(--text-muted); min-width: 0; }
  .cfg-val-text, .cfg-opt-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cfg-val-text { max-width: 132px; }
  .cfg-val :global(.cfg-chev-ico) { color: var(--text-faint); }
  .cfg-divider { height: 1px; background: var(--border); margin: 4px 8px; }
  .cfg-back { width: 100%; height: 34px; padding: 0 8px; margin-bottom: 3px; border-radius: 8px; border-bottom: 1px solid var(--border); display: flex; align-items: center; gap: 6px; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-muted); text-align: left; }
  .cfg-back:hover { color: var(--text-primary); background: var(--bg-surface-hover); }
  .cfg-sublist { display: flex; flex-direction: column; gap: 2px; max-height: 248px; overflow-y: auto; }
  .cli-menu-left, .cfg-agent-right { display: inline-flex; align-items: center; gap: 7px; flex-shrink: 0; }
  .cli-mb { font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-muted); }
  .pill-right :global(.pill-send) { width: 32px; height: 32px; border-radius: 50%; background: var(--send-bg); color: var(--send-fg); flex-shrink: 0; }
  .pill-right :global(.pill-send:disabled) { opacity: 1; background: var(--send-disabled-bg); color: var(--send-disabled-fg); }
  .pill-right :global(.pill-send:hover:not(:disabled)) { background: var(--send-hover); }
  .pill-right :global(.pill-stop) { background: var(--red-solid); color: var(--on-solid); }
  .pill-right :global(.pill-stop:hover) { background: var(--red-solid-hover); }
  .slash-wrap :global(.slash-menu) { border-radius: 14px; padding: 5px; display: flex; flex-direction: column; gap: 1px; }
  .slash-item { width: 100%; padding: 8px 10px; border-radius: 8px; display: flex; align-items: center; gap: 10px; text-align: left; color: var(--text-primary); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .slash-item:hover, .slash-item.active { background: var(--bg-surface-hover); }
  .slash-cmd { font-weight: 600; min-width: 92px; }
  .slash-desc { color: var(--text-secondary); }
</style>
