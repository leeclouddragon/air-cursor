<script lang="ts">
  // Restrained macOS Tahoe Sidebar — Projects (repo-bound sessions) + Conversations (no-project standalone sessions).
  import { i18n } from './i18n.svelte';
  import { cliGroupName, folderName, formatRelTime, sortByUrgency } from './helpers';
  import { GlassSurface } from './liquid-glass';
  import { macosPopover, macosSlide } from './motion';
  import CliIcon from './CliIcon.svelte';
  import Icon from './Icon.svelte';
  import type { CliInfo, CliType, TaskSummary, UsageOverview } from './types';

  interface Props {
    collapsed: boolean;
    clis: CliInfo[];
    tasks: TaskSummary[];
    activeTaskId: string | null;
    draftDir: string;
    selectedCli: CliType;
    unreadTaskIds: Record<string, boolean>;
    showPalette: boolean;
    agentFilter: CliType | null;
    showAgentFilter: boolean;
    onAgentFilter: (next: CliType | null) => void;
    onShowAgentFilter: (next: boolean) => void;
    showUsage: boolean;
    usage: UsageOverview | null;
    pinnedIds: Record<string, boolean>;
    archivedIds: Record<string, boolean>;
    onCollapse: () => void;
    onOpenPalette: () => void;
    onOpenSettings: () => void;
    onToggleUsage: () => void;
    onPickFolder: () => void;
    onStartDraft: (dir: string, cli?: CliType) => void;
    onSelectTask: (id: string) => void;
    onCloseTask: (e: MouseEvent, id: string) => void;
    onRenameTask: (id: string, title: string) => void;
    onTogglePin: (id: string) => void;
    onToggleArchive: (id: string) => void;
    onForkTask: (id: string) => void;
  }

  let {
    collapsed,
    clis,
    tasks,
    activeTaskId,
    draftDir,
    selectedCli,
    unreadTaskIds,
    showPalette,
    agentFilter,
    showAgentFilter,
    onAgentFilter,
    onShowAgentFilter,
    showUsage,
    usage,
    pinnedIds,
    archivedIds,
    onCollapse,
    onOpenPalette,
    onOpenSettings,
    onToggleUsage,
    onPickFolder,
    onStartDraft,
    onSelectTask,
    onCloseTask,
    onRenameTask,
    onTogglePin,
    onToggleArchive,
    onForkTask,
  }: Props = $props();

  const PROJECT_CAP = 5;
  const PROJECT_ROWS_CAP = 3;

  let collapsedProjects = $state<Record<string, boolean>>({});
  let expandedProjectRows = $state<Record<string, boolean>>({});
  let showAllProjects = $state(false);
  let showArchived = $state(false);
  let renamingId = $state<string | null>(null);
  let renameDraft = $state('');
  let scrollEl: HTMLDivElement | undefined = $state();

  $effect(() => {
    void activeTaskId;
    requestAnimationFrame(() => {
      scrollEl?.querySelector<HTMLElement>('.session-row.active')?.scrollIntoView({ block: 'nearest' });
    });
  });

  const codexQuotaPct = $derived(
    usage?.providers.find((p) => p.cli_type === 'codex')?.quota?.used_percent ?? null
  );

  const activeTask = $derived(tasks.find((t) => t.task_id === activeTaskId) ?? null);
  const filterableClis = $derived(clis.filter((c) => c.cli_type !== 'grok_build'));
  const filteredTasks = $derived(agentFilter ? tasks.filter((t) => t.cli_type === agentFilter) : tasks);
  const activePool = $derived(filteredTasks.filter((t) => !archivedIds[t.task_id]));
  const pinnedTasks = $derived(sortByUrgency(activePool.filter((t) => Boolean(pinnedIds[t.task_id]))));
  const unpinnedPool = $derived(activePool.filter((t) => !pinnedIds[t.task_id]));
  const archivedTasks = $derived(sortByUrgency(filteredTasks.filter((t) => Boolean(archivedIds[t.task_id]))));

  // Bucket 1: Projects — conversations that belong to a concrete project directory.
  const projectGroups = $derived.by(() => {
    const byDir = new Map<string, TaskSummary[]>();
    for (const t of unpinnedPool) {
      const dir = t.project_dir.trim();
      if (!dir) continue;
      (byDir.get(dir) ?? byDir.set(dir, []).get(dir)!).push(t);
    }
    if (!activeTask && draftDir.trim() && !byDir.has(draftDir.trim())) {
      byDir.set(draftDir.trim(), []);
    }
    return [...byDir.entries()]
      .map(([dir, list]) => {
        const sorted = sortByUrgency(list);
        return {
          dir,
          name: folderName(dir),
          tasks: sorted,
          hasDraft: !activeTask && draftDir.trim() === dir,
          waiting: sorted.filter((t) => t.status === 'waiting_approval').length,
          latest: sorted.length ? Math.max(...sorted.map((t) => t.updated_at)) : Date.now(),
        };
      })
      .sort((a, b) => b.waiting - a.waiting || Number(b.hasDraft) - Number(a.hasDraft) || b.latest - a.latest);
  });

  const visibleProjects = $derived(showAllProjects ? projectGroups : projectGroups.slice(0, PROJECT_CAP));

  // Bucket 2: Conversations — standalone conversations with NO project (outside-of-project / $HOME / new general chat).
  const standaloneTasks = $derived(sortByUrgency(unpinnedPool.filter((t) => !t.project_dir.trim())));
  const showStandaloneDraft = $derived(!activeTask && !draftDir.trim() && (!agentFilter || agentFilter === selectedCli));

  function toggleProject(dir: string) {
    collapsedProjects = { ...collapsedProjects, [dir]: !collapsedProjects[dir] };
  }

  function toggleProjectExpandRows(dir: string) {
    expandedProjectRows = { ...expandedProjectRows, [dir]: !expandedProjectRows[dir] };
  }

  function commitRename(id: string) {
    const next = renameDraft.trim();
    renamingId = null;
    if (next) onRenameTask(id, next);
  }

  function focusSelect(node: HTMLInputElement) {
    requestAnimationFrame(() => {
      node.focus();
      node.select();
    });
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

{#snippet draftRow()}
  <div class="session-row active is-draft-row">
    <span class="ico-slot"><CliIcon type={selectedCli} size={16} /></span>
    <span class="row-label">{i18n.t.draftTitle}</span>
    <span class="row-time-static">{i18n.t.justNow}</span>
  </div>
{/snippet}

{#snippet sessionRow(task: TaskSummary)}
  {@const dot = dotClass(task)}
  {@const isPinned = Boolean(pinnedIds[task.task_id])}
  {@const isArchived = Boolean(archivedIds[task.task_id])}
  <div
    class="session-row {task.task_id === activeTaskId ? 'active' : ''} {isArchived ? 'is-archived' : ''}"
    role="button"
    tabindex="0"
    title={`${task.title} · ${task.project_dir ? folderName(task.project_dir) : i18n.t.noProject} · ${cliGroupName(task.cli_type)} (${i18n.t.doubleClickRename})`}
    onclick={() => onSelectTask(task.task_id)}
    ondblclick={(e) => {
      e.stopPropagation();
      renamingId = task.task_id;
      renameDraft = task.title;
    }}
    onkeydown={(e) => e.key === 'Enter' && onSelectTask(task.task_id)}
  >
    <span class="ico-slot" title={cliGroupName(task.cli_type)}>
      <CliIcon type={task.cli_type} size={16} />
      {#if dot !== 'idle'}<span class="ico-pip pip-{dot}"></span>{/if}
    </span>

    {#if renamingId === task.task_id}
      <input
        use:focusSelect
        class="row-rename"
        type="text"
        value={renameDraft}
        oninput={(e) => (renameDraft = e.currentTarget.value)}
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
      {#if task.status === 'waiting_approval'}
        <span class="row-meta is-waiting">{i18n.t.rowPending}</span>
      {:else}
        <span class="row-meta">{formatRelTime(task.updated_at)}</span>
      {/if}
      <div class="row-acts">
        {#each ([
          ...(!isArchived
            ? [
                { ico: 'pin' as const, lbl: isPinned ? i18n.t.unpinTask : i18n.t.pinTask, cls: isPinned ? 'is-pinned' : '', run: () => onTogglePin(task.task_id) },
                { ico: 'fork' as const, lbl: i18n.t.forkTask, cls: '', run: () => onForkTask(task.task_id) },
              ]
            : []),
          { ico: 'archive' as const, lbl: isArchived ? i18n.t.unarchiveTask : i18n.t.archiveTask, cls: '', run: () => onToggleArchive(task.task_id) },
          ...(!task.external
            ? [{ ico: 'close' as const, lbl: i18n.t.closeTaskTitle, cls: '', run: (e: MouseEvent) => onCloseTask(e, task.task_id) }]
            : []),
        ]) as act (act.ico)}
          <button
            class="row-act-btn {act.cls}"
            title={act.lbl}
            aria-label={act.lbl}
            onclick={(e) => {
              e.stopPropagation();
              act.run(e);
            }}
          >
            <Icon name={act.ico} size={12} />
          </button>
        {/each}
      </div>
    </div>
  </div>
{/snippet}

<div class="sidebar-wrap {collapsed ? 'is-collapsed' : ''}">
  <aside class="sidebar" aria-hidden={collapsed}>
    <header class="sidebar-chrome" data-tauri-drag-region>
      <div class="chrome-pair">
        <button class="chrome-btn" title={i18n.t.collapseSidebar} aria-label={i18n.t.collapseSidebar} onclick={onCollapse}>
          <Icon name="sidebar" size={16} />
        </button>
        <button class="chrome-btn {showPalette ? 'is-on' : ''}" title={i18n.t.searchTooltip} aria-label={i18n.t.searchAria} onclick={onOpenPalette}>
          <Icon name="search" size={16} />
        </button>
      </div>

      <div class="filter-wrap">
        <button
          class="chrome-btn {agentFilter || showAgentFilter ? 'is-on' : ''}"
          title={i18n.t.filterAgentAria}
          aria-label={i18n.t.filterAgentAria}
          aria-expanded={showAgentFilter}
          onclick={(e) => {
            e.stopPropagation();
            onShowAgentFilter(!showAgentFilter);
          }}
        >
          {#if agentFilter}
            <CliIcon type={agentFilter} size={16} />
          {:else}
            <Icon name="filter" size={16} />
          {/if}
        </button>

        {#if showAgentFilter}
          <div class="filter-menu-wrap" transition:macosPopover={{ origin: 'top right', y: -4, duration: 170 }}>
            <GlassSurface
              variant="menu"
              class="filter-menu"
              shadow="float"
              role="menu"
              tabindex={-1}
              onclick={(e) => e.stopPropagation()}
              onkeydown={(e) => e.key === 'Escape' && onShowAgentFilter(false)}
            >
              <button
                class="filter-item {agentFilter === null ? 'is-selected' : ''}"
                onclick={() => {
                  onAgentFilter(null);
                  onShowAgentFilter(false);
                }}
              >
                <span>{i18n.t.filterAllAgents}</span>
                {#if agentFilter === null}<Icon name="check" size={12} />{/if}
              </button>
              {#each filterableClis as c (c.cli_type)}
                <button
                  class="filter-item {agentFilter === c.cli_type ? 'is-selected' : ''}"
                  onclick={() => {
                    onAgentFilter(agentFilter === c.cli_type ? null : c.cli_type);
                    onShowAgentFilter(false);
                  }}
                >
                  <span class="filter-item-left">
                    <CliIcon type={c.cli_type} size={16} />
                    <span>{cliGroupName(c.cli_type)}</span>
                  </span>
                  {#if agentFilter === c.cli_type}<Icon name="check" size={12} />{/if}
                </button>
              {/each}
            </GlassSurface>
          </div>
        {/if}
      </div>
    </header>

    <div class="sidebar-top-controls">
      <button class="nav-row" onclick={() => onStartDraft('', agentFilter ?? undefined)}>
        <Icon name="plus" size={16} class="nav-ico" />
        <span>{i18n.t.newTask}</span>
        <span class="nav-kbd mono">⌘N</span>
      </button>
    </div>

    <div class="sidebar-scroll" bind:this={scrollEl}>
      {#if pinnedTasks.length > 0}
        <section class="side-section">
          <div class="section-head">
            <span class="section-label">{i18n.t.sectionPinned}</span>
          </div>
          <div class="section-list">
            {#each pinnedTasks as task (task.task_id)}
              {@render sessionRow(task)}
            {/each}
          </div>
        </section>
      {/if}

      {#if projectGroups.length > 0}
        <section class="side-section">
          <div class="section-head">
            <span class="section-label">{i18n.t.sectionProjects}</span>
            <button class="section-btn" title={i18n.t.pickProjectFolder} aria-label={i18n.t.pickProjectFolder} onclick={onPickFolder}>
              <Icon name="plus" size={14} />
            </button>
          </div>

          <div class="project-list">
            {#each visibleProjects as proj (proj.dir)}
              {@const open = !collapsedProjects[proj.dir]}
              {@const rowsExpanded = Boolean(expandedProjectRows[proj.dir])}
              {@const shownTasks = rowsExpanded ? proj.tasks : proj.tasks.slice(0, PROJECT_ROWS_CAP)}
              <div class="project-block">
                <div
                  class="project-head"
                  role="button"
                  tabindex="0"
                  title={proj.dir}
                  onclick={() => toggleProject(proj.dir)}
                  onkeydown={(e) => e.key === 'Enter' && toggleProject(proj.dir)}
                >
                  <span class="ico-slot"><Icon name="folder" size={16} class="proj-ico" /></span>
                  <span class="row-label">{proj.name}</span>
                  <button
                    class="row-action"
                    title={i18n.t.newTaskInProject(proj.name)}
                    aria-label={i18n.t.newTaskInProject(proj.name)}
                    onclick={(e) => {
                      e.stopPropagation();
                      collapsedProjects = { ...collapsedProjects, [proj.dir]: false };
                      onStartDraft(proj.dir, agentFilter ?? undefined);
                    }}
                  >
                    <Icon name="plus" size={14} />
                  </button>
                </div>

                {#if open}
                  <div class="project-rows" transition:macosSlide={{ duration: 180 }}>
                    {#if proj.hasDraft}{@render draftRow()}{/if}
                    {#each shownTasks as task (task.task_id)}
                      {@render sessionRow(task)}
                    {/each}
                    {#if proj.tasks.length > PROJECT_ROWS_CAP}
                      <button class="more-toggle is-nested" onclick={() => toggleProjectExpandRows(proj.dir)}>
                        {rowsExpanded ? i18n.t.showLess : i18n.t.showMore}
                      </button>
                    {/if}
                  </div>
                {/if}
              </div>
            {/each}

            {#if projectGroups.length > PROJECT_CAP}
              <button class="more-toggle" onclick={() => (showAllProjects = !showAllProjects)}>
                {showAllProjects ? i18n.t.showLess : i18n.t.moreProjects(projectGroups.length - PROJECT_CAP)}
              </button>
            {/if}
          </div>
        </section>
      {/if}

      <section class="side-section">
        <div class="section-head">
          <span class="section-label">{i18n.t.sectionConversations}</span>
          <button
            class="section-btn"
            title={i18n.t.newConversationNoProject}
            aria-label={i18n.t.newConversationNoProject}
            onclick={() => onStartDraft('', agentFilter ?? undefined)}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>

        <div class="section-list">
          {#if showStandaloneDraft}{@render draftRow()}{/if}

          {#each standaloneTasks as task (task.task_id)}
            {@render sessionRow(task)}
          {/each}

          {#if !showStandaloneDraft && standaloneTasks.length === 0}
            <div class="empty-hint">{i18n.t.noConversationsInFilter}</div>
          {/if}
        </div>
      </section>

      {#if archivedTasks.length > 0}
        <section class="side-section">
          <button class="more-toggle" onclick={() => (showArchived = !showArchived)}>
            {showArchived ? i18n.t.hideArchived : i18n.t.showArchived(archivedTasks.length)}
          </button>
          {#if showArchived}
            <div class="section-list" transition:macosSlide={{ duration: 160 }}>
              {#each archivedTasks as task (task.task_id)}
                {@render sessionRow(task)}
              {/each}
            </div>
          {/if}
        </section>
      {/if}
    </div>

    <div class="sidebar-bottom-fade" aria-hidden="true"></div>

    <footer class="sidebar-footer">
      <button class="footer-settings" onclick={onOpenSettings} title="{i18n.t.settingsLabel} (⌘,)">
        <Icon name="settings" size={16} class="footer-ico" />
        <span>{i18n.t.settingsLabel}</span>
      </button>

      <button
        class="footer-usage {showUsage ? 'is-on' : ''}"
        aria-expanded={showUsage}
        title={i18n.t.usageTitle}
        onclick={(e) => {
          e.stopPropagation();
          onShowAgentFilter(false);
          onToggleUsage();
        }}
      >
        <Icon name="bar-chart" size={14} />
        <span>{i18n.t.usageLabel}</span>
        {#if codexQuotaPct !== null}
          <span class="footer-usage-pct mono">{Math.round(codexQuotaPct)}%</span>
        {/if}
      </button>
    </footer>
  </aside>
</div>

<style>
  /* Exact 24.0px traffic-light axis alignment: 6px outer pad + 1px border + 34px/2 = 24.0px. */
  .sidebar-wrap {
    width: 276px;
    flex-shrink: 0;
    padding: 6px 0 6px 6px;
    display: flex;
    overflow: hidden;
    transition:
      width 360ms var(--ease-spring-smooth),
      padding 360ms var(--ease-spring-smooth),
      opacity 220ms ease;
  }
  .sidebar-wrap.is-collapsed {
    width: 0;
    padding: 6px 0;
    opacity: 0;
    pointer-events: none;
  }
  .sidebar {
    width: 270px;
    flex-shrink: 0;
    height: 100%;
    border-radius: 14px;
    background: var(--bg-sidebar);
    border: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .sidebar-chrome {
    height: 34px;
    padding: 0 8px 0 74px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    user-select: none;
  }
  .chrome-pair { display: flex; align-items: center; gap: 2px; }
  .chrome-btn {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
  }
  .chrome-btn:hover, .chrome-btn.is-on { background: var(--bg-surface-hover); color: var(--text-primary); }

  .filter-wrap { position: relative; flex-shrink: 0; }
  .filter-menu-wrap { position: absolute; right: 0; top: 32px; z-index: var(--z-popover); }
  .filter-menu-wrap :global(.filter-menu) {
    min-width: 164px;
    padding: 4px;
    border-radius: var(--radius-lg);
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .filter-item {
    width: 100%;
    padding: 6px 9px;
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-secondary);
    text-align: left;
  }
  .filter-item:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .filter-item.is-selected { color: var(--text-primary); font-weight: 500; }
  .filter-item-left { display: inline-flex; align-items: center; gap: 7px; }

  .sidebar-top-controls {
    padding: 6px 10px 4px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex-shrink: 0;
  }
  .nav-row {
    width: 100%;
    height: 34px;
    padding: 0 10px;
    border-radius: 9px;
    display: flex;
    align-items: center;
    gap: 9px;
    color: var(--text-primary);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
  }
  .nav-row:hover { background: var(--bg-surface-hover); }
  .nav-row :global(.nav-ico) { color: var(--text-secondary); }
  .nav-row:hover :global(.nav-ico) { color: var(--text-primary); }
  .nav-kbd { margin-left: auto; font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-faint); }

  .sidebar-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 8px 10px 26px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .side-section { display: flex; flex-direction: column; gap: 3px; }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 2px 4px 2px 10px;
    min-height: 24px;
  }
  .section-label {
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-muted);
    user-select: none;
  }
  .section-btn {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .section-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }

  .project-list { display: flex; flex-direction: column; gap: 6px; }
  .project-block { display: flex; flex-direction: column; gap: 1px; }
  .project-rows, .section-list { display: flex; flex-direction: column; gap: 1px; }

  .project-head {
    width: 100%;
    height: 30px;
    padding: 0 6px 0 10px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-secondary);
    cursor: pointer;
    user-select: none;
    transition: background-color 140ms ease, color 140ms ease;
  }
  .project-head:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .project-head :global(.proj-ico) { color: var(--text-muted); }

  /* Match .project-head left padding (10px) + .ico-slot (15px) + gap (8px) = 33px so Session titles left-align with Project names. */
  .session-row {
    width: 100%;
    height: 32px;
    padding: 0 8px 0 10px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    color: var(--text-primary);
    cursor: pointer;
    user-select: none;
    transition: background-color 140ms ease, color 140ms ease;
  }
  .session-row:hover { background: var(--bg-surface-hover); }
  .session-row.active { background: var(--bg-surface-active); box-shadow: var(--shadow-soft); font-weight: 500; }
  .session-row.is-draft-row { color: var(--text-secondary); }
  .session-row.is-archived .row-label { color: var(--text-muted); }

  .ico-slot {
    width: 16px;
    height: 16px;
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .ico-pip {
    position: absolute;
    right: -2px;
    bottom: -1px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    border: 1.5px solid var(--bg-sidebar);
  }
  .session-row.active .ico-pip { border-color: var(--bg-canvas); }
  .pip-running { background: var(--dot-running); animation: soft-pulse 1.5s ease-in-out infinite; }
  .pip-waiting { background: var(--dot-waiting); }
  .pip-error { background: var(--dot-error); }
  .pip-unread { background: var(--dot-done); }
  @keyframes soft-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.84); } }

  .row-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
  .row-rename {
    flex: 1;
    min-width: 0;
    height: 24px;
    padding: 0 6px;
    border-radius: 6px;
    border: 1px solid var(--border-strong);
    background: var(--bg-canvas);
    color: var(--text-primary);
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
  }
  .row-right {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    flex-shrink: 0;
    min-width: 24px;
    height: 22px;
  }
  .row-meta, .row-time-static {
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    font-variant-numeric: tabular-nums;
    color: var(--text-faint);
    white-space: nowrap;
  }
  .row-meta.is-waiting { color: var(--amber); font-weight: 500; }

  .row-action {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
    opacity: 0;
    flex-shrink: 0;
    transition: opacity 130ms ease, background-color 130ms ease, color 130ms ease;
  }
  .row-action:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .project-head:hover .row-action, .project-head:focus-within .row-action { opacity: 1; }
  .row-acts { display: none; align-items: center; gap: 1px; }
  .row-act-btn {
    width: 20px;
    height: 20px;
    border-radius: 5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .row-act-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .row-act-btn.is-pinned { color: var(--accent); }
  .session-row:hover .row-meta, .session-row:focus-within .row-meta { display: none; }
  .session-row:hover .row-acts, .session-row:focus-within .row-acts { display: inline-flex; }

  .more-toggle {
    align-self: flex-start;
    padding: 3px 10px;
    border-radius: 6px;
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    color: var(--text-muted);
  }
  /* Align "Show more" label with the 34px Project/Session text rail (10px pad + 16px icon + 8px gap = 34px; 24px margin + 10px pad = 34px). */
  .more-toggle.is-nested { margin-left: 24px; }
  .more-toggle:hover { background: var(--bg-surface-hover); color: var(--text-primary); }

  .empty-hint {
    padding: 8px 10px;
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    color: var(--text-faint);
  }

  .sidebar-bottom-fade {
    position: relative;
    z-index: 2;
    height: 24px;
    margin-top: -24px;
    flex-shrink: 0;
    pointer-events: none;
    background: linear-gradient(to top, var(--bg-sidebar) 18%, transparent 100%);
  }

  .sidebar-footer {
    position: relative;
    z-index: 4;
    padding: 4px 10px 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-shrink: 0;
    background: var(--bg-sidebar);
  }

  .footer-settings {
    height: 34px;
    padding: 0 10px;
    border-radius: 9px;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-primary);
  }
  .footer-settings:hover { background: var(--bg-surface-hover); }
  .footer-settings :global(.footer-ico) { color: var(--text-secondary); }
  .footer-settings:hover :global(.footer-ico) { color: var(--text-primary); }

  .footer-usage {
    height: 28px;
    padding: 0 9px;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-code);
    line-height: var(--lh-code);
    font-weight: 500;
    color: var(--text-muted);
  }
  .footer-usage:hover, .footer-usage.is-on {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
  }
  .footer-usage-pct { color: var(--text-secondary); font-variant-numeric: tabular-nums; }

  @media (prefers-reduced-motion: reduce) {
    .sidebar-wrap, .pip-running { transition: none; animation: none; }
  }
</style>
