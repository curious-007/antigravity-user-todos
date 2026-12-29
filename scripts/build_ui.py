#!/usr/bin/env python3
"""
Zero-dependency builder for Antigravity User Todos single-file MCP App UI.
Inlines official @modelcontextprotocol/ext-apps SDK (app-with-deps.js) and
ui/src/app.js into ui/app.html so it runs offline under strict CSP.
"""

import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VENDOR_SDK = os.path.join(ROOT, "vendor", "app-with-deps.js")
TEMPLATE_HTML = os.path.join(ROOT, "ui", "src", "template.html")
APP_JS = os.path.join(ROOT, "ui", "src", "app.js")
OUT_HTML = os.path.join(ROOT, "ui", "app.html")


def wrap_sdk_as_iife(sdk_source: str) -> str:
    idx = sdk_source.rfind("export{")
    if idx == -1:
        raise RuntimeError("Could not find 'export{' tail in vendor/app-with-deps.js")

    body = sdk_source[:idx]
    export_tail = sdk_source[idx:].strip()
    m = re.match(r"^export\{([^}]+)\};?$", export_tail)
    if not m:
        raise RuntimeError(f"Unexpected export syntax at tail of SDK: {export_tail[:120]}")

    pairs = []
    for item in m.group(1).split(","):
        item = item.strip()
        if not item:
            continue
        if " as " in item:
            local_name, exported_name = [p.strip() for p in item.split(" as ", 1)]
            pairs.append(f"{exported_name}:{local_name}")
        else:
            pairs.append(f"{item}:{item}")

    return f"const McpExtApps = (() => {{\n{body}\nreturn {{{','.join(pairs)}}};\n}})();"


def escape_script_tag(js_code: str) -> str:
    return js_code.replace("</script>", "<\\/script>").replace("</SCRIPT>", "<\\/SCRIPT>")


def main():
    with open(VENDOR_SDK, "r", encoding="utf-8") as f:
        sdk_raw = f.read()
    with open(TEMPLATE_HTML, "r", encoding="utf-8") as f:
        tpl = f.read()
    with open(APP_JS, "r", encoding="utf-8") as f:
        app_js = f.read()

    sdk_iife = escape_script_tag(wrap_sdk_as_iife(sdk_raw))
    app_js_safe = escape_script_tag(app_js)

    if "/* __INLINE_EXT_APPS_SDK__ */" not in tpl or "/* __INLINE_APP_SCRIPT__ */" not in tpl:
        raise RuntimeError("Template placeholders missing in ui/src/template.html")

    out = tpl.replace("/* __INLINE_EXT_APPS_SDK__ */", sdk_iife).replace(
        "/* __INLINE_APP_SCRIPT__ */", app_js_safe
    )

    with open(OUT_HTML, "w", encoding="utf-8", newline="\n") as f:
        f.write(out)

    size_kb = os.path.getsize(OUT_HTML) / 1024
    # Basic CSP hygiene verification: no external script/stylesheet URLs
    if re.search(r"<script[^>]+src=", out, re.I) or re.search(r"<link[^>]+href=", out, re.I):
        raise RuntimeError("External script/link detected in built single-file HTML!")

    print(f"Built {OUT_HTML} successfully ({size_kb:.1f} KiB, zero external assets).")


if __name__ == "__main__":
    main()
