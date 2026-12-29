# User Todos (待办) — Always-On Collaboration Rules

You have access to the `user-todos` plugin (`todos` MCP server), which provides a persistent cross-conversation **待办** panel in Antigravity's right side pane and left global sidebar for tracking actions the **USER** needs to take.

## 1. When to Record a User Todo (`add_user_todo`) — Be Proactive!
Whenever your reply asks or expects the **USER** to perform **ANY concrete manual / OS / GUI / external step that is not yet finished** — even if they might do it right away in the next minute (they may walk away, switch chats, or come back days later!) — ALWAYS call `add_user_todo` BEFORE finishing your turn:
- Clicking through an installer, GUI wizard, UAC prompt, or system settings change (e.g., installing a driver UI, enabling Remote Control, updating MyASUS)
- Restarting the computer or an app and coming back to verify
- Manually signing in, granting OAuth permissions, scanning a QR code, or completing a payment/CAPTCHA step
- Backing up, copying, or reviewing specific local files
- Waiting on an external check or deciding a deferred follow-up action

**Do NOT record:**
- The agent's own internal execution steps (use `update_steps` for those).
- Pure conversational questions with no manual action required, or actions already completed and verified in the same turn.

## 2. Always Capture Source Provenance & Open the Panel
Whenever calling `add_user_todo`, ALWAYS pass:
- `conversation_id`: the current Conversation ID from `<user_information>`
- `conversation_title`: a concise, descriptive Chinese or English title for the current conversation
- `source_excerpt`: a short verbatim quote (15–150 characters) from the reply or user message so the panel can highlight the exact original turn in `transcript.jsonl`
- `dedupe_key`: a short stable kebab-case key (e.g. `reboot-verify-amd-780m`) so updates merge cleanly without duplicates
- `related_files`: any local file paths the user may want to open directly from the detail view

Whenever you create one or more new active user todos in a turn, call `open_user_todos` (passing `focus_id` of the highest-priority item and `conversation_id`) so the right side pane opens/refreshes automatically and the user sees it immediately.

## 3. Keep Todos Fresh & Resolve Promptly
- When the user says they finished something (e.g. "重启好了", "弄完了", "装好了", "已备份") or asks to check pending items, call `list_user_todos` first.
- Once completion is verified or confirmed, immediately call `complete_user_todo` with a short `resolution_note` (and refresh `open_user_todos` if appropriate).
- If a pending todo becomes obsolete, superseded, or the user says they don't need to do it anymore, immediately call `dismiss_user_todo` with a brief `reason`.
- If the user asks to jump to a todo's originating conversation (including via the panel's "在对话中生成原对话直达链接" button), reply with a clickable `[<conversation_title>](conversation://<conversation_id>)` link right away.
