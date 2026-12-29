#!/usr/bin/env node
/**
 * Antigravity User Todos — Zero-dependency MCP Server & MCP App (SEP-1865)
 *
 * Tracks cross-conversation user action items ("待办") with originating
 * conversation metadata, verbatim source excerpts, live transcript context
 * lookup, agent auto-completion/dismissal, and manual user controls.
 *
 * Runs on Node.js 18+ using built-in modules only (zero npm runtime deps).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

const SERVER_NAME = 'user-todos';
const SERVER_VERSION = '1.0.0';
const APP_URI = 'ui://user-todos/app.html';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';

const VALID_STATUSES = new Set(['pending', 'in_progress', 'done', 'dismissed']);
const VALID_PRIORITIES = new Set(['high', 'normal', 'low']);

// ---------------------------------------------------------------------------
// CLI & Environment Paths
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  let dataDir = process.env.USER_TODOS_DATA_DIR || '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--data_dir=')) {
      dataDir = arg.slice('--data_dir='.length);
    }
  }
  if (!dataDir) {
    dataDir = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin-data', 'user-todos');
  }
  return { dataDir: path.resolve(dataDir) };
}

const { dataDir: DATA_DIR } = parseArgs(process.argv.slice(2));
const STORE_PATH = path.join(DATA_DIR, 'todos.json');

function getBrainDir() {
  if (process.env.ANTIGRAVITY_BRAIN_DIR) {
    return path.resolve(process.env.ANTIGRAVITY_BRAIN_DIR);
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
}

function getAppHtmlPath() {
  if (process.env.USER_TODOS_APP_HTML) {
    return path.resolve(process.env.USER_TODOS_APP_HTML);
  }
  return path.join(PLUGIN_ROOT, 'ui', 'app.html');
}

// ---------------------------------------------------------------------------
// Storage Layer (Atomic JSON persistence)
// ---------------------------------------------------------------------------

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadStore() {
  ensureDataDir();
  if (!fs.existsSync(STORE_PATH)) {
    return { version: 1, updatedAt: new Date().toISOString(), todos: [] };
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.todos)) {
      return { version: 1, updatedAt: new Date().toISOString(), todos: [] };
    }
    return parsed;
  } catch {
    // Preserve corrupted file as backup rather than losing data silently
    try {
      fs.copyFileSync(STORE_PATH, `${STORE_PATH}.corrupt-${Date.now()}.bak`);
    } catch {
      // ignore backup failure
    }
    return { version: 1, updatedAt: new Date().toISOString(), todos: [] };
  }
}

function saveStore(store) {
  ensureDataDir();
  store.version = 1;
  store.updatedAt = new Date().toISOString();
  const payload = JSON.stringify(store, null, 2) + '\n';
  const tmpPath = `${STORE_PATH}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, payload, 'utf8');
  try {
    fs.renameSync(tmpPath, STORE_PATH);
  } catch {
    // Windows fallback when target is momentarily locked by AV/indexer
    fs.copyFileSync(tmpPath, STORE_PATH);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  }
}

function makeTodoId() {
  return `todo_${crypto.randomBytes(5).toString('hex')}`;
}

function normalizeString(val, maxLen = 2000) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function normalizeFiles(val) {
  if (!Array.isArray(val)) return [];
  const seen = new Set();
  const out = [];
  for (const item of val) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 12) break;
  }
  return out;
}

function sortTodos(todos) {
  const statusWeight = { in_progress: 0, pending: 1, done: 2, dismissed: 3 };
  const prioWeight = { high: 0, normal: 1, low: 2 };
  return [...todos].sort((a, b) => {
    const sw = (statusWeight[a.status] ?? 9) - (statusWeight[b.status] ?? 9);
    if (sw !== 0) return sw;
    if (a.status === 'pending' || a.status === 'in_progress') {
      const pw = (prioWeight[a.priority] ?? 1) - (prioWeight[b.priority] ?? 1);
      if (pw !== 0) return pw;
    }
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
}

function computeSummary(todos) {
  const counts = { total: todos.length, pending: 0, in_progress: 0, active: 0, done: 0, dismissed: 0 };
  for (const t of todos) {
    if (t.status === 'pending') {
      counts.pending += 1;
      counts.active += 1;
    } else if (t.status === 'in_progress') {
      counts.in_progress += 1;
      counts.active += 1;
    } else if (t.status === 'done') {
      counts.done += 1;
    } else if (t.status === 'dismissed') {
      counts.dismissed += 1;
    }
  }
  return counts;
}

function buildBoardSnapshot(store, extra = {}) {
  const sorted = sortTodos(store.todos);
  return {
    updatedAt: store.updatedAt,
    counts: computeSummary(sorted),
    todos: sorted,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Transcript Provenance Lookup (Read-only)
// ---------------------------------------------------------------------------

function sanitizeConversationId(id) {
  if (typeof id !== 'string') return '';
  const trimmed = id.trim();
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(trimmed)) return '';
  return trimmed;
}

function extractCleanUserText(rawContent) {
  if (typeof rawContent !== 'string') return '';
  const m = rawContent.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (m) return m[1].trim();
  return rawContent
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .trim();
}

function readTranscriptTurns(conversationId) {
  const safeId = sanitizeConversationId(conversationId);
  if (!safeId) return { exists: false, transcriptPath: null, turns: [], inferredTitle: '' };

  const transcriptPath = path.join(
    getBrainDir(),
    safeId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  );
  if (!fs.existsSync(transcriptPath)) {
    return { exists: false, transcriptPath, turns: [], inferredTitle: '' };
  }

  let raw = '';
  try {
    raw = fs.readFileSync(transcriptPath, 'utf8');
  } catch {
    return { exists: false, transcriptPath, turns: [], inferredTitle: '' };
  }

  const turns = [];
  let inferredTitle = '';

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj.type === 'USER_INPUT' && obj.source === 'USER_EXPLICIT') {
      const text = extractCleanUserText(obj.content || '');
      if (text) {
        if (!inferredTitle) {
          inferredTitle = text.replace(/\s+/g, ' ').slice(0, 48);
        }
        turns.push({
          stepIndex: obj.step_index ?? null,
          role: 'user',
          createdAt: obj.created_at || '',
          text,
        });
      }
    } else if (obj.type === 'PLANNER_RESPONSE' && typeof obj.content === 'string' && obj.content.trim()) {
      turns.push({
        stepIndex: obj.step_index ?? null,
        role: 'assistant',
        createdAt: obj.created_at || '',
        text: obj.content.trim(),
      });
    }
  }

  return { exists: true, transcriptPath, turns, inferredTitle };
}

function locateExcerptInTurns(turns, excerpt, createdAt, title) {
  if (!turns.length) return { matchedIndex: -1, matchedSnippet: '' };

  const cleanExcerpt = normalizeString(excerpt, 600);
  if (cleanExcerpt) {
    // 1. Direct case-insensitive substring match
    const needle = cleanExcerpt.toLowerCase();
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].text.toLowerCase().includes(needle)) {
        return { matchedIndex: i, matchedSnippet: cleanExcerpt };
      }
    }
    // 2. Try matching shorter core phrases from excerpt (handles markdown/ellipsis)
    const chunks = cleanExcerpt
      .split(/[\n。！？!?；;…]+/)
      .map((c) => c.replace(/[*`#>\-\[\]()]/g, '').trim())
      .filter((c) => c.length >= 6)
      .sort((a, b) => b.length - a.length);
    for (const chunk of chunks.slice(0, 5)) {
      const cn = chunk.toLowerCase();
      for (let i = turns.length - 1; i >= 0; i -= 1) {
        if (turns[i].text.toLowerCase().includes(cn)) {
          return { matchedIndex: i, matchedSnippet: chunk };
        }
      }
    }
  }

  // 3. Fallback: match by title keywords
  const cleanTitle = normalizeString(title, 120).replace(/[*`#>\-\[\]()]/g, '').trim();
  if (cleanTitle.length >= 4) {
    const tokens = cleanTitle
      .split(/[\s，,、：:\/]+/)
      .filter((t) => t.length >= 2);
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const hay = turns[i].text.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok.toLowerCase())) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestScore >= Math.max(1, Math.ceil(tokens.length * 0.5))) {
      return { matchedIndex: bestIdx, matchedSnippet: tokens[0] || '' };
    }
  }

  // 4. Fallback: turn closest in time to createdAt
  if (createdAt) {
    const targetMs = Date.parse(createdAt);
    if (!Number.isNaN(targetMs)) {
      let bestIdx = turns.length - 1;
      let bestDiff = Infinity;
      for (let i = 0; i < turns.length; i += 1) {
        const ms = Date.parse(turns[i].createdAt);
        if (!Number.isNaN(ms)) {
          const diff = Math.abs(ms - targetMs);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestIdx = i;
          }
        }
      }
      return { matchedIndex: bestIdx, matchedSnippet: '' };
    }
  }

  return { matchedIndex: turns.length - 1, matchedSnippet: '' };
}

function getTodoContextPayload(todo) {
  const convId = todo.source?.conversationId || '';
  const { exists, transcriptPath, turns, inferredTitle } = readTranscriptTurns(convId);
  if (!exists) {
    return {
      found: false,
      conversationId: convId,
      conversationTitle: todo.source?.conversationTitle || inferredTitle || '',
      conversationUri: convId ? `conversation://${convId}` : '',
      transcriptPath: transcriptPath || '',
      matchedStepIndex: null,
      matchedSnippet: todo.source?.excerpt || '',
      turns: [],
    };
  }

  const { matchedIndex, matchedSnippet } = locateExcerptInTurns(
    turns,
    todo.source?.excerpt || '',
    todo.createdAt,
    todo.title
  );

  let windowTurns = [];
  let matchedStepIndex = null;
  if (matchedIndex >= 0) {
    matchedStepIndex = turns[matchedIndex].stepIndex;
    const start = Math.max(0, matchedIndex - 1);
    const end = Math.min(turns.length - 1, matchedIndex + 1);
    for (let i = start; i <= end; i += 1) {
      const t = turns[i];
      const text = t.text.length > 2400 ? `${t.text.slice(0, 2400)}\n…（内容较长已节选）` : t.text;
      windowTurns.push({
        stepIndex: t.stepIndex,
        role: t.role,
        createdAt: t.createdAt,
        isMatch: i === matchedIndex,
        text,
      });
    }
  }

  return {
    found: true,
    conversationId: convId,
    conversationTitle: todo.source?.conversationTitle || inferredTitle || '',
    conversationUri: convId ? `conversation://${convId}` : '',
    transcriptPath,
    totalTurns: turns.length,
    matchedStepIndex,
    matchedSnippet: matchedSnippet || todo.source?.excerpt || '',
    turns: windowTurns,
  };
}

// ---------------------------------------------------------------------------
// Core Domain Operations
// ---------------------------------------------------------------------------

function resolveConversationMeta(args) {
  const conversationId = sanitizeConversationId(
    args.conversation_id || args.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || ''
  );
  let conversationTitle = normalizeString(args.conversation_title || args.conversationTitle || '', 140);
  if (!conversationTitle && conversationId) {
    const { inferredTitle } = readTranscriptTurns(conversationId);
    if (inferredTitle) conversationTitle = inferredTitle;
  }
  return { conversationId, conversationTitle };
}

function addOrUpdateTodo(args, createdBy = 'agent') {
  const title = normalizeString(args.title, 200);
  if (!title) {
    throw new Error('Field "title" is required and cannot be empty.');
  }
  const detail = normalizeString(args.detail || '', 1500);
  const priority = VALID_PRIORITIES.has(args.priority) ? args.priority : 'normal';
  const category = normalizeString(args.category || '', 40);
  const dedupeKey = normalizeString(args.dedupe_key || args.dedupeKey || '', 120).toLowerCase();
  const excerpt = normalizeString(args.source_excerpt || args.excerpt || '', 800);
  const relatedFiles = normalizeFiles(args.related_files || args.relatedFiles);
  const { conversationId, conversationTitle } = resolveConversationMeta(args);

  const store = loadStore();
  const now = new Date().toISOString();

  // Deduplicate active items by dedupeKey or identical title within same conversation
  const existing = store.todos.find((t) => {
    if (t.status !== 'pending' && t.status !== 'in_progress') return false;
    if (dedupeKey && t.dedupeKey && t.dedupeKey === dedupeKey) return true;
    if (
      t.title.toLowerCase() === title.toLowerCase() &&
      (t.source?.conversationId || '') === conversationId
    ) {
      return true;
    }
    return false;
  });

  if (existing) {
    existing.title = title;
    if (detail) existing.detail = detail;
    if (args.priority && VALID_PRIORITIES.has(args.priority)) existing.priority = priority;
    if (category) existing.category = category;
    if (dedupeKey) existing.dedupeKey = dedupeKey;
    if (excerpt) existing.source.excerpt = excerpt;
    if (conversationTitle) existing.source.conversationTitle = conversationTitle;
    if (relatedFiles.length) existing.source.relatedFiles = relatedFiles;
    existing.updatedAt = now;
    saveStore(store);
    return { action: 'updated', todo: existing, store };
  }

  const todo = {
    id: makeTodoId(),
    dedupeKey,
    title,
    detail,
    status: args.status === 'in_progress' ? 'in_progress' : 'pending',
    priority,
    category,
    source: {
      conversationId,
      conversationTitle,
      excerpt,
      relatedFiles,
    },
    createdBy,
    resolutionNote: '',
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };

  store.todos.unshift(todo);
  saveStore(store);
  return { action: 'created', todo, store };
}

function findTodoByIdOrTitle(store, id, query) {
  if (id) {
    const exact = store.todos.find((t) => t.id === id);
    if (exact) return exact;
  }
  if (query) {
    const q = String(query).trim().toLowerCase();
    const activeMatch = store.todos.find(
      (t) => (t.status === 'pending' || t.status === 'in_progress') && t.title.toLowerCase().includes(q)
    );
    if (activeMatch) return activeMatch;
    return store.todos.find((t) => t.title.toLowerCase().includes(q)) || null;
  }
  return null;
}

function updateTodoFields(args) {
  const store = loadStore();
  const todo = findTodoByIdOrTitle(store, args.id, args.match_title);
  if (!todo) {
    throw new Error(`Todo not found (id=${args.id || ''}).`);
  }
  const now = new Date().toISOString();
  if (typeof args.title === 'string' && args.title.trim()) todo.title = normalizeString(args.title, 200);
  if (typeof args.detail === 'string') todo.detail = normalizeString(args.detail, 1500);
  if (args.priority && VALID_PRIORITIES.has(args.priority)) todo.priority = args.priority;
  if (typeof args.category === 'string') todo.category = normalizeString(args.category, 40);
  if (typeof args.source_excerpt === 'string') todo.source.excerpt = normalizeString(args.source_excerpt, 800);
  if (typeof args.conversation_title === 'string' && args.conversation_title.trim()) {
    todo.source.conversationTitle = normalizeString(args.conversation_title, 140);
  }
  if (Array.isArray(args.related_files)) {
    todo.source.relatedFiles = normalizeFiles(args.related_files);
  }
  if (args.status && VALID_STATUSES.has(args.status)) {
    todo.status = args.status;
    todo.completedAt = args.status === 'done' || args.status === 'dismissed' ? now : null;
  }
  if (typeof args.resolution_note === 'string') {
    todo.resolutionNote = normalizeString(args.resolution_note, 500);
  }
  todo.updatedAt = now;
  saveStore(store);
  return { todo, store };
}

function setTodoStatus(args, targetStatus) {
  const store = loadStore();
  const todo = findTodoByIdOrTitle(store, args.id, args.match_title);
  if (!todo) {
    throw new Error(`Todo not found (id=${args.id || ''}, match_title=${args.match_title || ''}).`);
  }
  if (!VALID_STATUSES.has(targetStatus)) {
    throw new Error(`Invalid status: ${targetStatus}`);
  }
  const now = new Date().toISOString();
  todo.status = targetStatus;
  todo.updatedAt = now;
  todo.completedAt = targetStatus === 'done' || targetStatus === 'dismissed' ? now : null;
  const note = normalizeString(args.resolution_note || args.reason || '', 500);
  if (note) todo.resolutionNote = note;
  saveStore(store);
  return { todo, store };
}

function deleteTodo(id) {
  const store = loadStore();
  const idx = store.todos.findIndex((t) => t.id === id);
  if (idx === -1) {
    throw new Error(`Todo not found (id=${id || ''}).`);
  }
  const [removed] = store.todos.splice(idx, 1);
  saveStore(store);
  return { removed, store };
}

// ---------------------------------------------------------------------------
// MCP Tool Definitions
// ---------------------------------------------------------------------------

const ENTRYPOINT_META = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: '待办', hideFloatingComposer: true },
      { type: 'global', title: '待办' },
    ],
  },
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

const TOOLS = [
  {
    name: 'open_user_todos',
    title: '待办',
    description:
      'Open or refresh the interactive User Todos panel in the right side pane (and left sidebar global view). Call with {} or optional filter/focus_id to show the user their cross-conversation action items.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          enum: ['active', 'done', 'dismissed', 'all'],
          description: 'Initial tab filter to display in the panel (default: active).',
        },
        focus_id: {
          type: 'string',
          description: 'Optional todo ID to highlight/open in the detail view.',
        },
        conversation_id: {
          type: 'string',
          description: 'Optional current conversation ID so the UI can mark items from this chat.',
        },
      },
      additionalProperties: false,
    },
    _meta: ENTRYPOINT_META,
  },
  {
    name: 'add_user_todo',
    title: '添加用户待办',
    description:
      'Record a concrete follow-up action the USER needs to perform (e.g., reboot PC, verify settings, authorize an account, back up files). Always provide conversation_id, conversation_title, and a verbatim source_excerpt so the user can locate the original conversation and context later. Automatically deduplicates active items.',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: {
          type: 'string',
          description: 'Short, actionable Chinese or English title (e.g., "重启电脑并复查 AMD 780M 显卡驱动状态").',
        },
        detail: {
          type: 'string',
          description: 'Concise explanation of why the user needs to do this and what to do after.',
        },
        priority: {
          type: 'string',
          enum: ['high', 'normal', 'low'],
          description: 'Urgency level (default: normal).',
        },
        category: {
          type: 'string',
          description: 'Short optional tag, e.g., "系统操作", "文件备份", "账号授权", "待核对".',
        },
        dedupe_key: {
          type: 'string',
          description: 'Optional stable key (e.g., "reboot-verify-amd-780m") so repeated updates merge cleanly.',
        },
        conversation_id: {
          type: 'string',
          description: 'Current Antigravity conversation ID from <user_information>.',
        },
        conversation_title: {
          type: 'string',
          description: 'Concise human-readable title of the current conversation.',
        },
        source_excerpt: {
          type: 'string',
          description: 'Short verbatim quote (15-150 chars) from the conversation turn where this todo arose, used to locate the exact original context in transcript.jsonl.',
        },
        related_files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional local file paths relevant to this todo.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_user_todos',
    title: '查看用户待办列表',
    description:
      'List stored user todos across all conversations (or filtered by status / conversation_id). Call when resuming a conversation or when the user reports completing an action so you can verify and clear matching todos.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['active', 'pending', 'in_progress', 'done', 'dismissed', 'all'],
          description: 'Status filter (default: active, which includes pending and in_progress).',
        },
        conversation_id: {
          type: 'string',
          description: 'Optional conversation ID to filter todos created in a specific conversation.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'update_user_todo',
    title: '更新用户待办',
    description:
      'Update an existing user todo title, detail, priority, status, excerpt, or related files as task progress evolves.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Todo ID (from list_user_todos or add_user_todo).' },
        match_title: { type: 'string', description: 'Fallback substring match on title if id is unknown.' },
        title: { type: 'string' },
        detail: { type: 'string' },
        priority: { type: 'string', enum: ['high', 'normal', 'low'] },
        category: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'dismissed'] },
        source_excerpt: { type: 'string' },
        conversation_title: { type: 'string' },
        related_files: { type: 'array', items: { type: 'string' } },
        resolution_note: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'complete_user_todo',
    title: '核销已完成待办',
    description:
      'Mark a user todo as completed once the user has finished it or you have verified completion.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Todo ID.' },
        match_title: { type: 'string', description: 'Fallback substring match on active todo title.' },
        resolution_note: { type: 'string', description: 'Brief confirmation note (e.g., "重启后已确认双显卡均为 OK").' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dismiss_user_todo',
    title: '取消/忽略无需再做的待办',
    description:
      'Dismiss a user todo when it is superseded, no longer necessary, or cancelled by the user.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Todo ID.' },
        match_title: { type: 'string', description: 'Fallback substring match on active todo title.' },
        reason: { type: 'string', description: 'Short reason why this todo is no longer needed.' },
      },
      additionalProperties: false,
    },
  },

  // --- App-only tools (callable by UI iframe without consuming model context) ---
  {
    name: 'app_list_todos',
    title: 'App: list todos',
    description: 'Fetch full todo board snapshot for the UI.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_add_todo',
    title: 'App: add manual todo',
    description: 'Create a new manual user todo from the UI.',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string' },
        detail: { type: 'string' },
        priority: { type: 'string', enum: ['high', 'normal', 'low'] },
        category: { type: 'string' },
        conversation_id: { type: 'string' },
        conversation_title: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_set_status',
    title: 'App: set todo status',
    description: 'Toggle or update todo status from the UI.',
    inputSchema: {
      type: 'object',
      required: ['id', 'status'],
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'dismissed'] },
        resolution_note: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_edit_todo',
    title: 'App: edit todo',
    description: 'Edit todo fields from the UI.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        detail: { type: 'string' },
        priority: { type: 'string', enum: ['high', 'normal', 'low'] },
        category: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_delete_todo',
    title: 'App: delete todo',
    description: 'Permanently delete a todo from the UI.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_get_todo_context',
    title: 'App: locate originating conversation transcript',
    description: 'Read surrounding conversation turns from local transcript.jsonl for a todo.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
];

// ---------------------------------------------------------------------------
// Tool Execution Router
// ---------------------------------------------------------------------------

function formatTodoLine(t) {
  const prio = t.priority === 'high' ? '[高]' : t.priority === 'low' ? '[低]' : '';
  const conv = t.source?.conversationTitle ? ` | 来源: ${t.source.conversationTitle}` : '';
  const cid = t.source?.conversationId ? ` (${t.source.conversationId.slice(0, 8)})` : '';
  return `- [${t.status}]${prio} ${t.title} (id=${t.id}${conv}${cid})`;
}

function handleToolCall(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  switch (name) {
    case 'open_user_todos': {
      const store = loadStore();
      const snapshot = buildBoardSnapshot(store, {
        initialFilter: args.filter || 'active',
        focusId: args.focus_id || null,
        currentConversationId: sanitizeConversationId(args.conversation_id || ''),
      });
      const activeList = snapshot.todos
        .filter((t) => t.status === 'pending' || t.status === 'in_progress')
        .map(formatTodoLine)
        .join('\n');
      const summaryText =
        snapshot.counts.active > 0
          ? `已打开待办面板：当前有 ${snapshot.counts.active} 项待处理（已完成 ${snapshot.counts.done}，已忽略 ${snapshot.counts.dismissed}）：\n${activeList}`
          : `已打开待办面板：当前没有未完成待办（已完成 ${snapshot.counts.done}，已忽略 ${snapshot.counts.dismissed}）。`;
      return {
        content: [{ type: 'text', text: summaryText }],
        structuredContent: snapshot,
      };
    }

    case 'add_user_todo': {
      const { action, todo, store } = addOrUpdateTodo(args, 'agent');
      const snapshot = buildBoardSnapshot(store, { focusId: todo.id });
      const verb = action === 'created' ? '已新增用户待办' : '已更新已有待办（自动去重合并）';
      return {
        content: [
          {
            type: 'text',
            text: `${verb}：${todo.title} (id=${todo.id}, priority=${todo.priority}, 当前待处理共 ${snapshot.counts.active} 项)`,
          },
        ],
        structuredContent: { action, todo, ...snapshot },
      };
    }

    case 'list_user_todos': {
      const store = loadStore();
      const statusFilter = args.status || 'active';
      const convFilter = sanitizeConversationId(args.conversation_id || '');
      let list = sortTodos(store.todos);
      if (statusFilter === 'active') {
        list = list.filter((t) => t.status === 'pending' || t.status === 'in_progress');
      } else if (statusFilter !== 'all') {
        list = list.filter((t) => t.status === statusFilter);
      }
      if (convFilter) {
        list = list.filter((t) => (t.source?.conversationId || '') === convFilter);
      }
      const counts = computeSummary(store.todos);
      const text =
        list.length > 0
          ? `共匹配 ${list.length} 项待办（全局待处理 ${counts.active} 项）：\n${list.map(formatTodoLine).join('\n')}`
          : `当前筛选（status=${statusFilter}）下无待办事项（全局待处理 ${counts.active} 项）。`;
      return {
        content: [{ type: 'text', text }],
        structuredContent: { updatedAt: store.updatedAt, counts, todos: list },
      };
    }

    case 'update_user_todo': {
      const { todo, store } = updateTodoFields(args);
      const snapshot = buildBoardSnapshot(store, { focusId: todo.id });
      return {
        content: [{ type: 'text', text: `已更新待办：${todo.title} (id=${todo.id}, status=${todo.status})` }],
        structuredContent: { todo, ...snapshot },
      };
    }

    case 'complete_user_todo': {
      const { todo, store } = setTodoStatus(args, 'done');
      const snapshot = buildBoardSnapshot(store);
      return {
        content: [
          {
            type: 'text',
            text: `已核销完成待办：${todo.title} (id=${todo.id})。剩余待处理：${snapshot.counts.active} 项。`,
          },
        ],
        structuredContent: { todo, ...snapshot },
      };
    }

    case 'dismiss_user_todo': {
      const { todo, store } = setTodoStatus(args, 'dismissed');
      const snapshot = buildBoardSnapshot(store);
      return {
        content: [
          {
            type: 'text',
            text: `已忽略/取消待办：${todo.title} (id=${todo.id})。剩余待处理：${snapshot.counts.active} 项。`,
          },
        ],
        structuredContent: { todo, ...snapshot },
      };
    }

    // --- App-only tools ---
    case 'app_list_todos': {
      const store = loadStore();
      const snapshot = buildBoardSnapshot(store);
      return {
        content: [{ type: 'text', text: JSON.stringify(snapshot.counts) }],
        structuredContent: snapshot,
      };
    }

    case 'app_add_todo': {
      const { todo, store } = addOrUpdateTodo(args, 'user');
      const snapshot = buildBoardSnapshot(store, { focusId: todo.id });
      return {
        content: [{ type: 'text', text: `Created ${todo.id}` }],
        structuredContent: { todo, ...snapshot },
      };
    }

    case 'app_set_status': {
      const { todo, store } = setTodoStatus(args, args.status);
      const snapshot = buildBoardSnapshot(store);
      return {
        content: [{ type: 'text', text: `Updated ${todo.id} -> ${todo.status}` }],
        structuredContent: { todo, ...snapshot },
      };
    }

    case 'app_edit_todo': {
      const { todo, store } = updateTodoFields(args);
      const snapshot = buildBoardSnapshot(store);
      return {
        content: [{ type: 'text', text: `Edited ${todo.id}` }],
        structuredContent: { todo, ...snapshot },
      };
    }

    case 'app_delete_todo': {
      const { removed, store } = deleteTodo(args.id);
      const snapshot = buildBoardSnapshot(store);
      return {
        content: [{ type: 'text', text: `Deleted ${removed.id}` }],
        structuredContent: { removedId: removed.id, ...snapshot },
      };
    }

    case 'app_get_todo_context': {
      const store = loadStore();
      const todo = store.todos.find((t) => t.id === args.id);
      if (!todo) {
        throw new Error(`Todo not found: ${args.id || ''}`);
      }
      const ctx = getTodoContextPayload(todo);
      return {
        content: [{ type: 'text', text: ctx.found ? 'Found transcript context' : 'Transcript not found locally' }],
        structuredContent: ctx,
      };
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 over Stdio Transport
// ---------------------------------------------------------------------------

function sendMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  sendMessage({ jsonrpc: '2.0', id, error: err });
}

function handleRequest(msg) {
  const { id, method, params } = msg;

  // Notifications have no id and require no response
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      const clientVersion = params?.protocolVersion || '2025-03-26';
      sendResult(id, {
        protocolVersion: clientVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo: {
          name: SERVER_NAME,
          version: SERVER_VERSION,
        },
      });
      return;
    }

    if (method === 'ping') {
      sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, { tools: TOOLS });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = handleToolCall(toolName, toolArgs);
        sendResult(id, result);
      } catch (err) {
        sendResult(id, {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        });
      }
      return;
    }

    if (method === 'resources/list') {
      sendResult(id, {
        resources: [
          {
            uri: APP_URI,
            name: 'User Todos Panel',
            description: 'Interactive cross-conversation user action items & source context viewer',
            mimeType: APP_MIME_TYPE,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      });
      return;
    }

    if (method === 'resources/read') {
      const uri = params?.uri;
      if (uri !== APP_URI) {
        sendError(id, -32002, `Resource not found: ${uri}`);
        return;
      }
      const htmlPath = getAppHtmlPath();
      if (!fs.existsSync(htmlPath)) {
        sendError(id, -32603, `UI bundle missing at ${htmlPath}`);
        return;
      }
      const html = fs.readFileSync(htmlPath, 'utf8');
      sendResult(id, {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME_TYPE,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      });
      return;
    }

    sendError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    sendError(id, -32603, err instanceof Error ? err.message : String(err));
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    sendError(null, -32700, `Parse error: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  handleRequest(parsed);
});

rl.on('close', () => {
  process.exit(0);
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
