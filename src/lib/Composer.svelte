<script lang="ts">
  // Floating Liquid Glass Composer Capsule: @ file mentions, / commands + local Skills,
  // queued follow-ups while running, execution mode, image thumbnails, and ↑ prompt history.
  import { i18n } from './i18n.svelte';
  import { cliLabel, folderName, formatEffort, splitRelPath } from './helpers';
  import { ipc, isImagePath, loadImageDataUrl } from './ipc';
  import { GlassSurface, GlassSwap, GlassSwitch } from './liquid-glass';
  import { macosPageSlide, macosPop, macosPopover } from './motion';
  import CliIcon from './CliIcon.svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import type { CliInfo, CliType, CustomizationItem, ExecutionMode, LocalSkill, QueuedMessage, TaskSummary } from './types';

  export interface SlashCmd {
    cmd: string;
    label: string;
    desc: string;
    icon: IconName;
    hasSubmenu?: boolean;
    group?: 'command' | 'skill';
    source?: string;
    run: () => void;
  }

  interface Props {
    draftText: string;
    pendingAttachments: string[];
    activeTask: TaskSummary | null;
    projectDir: string;
    currentCliType: CliType;
    activeCliInfo: CliInfo | null;
    visibleClis: CliInfo[];
    currentModelId: string | null;
    currentModelLabel: string;
    activeModelEfforts: string[];
    currentEffort: string | null;
    currentFastMode: boolean;
    currentMode: ExecutionMode;
    sending: boolean;
    showCliMenu: boolean;
    onShowCliMenu: (next: boolean) => void;
    onRemoveAttachment: (idx: number) => void;
    slashCommands: SlashCmd[];
    localSkills: LocalSkill[];
    mentionTasks?: TaskSummary[];
    customizations?: CustomizationItem[];
    queuedMessages: QueuedMessage[];
    promptHistory: string[];
    onSend: () => void;
    onQueueMessage: () => void;
    onSendQueuedNow: (id: string) => void;
    onEditQueued: (id: string) => void;
    onRemoveQueued: (id: string) => void;
    onStop: () => void;
    onApplyConfig: (patch: { model?: string | null; effort?: string | null; fast_mode?: boolean; execution_mode?: ExecutionMode }) => void;
    onSelectCli: (cli: CliType) => void;
    onAttachFiles: (files: FileList) => void;
    onPasteFiles: (files: FileList) => void;
    onPreviewImage?: (path: string) => void;
    onCycleMode?: () => void;
    isDragOver?: boolean;
  }

  let {
    draftText = $bindable(),
    pendingAttachments,
    activeTask,
    projectDir,
    currentCliType,
    activeCliInfo,
    visibleClis,
    currentModelId,
    currentModelLabel,
    activeModelEfforts,
    currentEffort,
    currentFastMode,
    currentMode,
    sending,
    showCliMenu,
    onShowCliMenu,
    onRemoveAttachment,
    slashCommands,
    localSkills,
    mentionTasks = [],
    customizations = [],
    queuedMessages,
    promptHistory,
    onSend,
    onQueueMessage,
    onSendQueuedNow,
    onEditQueued,
    onRemoveQueued,
    onStop,
    onApplyConfig,
    onSelectCli,
    onAttachFiles,
    onPasteFiles,
    onPreviewImage,
    onCycleMode,
    isDragOver = false,
  }: Props = $props();

  type MenuPage = 'root' | 'model' | 'effort' | 'mode' | 'agent';
  let page = $state<MenuPage>('root');
  let slideDir = $state<1 | -1>(1);
  let slashIndex = $state(0);
  let mentionIndex = $state(0);
  let mentionFiles = $state<string[]>([]);
  let mentionToken = $state<{ start: number; end: number; query: string } | null>(null);
  let historyIdx = $state(-1);
  let savedDraftBeforeHistory = $state('');
  let thumbs = $state<Record<string, string>>({});
  let textareaEl: HTMLTextAreaElement | undefined = $state();
  let fileInputEl: HTMLInputElement | undefined = $state();
  let slashListEl: HTMLDivElement | undefined = $state();
  let mentionTimer: number | null = null;

  const models = $derived(activeCliInfo?.models ?? []);
  const isRunning = $derived(activeTask?.status === 'running');
  const hasPayload = $derived(Boolean(draftText.trim() || pendingAttachments.length > 0));

  const modeLabel = (mode: ExecutionMode) =>
    mode === 'plan' ? i18n.t.modePlan : mode === 'auto' ? i18n.t.modeAuto : i18n.t.modeDefault;

  // Unified `/` menu: workspace slash commands + local discovered Skills
  const unifiedSlash = $derived.by((): SlashCmd[] => {
    const trimmed = draftText.trimStart();
    if (!trimmed.startsWith('/') || /[\n ]/.test(trimmed)) return [];
    const q = trimmed.slice(1).toLowerCase();
    const skillCmds: SlashCmd[] = localSkills
      .filter((s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
      .slice(0, 12)
      .map((s) => ({
        cmd: `/${s.name}`,
        label: s.name,
        desc: s.description,
        icon: 'sparkles' as IconName,
        group: 'skill',
        source: s.source,
        run: () => {
          draftText = `/${s.name} `;
          focus();
        },
      }));
    const builtin = slashCommands.map((c) => ({ ...c, group: 'command' as const }));
    return [...builtin, ...skillCmds];
  });

  // Load image thumbnails reactively for pending image attachments
  $effect(() => {
    for (const att of pendingAttachments) {
      if (!isImagePath(att) || thumbs[att]) continue;
      void loadImageDataUrl(att).then((url) => {
        if (url && !thumbs[att]) thumbs = { ...thumbs, [att]: url };
      });
    }
  });

  // Reset history pointer when thread switches & auto-fit textarea on external draft updates
  $effect(() => {
    void activeTask?.task_id;
    historyIdx = -1;
    mentionToken = null;
    mentionFiles = [];
  });

  $effect(() => {
    void draftText;
    requestAnimationFrame(autoResize);
  });

  export function focus() {
    requestAnimationFrame(() => {
      autoResize();
      textareaEl?.focus();
    });
  }

  export function resetHeight() {
    if (textareaEl) textareaEl.style.height = '24px';
  }

  export function openModelMenu() {
    page = models.length ? 'model' : 'root';
    onShowCliMenu(true);
  }

  function autoResize() {
    if (!textareaEl) return;
    if (!draftText) return (textareaEl.style.height = '24px');
    const prev = textareaEl.style.transition;
    textareaEl.style.transition = 'none';
    textareaEl.style.height = '24px';
    textareaEl.style.height = `${Math.min(184, Math.max(24, textareaEl.scrollHeight))}px`;
    void textareaEl.offsetHeight;
    textareaEl.style.transition = prev;
  }

  interface MentionEntry {
    key: string;
    group: 'file' | 'context' | 'thread';
    icon: IconName;
    name: string;
    meta: string;
    insert: string;
  }

  const mentionItems = $derived.by((): MentionEntry[] => {
    if (!mentionToken) return [];
    const q = mentionToken.query.toLowerCase();
    const out: MentionEntry[] = [];
    for (const rel of mentionFiles.slice(0, 8)) {
      const parts = splitRelPath(rel);
      out.push({ key: `f:${rel}`, group: 'file', icon: 'file', name: parts.name, meta: parts.dir, insert: rel });
    }
    for (const c of customizations) {
      if (c.kind !== 'rule' && c.kind !== 'skill') continue;
      if (q && !c.name.toLowerCase().includes(q) && !c.description.toLowerCase().includes(q)) continue;
      if (out.filter((x) => x.group === 'context').length >= 5) break;
      out.push({ key: `c:${c.kind}:${c.source}:${c.name}`, group: 'context', icon: 'sparkles', name: c.name, meta: c.source, insert: c.kind === 'rule' ? c.path : c.name });
    }
    for (const t of mentionTasks) {
      if (t.task_id === activeTask?.task_id) continue;
      if (q && !t.title.toLowerCase().includes(q)) continue;
      if (out.filter((x) => x.group === 'thread').length >= 5) break;
      out.push({
        key: `t:${t.task_id}`,
        group: 'thread',
        icon: 'clock',
        name: t.title,
        meta: t.project_dir ? folderName(t.project_dir) : i18n.t.noProject,
        insert: `"${t.title}"`,
      });
    }
    return out;
  });

  function detectMention() {
    if (!textareaEl) {
      mentionToken = null;
      mentionFiles = [];
      return;
    }
    const pos = textareaEl.selectionStart ?? draftText.length;
    const before = draftText.slice(0, pos);
    const m = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (!m) {
      mentionToken = null;
      mentionFiles = [];
      return;
    }
    const query = m[1] ?? '';
    const start = pos - query.length - 1;
    mentionToken = { start, end: pos, query };
    mentionIndex = 0;
    if (mentionTimer !== null) clearTimeout(mentionTimer);
    const dir = projectDir.trim();
    if (!dir) {
      mentionFiles = [];
      return;
    }
    mentionTimer = setTimeout(() => {
      void ipc.listProjectFiles(dir, query).then((files) => {
        if (mentionToken?.query === query) mentionFiles = files.slice(0, 8);
      });
    }, 35);
  }

  function applyMention(value: string) {
    if (!mentionToken) return;
    const head = draftText.slice(0, mentionToken.start);
    const tail = draftText.slice(mentionToken.end);
    const next = `${head}@${value} ${tail.replace(/^\s+/, '')}`;
    const caret = head.length + value.length + 2;
    draftText = next;
    mentionToken = null;
    mentionFiles = [];
    requestAnimationFrame(() => {
      autoResize();
      textareaEl?.focus();
      textareaEl?.setSelectionRange(caret, caret);
    });
  }

  function handleListKey(
    e: KeyboardEvent,
    len: number,
    cur: number,
    setIdx: (n: number) => void,
    listEl: HTMLElement | undefined,
    onPick: (i: number) => void,
    onEsc: () => void
  ): boolean {
    if (!len) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setIdx((cur + (e.key === 'ArrowDown' ? 1 : -1) + len) % len);
      scrollActiveOption(listEl);
      return true;
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      onPick(Math.min(cur, len - 1));
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      onEsc();
      return true;
    }
    return false;
  }

  function go(next: MenuPage) {
    if (next === page) return;
    slideDir = next === 'root' ? -1 : 1;
    page = next;
  }

  $effect(() => {
    if (!showCliMenu) page = 'root';
  });

  $effect(() => {
    if (unifiedSlash.length > 0 || mentionItems.length > 0) onShowCliMenu(false);
  });

  function scrollActiveOption(container: HTMLElement | undefined) {
    requestAnimationFrame(() => {
      container?.querySelector<HTMLElement>('.active')?.scrollIntoView({ block: 'nearest' });
    });
  }

  function onInput() {
    historyIdx = -1;
    slashIndex = 0;
    autoResize();
    detectMention();
  }

  function onKeydown(e: KeyboardEvent) {
    if (
      handleListKey(
        e,
        mentionItems.length,
        mentionIndex,
        (n) => (mentionIndex = n),
        slashListEl,
        (i) => applyMention(mentionItems[i].insert),
        () => { mentionToken = null; mentionFiles = []; }
      ) ||
      handleListKey(
        e,
        unifiedSlash.length,
        slashIndex,
        (n) => (slashIndex = n),
        slashListEl,
        (i) => unifiedSlash[i]?.run(),
        () => (draftText = '')
      )
    ) return;

    // 3. Shift+Tab cycles execution mode (Ask -> Plan -> Auto)
    if (e.key === 'Tab' && e.shiftKey && !e.isComposing) {
      e.preventDefault();
      onCycleMode?.();
      return;
    }

    // 4. Prompt history recall via ArrowUp / ArrowDown when empty or browsing history
    if (e.key === 'ArrowUp' && !e.shiftKey && promptHistory.length > 0) {
      const caretAtStart = (textareaEl?.selectionStart ?? 0) === 0 && (textareaEl?.selectionEnd ?? 0) === 0;
      if (!draftText || (historyIdx >= 0 && caretAtStart)) {
        e.preventDefault();
        if (historyIdx < 0) savedDraftBeforeHistory = draftText;
        const nextIdx = Math.min(historyIdx + 1, promptHistory.length - 1);
        historyIdx = nextIdx;
        draftText = promptHistory[promptHistory.length - 1 - nextIdx] ?? '';
        requestAnimationFrame(autoResize);
        return;
      }
    }
    if (e.key === 'ArrowDown' && !e.shiftKey && historyIdx >= 0) {
      const len = draftText.length;
      const caretAtEnd = (textareaEl?.selectionStart ?? len) === len;
      if (caretAtEnd) {
        e.preventDefault();
        if (historyIdx === 0) {
          historyIdx = -1;
          draftText = savedDraftBeforeHistory;
        } else {
          historyIdx -= 1;
          draftText = promptHistory[promptHistory.length - 1 - historyIdx] ?? '';
        }
        requestAnimationFrame(autoResize);
        return;
      }
    }

    // 4. Enter submits (or queues cleanly if agent is currently running)
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!hasPayload) return;
      if (isRunning) onQueueMessage();
      else onSend();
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
    {#if mentionItems.length > 0 || unifiedSlash.length > 0}
      {@const isMention = mentionItems.length > 0}
      {@const rows = isMention
        ? mentionItems.map((it) => ({
            key: it.key,
            sec: it.group === 'file' ? i18n.t.mentionFilesTitle : it.group === 'context' ? i18n.t.mentionGroupContext : i18n.t.mentionGroupThreads,
            ico: it.icon,
            primary: it.name,
            secondary: it.meta,
            tag: '',
            chev: false,
            run: () => applyMention(it.insert),
          }))
        : unifiedSlash.map((it) => ({
            key: `${it.group ?? 'cmd'}:${it.cmd}`,
            sec: it.group === 'skill' ? i18n.t.slashGroupSkills : '',
            ico: it.icon,
            primary: it.label,
            secondary: it.desc,
            tag: it.source ?? '',
            chev: Boolean(it.hasSubmenu),
            run: it.run,
          }))}
      {@const activeIdx = Math.min(isMention ? mentionIndex : slashIndex, rows.length - 1)}
      <div class="{isMention ? 'mention-wrap' : 'slash-wrap'}" transition:macosPopover={{ origin: 'bottom left', y: 6, duration: 170 }}>
        <GlassSurface
          variant="menu"
          class={isMention ? 'mention-menu' : 'slash-menu'}
          shadow="float"
          role="listbox"
          ariaLabel={isMention ? i18n.t.mentionFilesTitle : i18n.t.slashGroupCommands}
        >
          <div class="menu-scroll" bind:this={slashListEl}>
            {#each rows as row, idx (row.key)}
              {@const isActive = idx === activeIdx}
              {#if row.sec && (idx === 0 || rows[idx - 1].sec !== row.sec)}
                <div class="menu-section-head {idx > 0 ? 'has-sep' : ''}">{row.sec}</div>
              {/if}
              <button
                type="button"
                role="option"
                aria-selected={isActive}
                class="{isMention ? 'mention-item' : 'slash-item'} {isActive ? 'active' : ''}"
                onmouseenter={() => (isMention ? (mentionIndex = idx) : (slashIndex = idx))}
                onmousedown={(e) => e.preventDefault()}
                onclick={row.run}
              >
                <Icon name={row.ico} size={isMention ? 14 : 16} class={isMention ? 'mention-ico' : 'slash-ico'} />
                <span class={isMention ? 'mention-name' : 'slash-cmd'}>{row.primary}</span>
                <span class={isMention ? 'mention-dir mono' : 'slash-desc'}>{row.secondary}</span>
                <span class="slash-src mono">{row.tag}</span>
                {#if row.chev}<Icon name="chevron-right" size={12} class="slash-chev" />{/if}
              </button>
            {/each}
          </div>
          <div class="menu-bottom-fade" aria-hidden="true"></div>
        </GlassSurface>
      </div>
    {:else if showCliMenu}
      <div class="cfg-popover-wrap" transition:macosPopover={{ origin: 'bottom right', y: 6, duration: 180 }}>
        <GlassSurface
          variant="menu"
          class="cfg-popover"
          shadow="float"
          role="menu"
          tabindex={-1}
          onclick={(e) => e.stopPropagation()}
          onkeydown={(e) => e.key === 'Escape' && onShowCliMenu(false)}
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

                {#each ([
                  { p: 'mode' as MenuPage, lbl: i18n.t.popMode, val: modeLabel(currentMode), clip: false, show: true },
                  { p: 'effort' as MenuPage, lbl: i18n.t.popEffort, val: formatEffort(currentEffort), clip: false, show: activeModelEfforts.length > 0 },
                  { p: 'model' as MenuPage, lbl: i18n.t.popModel, val: currentModelLabel, clip: true, show: models.length > 0 },
                ]).filter((r) => r.show) as row (row.p)}
                  <button class="cfg-row" onclick={() => go(row.p)}>
                    <span class="cfg-label">{row.lbl}</span>
                    <span class="cfg-val"><span class={row.clip ? 'cfg-val-text' : ''}>{row.val}</span><Icon name="chevron-right" size={12} class="cfg-chev-ico" /></span>
                  </button>
                {/each}
                <div class="cfg-divider"></div>
                <button class="cfg-row" onclick={() => go('agent')}>
                  <span class="cfg-label">{i18n.t.popAgent}</span>
                  <span class="cfg-val">
                    <CliIcon type={currentCliType} size={16} />
                    <span>{activeCliInfo ? activeCliInfo.label : cliLabel(currentCliType)}</span>
                    <Icon name="chevron-right" size={12} class="cfg-chev-ico" />
                  </span>
                </button>
              {:else}
                {@const subOpts =
                  page === 'mode'
                    ? (['default', 'plan', 'auto'] as ExecutionMode[]).map((m) => ({
                        key: m,
                        label: modeLabel(m),
                        desc: m === 'plan' ? i18n.t.modePlanDesc : m === 'auto' ? i18n.t.modeAutoDesc : i18n.t.modeDefaultDesc,
                        sel: currentMode === m,
                        disabled: false,
                        pick: () => { onApplyConfig({ execution_mode: m }); go('root'); },
                      }))
                    : page === 'model'
                      ? models.map((m) => ({
                          key: m.id,
                          label: m.label,
                          sel: currentModelId === m.id,
                          disabled: false,
                          pick: () => { onApplyConfig({ model: m.id }); go('root'); },
                        }))
                      : page === 'effort'
                        ? activeModelEfforts.map((eff) => ({
                            key: eff,
                            label: formatEffort(eff),
                            sel: currentEffort === eff,
                            disabled: false,
                            pick: () => { onApplyConfig({ effort: eff }); go('root'); },
                          }))
                        : visibleClis.map((c) => ({
                            key: c.cli_type,
                            label: c.label,
                            cli: c.cli_type,
                            sel: currentCliType === c.cli_type,
                            disabled: !c.available,
                            pick: () => { onShowCliMenu(false); onSelectCli(c.cli_type); },
                          }))}
                <button class="cfg-back" onclick={() => go('root')}>
                  <Icon name="chevron-left" size={12} />
                  <span>{page === 'model' ? i18n.t.popModel : page === 'effort' ? i18n.t.popEffort : page === 'mode' ? i18n.t.popMode : i18n.t.popAgent}</span>
                </button>
                <div class="cfg-divider"></div>
                <div class="cfg-sublist">
                  {#each subOpts as o (o.key)}
                    <button class="cfg-opt {'desc' in o ? 'cfg-opt-tall' : ''} {o.sel ? 'selected' : ''}" disabled={o.disabled} onclick={o.pick}>
                      {#if 'cli' in o && o.cli}
                        <span class="cli-menu-left"><CliIcon type={o.cli as CliType} size={16} /><span>{o.label}</span></span>
                      {:else if 'desc' in o}
                        <span class="cfg-mode-col">
                          <span class="cfg-opt-label">{o.label}</span>
                          <span class="cfg-mode-desc">{o.desc}</span>
                        </span>
                      {:else}
                        <span class="cfg-opt-label">{o.label}</span>
                      {/if}
                      <span class="cfg-agent-right">
                        {#if o.disabled}<span class="cli-mb">{i18n.t.notInstalled}</span>{/if}
                        {#if o.sel}<Icon name="check" size={12} />{/if}
                      </span>
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          {/key}
        </GlassSurface>
      </div>
    {/if}

    {#if queuedMessages.length > 0}
      <div class="queue-strip" transition:macosPop={{ y: 4, scale: 0.98, duration: 180 }}>
        <div class="queue-head">
          <span class="queue-title">{i18n.t.queuedHeader(queuedMessages.length)}</span>
          <span class="queue-hint">{i18n.t.queuedHint}</span>
        </div>
        <div class="queue-list">
          {#each queuedMessages as qm (qm.id)}
            <div class="queue-row">
              <span class="queue-text">{qm.text || folderName(qm.attachments[0] ?? '')}</span>
              <div class="queue-acts">
                {#each ([
                  { ico: 'arrow-up' as IconName, lbl: i18n.t.queuedSendNow, run: () => onSendQueuedNow(qm.id) },
                  { ico: 'compose' as IconName, lbl: i18n.t.queuedEdit, run: () => onEditQueued(qm.id) },
                  { ico: 'close' as IconName, lbl: i18n.t.removeAria, run: () => onRemoveQueued(qm.id) },
                ]) as act}
                  <button class="queue-act-btn" title={act.lbl} aria-label={act.lbl} onclick={act.run}><Icon name={act.ico} size={12} /></button>
                {/each}
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    {#if pendingAttachments.length > 0}
      <div class="attach-strip" transition:macosPop={{ y: 4, scale: 0.96, duration: 180 }}>
        {#each pendingAttachments as att, idx}
          {#if isImagePath(att)}
            <div class="att-thumb-wrap" title={att}>
              <button class="att-thumb-btn" onclick={() => onPreviewImage?.(att)}>
                {#if thumbs[att]}
                  <img class="att-thumb-img" src={thumbs[att]} alt={folderName(att)} />
                {:else}
                  <Icon name="image" size={16} />
                {/if}
              </button>
              <button
                class="att-thumb-remove"
                aria-label={i18n.t.removeAria}
                onclick={() => onRemoveAttachment(idx)}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          {:else}
            <span class="att-pill mono" title={att}>
              <Icon name="file" size={12} class="att-file-ico" />
              <span>{folderName(att)}</span>
              <button
                class="att-remove"
                aria-label={i18n.t.removeAria}
                onclick={() => onRemoveAttachment(idx)}
              >
                <Icon name="close" size={12} />
              </button>
            </span>
          {/if}
        {/each}
      </div>
    {/if}

    <GlassSurface class="pill-box {isDragOver ? 'is-drag-over' : ''}" shadow="card">
      {#if isDragOver}
        <div class="drop-banner">{i18n.t.dropHint}</div>
      {/if}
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
        value={draftText}
        oninput={(e) => {
          draftText = e.currentTarget.value;
          onInput();
        }}
        onclick={detectMention}
        onkeyup={detectMention}
        onpaste={onPaste}
        onkeydown={onKeydown}
        placeholder={i18n.t.composerPlaceholderReady}
      ></textarea>

      <div class="pill-toolbar">
        <button class="pill-plus" title={i18n.t.attachTitle} aria-label={i18n.t.attachAria} onclick={() => fileInputEl?.click()}>
          <Icon name="plus" size={16} />
        </button>

        <div class="pill-right">
          <div class="cli-select-wrap">
            <button
              class="cli-select-btn {showCliMenu ? 'is-open' : ''}"
              title={i18n.t.switchEngine}
              onclick={(e) => {
                e.stopPropagation();
                onShowCliMenu(!showCliMenu);
              }}
            >
              <CliIcon type={currentCliType} size={16} />
              <span class="cli-btn-model"><GlassSwap text={currentModelLabel} /></span>
              {#if currentEffort}
                <span class="cli-btn-effort"><GlassSwap text={formatEffort(currentEffort)} /></span>
              {/if}
              {#if currentMode !== 'default'}
                <span class="cli-btn-mode is-{currentMode}">{modeLabel(currentMode)}</span>
              {/if}
              {#if currentFastMode}<Icon name="bolt" size={12} class="cli-btn-fast" />{/if}
              <Icon name="chevron-down" size={12} class="cli-chev {showCliMenu ? 'is-open' : ''}" />
            </button>
          </div>

          {#if !isRunning || hasPayload}
            <GlassSurface
              as="button"
              variant="tinted"
              shadow="subtle"
              class="pill-send"
              title={isRunning ? i18n.t.queueSendTitle : sending ? i18n.t.sendStarting : i18n.t.sendTitle}
              ariaLabel={isRunning ? i18n.t.queueSendTitle : i18n.t.sendTitle}
              disabled={!isRunning && (sending || !hasPayload)}
              onclick={isRunning ? onQueueMessage : onSend}
            >
              <Icon name="arrow-up" size={16} />
            </GlassSurface>
          {/if}
          {#if isRunning}
            <GlassSurface as="button" variant="tinted" shadow="subtle" class="pill-send pill-stop" title={i18n.t.stopTitle} ariaLabel={i18n.t.stopTitle} onclick={onStop}>
              <Icon name="stop" size={12} />
            </GlassSurface>
          {/if}
        </div>
      </div>
    </GlassSurface>
  </div>
</footer>

<style>
  .composer-dock { position: absolute; left: 0; right: 0; bottom: 0; padding: 0 28px 18px; pointer-events: none; z-index: var(--z-composer); }
  .composer-col { position: relative; max-width: var(--stream-max-width); margin: 0 auto; width: 100%; display: flex; flex-direction: column; gap: 7px; pointer-events: auto; }

  .slash-wrap,
  .mention-wrap { position: absolute; left: 0; right: 0; bottom: calc(100% + 8px); z-index: var(--z-popover); }
  .slash-wrap :global(.slash-menu),
  .mention-wrap :global(.mention-menu) { position: relative; border-radius: var(--radius-xl); overflow: hidden; }
  .menu-scroll { max-height: 312px; overflow-y: auto; overscroll-behavior: contain; scroll-padding-block: 10px; padding: 6px 6px 16px; display: flex; flex-direction: column; gap: 1px; }
  .menu-bottom-fade { position: absolute; left: 0; right: 0; bottom: 0; height: 22px; pointer-events: none; background: linear-gradient(to top, var(--bg-elevated) 24%, transparent 100%); }
  .menu-section-head { padding: 5px 10px 3px; font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--text-faint); user-select: none; }
  .menu-section-head.has-sep { margin-top: 4px; padding-top: 8px; border-top: 1px solid var(--border); }
  .slash-item { width: 100%; min-height: 36px; padding: 6px 12px; border-radius: var(--radius-md); display: flex; align-items: center; gap: 10px; text-align: left; color: var(--text-primary); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .mention-item { width: 100%; min-height: 32px; padding: 5px 10px; border-radius: var(--radius-md); display: flex; align-items: center; gap: 8px; text-align: left; color: var(--text-primary); font-size: var(--fs-ui); line-height: var(--lh-ui); }
  .slash-item.active,
  .mention-item.active { background: var(--bg-surface-hover); }
  .slash-item :global(.slash-ico) { color: var(--text-secondary); flex-shrink: 0; }
  .slash-item.active :global(.slash-ico) { color: var(--text-primary); }
  .slash-item :global(.slash-chev) { color: var(--text-faint); flex-shrink: 0; margin-left: auto; }
  .slash-item.active :global(.slash-chev) { color: var(--text-secondary); }
  .slash-cmd { font-weight: 500; flex-shrink: 0; color: var(--text-primary); }
  .slash-desc { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-muted); }
  .slash-desc:empty, .mention-dir:empty, .slash-src:empty { display: none; }
  .slash-item.active .slash-desc { color: var(--text-secondary); }
  .slash-src { font-size: var(--fs-code); line-height: var(--lh-code); padding: 0 6px; border-radius: var(--radius-xs); background: var(--bg-surface); color: var(--text-faint); flex-shrink: 0; }
  .mention-item :global(.mention-ico) { color: var(--text-faint); flex-shrink: 0; }
  .mention-item.active :global(.mention-ico) { color: var(--text-secondary); }
  .mention-name { font-weight: 500; color: var(--text-primary); flex-shrink: 0; }
  .mention-dir { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-faint); }

  .queue-strip { padding: 8px 10px; border-radius: var(--radius-lg); background: var(--bg-elevated); border: 1px solid var(--border-strong); box-shadow: var(--shadow-composer); display: flex; flex-direction: column; gap: 5px; }
  .queue-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 2px; }
  .queue-title { font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--text-primary); }
  .queue-hint { font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-faint); }
  .queue-list { display: flex; flex-direction: column; gap: 2px; }
  .queue-row { display: flex; align-items: center; gap: 8px; padding: 4px 6px; border-radius: var(--radius-sm); background: var(--bg-surface); }
  .queue-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-secondary); }
  .queue-acts { display: flex; align-items: center; gap: 2px; flex-shrink: 0; opacity: 0.65; transition: opacity 120ms ease; }
  .queue-row:hover .queue-acts, .queue-acts:focus-within { opacity: 1; }
  .queue-act-btn { width: 22px; height: 22px; border-radius: var(--radius-sm); display: inline-flex; align-items: center; justify-content: center; color: var(--text-muted); }
  .queue-act-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }

  .attach-strip { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; padding: 0 4px; }
  .att-thumb-wrap { position: relative; width: 48px; height: 48px; flex-shrink: 0; }
  .att-thumb-btn { width: 48px; height: 48px; border-radius: var(--radius-md); overflow: hidden; border: 1px solid var(--border-strong); background: var(--bg-code); display: flex; align-items: center; justify-content: center; color: var(--text-muted); padding: 0; }
  .att-thumb-btn:hover { border-color: var(--border-focus); }
  .att-thumb-img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .att-thumb-remove { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; border-radius: 50%; background: var(--send-bg); color: var(--send-fg); border: 1.5px solid var(--bg-canvas); display: inline-flex; align-items: center; justify-content: center; opacity: 0; transition: opacity 120ms ease; }
  .att-thumb-wrap:hover .att-thumb-remove, .att-thumb-remove:focus-visible { opacity: 1; }

  .att-pill { display: inline-flex; align-items: center; gap: 5px; padding: 3px 8px; border-radius: var(--radius-md); background: var(--bg-elevated); border: 1px solid var(--border-strong); color: var(--text-secondary); font-size: var(--fs-code); line-height: var(--lh-code); }
  .att-pill :global(.att-file-ico) { color: var(--text-muted); }
  .att-remove { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 50%; color: var(--text-muted); }
  .att-remove:hover { background: var(--bg-surface-hover); color: var(--text-primary); }

  .composer-col :global(.pill-box) { border-radius: 18px; padding: 12px 12px 10px 15px; display: flex; flex-direction: column; gap: 8px; box-shadow: var(--shadow-composer); transition: border-color 160ms ease, box-shadow 180ms ease; }
  .composer-col :global(.pill-box:focus-within) { border-color: var(--border-focus); box-shadow: var(--shadow-composer-focus); }
  .composer-col :global(.pill-box.is-drag-over) { border-color: var(--accent); border-style: dashed; box-shadow: var(--shadow-composer-focus); }
  .drop-banner { font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--accent); padding: 0 2px; }
  .composer-input { width: 100%; height: 24px; max-height: 184px; resize: none; border: none; outline: none; background: transparent; color: var(--text-primary); font-size: var(--fs-content); line-height: var(--lh-content); letter-spacing: -0.01em; padding: 0 2px; transition: height 180ms var(--ease-spring-crisp); }
  .composer-input::placeholder { color: var(--text-faint); }
  .pill-toolbar, .pill-right { display: flex; align-items: center; gap: 6px; }
  .pill-toolbar { justify-content: space-between; gap: 8px; }
  .pill-plus { width: 28px; height: 28px; border-radius: 50%; background: transparent; color: var(--text-muted); display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; transition: background-color 140ms ease, color 140ms ease, transform 160ms var(--ease-spring-crisp); }
  .pill-plus:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .pill-plus:active { transform: scale(0.95); }
  .cli-select-wrap { position: relative; }
  .cli-select-btn { height: 28px; padding: 0 9px; border-radius: 999px; display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-ui); line-height: var(--lh-ui); white-space: nowrap; color: var(--text-primary); }
  .cli-select-btn:hover, .cli-select-btn.is-open { background: var(--bg-surface-hover); }
  .cli-btn-model { font-weight: 500; }
  .cli-btn-effort { color: var(--text-muted); font-weight: 400; }
  .cli-btn-mode { padding: 0 6px; border-radius: var(--radius-xs); background: var(--bg-surface); border: 1px solid var(--border); color: var(--text-secondary); font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; }
  .cli-btn-mode.is-plan { color: var(--accent); border-color: var(--border-strong); }
  .cli-btn-mode.is-auto { color: var(--amber); border-color: var(--border-strong); }
  .cli-select-btn :global(.cli-btn-fast) { color: var(--amber); }
  .cli-select-btn :global(.cli-chev) { color: var(--text-faint); transition: transform 220ms var(--ease-spring-crisp); }
  .cli-select-btn :global(.cli-chev.is-open) { transform: rotate(180deg); }
  .cfg-popover-wrap { position: absolute; right: 0; bottom: calc(100% + 8px); z-index: var(--z-popover); }
  .cfg-popover-wrap :global(.cfg-popover) { width: 280px; padding: 4px; border-radius: var(--radius-lg); overflow: hidden; }
  .cfg-page { display: flex; flex-direction: column; gap: 1px; }
  .cfg-row, .cfg-opt { width: 100%; min-height: 32px; padding: 5px 10px; border-radius: var(--radius-md); display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-primary); text-align: left; cursor: pointer; }
  .cfg-row { height: 34px; }
  .cfg-opt-tall { align-items: flex-start; padding: 7px 10px; }
  .cfg-mode-col { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .cfg-mode-desc { font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-muted); font-weight: 400; }
  .cfg-row:hover, .cfg-opt:hover:not(:disabled) { background: var(--bg-surface-hover); }
  .cfg-opt.selected { font-weight: 500; }
  .cfg-label { flex-shrink: 0; }
  .cfg-val { display: inline-flex; align-items: center; gap: 5px; color: var(--text-muted); min-width: 0; }
  .cfg-val-text, .cfg-opt-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cfg-val-text { max-width: 132px; }
  .cfg-val :global(.cfg-chev-ico) { color: var(--text-faint); }
  .cfg-divider { height: 1px; background: var(--border); margin: 4px 6px; }
  .cfg-back { width: 100%; height: 30px; padding: 0 8px; border-radius: var(--radius-md); display: flex; align-items: center; gap: 6px; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; color: var(--text-muted); text-align: left; }
  .cfg-back:hover { color: var(--text-primary); background: var(--bg-surface-hover); }
  .cfg-sublist { display: flex; flex-direction: column; gap: 1px; max-height: 260px; overflow-y: auto; overscroll-behavior: contain; scroll-padding-block: 4px; }
  .cli-menu-left, .cfg-agent-right { display: inline-flex; align-items: center; gap: 7px; flex-shrink: 0; }
  .cli-mb { font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-muted); }
  .pill-right :global(.pill-send) { width: 30px; height: 30px; border-radius: 50%; background: var(--send-bg); color: var(--send-fg); flex-shrink: 0; }
  .pill-right :global(.pill-send:disabled) { opacity: 1; background: var(--send-disabled-bg); color: var(--send-disabled-fg); }
  .pill-right :global(.pill-send:hover:not(:disabled)) { background: var(--send-hover); }
  .pill-right :global(.pill-stop) { background: var(--send-bg); color: var(--send-fg); }
  .pill-right :global(.pill-stop:hover) { background: var(--send-hover); }
</style>
