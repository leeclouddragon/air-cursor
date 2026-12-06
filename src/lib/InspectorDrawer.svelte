<script lang="ts">
  // Collapsible Cursor/Codex-styled Right Inspector Drawer (Antigravity Auxiliary Pane):
  // Changes (live Git status + syntax-highlighted unified diff + guarded revert),
  // Logs (full tool/terminal outputs), and Artifacts (Markdown plans & media previews).
  import Icon, { type IconName } from './Icon.svelte';
  import LiteMarkdown from './LiteMarkdown.svelte';
  import { i18n } from './i18n.svelte';
  import { copyClipboard, folderName, resolvePath } from './helpers';
  import { ipc, isImagePath, loadImageDataUrl } from './ipc';
  import { highlightCodeHtml } from './markdown';
  import type { ChatItem, GitRepoStatus, ToolActivityCard } from './types';

  export type InspectorTab = 'changes' | 'logs' | 'artifacts';

  interface Props {
    open: boolean;
    tab: InspectorTab;
    onTab: (next: InspectorTab) => void;
    projectDir: string;
    gitStatus: GitRepoStatus | null;
    gitLoading: boolean;
    items: ChatItem[];
    onRefreshGit: () => void;
    onClose: () => void;
    onOpenLocalPath: (path: string) => void;
    onPreviewImage: (path: string) => void;
  }

  let {
    open,
    tab,
    onTab,
    projectDir,
    gitStatus,
    gitLoading,
    items,
    onRefreshGit,
    onClose,
    onOpenLocalPath,
    onPreviewImage,
  }: Props = $props();

  let selectedDiffPath = $state<string | null>(null);
  let diffText = $state('');
  let diffLoading = $state(false);
  let confirmDiscard = $state<string | null>(null);
  let copiedDiff = $state(false);

  let selectedLogId = $state<string | null>(null);
  let logBody = $state('');
  let logLoading = $state(false);

  let selectedArtPath = $state<string | null>(null);
  let artMd = $state('');
  let artLoading = $state(false);
  let artThumbs = $state<Record<string, string>>({});

  const allTools = $derived.by((): ToolActivityCard[] => {
    const out: ToolActivityCard[] = [];
    for (const m of items) if (m.tools?.length) out.push(...m.tools);
    return out.reverse();
  });

  const artifacts = $derived.by(() => {
    const images = new Set<string>();
    const docs = new Set<string>();
    const mdRe = /(?:file:\/\/)?(\/[^\s"'`<>()]+?\.md)\b/gi;
    const imgRe = /(?:file:\/\/)?(\/[^\s"'`<>()]+?\.(?:png|jpe?g|webp|gif))/gi;
    for (const m of items) {
      for (const a of m.attachments ?? []) {
        if (isImagePath(a)) images.add(a);
        else if (a.toLowerCase().endsWith('.md')) docs.add(a);
      }
      for (const f of m.turn_summary?.changed_files ?? []) {
        if (f.path.toLowerCase().endsWith('.md')) docs.add(resolveFile(f.path));
      }
      const hay = `${m.text}\n${(m.tools ?? []).map((t) => `${t.action_label}\n${t.tail_lines.join('\n')}`).join('\n')}`;
      for (const hit of hay.matchAll(imgRe)) if (hit[1]) images.add(hit[1]);
      for (const hit of hay.matchAll(mdRe)) if (hit[1]) docs.add(hit[1]);
    }
    return { images: [...images], docs: [...docs] };
  });

  const resolveFile = (p: string) => resolvePath(p, projectDir);

  const diffHtml = $derived(diffText ? highlightCodeHtml(diffText, 'diff') : '');
  const tabs = $derived<Array<{ id: InspectorTab; label: string; count: number }>>([
    { id: 'changes', label: i18n.t.inspChanges, count: gitStatus?.files.length ?? 0 },
    { id: 'logs', label: i18n.t.inspLogs, count: allTools.length },
    { id: 'artifacts', label: i18n.t.inspArtifacts, count: artifacts.images.length + artifacts.docs.length },
  ]);

  const totalGitStats = $derived.by(() => {
    let add = 0;
    let del = 0;
    for (const f of gitStatus?.files ?? []) {
      add += f.additions ?? 0;
      del += f.deletions ?? 0;
    }
    return { add, del };
  });

  $effect(() => {
    void projectDir;
    selectedDiffPath = null;
    diffText = '';
    confirmDiscard = null;
  });

  $effect(() => {
    if (!open || tab !== 'changes') return;
    const files = gitStatus?.files ?? [];
    if (files.length && (!selectedDiffPath || !files.some((f) => f.path === selectedDiffPath))) {
      void loadDiff(files[0].path);
    }
  });

  $effect(() => {
    if (!open || tab !== 'artifacts') return;
    for (const p of artifacts.images) {
      if (artThumbs[p]) continue;
      void loadImageDataUrl(p).then((url) => {
        if (url) artThumbs = { ...artThumbs, [p]: url };
      });
    }
  });

  async function loadDiff(relPath: string) {
    selectedDiffPath = relPath;
    confirmDiscard = null;
    diffLoading = true;
    try {
      diffText = await ipc.getGitDiff(projectDir, relPath);
    } catch (e) {
      diffText = String(e);
    } finally {
      diffLoading = false;
    }
  }

  async function copyCurrentDiff() {
    if (diffText && (await copyClipboard(diffText))) {
      copiedDiff = true;
      setTimeout(() => (copiedDiff = false), 1400);
    }
  }

  async function handleDiscard(relPath: string) {
    if (confirmDiscard !== relPath) {
      confirmDiscard = relPath;
      return;
    }
    confirmDiscard = null;
    try {
      await ipc.gitDiscardFile(projectDir, relPath);
      selectedDiffPath = null;
      diffText = '';
      onRefreshGit();
    } catch {
      // keep state visible
    }
  }

  async function openToolLog(tool: ToolActivityCard) {
    if (selectedLogId === tool.tool_id) {
      selectedLogId = null;
      return;
    }
    selectedLogId = tool.tool_id;
    if (!tool.log_file_path) {
      logBody = tool.tail_lines.join('\n') || i18n.t.inspEmptyLogs;
      return;
    }
    logLoading = true;
    try {
      logBody = await ipc.readLocalTextFile(tool.log_file_path);
    } catch {
      logBody = tool.tail_lines.join('\n') || tool.log_file_path;
    } finally {
      logLoading = false;
    }
  }

  async function openDocArtifact(path: string) {
    if (selectedArtPath === path) {
      selectedArtPath = null;
      return;
    }
    selectedArtPath = path;
    artLoading = true;
    try {
      artMd = await ipc.readLocalTextFile(path);
    } catch (e) {
      artMd = String(e);
    } finally {
      artLoading = false;
    }
  }
</script>

{#snippet expandCard(ico: IconName, label: string, mono: boolean, isOpen: boolean, onToggle: () => void, body: import('svelte').Snippet)}
  <div class="insp-log-card">
    <button class="insp-log-head" onclick={onToggle}>
      <Icon name={ico} size={14} class="insp-log-ico" />
      <span class="insp-log-label {mono ? 'mono' : ''}">{label}</span>
      <Icon name="chevron-right" size={12} class="insp-chev {isOpen ? 'is-open' : ''}" />
    </button>
    {#if isOpen}{@render body()}{/if}
  </div>
{/snippet}

<div class="insp-wrap {open ? 'is-open' : ''}">
  <aside class="insp-pane" aria-hidden={!open}>
    <header class="insp-head">
      <div class="insp-tabs" role="tablist">
        {#each tabs as t (t.id)}
          <button role="tab" aria-selected={tab === t.id} class="insp-tab {tab === t.id ? 'is-active' : ''}" onclick={() => onTab(t.id)}>
            <span>{t.label}</span>
            {#if t.count > 0}<span class="insp-count mono">{t.count}</span>{/if}
          </button>
        {/each}
      </div>

      <div class="insp-head-acts">
        {#if tab === 'changes'}
          <button class="insp-ico-btn" title={i18n.t.inspRefresh} aria-label={i18n.t.inspRefresh} disabled={gitLoading} onclick={onRefreshGit}>
            <Icon name="refresh" size={14} class={gitLoading ? 'is-spin' : ''} />
          </button>
        {/if}
        <button class="insp-ico-btn" title={i18n.t.closeError} aria-label={i18n.t.closeError} onclick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
    </header>

    <div class="insp-body">
      {#if tab === 'changes'}
        {#if !projectDir || !gitStatus?.is_repo}
          <div class="insp-empty">{i18n.t.inspNotGit}</div>
        {:else}
          <div class="git-bar">
            <span class="git-branch mono">
              <Icon name="git-branch" size={14} />
              <span>{gitStatus.branch}</span>
              {#if gitStatus.ahead > 0}<span class="git-ab">+{gitStatus.ahead}</span>{/if}
              {#if gitStatus.behind > 0}<span class="git-ab">-{gitStatus.behind}</span>{/if}
            </span>
            {#if gitStatus.files.length > 0}
              <span class="git-totals mono">
                <span class="stat-add">+{totalGitStats.add}</span>
                <span class="stat-del">-{totalGitStats.del}</span>
              </span>
            {/if}
          </div>

          {#if gitStatus.files.length === 0}
            <div class="insp-empty">{i18n.t.inspCleanTree}</div>
          {:else}
            <div class="insp-file-list">
              {#each gitStatus.files as f (f.path)}
                <button class="insp-file-row {selectedDiffPath === f.path ? 'is-sel' : ''}" onclick={() => void loadDiff(f.path)}>
                  <span class="git-code mono code-{f.status}">{f.status}</span>
                  <span class="insp-file-name" title={f.path}>{folderName(f.path)}</span>
                  <span class="insp-file-stats mono">
                    {#if f.additions !== null}<span class="stat-add">+{f.additions}</span>{/if}
                    {#if f.deletions !== null && f.deletions > 0}<span class="stat-del">-{f.deletions}</span>{/if}
                  </span>
                </button>
              {/each}
            </div>

            {#if selectedDiffPath}
              <div class="diff-box">
                <div class="diff-bar">
                  <span class="diff-path mono" title={selectedDiffPath}>{selectedDiffPath}</span>
                  <div class="diff-acts">
                    <button class="diff-btn" title={i18n.t.copy} onclick={copyCurrentDiff}>
                      <Icon name={copiedDiff ? 'check' : 'copy'} size={12} />
                    </button>
                    <button class="diff-btn" title={i18n.t.openInFinder} onclick={() => onOpenLocalPath(resolveFile(selectedDiffPath!))}>
                      <Icon name="arrow-up-right" size={12} />
                    </button>
                    <button
                      class="diff-btn {confirmDiscard === selectedDiffPath ? 'is-danger' : ''}"
                      title={confirmDiscard === selectedDiffPath ? i18n.t.inspConfirmRevert : i18n.t.inspRevert}
                      onclick={() => void handleDiscard(selectedDiffPath!)}
                    >
                      {#if confirmDiscard === selectedDiffPath}
                        <span>{i18n.t.inspConfirmRevert}</span>
                      {:else}
                        <Icon name="undo" size={12} />
                      {/if}
                    </button>
                  </div>
                </div>
                {#if diffLoading}
                  <div class="insp-empty">{i18n.t.inspLoadingDiff}</div>
                {:else}
                  <pre class="diff-pre mono"><code>{@html diffHtml}</code></pre>
                {/if}
              </div>
            {/if}
          {/if}
        {/if}
      {:else if tab === 'logs'}
        {#if allTools.length === 0}
          <div class="insp-empty">{i18n.t.inspEmptyLogs}</div>
        {:else}
          <div class="insp-log-list">
            {#each allTools as tool (tool.tool_id)}
              {#snippet logContent()}
                <pre class="insp-log-pre mono">{logLoading ? i18n.t.inspLoadingLog : logBody}</pre>
              {/snippet}
              {@render expandCard('terminal', tool.action_label, true, selectedLogId === tool.tool_id, () => void openToolLog(tool), logContent)}
            {/each}
          </div>
        {/if}
      {:else}
        {#if artifacts.images.length === 0 && artifacts.docs.length === 0}
          <div class="insp-empty">{i18n.t.inspEmptyArtifacts}</div>
        {:else}
          {#if artifacts.images.length > 0}
            <div class="art-sec-title">{i18n.t.inspImages}</div>
            <div class="art-img-grid">
              {#each artifacts.images as imgPath (imgPath)}
                <button class="art-img-btn" title={folderName(imgPath)} onclick={() => onPreviewImage(imgPath)}>
                  {#if artThumbs[imgPath]}
                    <img class="art-img" src={artThumbs[imgPath]} alt={folderName(imgPath)} />
                  {:else}
                    <Icon name="image" size={16} />
                  {/if}
                </button>
              {/each}
            </div>
          {/if}

          {#if artifacts.docs.length > 0}
            <div class="art-sec-title">{i18n.t.inspDocs}</div>
            <div class="insp-log-list">
              {#each artifacts.docs as docPath (docPath)}
                {#snippet docContent()}
                  <div class="art-md-body">
                    {#if artLoading}
                      <div class="insp-empty">{i18n.t.loadingPreview}</div>
                    {:else}
                      <LiteMarkdown text={artMd} {onOpenLocalPath} {onPreviewImage} />
                    {/if}
                  </div>
                {/snippet}
                {@render expandCard('file', folderName(docPath), false, selectedArtPath === docPath, () => void openDocArtifact(docPath), docContent)}
              {/each}
            </div>
          {/if}
        {/if}
      {/if}
    </div>
  </aside>
</div>

<style>
  .insp-wrap {
    width: 0;
    flex-shrink: 0;
    overflow: hidden;
    opacity: 0;
    pointer-events: none;
    transition: width 300ms var(--ease-spring-smooth), opacity 180ms ease;
  }
  .insp-wrap.is-open {
    width: 392px;
    opacity: 1;
    pointer-events: auto;
  }
  .insp-pane {
    width: 392px;
    height: 100%;
    border-left: 1px solid var(--border);
    background: var(--bg-sidebar);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .insp-head {
    height: var(--chrome-height);
    padding: 0 10px 0 12px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-shrink: 0;
  }
  .insp-tabs { display: flex; align-items: center; gap: 2px; min-width: 0; }
  .insp-tab {
    height: 28px;
    padding: 0 9px;
    border-radius: var(--radius-md);
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--fs-ui);
    line-height: var(--lh-ui);
    font-weight: 500;
    color: var(--text-muted);
  }
  .insp-tab:hover { color: var(--text-primary); background: var(--bg-surface-hover); }
  .insp-tab.is-active { background: var(--bg-active); color: var(--text-primary); box-shadow: var(--active-row-shadow); }
  .insp-count { font-size: var(--fs-code); line-height: var(--lh-code); font-variant-numeric: tabular-nums; color: var(--text-faint); }
  .insp-tab.is-active .insp-count { color: var(--text-muted); }
  .insp-head-acts { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; }
  .insp-ico-btn { width: 26px; height: 26px; border-radius: var(--radius-sm); display: inline-flex; align-items: center; justify-content: center; color: var(--text-muted); }
  .insp-ico-btn:hover:not(:disabled) { background: var(--bg-surface-hover); color: var(--text-primary); }
  @keyframes insp-spin { to { transform: rotate(360deg); } }
  .insp-ico-btn :global(.is-spin) { animation: insp-spin 800ms linear infinite; }

  .insp-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 10px 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .insp-empty { padding: 28px 12px; text-align: center; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-muted); }

  .git-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 2px; }
  .git-branch { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--text-primary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-ab { color: var(--text-muted); font-variant-numeric: tabular-nums; }
  .git-totals { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-code); line-height: var(--lh-code); font-variant-numeric: tabular-nums; font-weight: 500; }
  .stat-add { color: var(--green); }
  .stat-del { color: var(--red); }

  .insp-file-list { display: flex; flex-direction: column; gap: 2px; max-height: 196px; overflow-y: auto; overscroll-behavior: contain; }
  .insp-file-row { width: 100%; padding: 5px 8px; border-radius: var(--radius-md); display: flex; align-items: center; gap: 7px; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-secondary); text-align: left; }
  .insp-file-row:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .insp-file-row.is-sel { background: var(--bg-active); color: var(--text-primary); box-shadow: var(--active-row-shadow); font-weight: 500; }
  .git-code { width: 14px; text-align: center; font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 600; flex-shrink: 0; color: var(--text-muted); }
  .code-M { color: var(--amber); }
  .code-A, .code-\? { color: var(--green); }
  .code-D { color: var(--red); }
  .insp-file-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .insp-file-stats { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-code); line-height: var(--lh-code); font-variant-numeric: tabular-nums; flex-shrink: 0; }

  .diff-box { flex: 1; min-height: 220px; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--bg-code); display: flex; flex-direction: column; overflow: hidden; }
  .diff-bar { padding: 6px 8px 6px 10px; border-bottom: 1px solid var(--border); background: var(--bg-elevated-subtle); display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .diff-path { font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .diff-acts { display: inline-flex; align-items: center; gap: 3px; flex-shrink: 0; }
  .diff-btn { height: 22px; min-width: 22px; padding: 0 5px; border-radius: var(--radius-sm); display: inline-flex; align-items: center; justify-content: center; gap: 3px; font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-muted); }
  .diff-btn:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
  .diff-btn.is-danger { background: var(--red-solid); color: var(--on-solid); font-weight: 500; padding: 0 7px; }
  .diff-pre { flex: 1; overflow: auto; overscroll-behavior: contain; padding: 10px 14px; font-size: var(--fs-code); line-height: var(--lh-code); white-space: pre; color: var(--text-primary); }

  .insp-log-list { display: flex; flex-direction: column; gap: 6px; }
  .insp-log-card { border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--bg-code); overflow: hidden; }
  .insp-log-head { width: 100%; padding: 8px 10px; display: flex; align-items: center; gap: 7px; font-size: var(--fs-ui); line-height: var(--lh-ui); color: var(--text-primary); text-align: left; }
  .insp-log-head:hover { background: var(--bg-surface-hover); }
  .insp-log-head :global(.insp-log-ico) { color: var(--text-muted); flex-shrink: 0; }
  .insp-log-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-code); line-height: var(--lh-code); }
  .insp-log-head :global(.insp-chev) { color: var(--text-faint); transition: transform 180ms var(--ease-spring-crisp); }
  .insp-log-head :global(.insp-chev.is-open) { transform: rotate(90deg); }
  .insp-log-pre { max-height: 280px; overflow: auto; overscroll-behavior: contain; padding: 10px 12px; border-top: 1px solid var(--border); font-size: var(--fs-code); line-height: var(--lh-code); color: var(--text-secondary); white-space: pre-wrap; word-break: break-word; }

  .art-sec-title { font-size: var(--fs-code); line-height: var(--lh-code); font-weight: 500; color: var(--text-muted); padding: 2px 2px 0; }
  .art-img-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .art-img-btn { aspect-ratio: 16 / 10; padding: 0; border-radius: var(--radius-md); overflow: hidden; border: 1px solid var(--border-strong); background: var(--bg-code); display: flex; align-items: center; justify-content: center; color: var(--text-muted); }
  .art-img-btn:hover { border-color: var(--border-focus); }
  .art-img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .art-md-body { padding: 10px 12px; border-top: 1px solid var(--border); max-height: 360px; overflow: auto; overscroll-behavior: contain; }

  @media (prefers-reduced-motion: reduce) {
    .insp-wrap { transition: none; }
    .insp-ico-btn :global(.is-spin) { animation: none; }
  }
</style>
