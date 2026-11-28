"""Extrai IIDs e a ordem dos metodos (indices de vtable) do WebView2.h.

O header oficial (MIDL) declara as interfaces na ordem em que os metodos
aparecem, o que define a ordem da vtable COM. O script gera um JSON com
essa informacao para gerar o codigo Kotlin (interop via JNA).
"""
import json
import re
import sys

HEADER = sys.argv[1]
OUT = sys.argv[2]

text = open(HEADER, "r", encoding="utf-8", errors="replace").read()

# Bloco: MIDL_INTERFACE("iid") ... interface X : public Y { ... };
pattern = re.compile(
    r'MIDL_INTERFACE\("([0-9A-Fa-f-]+)"\)\s*'
    r'(?:public\s+[\w:]+\s*)?\s*'
    r'([A-Za-z0-9_]+)\s*:\s*public\s+([A-Za-z0-9_:]+)\s*\{',
    re.MULTILINE,
)

METHOD_RE = re.compile(
    r'\b(?:virtual\s+)?(?:HRESULT|void|BOOL|int|long|UINT64|DWORD|WCHAR|BSTR|ICoreWebView2\w*)\s+'
    r'STDMETHODCALLTYPE\s+(\w+)\s*\(',
)

interfaces = {}
for match in pattern.finditer(text):
    iid, name, base = match.group(1), match.group(2), match.group(3)
    start = match.end()
    depth = 1
    i = start
    while i < len(text) and depth > 0:
        if text[i] == '{':
            depth += 1
        elif text[i] == '}':
            depth -= 1
        i += 1
    body = text[start:i]
    methods = []
    for m in METHOD_RE.finditer(body):
        method = m.group(1)
        if method in ("QueryInterface", "AddRef", "Release"):
            continue
        if method not in methods:
            methods.append(method)
    interfaces[name] = {
        "iid": iid.lower(),
        "base": base,
        "methods": methods,
    }

json.dump(interfaces, open(OUT, "w", encoding="utf-8"), indent=2, sort_keys=True)
print(f"{len(interfaces)} interfaces extraidas -> {OUT}")
