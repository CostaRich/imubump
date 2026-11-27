# PlatformIO pre-build step: embed web/index.html into src/index_html.h (gitignored)
import os
Import("env")  # noqa: F821  (provided by PlatformIO)
root = env["PROJECT_DIR"]  # noqa: F821
src = os.path.join(root, "web", "index.html")
dst = os.path.join(root, "src", "index_html.h")
with open(src, encoding="utf-8") as f:
    html = f.read()
if ")IMUPAGE\"" in html:
    raise SystemExit("web/index.html contains the raw-string delimiter )IMUPAGE\" ; pick another delimiter")
out = "// GENERATED from web/index.html by tools/embed_html.py. Do not edit.\n#pragma once\nstatic const char INDEX_HTML[] = R\"IMUPAGE(" + html + ")IMUPAGE\";\n"
old = None
if os.path.exists(dst):
    with open(dst, encoding="utf-8") as f:
        old = f.read()
if old != out:
    with open(dst, "w", encoding="utf-8") as f:
        f.write(out)
