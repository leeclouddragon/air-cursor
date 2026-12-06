<script lang="ts">
  // macOS Tahoe Floating Rounded Sidebar Island (Projects / Agents unified zero-bounce view).
  import { i18n } from './i18n.svelte';
  import { cliGroupName, folderName, formatRelTime, sortByUrgency } from './helpers';
  import { GlassLens, GlassSurface } from './liquid-glass';
  import { macosPageSlide, macosPop, macosPopover, macosSlide } from './motion';
  import CliIcon from './CliIcon.svelte';
  import Icon from './Icon.svelte';
  import type { CliInfo, CliType, SystemMetrics, TaskSummary } from './types';

  const CODEX_BASELINE_MB = 1503;

  interface Props {
    collapsed: boolean;
    mode: 'projects' | 'agents';
    theme: 'light' | 'dark';
    clis: CliInfo[];
    repos: string[];
    tasks: TaskSummary[];
    activeTaskId: string | null;
    draftDir: string | null;
    selectedCli: CliType;
    unreadTaskIds: Record<string, boolean>;
    canGoBack: boolean;
    canGoForward: boolean;
    showPalette: boolean;
    showMetricsPopover: boolean;
    metrics: SystemMetrics;
    mountedDomRows: number;
    totalCount: number;
    displayHz: number;
    onCollapse: () => void;
    onOpenPalette: () => void;
    onBack: () => void;
    onForward: () => void;
    onStartDraft: (dir: string | null, cli?: CliType) => void;
    onPickFolder: () => void;
    onSelectTask: (id: string) => void;
    onCloseTask: (e: MouseEvent, id: string) => void;
    onRenameTask: (id: string, title: string) => void;
    onToggleTheme: () => void;
  }

  let {
    collapsed,
    mode = $bindable(),
    theme,
    clis,
    repos,
    tasks,
    activeTaskId,
    draftDir,
    selectedCli,
    unreadTaskIds,
    canGoBack,
    canGoForward,
    showPalette,
    showMetricsPopover = $bindable(),
    metrics,
    mountedDomRows,
    totalCount,
    displayHz,
    onCollapse,
    onOpenPalette,
    onBack,
    onForward,
    onStartDraft,
    onPickFolder,
    onSelectTask,
    onCloseTask,
    onRenameTask,
    onToggleTheme,
  }: Props = $props();

  let slideDir = $state<1 | -1>(1);
  let showAllIdleRepos = $state(false);
  let collapsedGroups = $state<Record<string, boolean>>({});
  let renamingId = $state<string | null>(null);
  let renameDraft = $state('');

  const activeTask = $derived(tasks.find((t) => t.task_id === activeTaskId) ?? null);
  const currentDir = $derived(activeTask?.project_dir ?? draftDir);
  const waitingTasks = $derived(tasks.filter((t) => t.status === 'waiting_approval'));
  const savedPercent = $derived(Math.max(0, Math.round((1 - metrics.total_mb / CODEX_BASELINE_MB) * 100)));

  const projectGroups = $derived.by(() => {
    const byDir = new Map<string, TaskSummary[]>();
    for (const t of tasks) (byDir.get(t.project_dir) ?? byDir.set(t.project_dir, []).get(t.project_dir)!).push(t);
    if (!activeTask && draftDir && !byDir.has(draftDir)) byDir.set(draftDir, []);
    return [...byDir.entries()]
      .map(([dir, list]) => {
        const sorted = sortByUrgency(list);
        return {
          dir,
          name: folderName(dir),
          tasks: sorted,
          hasDraft: !activeTask && draftDir === dir,
          waiting: sorted.filter((t) => t.status === 'waiting_approval').length,
          latest: sorted.length ? Math.max(...sorted.map((t) => t.updated_at)) : Date.now(),
        };
      })
      .sort((a, b) => b.waiting - a.waiting || Number(b.hasDraft) - Number(a.hasDraft) || b.latest - a.latest);
  });

  const agentGroups = $derived.by(() => {
    const primary: CliType[] = ['codex', 'claude', 'agy'];
    const types: CliType[] = [...primary, ...new Set(tasks.map((t) => t.cli_type).filter((c) => !primary.includes(c)))];
    return types.map((cliType) => {
      const info = clis.find((c) => c.cli_type === cliType);
      return {
        cliType,
        label: cliGroupName(cliType),
        available: info ? info.available : true,
        tasks: sortByUrgency(tasks.filter((t) => t.cli_type === cliType)),
        hasDraft: !activeTask && draftDir !== null && selectedCli === cliType,
      };
    });
  });

  const idleRepos = $derived.by(() => {
    const active = new Set(projectGroups.map((g) => g.dir));
    return repos.filter((r) => !active.has(r));
  });
  const visibleIdleRepos = $derived(showAllIdleRepos ? idleRepos : idleRepos.slice(0, 5));

  function setMode(next: 'projects' | 'agents') {
    if (next === mode) return;
    slideDir = next === 'agents' ? 1 : -1;
    mode = next;
  }

  function toggleGroup(key: string) {
    collapsedGroups = { ...collapsedGroups, [key]: !collapsedGroups[key] };
  }

  function commitRename(id: string) {
    const next = renameDraft.trim();
    renamingId = null;
    if (next) onRenameTask(id, next);
  }

  const dotClass = (t: TaskSummary) =>
    t.status === 'running'
      ? 'running'
      : t.status === 'waiting_approval'
        ? 'waiting'
        : t.status === 'error'
          ? 'error'
          : unreadTaskIds[t.task_id]
            ? 'unread'
            : 'idle';
</script>

{#snippet sessionRow(task: TaskSummary, showAgentIcon: boolean)}
  {@const dot = dotClass(task)}
  <div
    class="session-row {task.task_id === activeTaskId ? 'active' : ''}"
    role="button"
    tabindex="0"
    title={`${task.title} · ${showAgentIcon ? cliGroupName(task.cli_type) : task.project_dir} (${i18n.t.doubleClickRename})`}
    onclick={() => onSelectTask(task.task_id)}
    ondblclick={(e) => {
      e.stopPropagation();
      renamingId = task.task_id;
      renameDraft = task.title;
    }}
    onkeydown={(e) => e.key === 'Enter' && onSelectTask(task.task_id)}
  >
    <span class="ico-slot" title={showAgentIcon ? cliGroupName(task.cli_type) : undefined}>
      {#if showAgentIcon}
        <CliIcon type={task.cli_type} size={14} />
        {#if dot !== 'idle'}<span class="ico-pip pip-{dot}"></span>{/if}
      {:else}
        <span class="dot dot-{dot}"></span>
      {/if}
    </span>

    {#if renamingId === task.task_id}
      <input
        class="row-rename"
        type="text"
        bind:value={renameDraft}
        onclick={(e) => e.stopPropagation()}
        onblur={() => commitRename(task.task_id)}
        onkeydown={(e) => {
          if (e.key === 'Enter') commitRename(task.task_id);
          if (e.key === 'Escape') renamingId = null;
        }}
      />
    {:else}
      <span class="row-label">{task.title}</span>
    {/if}

    <div class="row-right">
      <span class="row-meta {showAgentIcon ? '' : 'mono'}">
        {#if showAgentIcon}
          {formatRelTime(task.updated_at)}
        {:else}
          {task.title.trim().toLowerCase() !== folderName(task.project_dir).toLowerCase()
            ? folderName(task.project_dir)
            : formatRelTime(task.updated_at)}
        {/if}
      </span>
      <button
        class="row-action row-close"
        title={i18n.t.closeTaskTitle}
        aria-label={i18n.t.closeTaskAria}
        onclick={(e) => onCloseTask(e, task.task_id)}
      >
        <Icon name="close" size={11} />
      </button>
    </div>
  </div>
{/snippet}

<div class="sidebar-wrap {collapsed ? 'is-collapsed' : ''}">
  <aside class="sidebar" aria-hidden={collapsed}>
    <header class="sidebar-chrome" data-tauri-drag-region>
      <div class="chrome-pair">
        <button class="chrome-btn" title={i18n.t.collapseSidebar} aria-label={i18n.t.collapseSidebar} onclick={onCollapse}>
          <Icon name="sidebar" size={15} />
        </button>
        <button class="chrome-btn {showPalette ? 'is-on' : ''}" title={i18n.t.searchTooltip} aria-label={i18n.t.searchAria} onclick={onOpenPalette}>
          <Icon name="search" size={14} />
        </button>
      </div>
      <div class="chrome-pair">
        <button class="chrome-btn" disabled={!canGoBack} title={i18n.t.prevTask} aria-label={i18n.t.prevTask} onclick={onBack}>
          <Icon name="back" size={14} />
        </button>
        <button class="chrome-btn" disabled={!canGoForward} title={i18n.t.nextTask} aria-label={i18n.t.nextTask} onclick={onForward}>
          <Icon name="forward" size={14} />
        </button>
      </div>
    </header>

    <div class="sidebar-top-controls">
      <button class="nav-row {!activeTask && draftDir ? 'is-active-draft' : ''}" onclick={() => onStartDraft(currentDir)}>
        <Icon name="compose" size={14} />
        <span>{i18n.t.newTask}</span>
        <span class="nav-kbd mono">⌘N</span>
      </button>

      {#if waitingTasks.length > 0}
        <button
          class="waiting-banner"
          transition:macosPop={{ y: -4, scale: 0.96, duration: 200 }}
          onclick={() => onSelectTask(waitingTasks[0].task_id)}
        >
          <span class="waiting-left">
            <span class="dot dot-waiting"></span>
            <span>{i18n.t.waitingApprovalBanner(waitingTasks.length)}</span>
          </span>
          <Icon name="chevron-right" size={12} />
        </button>
      {/if}

      <div class="seg-row">
        <div class="glass-seg" role="radiogroup" aria-label="Sidebar grouping">
          <GlassLens value={mode} compact />
          <button type="button" role="radio" aria-checked={mode === 'projects'} class="seg-opt {mode === 'projects' ? 'is-selected' : ''}" onclick={() => setMode('projects')}>
            <span class="seg-label">{i18n.t.sectionProjects}</span>
          </button>
          <button type="button" role="radio" aria-checked={mode === 'agents'} class="seg-opt {mode === 'agents' ? 'is-selected' : ''}" onclick={() => setMode('agents')}>
            <span class="seg-label">{i18n.t.sectionAgents}</span>
          </button>
        </div>
        <button class="seg-folder-btn" title={i18n.t.pickProjectFolder} aria-label={i18n.t.pickProjectFolder} onclick={onPickFolder}>
          <Icon name="folder-plus" size={15} />
        </button>
      </div>
    </div>

    <div class="sidebar-scroll">
      {#key mode}
        <div class="group-list" in:macosPageSlide={{ direction: slideDir, duration: 160, distance: 8 }}>
          {#if mode === 'projects'}
            {#each projectGroups as proj (proj.dir)}
              {@const open = !collapsedGroups[`p:${proj.dir}`]}
              <div class="side-group">
                <div
                  class="group-head"
                  role="button"
                  tabindex="0"
                  title={proj.dir}
                  onclick={() => toggleGroup(`p:${proj.dir}`)}
                  onkeydown={(e) => e.key === 'Enter' && toggleGroup(`p:${proj.dir}`)}
                >
                  <span class="ico-slot"><Icon name="chevron-right" size={11} class="group-chev {open ? 'is-open' : ''}" /></span>
                  <span class="group-title">{proj.name}</span>
                  <div class="row-right">
                    {#if proj.tasks.length}<span class="row-meta mono">{proj.tasks.length}</span>{/if}
                    <button
                      class="row-action"
                      title={i18n.t.newTaskInProject(proj.name)}
                      aria-label={i18n.t.newTaskInProject(proj.name)}
                      onclick={(e) => {
                        e.stopPropagation();
                        onStartDraft(proj.dir);
                      }}
                    >
                      <Icon name="plus" size={12} />
                    </button>
                  </div>
                </div>
                {#if open}
                  <div class="group-children" transition:macosSlide={{ duration: 200 }}>
                    {#if proj.hasDraft}
                      <div class="session-row active is-draft-row">
                        <span class="ico-slot"><CliIcon type={selectedCli} size={14} /></span>
                        <span class="row-label">{i18n.t.draftTitle}</span>
                        <span class="row-time-static">{i18n.t.justNow}</span>
                      </div>
                    {/if}
                    {#each proj.tasks as task (task.task_id)}
                      {@render sessionRow(task, true)}
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}

            {#if visibleIdleRepos.length > 0}
              <div class="idle-repos">
                {#each visibleIdleRepos as repo (repo)}
                  <button class="repo-row" title={i18n.t.newTaskInProject(repo)} onclick={() => onStartDraft(repo)}>
                    <Icon name="folder" size={14} class="repo-icon" />
                    <span class="row-label">{folderName(repo)}</span>
                    <Icon name="plus" size={12} class="repo-plus" />
                  </button>
                {/each}
                {#if idleRepos.length > 5}
                  <button class="repo-more" onclick={() => (showAllIdleRepos = !showAllIdleRepos)}>
                    {showAllIdleRepos ? i18n.t.showLess : i18n.t.moreFolders(idleRepos.length - 5)}
                  </button>
                {/if}
              </div>
            {/if}
          {:else}
            {#each agentGroups as g (g.cliType)}
              {@const hasKids = g.tasks.length > 0 || g.hasDraft}
              {@const open = hasKids && !collapsedGroups[`a:${g.cliType}`]}
              <div class="side-group">
                <div
                  class="group-head {g.available ? '' : 'is-disabled'}"
                  role="button"
                  tabindex="0"
                  title={hasKids ? i18n.t.agentTaskCount(g.label, g.tasks.length) : g.available ? i18n.t.startWithAgent(g.label) : i18n.t.agentNotInstalled(g.label)}
                  onclick={() => (hasKids ? toggleGroup(`a:${g.cliType}`) : g.available && onStartDraft(currentDir, g.cliType))}
                  onkeydown={(e) => e.key === 'Enter' && (hasKids ? toggleGroup(`a:${g.cliType}`) : g.available && onStartDraft(currentDir, g.cliType))}
                >
                  <span class="ico-slot"><CliIcon type={g.cliType} size={14} /></span>
                  <span class="group-title">{g.label}</span>
                  <div class="row-right">
                    {#if g.tasks.length}<span class="row-meta mono">{g.tasks.length}</span>{:else if !g.available}<span class="row-meta">{i18n.t.notInstalled}</span>{/if}
                    {#if g.available}
                      <button
                        class="row-action"
                        title={i18n.t.startWithAgent(g.label)}
                        aria-label={i18n.t.startWithAgent(g.label)}
                        onclick={(e) => {
                          e.stopPropagation();
                          onStartDraft(currentDir, g.cliType);
                        }}
                      >
                        <Icon name="plus" size={12} />
                      </button>
                    {/if}
                  </div>
                </div>
                {#if open}
                  <div class="group-children" transition:macosSlide={{ duration: 200 }}>
                    {#if g.hasDraft && draftDir}
                      <div class="session-row active is-draft-row">
                        <span class="ico-slot"><span class="dot dot-draft"></span></span>
                        <span class="row-label">{i18n.t.draftTitle}</span>
                        <span class="row-time-static mono">{folderName(draftDir)}</span>
                      </div>
                    {/if}
                    {#each g.tasks as task (task.task_id)}
                      {@render sessionRow(task, false)}
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}
          {/if}
        </div>
      {/key}
    </div>

    <footer class="sidebar-footer">
      {#if showMetricsPopover}
        <div class="metrics-pop-wrap" transition:macosPopover={{ origin: 'bottom left', y: 8, duration: 220 }}>
          <GlassSurface
            class="metrics-popover mono"
            shadow="float"
            role="dialog"
            tabindex={-1}
            onclick={(e) => e.stopPropagation()}
            onkeydown={(e) => e.key === 'Escape' && (showMetricsPopover = false)}
          >
            <div class="mp-row mp-head"><span>{i18n.t.memPopoverTitle}</span><span class="mp-green">{metrics.total_mb} MB</span></div>
            <div class="mp-row"><span>{i18n.t.memShellCli(metrics.active_clis)}</span><span>{metrics.app_mb}M + {metrics.cli_mb}M</span></div>
            <div class="mp-row"><span>{i18n.t.memVsCodex}</span><span class="mp-green">{i18n.t.memSavedPct(savedPercent)}</span></div>
            <div class="mp-row"><span>{i18n.t.memDomRows}</span><span>{mountedDomRows} / {totalCount}</span></div>
            <div class="mp-row"><span>{i18n.t.memDisplayRate}</span><span>{displayHz >= 100 ? `${displayHz} Hz ProMotion` : `${displayHz} Hz`}</span></div>
          </GlassSurface>
        </div>
      {/if}

      <button
        class="mem-status {showMetricsPopover ? 'is-open' : ''}"
        title={i18n.t.memStatusTitle}
        onclick={(e) => {
          e.stopPropagation();
          showMetricsPopover = !showMetricsPopover;
        }}
      >
        <span class="dot dot-unread"></span>
        <span class="mem-num mono">{Math.round(metrics.total_mb)} MB</span>
      </button>

      <div class="chrome-pair">
        <button class="chrome-btn lang-btn mono" title={i18n.t.langToggleTitle} aria-label={i18n.t.langToggleTitle} onclick={() => i18n.toggle()}>
          {i18n.t.langBadge}
        </button>
        <button class="chrome-btn" title={theme === 'light' ? i18n.t.switchToDark : i18n.t.switchToLight} aria-label={i18n.t.toggleThemeAria} onclick={onToggleTheme}>
          <Icon name={theme === 'light' ? 'moon' : 'sun'} size={14} />
        </button>
      </div>
    </footer>
  </aside>
</div>

<style>
  /* 6px top + 1px border + 34px chrome = exact 24.0px traffic-light center axis */
  .sidebar-wrap { width: 276px; flex-shrink: 0; height: 100%; padding: 6px 0 6px 6px; overflow: hidden; transition: width 340ms var(--ease-spring-smooth), padding 340ms var(--ease-spring-smooth); }
  .sidebar-wrap.is-collapsed { width: 0; padding-left: 0; }
  .sidebar { width: 270px; height: 100%; background: var(--bg-sidebar); border: 1px solid var(--border); border-radius: 14px; box-shadow: var(--sidebar-shadow); display: flex; flex-direction: column; position: relative; user-select: none; transition: transform 340ms var(--ease-spring-smooth), opacity 220ms ease; }
  .sidebar-wrap.is-collapsed .sidebar { transform: translate3d(-16px, 0, 0) scale(0.985); opacity: 0; pointer-events: none; }
  .sidebar-chrome { height: 34px; padding: 0 10px 0 78px; display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; }
  .chrome-pair { display: inline-flex; align-items: center; gap: 2px; }
  .chrome-btn { width: 28px; height: 28px; border-radius: 7px; color: var(--text-muted); display: inline-flex; align-items: center; justify-content: center; }
  .chrome-btn:hover:not(:disabled), .chrome-btn.is-on { background: var(--bg-surface-hover); color: var(--text-primary); }
  .sidebar-top-controls { padding: 4px 10px 8px; display: flex; flex-direction: column; gap: 7px; flex-shrink: 0; }
  .nav-row { width: 100%; height: 34px; padding: 0 10px; border-radius: 9px; display: flex; align-items: center; gap: 8px; color: var(--text-primary); font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; }
  .nav-row:hover, .nav-row.is-active-draft { background: var(--bg-surface-hover); }
  .nav-kbd { margin-left: auto; font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-faint); }
  .waiting-banner { width: 100%; padding: 7px 10px; border-radius: 9px; border: 1px solid var(--border-strong); background: var(--bg-sidebar-elevated); color: var(--text-primary); display: flex; align-items: center; justify-content: space-between; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; }
  .waiting-banner:hover { background: var(--bg-active); }
  .waiting-left { display: flex; align-items: center; gap: 7px; }
  .seg-row { display: flex; align-items: center; gap: 6px; }
  .glass-seg { position: relative; isolation: isolate; flex: 1; height: 32px; display: grid; grid-template-columns: 1fr 1fr; align-items: center; padding: 3px; border-radius: 999px; background: var(--glass-track-bg); }
  .seg-opt { position: relative; height: 26px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; font-size: var(--fs-ui); line-height: 1; font-weight: 500; color: var(--text-muted); transition: color 180ms ease; }
  .seg-opt:hover, .seg-opt.is-selected { color: var(--text-primary); }
  .seg-label { position: relative; z-index: 2; }
  .seg-folder-btn { width: 32px; height: 32px; border-radius: 9px; color: var(--text-muted); display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .seg-folder-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .sidebar-scroll { flex: 1; overflow-y: auto; padding: 2px 10px 10px; }
  .group-list { display: flex; flex-direction: column; gap: 6px; }
  .side-group { display: flex; flex-direction: column; gap: 2px; }
  .group-head { height: 32px; padding: 0 7px 0 8px; border-radius: 8px; display: flex; align-items: center; gap: 8px; cursor: pointer; color: var(--text-muted); transition: background-color 140ms ease, color 140ms ease; }
  .group-head:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .group-head.is-disabled { opacity: 0.45; cursor: default; }
  .group-head :global(.group-chev) { color: var(--text-faint); transform: rotate(0deg); transition: transform 220ms var(--ease-spring-crisp); }
  .group-head :global(.group-chev.is-open) { transform: rotate(90deg); }
  .ico-slot { position: relative; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .ico-pip { position: absolute; right: -2px; bottom: -2px; width: 5.5px; height: 5.5px; border-radius: 50%; border: 1.5px solid var(--bg-sidebar); }
  .session-row.active .ico-pip { border-color: var(--bg-active); }
  .pip-running, .dot-running { background: var(--dot-running); }
  .pip-waiting, .dot-waiting { background: var(--dot-waiting); }
  .pip-unread, .dot-unread { background: var(--dot-done); }
  .pip-error, .dot-error { background: var(--dot-error); }
  .dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
  .dot-draft { border: 1.4px solid var(--dot-idle); }
  .dot-idle { background: var(--dot-idle); }
  .group-title { flex: 1; min-width: 0; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .group-children { display: flex; flex-direction: column; gap: 2px; padding-left: 4px; }
  .session-row { height: 34px; padding: 0 7px 0 8px; border-radius: 8px; display: flex; align-items: center; gap: 8px; cursor: pointer; min-width: 0; transition: background-color 140ms ease, box-shadow 180ms ease, transform 200ms var(--ease-spring-crisp); }
  .session-row:hover { background: var(--bg-surface-hover); }
  .session-row:active { transform: scale(0.985); }
  .session-row.active { background: var(--bg-active); box-shadow: var(--active-row-shadow); }
  .is-draft-row .row-label { font-style: italic; color: var(--text-secondary); }
  .row-label { flex: 1; min-width: 0; font-size: var(--fs-ui); line-height: var(--lh-ui); font-weight: 400; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .session-row.active .row-label { font-weight: 500; }
  .row-rename { flex: 1; min-width: 0; padding: 1px 6px; border-radius: 5px; border: 1px solid var(--border-focus); background: var(--bg-code); color: var(--text-primary); font-size: var(--fs-ui); line-height: var(--lh-ui); outline: none; }
  .row-time-static, .row-meta { font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-faint); max-width: 72px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex-shrink: 0; }
  .row-right { position: relative; display: inline-flex; align-items: center; justify-content: flex-end; min-width: 22px; height: 22px; flex-shrink: 0; }
  .row-meta { transition: opacity 130ms ease, transform 200ms var(--ease-spring-crisp); }
  .row-action { position: absolute; right: 0; width: 22px; height: 22px; border-radius: 6px; color: var(--text-muted); display: inline-flex; align-items: center; justify-content: center; opacity: 0; transform: scale(0.82); pointer-events: none; transition: opacity 130ms ease, transform 200ms var(--ease-spring-crisp), background-color 130ms ease, color 130ms ease; }
  .group-head:hover .row-meta, .session-row:hover .row-meta { opacity: 0; transform: scale(0.86); }
  .group-head:hover .row-action, .session-row:hover .row-action { opacity: 1; transform: scale(1); pointer-events: auto; }
  .row-action:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .row-close:hover { background: var(--bg-error); color: var(--red); }
  .idle-repos { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 2px; }
  .repo-row { width: 100%; height: 32px; padding: 0 7px 0 8px; border-radius: 8px; display: flex; align-items: center; gap: 8px; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-muted); text-align: left; }
  .repo-row:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .repo-row .row-label { color: inherit; }
  .repo-row :global(.repo-icon) { color: var(--text-faint); }
  .repo-row :global(.repo-plus) { opacity: 0; color: var(--text-muted); transition: opacity 130ms ease; }
  .repo-row:hover :global(.repo-plus) { opacity: 1; }
  .repo-more { padding: 6px 8px; text-align: left; font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-faint); }
  .repo-more:hover { color: var(--text-secondary); }
  .sidebar-footer { height: 42px; padding: 0 9px; border-top: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; position: relative; }
  .mem-status { display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; border-radius: 8px; color: var(--text-muted); }
  .mem-status:hover, .mem-status.is-open { background: var(--bg-surface-hover); color: var(--text-primary); }
  .mem-num, .lang-btn { font-size: var(--fs-meta); line-height: var(--lh-meta); font-weight: 500; }
  .metrics-pop-wrap { position: absolute; left: 8px; right: 8px; bottom: 48px; z-index: 40; }
  .metrics-pop-wrap :global(.metrics-popover) { border-radius: 14px; padding: 11px 13px; display: flex; flex-direction: column; gap: 6px; font-size: var(--fs-meta); line-height: var(--lh-meta); color: var(--text-secondary); }
  .mp-row { display: flex; justify-content: space-between; gap: 8px; }
  .mp-head { color: var(--text-primary); font-weight: 600; padding-bottom: 6px; border-bottom: 1px solid var(--border); }
  .mp-green { color: var(--green); }
  @media (prefers-reduced-motion: reduce) {
    .sidebar-wrap, .sidebar, .row-meta, .row-action { transition: none; }
  }
</style>
