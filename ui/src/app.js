const {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  applyHostFonts,
  McpUiMessageResultSchema,
} = McpExtApps;

const state = {
  todos: [],
  counts: { total: 0, pending: 0, in_progress: 0, active: 0, done: 0, dismissed: 0 },
  updatedAt: '',
  filter: 'active',
  search: '',
  groupByConv: false,
  selectedId: null,
  currentConversationId: '',
  contextCache: new Map(), // todoId -> { loading, data, error }
  editingId: null,
  capabilities: {},
  connected: false,
};

const el = {
  activeBadge: document.getElementById('activeBadge'),
  toggleAddBtn: document.getElementById('toggleAddBtn'),
  refreshBtn: document.getElementById('refreshBtn'),
  composer: document.getElementById('composer'),
  newTitle: document.getElementById('newTitle'),
  newDetail: document.getElementById('newDetail'),
  newPriority: document.getElementById('newPriority'),
  newCategory: document.getElementById('newCategory'),
  cancelAddBtn: document.getElementById('cancelAddBtn'),
  saveAddBtn: document.getElementById('saveAddBtn'),
  workspace: document.getElementById('workspace'),
  todoList: document.getElementById('todoList'),
  detailContent: document.getElementById('detailContent'),
  searchInput: document.getElementById('searchInput'),
  groupToggleBtn: document.getElementById('groupToggleBtn'),
  tabActiveCount: document.getElementById('tabActiveCount'),
  tabDoneCount: document.getElementById('tabDoneCount'),
  toast: document.getElementById('toast'),
};

let toastTimer = null;
function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2400);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function formatFullTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function statusLabel(status) {
  switch (status) {
    case 'pending': return '待处理';
    case 'in_progress': return '进行中';
    case 'done': return '已完成';
    case 'dismissed': return '已忽略';
    default: return status || '未知';
  }
}

function priorityLabel(p) {
  if (p === 'high') return '高优先级';
  if (p === 'low') return '低优先级';
  return '普通';
}

function toFileUri(filePath) {
  if (!filePath) return '';
  if (filePath.startsWith('file://')) return filePath;
  const norm = filePath.replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(norm)) {
    return 'file:///' + encodeURI(norm);
  }
  return 'file://' + encodeURI(norm.startsWith('/') ? norm : '/' + norm);
}

function basenameOf(filePath) {
  if (!filePath) return '';
  const parts = filePath.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || filePath;
}

function highlightText(text, snippet) {
  const safeText = escapeHtml(text);
  if (!snippet || snippet.length < 3) return safeText;
  const safeSnippet = escapeHtml(snippet);
  const idx = safeText.toLowerCase().indexOf(safeSnippet.toLowerCase());
  if (idx === -1) return safeText;
  return (
    safeText.slice(0, idx) +
    `<mark class="hl">${safeText.slice(idx, idx + safeSnippet.length)}</mark>` +
    safeText.slice(idx + safeSnippet.length)
  );
}

async function copyToClipboard(text, successMsg) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
      return;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(successMsg);
  } catch {
    showToast('当前环境限制自动复制，请手动选择文本');
  }
}

// ---------------------------------------------------------------------------
// MCP Apps SDK Lifecycle
// ---------------------------------------------------------------------------

const app = new App({ name: 'user-todos', version: '1.0.0' }, {});

function applyHostContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute('data-theme', ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (ctx.styles?.css?.fonts) {
    applyHostFonts(ctx.styles.css.fonts);
  }
}

function ingestSnapshot(data, opts = {}) {
  if (!data || !Array.isArray(data.todos)) return;
  const changed = data.updatedAt !== state.updatedAt || data.todos.length !== state.todos.length;
  state.todos = data.todos;
  state.counts = data.counts || state.counts;
  state.updatedAt = data.updatedAt || state.updatedAt;
  if (data.currentConversationId) {
    state.currentConversationId = data.currentConversationId;
  }
  if (opts.allowInitial && data.initialFilter) {
    state.filter = data.initialFilter;
  }
  if (opts.allowInitial && data.focusId) {
    state.selectedId = data.focusId;
    el.workspace.classList.add('showing-detail');
    loadContextForTodo(data.focusId);
  } else if (state.selectedId && !state.todos.some((t) => t.id === state.selectedId)) {
    state.selectedId = null;
    el.workspace.classList.remove('showing-detail');
  }

  // On wide view, auto-select first visible item if nothing selected
  if (!state.selectedId && window.innerWidth >= 760) {
    const visible = getFilteredTodos();
    if (visible.length > 0) {
      state.selectedId = visible[0].id;
      loadContextForTodo(state.selectedId);
    }
  }

  if (changed || opts.forceRender) {
    renderAll();
  }
}

app.ontoolinput = () => {
  // Keep current view smooth while refreshing
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    ingestSnapshot(result.structuredContent, { allowInitial: true, forceRender: true });
  }
};

app.ontoolcancelled = () => {
  // No-op
};

app.onhostcontextchanged = (ctx) => {
  applyHostContext(ctx);
};

async function callServer(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const msg = res?.content?.[0]?.text || '操作失败';
    throw new Error(msg);
  }
  return res?.structuredContent;
}

async function refreshFromServer(silent = false) {
  if (!state.connected) return;
  try {
    const data = await callServer('app_list_todos', {});
    ingestSnapshot(data, { forceRender: !silent });
  } catch (err) {
    if (!silent) showToast(`刷新失败：${err.message}`);
  }
}

async function loadContextForTodo(todoId, force = false) {
  if (!todoId || !state.connected) return;
  const cached = state.contextCache.get(todoId);
  if (cached && !force && (cached.loading || cached.data)) return;
  state.contextCache.set(todoId, { loading: true, data: null, error: null });
  renderDetail();
  try {
    const ctx = await callServer('app_get_todo_context', { id: todoId });
    state.contextCache.set(todoId, { loading: false, data: ctx, error: null });
  } catch (err) {
    state.contextCache.set(todoId, { loading: false, data: null, error: err.message });
  }
  if (state.selectedId === todoId) {
    renderDetail();
  }
}

// ---------------------------------------------------------------------------
// Filtering & Rendering
// ---------------------------------------------------------------------------

function getFilteredTodos() {
  const q = state.search.trim().toLowerCase();
  return state.todos.filter((t) => {
    if (state.filter === 'active') {
      if (t.status !== 'pending' && t.status !== 'in_progress') return false;
    } else if (state.filter === 'done') {
      if (t.status !== 'done') return false;
    } else if (state.filter === 'dismissed') {
      if (t.status !== 'dismissed') return false;
    }
    if (q) {
      const hay = [
        t.title,
        t.detail,
        t.category,
        t.source?.conversationTitle,
        t.source?.excerpt,
        t.source?.conversationId,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderHeaderAndTabs() {
  const active = state.counts.active || 0;
  el.activeBadge.textContent = active > 0 ? `${active} 项待处理` : '全部清空';
  el.activeBadge.classList.toggle('zero', active === 0);

  el.tabActiveCount.textContent = active > 0 ? `(${active})` : '';
  el.tabDoneCount.textContent = state.counts.done > 0 ? `(${state.counts.done})` : '';

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === state.filter);
  });
  el.groupToggleBtn.classList.toggle('active', state.groupByConv);
}

function renderTodoCard(t) {
  const isSelected = t.id === state.selectedId;
  const isDone = t.status === 'done';
  const isDismissed = t.status === 'dismissed';
  const convTitle = t.source?.conversationTitle || (t.createdBy === 'user' ? '手动创建' : '未命名对话');
  const isThisChat = Boolean(
    state.currentConversationId && t.source?.conversationId === state.currentConversationId
  );

  const checkClass = isDone ? 'checked' : isDismissed ? 'dismissed' : '';
  const checkSymbol = isDone ? '✓' : isDismissed ? '–' : '';
  const prioClass = t.priority === 'high' ? 'prio-high' : t.priority === 'low' ? 'prio-low' : 'prio-normal';

  return `
    <div class="todo-card ${isSelected ? 'selected' : ''} ${isDone ? 'is-done' : ''} ${isDismissed ? 'is-dismissed' : ''}" data-id="${escapeHtml(t.id)}">
      <button class="check-btn ${checkClass}" data-action="toggle-check" data-id="${escapeHtml(t.id)}" type="button" title="${isDone ? '恢复为待处理' : '标记为已完成'}">${checkSymbol}</button>
      <div class="card-body">
        <div class="card-title-row">
          <span class="prio-dot ${prioClass}" title="${priorityLabel(t.priority)}"></span>
          <span class="card-title">${escapeHtml(t.title)}</span>
        </div>
        ${t.detail ? `<div class="card-desc">${escapeHtml(t.detail)}</div>` : ''}
        <div class="card-meta">
          <span class="chip ${isThisChat ? 'this-chat' : ''}" title="${escapeHtml(convTitle)}">💬 ${escapeHtml(convTitle)}</span>
          ${t.category ? `<span class="chip cat">${escapeHtml(t.category)}</span>` : ''}
          <span>${formatRelativeTime(t.updatedAt || t.createdAt)}</span>
        </div>
      </div>
      <div class="card-quick">
        ${
          !isDone && !isDismissed
            ? `<button class="mini-btn" data-action="quick-dismiss" data-id="${escapeHtml(t.id)}" type="button" title="无需再做（忽略）">忽略</button>`
            : `<button class="mini-btn" data-action="quick-reopen" data-id="${escapeHtml(t.id)}" type="button" title="恢复为待办">恢复</button>`
        }
      </div>
    </div>
  `;
}

function renderList() {
  const items = getFilteredTodos();
  if (!items.length) {
    const emptyMsg =
      state.search.trim()
        ? '没有匹配的待办事项，换个关键词试试。'
        : state.filter === 'active'
          ? '太棒了！当前所有对话里没有需要你处理的未完成事项。下次任务中有需要你重启、确认或跟进的事情，智能体会自动记在这里。'
          : '这个分类下暂时没有记录。';
    el.todoList.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">${state.filter === 'active' && !state.search ? '✓' : '📋'}</div>
        <div class="empty-title">${state.filter === 'active' && !state.search ? '暂无待办事项' : '列表为空'}</div>
        <div class="empty-sub">${escapeHtml(emptyMsg)}</div>
      </div>
    `;
    return;
  }

  if (!state.groupByConv) {
    el.todoList.innerHTML = items.map(renderTodoCard).join('');
    return;
  }

  const groups = new Map();
  for (const t of items) {
    const key = t.source?.conversationId || (t.createdBy === 'user' ? '__manual__' : '__unknown__');
    const label =
      t.source?.conversationTitle ||
      (key === '__manual__' ? '手动创建的待办' : '其他对话');
    if (!groups.has(key)) groups.set(key, { label, items: [] });
    groups.get(key).items.push(t);
  }

  let html = '';
  for (const [, grp] of groups) {
    html += `
      <div class="group-header">
        <span class="group-header-title">💬 ${escapeHtml(grp.label)}</span>
        <span>${grp.items.length}</span>
      </div>
    `;
    html += grp.items.map(renderTodoCard).join('');
  }
  el.todoList.innerHTML = html;
}

function renderDetail() {
  const todo = state.todos.find((t) => t.id === state.selectedId);
  if (!todo) {
    el.detailContent.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🧭</div>
        <div class="empty-title">选择一条待办查看详情与原文</div>
        <div class="empty-sub">点开任意待办即可查看它来自哪一次对话、原文摘录、上下文记录，以及一键跳转或核销操作。</div>
      </div>
    `;
    return;
  }

  const isEditing = state.editingId === todo.id;
  const ctxState = state.contextCache.get(todo.id) || { loading: false, data: null, error: null };
  const convId = todo.source?.conversationId || '';
  const convTitle = todo.source?.conversationTitle || ctxState.data?.conversationTitle || (todo.createdBy === 'user' ? '手动创建' : '未命名对话');
  const convUri = convId ? `conversation://${convId}` : '';
  const relatedFiles = todo.source?.relatedFiles || [];
  const canMessage = Boolean(state.capabilities?.message);
  const canUpdateCtx = Boolean(state.capabilities?.updateModelContext);
  const isActive = todo.status === 'pending' || todo.status === 'in_progress';

  let transcriptHtml = '';
  if (!convId) {
    transcriptHtml = `<div style="font-size:12px;color:var(--fg-3);">这条待办由你手动创建，未关联特定对话记录。</div>`;
  } else if (ctxState.loading) {
    transcriptHtml = `<div style="font-size:12px;color:var(--fg-3);">正在从本地对话日志定位原文上下文…</div>`;
  } else if (ctxState.error) {
    transcriptHtml = `<div style="font-size:12px;color:var(--danger);">读取原文失败：${escapeHtml(ctxState.error)}</div>`;
  } else if (ctxState.data && ctxState.data.found && ctxState.data.turns?.length) {
    const snippet = ctxState.data.matchedSnippet || todo.source?.excerpt || '';
    transcriptHtml = `
      <div class="turns-list">
        ${ctxState.data.turns
          .map(
            (turn) => `
          <div class="turn-item ${turn.isMatch ? 'matched' : ''}">
            <div class="turn-head">
              <span class="turn-role">${turn.role === 'user' ? '👤 你的提问' : '🤖 智能体回复'}${turn.isMatch ? ' · 命中原文位置' : ''}</span>
              <span>${turn.stepIndex !== null ? `第 ${turn.stepIndex} 步 · ` : ''}${formatFullTime(turn.createdAt)}</span>
            </div>
            <div class="turn-body">${turn.isMatch ? highlightText(turn.text, snippet) : escapeHtml(turn.text)}</div>
          </div>
        `
          )
          .join('')}
      </div>
    `;
  } else if (ctxState.data && !ctxState.data.found) {
    transcriptHtml = `<div style="font-size:12px;color:var(--fg-3);">本地未找到该对话的日志文件（可能已被清理或归档），上方保留了创建时的原文摘录。</div>`;
  }

  el.detailContent.innerHTML = `
    <div class="detail-header">
      <div style="display:flex;align-items:center;gap:8px;min-width:0;">
        <button class="btn-ghost back-btn" data-action="back-list" type="button">← 返回列表</button>
        <span class="status-pill status-${escapeHtml(todo.status)}">${statusLabel(todo.status)}</span>
        <span style="font-size:11.5px;color:var(--fg-3);">${priorityLabel(todo.priority)}</span>
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn-ghost" data-action="toggle-edit" type="button">${isEditing ? '取消编辑' : '编辑'}</button>
        <button class="btn-danger" data-action="delete-todo" type="button">删除</button>
      </div>
    </div>

    <div class="detail-scroll">
      ${
        isEditing
          ? `
        <div class="section-card">
          <div class="section-label">编辑待办</div>
          <input id="editTitle" class="field-input" type="text" value="${escapeHtml(todo.title)}" />
          <textarea id="editDetail" class="field-textarea">${escapeHtml(todo.detail || '')}</textarea>
          <div class="composer-row">
            <select id="editPriority" class="field-select">
              <option value="high" ${todo.priority === 'high' ? 'selected' : ''}>高优先级</option>
              <option value="normal" ${todo.priority === 'normal' ? 'selected' : ''}>普通优先级</option>
              <option value="low" ${todo.priority === 'low' ? 'selected' : ''}>低优先级</option>
            </select>
            <input id="editCategory" class="field-input" type="text" value="${escapeHtml(todo.category || '')}" placeholder="分类标签" />
          </div>
          <div class="composer-footer">
            <button class="btn-primary" data-action="save-edit" type="button">保存修改</button>
          </div>
        </div>
      `
          : `
        <div class="detail-title">${escapeHtml(todo.title)}</div>
        ${todo.detail ? `<div class="detail-text">${escapeHtml(todo.detail)}</div>` : ''}
      `
      }

      <div class="detail-actions">
        ${
          isActive
            ? `
          <button class="btn-ok" data-action="set-status" data-status="done" type="button">✓ 标记已完成</button>
          <button class="btn-subtle" data-action="set-status" data-status="dismissed" type="button">无需再做（忽略）</button>
        `
            : `
          <button class="btn-subtle" data-action="set-status" data-status="pending" type="button">↺ 重新打开为待办</button>
        `
        }
        ${
          canMessage && isActive
            ? `<button class="btn-primary" data-action="notify-done-in-chat" type="button">告诉智能体我已做完</button>`
            : ''
        }
        ${
          canUpdateCtx
            ? `<button class="btn-ghost" data-action="attach-context" type="button">贴入输入框</button>`
            : ''
        }
      </div>

      ${
        todo.resolutionNote
          ? `
        <div class="section-card">
          <div class="section-label">处理/核销说明</div>
          <div class="detail-text">${escapeHtml(todo.resolutionNote)}</div>
        </div>
      `
          : ''
      }

      <div class="section-card">
        <div class="section-label">
          <span>📍 来源对话与原文定位</span>
          ${convId ? `<button class="mini-btn" data-action="reload-context" type="button">重新定位</button>` : ''}
        </div>
        <div class="source-meta-grid">
          <span><strong>对话：</strong>${escapeHtml(convTitle)}</span>
          <span><strong>记录时间：</strong>${formatFullTime(todo.createdAt)}</span>
          ${convId ? `<span class="mono" title="${escapeHtml(convId)}">ID: ${escapeHtml(convId.slice(0, 8))}…</span>` : ''}
        </div>
        ${
          todo.source?.excerpt
            ? `<div class="excerpt-box">${escapeHtml(todo.source.excerpt)}</div>`
            : ''
        }
        ${
          convId
            ? `
          <div class="detail-actions">
            ${
              canMessage
                ? `<button class="btn-primary" data-action="jump-via-chat" type="button">在对话中生成原对话直达链接</button>`
                : ''
            }
            <button class="btn-subtle" data-action="copy-conv-uri" type="button">复制原对话链接</button>
            <button class="btn-ghost" data-action="copy-conv-title" type="button">复制对话标题</button>
          </div>
        `
            : ''
        }
        ${transcriptHtml}
      </div>

      ${
        relatedFiles.length
          ? `
        <div class="section-card">
          <div class="section-label">📎 相关文件</div>
          <div class="file-chip-list">
            ${relatedFiles
              .map(
                (fp) =>
                  `<button class="file-btn" data-action="open-file" data-path="${escapeHtml(fp)}" type="button" title="${escapeHtml(fp)}">📄 ${escapeHtml(basenameOf(fp))}</button>`
              )
              .join('')}
          </div>
        </div>
      `
          : ''
      }
    </div>
  `;
}

function renderAll() {
  renderHeaderAndTabs();
  renderList();
  renderDetail();
}

// ---------------------------------------------------------------------------
// Event Wiring
// ---------------------------------------------------------------------------

el.toggleAddBtn.addEventListener('click', () => {
  const open = el.composer.classList.toggle('open');
  if (open) el.newTitle.focus();
});

el.cancelAddBtn.addEventListener('click', () => {
  el.composer.classList.remove('open');
});

async function submitNewTodo() {
  const title = el.newTitle.value.trim();
  if (!title) {
    showToast('请先输入待办标题');
    el.newTitle.focus();
    return;
  }
  el.saveAddBtn.disabled = true;
  try {
    const data = await callServer('app_add_todo', {
      title,
      detail: el.newDetail.value.trim(),
      priority: el.newPriority.value,
      category: el.newCategory.value.trim(),
      conversation_id: state.currentConversationId || '',
    });
    el.newTitle.value = '';
    el.newDetail.value = '';
    el.newCategory.value = '';
    el.newPriority.value = 'normal';
    el.composer.classList.remove('open');
    state.filter = 'active';
    ingestSnapshot(data, { forceRender: true });
    if (data?.todo?.id) {
      state.selectedId = data.todo.id;
      renderAll();
    }
    showToast('已添加到待办');
  } catch (err) {
    showToast(`添加失败：${err.message}`);
  } finally {
    el.saveAddBtn.disabled = false;
  }
}

el.saveAddBtn.addEventListener('click', submitNewTodo);
el.newTitle.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitNewTodo();
  }
});

el.refreshBtn.addEventListener('click', () => {
  refreshFromServer(false).then(() => showToast('已刷新'));
});

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.filter = btn.dataset.filter;
    renderAll();
  });
});

el.searchInput.addEventListener('input', (e) => {
  state.search = e.target.value;
  renderList();
});

el.groupToggleBtn.addEventListener('click', () => {
  state.groupByConv = !state.groupByConv;
  renderHeaderAndTabs();
  renderList();
});

el.todoList.addEventListener('click', async (e) => {
  const actionEl = e.target.closest('[data-action]');
  if (actionEl) {
    e.stopPropagation();
    const action = actionEl.dataset.action;
    const id = actionEl.dataset.id;
    const todo = state.todos.find((t) => t.id === id);
    if (!todo) return;
    try {
      if (action === 'toggle-check') {
        const nextStatus = todo.status === 'done' ? 'pending' : 'done';
        const data = await callServer('app_set_status', {
          id,
          status: nextStatus,
          resolution_note: nextStatus === 'done' ? '用户手动勾选完成' : '',
        });
        ingestSnapshot(data, { forceRender: true });
        showToast(nextStatus === 'done' ? '已勾选完成 ✓' : '已恢复为待处理');
      } else if (action === 'quick-dismiss') {
        const data = await callServer('app_set_status', {
          id,
          status: 'dismissed',
          resolution_note: '用户手动忽略',
        });
        ingestSnapshot(data, { forceRender: true });
        showToast('已移入“已忽略”');
      } else if (action === 'quick-reopen') {
        const data = await callServer('app_set_status', { id, status: 'pending' });
        ingestSnapshot(data, { forceRender: true });
        showToast('已恢复为待办');
      }
    } catch (err) {
      showToast(`操作失败：${err.message}`);
    }
    return;
  }

  const card = e.target.closest('.todo-card');
  if (card) {
    const id = card.dataset.id;
    state.selectedId = id;
    state.editingId = null;
    el.workspace.classList.add('showing-detail');
    renderAll();
    loadContextForTodo(id);
  }
});

el.detailContent.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const todo = state.todos.find((t) => t.id === state.selectedId);

  if (action === 'back-list') {
    el.workspace.classList.remove('showing-detail');
    state.editingId = null;
    return;
  }
  if (!todo) return;

  try {
    if (action === 'set-status') {
      const target = btn.dataset.status;
      const data = await callServer('app_set_status', {
        id: todo.id,
        status: target,
        resolution_note:
          target === 'done' ? '用户手动勾选完成' : target === 'dismissed' ? '用户手动忽略' : '',
      });
      ingestSnapshot(data, { forceRender: true });
      showToast(`状态已更新：${statusLabel(target)}`);
    } else if (action === 'toggle-edit') {
      state.editingId = state.editingId === todo.id ? null : todo.id;
      renderDetail();
    } else if (action === 'save-edit') {
      const title = document.getElementById('editTitle')?.value.trim();
      if (!title) {
        showToast('标题不能为空');
        return;
      }
      const data = await callServer('app_edit_todo', {
        id: todo.id,
        title,
        detail: document.getElementById('editDetail')?.value.trim() || '',
        priority: document.getElementById('editPriority')?.value || 'normal',
        category: document.getElementById('editCategory')?.value.trim() || '',
      });
      state.editingId = null;
      ingestSnapshot(data, { forceRender: true });
      showToast('修改已保存');
    } else if (action === 'delete-todo') {
      const data = await callServer('app_delete_todo', { id: todo.id });
      state.selectedId = null;
      state.editingId = null;
      el.workspace.classList.remove('showing-detail');
      ingestSnapshot(data, { forceRender: true });
      showToast('已永久删除');
    } else if (action === 'reload-context') {
      loadContextForTodo(todo.id, true);
    } else if (action === 'copy-conv-uri') {
      const cid = todo.source?.conversationId || '';
      const ctitle = todo.source?.conversationTitle || '来源对话';
      await copyToClipboard(`[${ctitle}](conversation://${cid})`, '已复制原对话链接 ✓');
    } else if (action === 'copy-conv-title') {
      const ctitle = todo.source?.conversationTitle || '';
      await copyToClipboard(ctitle, '已复制对话标题，可在左侧栏搜索 ✓');
    } else if (action === 'jump-via-chat') {
      const cid = todo.source?.conversationId || '';
      const ctitle = todo.source?.conversationTitle || '来源对话';
      await app.sendMessage({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `请把这条待办的来源对话链接发给我，方便我直接点击跳转：[打开原对话：${ctitle}](conversation://${cid})（待办：${todo.title}）`,
          },
        ],
      });
      showToast('已发送到当前对话');
    } else if (action === 'notify-done-in-chat') {
      await app.sendMessage({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `我已经完成了侧边栏待办「${todo.title}」（id=${todo.id}），请帮我核验结果并将该待办标记为已完成。`,
          },
        ],
      });
      showToast('已通知智能体核验');
    } else if (action === 'attach-context') {
      const cid = todo.source?.conversationId || '';
      const ctitle = todo.source?.conversationTitle || '';
      const text = [
        `用户待办：${todo.title} (id=${todo.id}, status=${todo.status})`,
        todo.detail ? `说明：${todo.detail}` : '',
        ctitle ? `来源对话：${ctitle} (${cid})` : '',
        todo.source?.excerpt ? `原文摘录：${todo.source.excerpt}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      await app.updateModelContext({
        content: [
          {
            type: 'text',
            text,
            _meta: {
              'com.google.antigravity/ui': {
                label: `待办：${todo.title.slice(0, 24)}`,
                description: todo.detail || todo.title,
              },
            },
          },
        ],
      });
      showToast('已作为上下文附加到输入框 ✓');
    } else if (action === 'open-file') {
      const filePath = btn.dataset.path;
      const uri = toFileUri(filePath);
      try {
        const res = await app.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri },
          },
          McpUiMessageResultSchema
        );
        if (res?.isError) {
          await copyToClipboard(filePath, '全局视图暂不支持直接侧边打开，已复制文件路径 ✓');
        }
      } catch {
        await copyToClipboard(filePath, '已复制文件路径 ✓');
      }
    }
  } catch (err) {
    showToast(`操作失败：${err.message}`);
  }
});

// Auto-sync silently while visible and not editing inputs
setInterval(() => {
  if (document.visibilityState === 'visible' && !state.editingId && !el.composer.classList.contains('open')) {
    refreshFromServer(true);
  }
}, 4000);

window.addEventListener('focus', () => {
  if (!state.editingId) refreshFromServer(true);
});

// Boot MCP App connection
(async function boot() {
  try {
    await app.connect();
    state.connected = true;
    state.capabilities = app.getHostCapabilities() || {};
    applyHostContext(app.getHostContext());
    if (state.todos.length === 0) {
      await refreshFromServer(false);
    } else {
      renderAll();
    }
  } catch (err) {
    el.activeBadge.textContent = '连接失败';
    el.todoList.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">⚠️</div>
        <div class="empty-title">MCP App 初始化失败</div>
        <div class="empty-sub">${escapeHtml(err instanceof Error ? err.message : String(err))}</div>
      </div>
    `;
  }
})();
