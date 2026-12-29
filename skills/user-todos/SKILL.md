---
name: user-todos
description: >-
  Manage cross-conversation user action items ("待办") in Antigravity's side
  pane and global sidebar. Use when recording deferred follow-ups for the user,
  reviewing pending reminders across conversations, updating todo progress,
  or resolving/dismissing items once completed or no longer needed.
---

# User Todos Skill

This skill accompanies the `user-todos` plugin (`todos` MCP server) and defines
best practices for keeping the user's side-pane todo list high-signal, accurate,
and easy to trace back to the originating conversation.

## Available Tools

| Tool | Purpose |
| :--- | :--- |
| `open_user_todos` | Opens/refreshes the interactive **待办** panel in the right side pane (`aux_pane`) and left sidebar (`global`). |
| `add_user_todo` | Creates (or deduplicates and updates) an action item for the user, recording originating conversation metadata, verbatim excerpt, and related files. |
| `list_user_todos` | Queries cross-conversation todos by `status` (`active`, `pending`, `in_progress`, `done`, `dismissed`, `all`) or `conversation_id`. |
| `update_user_todo` | Edits title, detail, priority, category, status, excerpt, or related files as circumstances evolve. |
| `complete_user_todo` | Marks a todo `done` with a concise `resolution_note`. |
| `dismiss_user_todo` | Marks a todo `dismissed` with a brief `reason` when no longer relevant. |

## Recommended Workflow

1. **Before adding a todo**, check if an active todo for the same task already
   exists (or provide a deterministic `dedupe_key` such as `reboot-verify-gpu`).
2. **Write crisp action-oriented titles** starting with a verb (e.g.,
   `重启电脑并复查 AMD 780M 驱动状态` rather than `关于驱动`).
3. **Keep `source_excerpt` verbatim**: copy 20–120 exact characters from your
   response or the user's request. The UI detail panel matches this string
   against `transcript.jsonl` to display the surrounding turns with highlighting.
4. **Close the loop automatically**: when the user comes back after completing
   an action (even in a different conversation!), run `list_user_todos()`, verify
   the outcome, and call `complete_user_todo()` so finished items disappear from
   the active tab immediately.
5. **Respect manual user edits**: users can check off, dismiss, edit, or add
   todos directly in the panel without invoking the model. Always read fresh
   state via `list_user_todos` before assuming what is still pending.
