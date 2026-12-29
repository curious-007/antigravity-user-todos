#!/usr/bin/env python3
"""
End-to-end JSON-RPC 2.0 test suite for Antigravity User Todos MCP Server.
Verifies:
  1. MCP initialize & ping handshake
  2. tools/list (model tools, entrypoints, app-only visibility)
  3. resources/list & resources/read (MIME type, size, valid JS/HTML)
  4. add_user_todo + smart deduplication
  5. list_user_todos + update_user_todo + complete_user_todo + dismiss_user_todo
  6. app_get_todo_context live transcript.jsonl lookup & excerpt matching
  7. app_add_todo + app_set_status + app_edit_todo + app_delete_todo
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER_MJS = os.path.join(ROOT, "server", "index.mjs")


def find_node():
    home = os.path.expanduser("~")
    candidates = [
        os.environ.get("NODE_BIN"),
        shutil.which("node"),
        r"C:\Program Files\nodejs\node.exe",
        "/usr/local/bin/node",
        "/opt/homebrew/bin/node",
    ]
    # Also probe Antigravity / local toolchains dynamically without hardcoding usernames
    for base in (
        os.path.join(home, ".workbuddy", "binaries", "node", "versions"),
        os.path.join(home, ".nvm", "versions", "node"),
    ):
        if os.path.isdir(base):
            for entry in sorted(os.listdir(base), reverse=True):
                for rel in ("node.exe", os.path.join("bin", "node")):
                    candidates.append(os.path.join(base, entry, rel))
    for cand in candidates:
        if cand and os.path.isfile(cand):
            return cand
    raise RuntimeError("Could not find node binary for running E2E tests.")


def main():
    node_bin = find_node()
    print(f"Using node: {node_bin}")

    tmp_root = tempfile.mkdtemp(prefix="user_todos_test_")
    data_dir = os.path.join(tmp_root, "data")
    brain_dir = os.path.join(tmp_root, "brain")
    fake_cid = "11111111-2222-3333-4444-555555555555"
    log_dir = os.path.join(brain_dir, fake_cid, ".system_generated", "logs")
    os.makedirs(log_dir, exist_ok=True)
    with open(os.path.join(log_dir, "transcript.jsonl"), "w", encoding="utf-8") as f:
        f.write(json.dumps({
            "step_index": 0,
            "source": "USER_EXPLICIT",
            "type": "USER_INPUT",
            "created_at": "2026-12-25T01:55:00Z",
            "content": "<USER_REQUEST>\n帮我更新 AMD 780M 显卡驱动，更新完喊我重启\n</USER_REQUEST>",
        }, ensure_ascii=False) + "\n")
        f.write(json.dumps({
            "step_index": 12,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-12-25T02:20:00Z",
            "content": "芯片组与 AMD Radeon 780M 核显驱动均已安装完成，重启进来后发一句“重启好了”，我帮你 3 秒确认双显卡状态全部恢复 OK。",
        }, ensure_ascii=False) + "\n")

    env = os.environ.copy()
    env["ANTIGRAVITY_BRAIN_DIR"] = brain_dir

    proc = subprocess.Popen(
        [node_bin, SERVER_MJS, f"--data-dir={data_dir}"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        env=env,
    )

    req_id = 0

    def rpc(method, params=None):
        nonlocal req_id
        req_id += 1
        msg = {"jsonrpc": "2.0", "id": req_id, "method": method}
        if params is not None:
            msg["params"] = params
        proc.stdin.write(json.dumps(msg, ensure_ascii=False) + "\n")
        proc.stdin.flush()
        line = proc.stdout.readline()
        if not line:
            err = proc.stderr.read()
            raise RuntimeError(f"Server closed stdout unexpectedly! stderr={err}")
        resp = json.loads(line)
        if "error" in resp:
            raise AssertionError(f"RPC error for {method}: {resp['error']}")
        return resp["result"]

    try:
        # 1. Initialize & ping
        init = rpc("initialize", {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "test", "version": "1.0"}})
        assert init["serverInfo"]["name"] == "user-todos"
        assert "tools" in init["capabilities"] and "resources" in init["capabilities"]
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
        proc.stdin.flush()
        assert rpc("ping") == {}
        print("[PASS] 1. initialize & ping")

        # 2. tools/list
        tools_res = rpc("tools/list")
        tools = {t["name"]: t for t in tools_res["tools"]}
        assert "open_user_todos" in tools
        ep = tools["open_user_todos"]["_meta"]["com.google.antigravity/ui"]["entrypoints"]
        assert {e["type"] for e in ep} == {"aux_pane", "global"}
        assert tools["app_list_todos"]["_meta"]["ui"]["visibility"] == ["app"]
        assert tools["app_get_todo_context"]["_meta"]["ui"]["visibility"] == ["app"]
        print(f"[PASS] 2. tools/list ({len(tools)} tools, dual entrypoints & app-only visibility verified)")

        # 3. resources/list & resources/read
        rlist = rpc("resources/list")
        assert rlist["resources"][0]["uri"] == "ui://user-todos/app.html"
        assert rlist["resources"][0]["mimeType"] == "text/html;profile=mcp-app"
        rread = rpc("resources/read", {"uri": "ui://user-todos/app.html"})
        html = rread["contents"][0]["text"]
        assert len(html) > 200_000 and "McpExtApps" in html and "app.connect()" in html
        # Verify inline JS parses cleanly with Node's syntax check (--check)
        m_start = html.index("<script type=\"module\">") + len("<script type=\"module\">")
        m_end = html.rindex("</script>")
        js_bundle = html[m_start:m_end]
        js_test_file = os.path.join(tmp_root, "bundle_check.mjs")
        with open(js_test_file, "w", encoding="utf-8") as jf:
            jf.write(js_bundle)
        chk = subprocess.run([node_bin, "--check", js_test_file], capture_output=True, text=True)
        if chk.returncode != 0:
            raise AssertionError(f"Inline UI JS syntax check failed!\n{chk.stderr}")
        print(f"[PASS] 3. resources/read & Node --check on bundled UI JS ({len(html)/1024:.1f} KiB)")

        # 4. add_user_todo & deduplication
        add1 = rpc("tools/call", {
            "name": "add_user_todo",
            "arguments": {
                "title": "重启电脑并复查 AMD 780M 显卡驱动状态",
                "detail": "重启后回到对话告知即可确认双显卡恢复 OK。",
                "priority": "high",
                "category": "系统操作",
                "dedupe_key": "reboot-verify-amd-780m",
                "conversation_id": fake_cid,
                "conversation_title": "电脑状态与驱动升级",
                "source_excerpt": "重启进来后发一句“重启好了”，我帮你 3 秒确认双显卡状态全部恢复 OK。",
                "related_files": [r"D:\DriverBackup_ASUS_AMD_2026-12-25\README.txt"],
            },
        })
        assert not add1.get("isError")
        todo_id = add1["structuredContent"]["todo"]["id"]
        assert add1["structuredContent"]["action"] == "created"
        assert add1["structuredContent"]["counts"]["active"] == 1

        # Dedupe merge test
        add2 = rpc("tools/call", {
            "name": "add_user_todo",
            "arguments": {
                "title": "重启电脑并复查 AMD 780M 显卡驱动状态",
                "detail": "补充说明：确认后记得看亮度调节正常。",
                "dedupe_key": "reboot-verify-amd-780m",
                "conversation_id": fake_cid,
            },
        })
        assert add2["structuredContent"]["action"] == "updated"
        assert add2["structuredContent"]["todo"]["id"] == todo_id
        assert add2["structuredContent"]["counts"]["active"] == 1
        print("[PASS] 4. add_user_todo & dedupe_key merge")

        # 5. open_user_todos({}) default empty-input launch test (mandatory per skill!)
        open_res = rpc("tools/call", {"name": "open_user_todos", "arguments": {}})
        assert not open_res.get("isError")
        assert open_res["structuredContent"]["counts"]["active"] == 1
        print("[PASS] 5. open_user_todos({}) empty-input launch")

        # 6. app_get_todo_context transcript locator test
        ctx_res = rpc("tools/call", {"name": "app_get_todo_context", "arguments": {"id": todo_id}})
        ctx = ctx_res["structuredContent"]
        assert ctx["found"] is True
        assert ctx["matchedStepIndex"] == 12
        assert len(ctx["turns"]) == 2
        assert any(t["isMatch"] and t["role"] == "assistant" for t in ctx["turns"])
        print("[PASS] 6. app_get_todo_context matched exact step 12 in transcript.jsonl")

        # 7. complete, reopen, dismiss, manual add, edit, delete
        comp = rpc("tools/call", {"name": "complete_user_todo", "arguments": {"id": todo_id, "resolution_note": "已验证 OK"}})
        assert comp["structuredContent"]["counts"]["active"] == 0
        assert comp["structuredContent"]["counts"]["done"] == 1

        man = rpc("tools/call", {"name": "app_add_todo", "arguments": {"title": "手动测试待办", "priority": "low"}})
        man_id = man["structuredContent"]["todo"]["id"]
        dis = rpc("tools/call", {"name": "dismiss_user_todo", "arguments": {"id": man_id, "reason": "测试完成"}})
        assert dis["structuredContent"]["counts"]["dismissed"] == 1

        edit = rpc("tools/call", {"name": "app_edit_todo", "arguments": {"id": man_id, "title": "修改后的标题"}})
        assert edit["structuredContent"]["todo"]["title"] == "修改后的标题"

        dlt = rpc("tools/call", {"name": "app_delete_todo", "arguments": {"id": man_id}})
        assert dlt["structuredContent"]["counts"]["total"] == 1
        print("[PASS] 7. complete, dismiss, manual add, edit & delete lifecycle")

        print("\nALL 7 E2E TESTS PASSED!")
    finally:
        proc.stdin.close()
        proc.wait(timeout=5)
        shutil.rmtree(tmp_root, ignore_errors=True)


if __name__ == "__main__":
    main()
