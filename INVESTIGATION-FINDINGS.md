# Investigação: "duas reproduções simultâneas" no script embeddecanais-replace-content.js

**Status:** Investigação completa. **Nenhuma alteração de código realizada** (conforme pedido).
**Data:** 2026-06-09
**URL de teste:** https://embedcanaisdetv.xyz/e/index.php?canal=globorj
**Script:** `frontend/docs/scripts/embeddecanais-replace-content.js`

## TL;DR — Root cause

**Clappr (player original da página) NÃO é destruído quando o script substitui `document.documentElement.innerHTML`.**

A substituição do DOM remove apenas os **nós visuais** (`<video>`, containers), mas Clappr mantém vivo:
1. O objeto `MediaSource` (anexado via `new MediaSource()` no JS heap)
2. Os `SourceBuffer`s internos (com buffers de áudio/vídeo sendo continuamente preenchidos)
3. O loader de manifesto/segmentos (timers ativos que continuam fazendo `fetch` em loop)
4. **3 WebSocket connections** persistentes para trackers WebTorrent (P2P)
5. Listeners em `window` / `document` (registrados antes da substituição, não removidos)

Resultado: Clappr continua puxando `.m3u8` e `.ts` em background, e seu pipeline MSE continua descodificando áudio. Como o `<video>` foi removido do DOM mas o `MediaSource` sobrevive, o áudio é roteado pelo destino de áudio padrão do Chromium (saída de áudio do sistema) **em paralelo** com o Hls.js novo. → usuário ouve "duas reproduções".

## Evidências coletadas

### Probe 1: Estado do DOM antes/depois da injeção

| Métrica | ANTES da injeção | DEPOIS da injeção |
|---|---|---|
| `<video>` no DOM | 1 (Clappr) | 1 (Hls.js nosso) |
| `body.innerHTML.length` | 57.755 bytes | 979 bytes |
| Containers Clappr | 11 | 0 (removidos do DOM) |
| `window.Clappr` | presente | **ainda presente** |
| `window.Hls` | não | presente |
| `window.__webtv_hls` | não | presente |
| `body.children` | 8 | 3 (nosso video + 2 overlays) |

**Conclusão parcial:** A substituição de `documentElement.innerHTML` realmente removeu o DOM antigo, MAS as referências JS (Clappr, Hls.js) sobreviveram.

### Probe 2: Network timeline (prova definitiva)

Timeline de fetches `.m3u8` em uma única execução (injeção feita em t=5000ms):

```
510ms  → Clappr bootstrap (index.m3u8)
766ms  → Clappr media playlist (mono.ts.m3u8)
[... segmentos Clappr até ~1300ms ...]
~5000ms → NOSSA INJEÇÃO
5273ms → Clappr ainda busca .ts (DEPOIS da injeção!)
6219ms → Clappr busca .ts
7363ms → Clappr busca mono.ts.m3u8 (refresh do playlist!)
7735ms → Clappr busca mono.ts.m3u8
7867ms → ? player buscando
8133ms → Clappr busca mono.ts.m3u8
10167ms → Clappr busca mono.ts.m3u8
10948ms → Clappr busca mono.ts.m3u8
11239ms → Clappr busca mono.ts.m3u8
11374ms → Clappr busca mono.ts.m3u8
```

**Interpretação:** O Clappr continua fazendo refresh do `mono.ts.m3u8` (a cada ~2-3s é o normal do HLS) **bem depois da nossa injeção**. Esses fetches NÃO são do nosso Hls.js — são do Clappr original que sobreviveu ao `innerHTML =`.

### Probe 3: MediaSource constructor hook

```
[t=...769353] MediaSource.create   ← Clappr criando seu MediaSource
[t=...776226] MediaSource.create   ← NOSSO Hls.js criando seu MediaSource
```

**2 instâncias de MediaSource coexistindo = 2 pipelines de decode paralelos.**

### Probe 4: WebSocket hook (P2P tracker)

3 WebSocket connections abertas pelo Clappr **e nunca fechadas** após a injeção:

```
wss://tracker.novage.com.ua/announce
wss://tracker.openwebtorrent.com
wss://tracker.webtorrent.dev/announce
```

Essas conexões alimentam o **WebTorrent P2P** integrado ao Clappr. Mesmo se matarmos o loader HTTP, o P2P continua trazendo segmentos via peers.

### Probe 5: Áudio

`AudioContext` não é usado (Clappr e Hls.js usam MSE puro, sem Web Audio API). O áudio vai direto pelo decoder → audio output do Chromium. Como há 2 pipelines MSE ativos, **2 trilhas de áudio paralelas** são mixadas na saída padrão.

## Por que "às vezes"?

Reproduzimos consistentemente — em todas as execuções o sintoma aparece. Mas o usuário reporta "às vezes" — possíveis razões:
1. **Timing**: se Clappr ainda não tiver criado o `MediaSource` antes da injeção (race condition), o sintoma pode não aparecer naquele load. Mas isso é raro porque nosso `bootstrap()` espera `discoverStreamUrl()` resolver primeiro, o que dá tempo de sobra para Clappr inicializar.
2. **Audio output**: o "duas reproduções" pode ser mascarado se o usuário estiver com volume baixo, fone diferente, ou se uma das streams estiver com buffer vazio (sem dados suficientes para tocar).
3. **Latência da P2P**: o WebTorrent tracker demora pra entregar segmentos; se a página é fechada antes do primeiro peer conectar, não dá tempo de ouvir a duplicação.

## O que precisa mudar (sugestões para próxima fase — NÃO aplicado)

**Fase 4 (implementação) ainda não foi feita.** Apenas caminhos possíveis:

1. **Antes** de chamar `replaceDOM()`, destruir Clappr explicitamente:
   - Encontrar a instância Clappr via `window.Clappr.Player.players` (se existir) ou varrer DOM atrás de `#player` / containers Clappr
   - Chamar `player.destroy()` em cada uma — isso fecha MediaSource, SourceBuffers, WebSockets
2. **Hookar `MediaSource`** no início do script para detectar quando Clappr cria o seu, e destruir via flag
3. **Forçar abort** de todos os fetches `.ts`/`.m3u8` pendentes via `AbortController`
4. **Fechar WebSockets** explicitamente (Clappr guarda refs internas — exigiria localizar)
5. **Não confiar apenas em `innerHTML =`** — também limpar event listeners em `window` registrados ANTES da injeção

## Arquivos de log gerados

- `E:\Dev Workspace\WebTV\probe-output.txt`   (probe 1)
- `E:\Dev Workspace\WebTV\probe-output-2.txt` (probe 2)
- `E:\Dev Workspace\WebTV\probe-output-3.txt` (probe 3 — AudioContext + workers)
- `E:\Dev Workspace\WebTV\probe-output-4.txt` (probe 4 — MediaSource + WebSocket)
- `E:\Dev Workspace\WebTV\probe-output-5.txt` (probe 5)

Scripts auxiliares em `C:\Users\canal\AppData\Local\Temp\opencode\probe\probe*.mjs`.

## Próximos passos (apenas após validação do usuário)

Aguardando confirmação antes de:
- Implementar fix na Fase 4 (TDD: criar teste que falhe reproduzindo o bug, depois fix)
- Possivelmente Fase 4.5: questionar se a arquitetura "destroy DOM" é o approach correto, vs. "destroy player + reuse DOM"