# SPEC: o jev regular o esforço (2026-12-22)

Estado: passos 1, 2, 4 e 5 implementados (aprovados em 2026-12-22); passo 3 rodado e cortes aplicados.

## Objetivo
No início de cada turno roteado, o jev escolher também o nível de esforço (`output_config.effort`), e medir se isso mantém o acerto com menos custo.

## Fora de escopo
- Mudar o esforço no meio do turno, salvo a subida para `high` após falha (desenho, item 5).
- `xhigh` e `max` automáticos.
- Ligar por padrão. Fica opcional, com `JEV_EFFORT=auto`.

## Evidência (classe e o que foi lido)
| Fonte | Achado | Lido |
|---|---|---|
| Anthropic, guia de custo (primária, fornecedor) https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence | Opus 5.5, 478 problemas: low 87,4% US$ 0,11; medium 92,8% US$ 0,21; high 95,3% US$ 0,29; xhigh 96,7% US$ 0,74. low + repetir falhas em high: cerca de 97% a US$ 0,17 (calculado, não rodado) | trecho |
| Ares, arXiv 2603.07915 (primária, preprint) | Escolher o esforço por passo com um classificador pequeno cortou até 52,7% dos tokens de raciocínio contra high fixo | resumo |
| Inverse Scaling in Test-Time Compute, arXiv 2507.14417 (TMLR) | Em algumas tarefas, raciocinar mais piora o acerto | resumo |
| GPT-5 em oftalmologia, arXiv 2508.09956 | Mais esforço, mais acerto; configurações baratas também na fronteira custo x acerto | resumo |
| Automated scoring, arXiv 2604.26954 | Tendência positiva do esforço, variando por família; melhor custo-benefício sem raciocínio | resumo |
| OpenAI, guia de raciocínio https://developers.openai.com/api/docs/guides/reasoning | Mesma alavanca (`reasoning.effort`); menos esforço, mais rápido e barato | trecho |
| Experimento próprio, 200 tarefas | Opus low 188 contra opus padrão 190 | medido |

Nenhuma fonte mede esforço no Haiku ou Sonnet 5.6 em turnos com ferramentas.

## Desenho
1. **Medir o cache.** Duas chamadas com o mesmo prefixo e esforço diferente; ler `cache_read_input_tokens`. As fontes divergem (guia de custo: mudar no topo custa 20 vezes mais; documentação do Claude Code: nos 5.5+ o cache pode sobreviver).
2. **Registrar o esforço** de cada decisão no `eval.jsonl`.
3. **Calibrar offline.** As 342 tarefas em haiku e sonnet, com low, medium e high. Nota do Jev (`reasoning_required`) para cada tarefa. Curva de acerto por custo para cada faixa.
4. **Regra.** `reasoning_required` (o Jev já devolve e a política ignora) escolhe o nível; os cortes saem do passo 3, não de palpite.
5. **Ordem de subida em falha.** Primeiro o esforço, depois o modelo (só se o passo 1 mostrar que o cache sobrevive).

## Pronto quando
`npm test` -> 0 falhas, com testes de: esforço escolhido por faixa; `JEV_EFFORT` desligado não altera o pedido; haiku 4.5 sem `effort`; esforço gravado no log.
E o relatório do passo 3 mostrar, por faixa, acerto não menor que o do esforço atual com custo menor.

## Decisões (2026-12-22)
- O usuário autorizou os passos 1 a 5: gasto de API abaixo de US$ 15, envio dos enunciados públicos à TypeSafe e `JEV_EFFORT=auto` por cima do `effortLevel`.

## Passo 1, medido em 2026-12-22
Corrigido em 2026-12-24: a conclusão anterior (o cache sobrevive nos três modelos) estava errada, porque `cache.py` só punha em cache o prompt do sistema. Com histórico em cache, a primeira troca para cada nível reescreveu 18.026 de 31.559 tokens no claude-sonnet-5-6 e no claude-opus-5-6; só o prompt do sistema foi lido. No claude-haiku-5-5 o cache foi lido inteiro, mas o guia oficial dele diz que a troca invalida o cache das mensagens. A regra do Opus fica como está até o fim do sorteio, por decisão do usuário. Script: `research/runs/cascata-roteamento-fundamentos-172f73/experimento/cache_hist.py`.

## Passo 3, resultado (2026-12-22)
342 tarefas de resposta única. Acertos por nível:

| Modelo | low | medium | high | Custo de tabela low / medium / high |
|---|---|---|---|---|
| Haiku | 267 | 283 | 294 | US$ 0,45 / 0,69 / 0,96 |
| Sonnet | 319 | 322 | 322 | US$ 3,12 / 3,47 / 4,51 |

McNemar exato: haiku low x high nas notas >= 0,4, 180 x 205 de 250 (p=0,0003); low x medium p=0,054; sonnet sem diferença (p>=0,5). Regra aplicada em `EFFORT_RULES` (`src/config.mjs`).

Limites: cortes escolhidos nos mesmos dados (não validados em amostra nova), várias comparações sem correção, tarefas sem ferramentas; opus não calibrado aqui.

"Pronto quando": o acerto não cai, mas o custo não é menor que o do `low` atual nos pedidos de haiku com nota >= 0,4, onde a regra paga mais para acertar mais. O critério de custo menor não foi cumprido.

## Sorteio no uso real (2026-12-23)

Objetivo: comparar a regra nova (esforço automático e início em sonnet no pedido difícil) com a antiga no uso real.

- `JEV_AB=1` sorteia por sessão (a chave da conversa muda na compactação e nos subagentes), com um hash (estável após reiniciar o proxy).
- Braço `novo`: comportamento atual. Braço `antigo`: sem troca de esforço (vale o `effortLevel` do usuário) e sem o piso de sonnet. Os consertos de defeito valem nos dois.
- O log grava `arm` em cada decisão.
- `jev-router ab` mostra, por braço, nos turnos com nota de raciocínio >= 0,4 e no total: conversas, turnos, sinal negativo, correções e custo de tabela.
- Análise fixada antes: ler uma vez, quando cada braço tiver pelo menos 450 turnos com nota >= 0,4 (meta subida de 260 em 2026-12-23, antes de ver o resultado: turnos da mesma sessão se parecem, efeito de desenho 2,4; 450 detectam queda de 20,8% para 10,4%, com 80% de poder); comparar por sessão (turnos da mesma sessão não são independentes).

- Prazo final, fixado em 2026-12-30 antes de ver o resultado: ler com 450 turnos difíceis por braço ou em 2027-01-15, o que vier primeiro. Se vier o prazo, a leitura usa `jev-router ab --json`, porque a saída comum só mostra o andamento abaixo de 450. O que a leitura decide está em `docs/2026-12-30 jev-router-criterio.md`.

Fora de escopo: medir se a tarefa ficou certa; mudar os cortes durante o sorteio.

Pronto quando: `npm test` -> 0 falhas, com testes de braço estável, braço antigo sem esforço nem piso, `arm` no log e saída do `ab`.

## Conserto durante o sorteio: modelo da conversa em disco (2026-12-30, 17:06)

Defeito: o proxy guardava o modelo da conversa só na memória. Reiniciado, ou com mais de 50 conversas, ele esquecia o modelo e assumia opus.

- O estado (camada, modelo, esforço, se já subiu no turno e erros seguidos) vai para `<pasta temporária>/jev-claude/conv-<chave>.json`, sem texto do pedido. Vale o prazo de `JEV_STATUS_RETENTION_DAYS`.
- A gravação escreve ao lado e troca o arquivo, para uma queda no meio não apagar o estado anterior. Se o Windows recusar a troca, grava direto.
- Modelo de outra camada ou esforço inexistente no arquivo é ignorado.
- Opus continua como padrão quando não há estado gravado, a camada não está liberada ou o pedido não traz id de sessão.
- Vale nos dois braços do sorteio. **Na leitura do `ab`, separe os turnos de antes e de depois desta data.** Sessões abertas antes dela seguem com o código antigo até serem reabertas.

- Conversa compactada (2026-12-30, 20:06): quando a compactação põe um resumo no lugar da primeira mensagem, a chave muda e o modelo se perdia. O último estado fica gravado também por sessão e subagente (cabeçalho `x-claude-code-agent-id`), e só a conversa que começa com o resumo do Claude Code o herda. Vale nos dois braços; anote esta hora na leitura do `ab`. O resumo não é ordem de modelo: "use opus" dentro dele é ignorado. Uma marca de Artifact na frente do resumo não impede o reconhecimento.

Fora de escopo: conversa retomada com outra chave sem o resumo da compactação (continua em opus); a mesma sessão aberta em dois terminais (cada proxy segue a própria memória); modelo que sai do catálogo no meio de um turno reiniciado (corrige-se no turno seguinte); a regra da palavra "prova"; os cortes.

Pronto quando: `npm test` -> 0 falhas, com os testes de `test/estado.test.mjs`.
