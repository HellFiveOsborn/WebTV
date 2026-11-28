"""Imprime as declaracoes completas (com parametros) de metodos do WebView2.h.

Uso: python dump_webview2_methods.py <header> <Interface> [metodo ...]
"""
import re
import sys

HEADER = sys.argv[1]
WANTED_IFACE = sys.argv[2]
WANTED_METHODS = sys.argv[3:]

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
seen = set()
for match in NAME_RE.finditer(body):
    name = match.group(1)
    if name in seen:
        continue
    seen.add(name)
    if WANTED_METHODS and name not in WANTED_METHODS:
        continue
    #_signature_: do '(' ate o ')' correspondente, depois ate o ';'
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
    args = " ".join(body[match.end():i].split())
    j = body.find(';', i)
    tail = " ".join(body[i + 1:j].split())
    #_cabecalho_: texto desde o inicio da declaracao (ultimo ';' ou '{' anterior)
    k = max(body.rfind(';', 0, match.start()), body.rfind('{', 0, match.start()))
    head = " ".join(body[k + 1:match.start()].split())
    print(f"  {head} {name}({args}){(' ' + tail) if tail else ''}")
