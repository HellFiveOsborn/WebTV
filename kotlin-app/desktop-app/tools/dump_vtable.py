"""Imprime os métodos de uma interface do WebView2.h COM os índices de vtable.

Uso: python dump_vtable.py <header> <Interface>
"""
import re
import sys

HEADER = sys.argv[1]
WANTED_IFACE = sys.argv[2]

text = open(HEADER, "r", encoding="utf-8", errors="replace").read()

pattern = re.compile(
    r'MIDL_INTERFACE\("([0-9A-Fa-f-]+)"\)\s*'
    r'(?:public\s+[\w:]+\s*)?\s*'
    r'([A-Za-z0-9_]+)\s*:\s*public\s+([A-Za-z0-9_:]+)\s*\{'
)

NAME_RE = re.compile(r'STDMETHODCALLTYPE\s+(\w+)\s*\(')


def interface_body(name):
    for match in pattern.finditer(text):
        if match.group(2) != name:
            continue
        start = match.end()
        depth = 1
        i = start
        while i < len(text) and depth > 0:
            if text[i] == '{':
                depth += 1
            elif text[i] == '}':
                depth -= 1
            i += 1
        return match.group(1), text[start:i]
    return None, None


iid, body = interface_body(WANTED_IFACE)
if body is None:
    print(f"interface {WANTED_IFACE} nao encontrada")
    sys.exit(1)

print(f"### {WANTED_IFACE}  iid={iid}")
slot = 3  # IUnknown ocupa 0..2
seen = set()
for match in NAME_RE.finditer(body):
    name = match.group(1)
    if name in seen:
        continue
    seen.add(name)
    # assinatura: do '(' ate o ')' correspondente, depois ate o ';'
    i = match.end() - 1
    depth = 0
    while i < len(body):
        if body[i] == '(':
            depth += 1
        elif body[i] == ')':
            depth -= 1
            if depth == 0:
                break
        i += 1
    j = body.find(';', i)
    sig = ' '.join(body[match.start():j + 1].split())
    print(f"  [{slot:>3}] {sig}")
    slot += 1
