---
version: 1
slug: "frontend-v2-src-app-tsx"
primary_target: "frontend-v2/src/App.tsx"
related_targets: []
---

Escopo: mosaico esportivo em tela cheia do frontend-v2, aberto por um botão bento entre pesquisa e configurações. Modo: Operate. Audiência: espectador na TV usando D-pad. Tarefa: entender os jogos masculinos de hoje e dos próximos dias e onde assisti-los, sem abrir canais. Restrições: começar na data local atual, permitir os próximos sete dias, incluir jogos encerrados e futuros de cada dia, nenhuma data anterior, integração completa com camadas do D-pad.

## Direction contract

THESIS: Uma programação de TV esportiva, não um painel de estatísticas: os confrontos e escudos ocupam a tela, enquanto data, horário e transmissão respondem “o que vai passar?” sem interação extra.

OWN-WORLD: A superfície herda o streaming escuro WebTV, o verde do logotipo e os tokens dos dois temas. Escudos grandes, tipografia sans de peso forte e faixas de transmissão discretas; profundidade por elevação somente no item focado.

STORY: O espectador abre o mosaico em hoje, avança pelos próximos dias pela faixa de datas e percorre os jogos em qualquer estado do dia. Entende cada confronto, horário, competição e canais; se não houver futebol masculino, recebe uma resposta clara e pode consultar outra data ou voltar.

FIRST VIEWPORT: Cabeçalho compacto com título “Mosaico de jogos”, data por extenso e fechar à direita. Uma faixa horizontal oferece hoje e os próximos sete dias. Abaixo, grade fluida de confrontos com horário à esquerda, escudos frente a frente, nomes e transmissões; os cards são apenas consulta visual e a data ativa recebe foco na abertura. Quando o conteúdo não cabe, as setas verticais rolam a área de jogos. Carregamento, vazio e erro ocupam a mesma área sem deslocar o chrome. No card, a competição é uma píllula discreta e o “×” entre os escudos um x tipográfico discreto, sem disco (círculo com x leria “fechar”), na mesma linha dos escudos; partida no ar ganha o selo amarelo “Partida em andamento” (a API não tem estado — deriva da janela de transmissão, ~2h, no relógio de Brasília), e o estado vazio usa a bola de futebol em 80px.

FORM: Extensão da superfície existente, quarta estrutura considerada (grade de programação), escolhida por favorecer comparação e D-pad sobre timeline, lista, destaque único, carrossel e agrupamento por competição. seed: none (unavailable).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
