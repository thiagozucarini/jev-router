# Critério do jev-router

Versão 1, de 30/12/2026. Decidido pelo dono do jev-router **antes** de abrir o resultado do sorteio A/B. Mudança posterior entra em "Histórico", com data e motivo.

## A pergunta

O jev-router acerta quase tanto quanto usar sempre o Sonnet 5.6 em esforço médio, gastando menos? Se não ficar provado que sim, ele é desligado.

## As decisões

| Decisão | Valor |
|---|---|
| Perda máxima de acerto, contra o Sonnet médio fixo | 1,5 ponto percentual |
| Economia mínima, contra o Sonnet médio fixo | 15%, em preço de tabela |
| Como medir o acerto | Refazer uma amostra de pedidos reais nos dois modos |
| Fim do sorteio A/B | 450 turnos difíceis em cada braço, ou 15/01/2027, o que vier primeiro |
| Prazo do piloto | 31/01/2027. Sem piloto até lá, o jev é desligado |
| Se a regra nova perder o sorteio | A regra antiga vai para o teste no lugar dela |

## Quando manter e quando desligar

| Resultado | O que fazer |
|---|---|
| Na leitura final, o intervalo de 95% exclui perda maior que 1,5 ponto **e** a economia medida é de 15% ou mais | Manter o jev |
| A perda medida passa de 1,5 ponto na parada de 300 pares | Desligar e usar Sonnet médio fixo |
| Na leitura final, a economia medida fica abaixo de 15% | Desligar e usar Sonnet médio fixo |
| Na leitura final, o intervalo ainda permite perda maior que 1,5 ponto | Desligar e usar Sonnet médio fixo, que é o mais simples |
| Um prazo passa sem a etapa feita | Desligar e usar Sonnet médio fixo |

Até uma dessas linhas valer, o jev continua ligado.

- **Intervalo do acerto:** bootstrap pareado, 20.000 reamostras, percentis 2,5 e 97,5.
- **Economia medida:** 1 − (custo total do jev ÷ custo total do Sonnet médio), somando todos os pares. O intervalo dela é informado, mas não decide. A economia real pode ser um pouco menor que 15%.

## O que os dados de hoje dizem

Nas 342 tarefas públicas de programação, com resposta única e sem ferramentas:

| | Jev, regra do 1º turno | Sonnet médio fixo | Diferença (IC de 95%) |
|---|---|---|---|
| Acerto | 92,7% | 94,2% | −1,5 ponto (−3,5 a +0,6) |
| Custo por mil tarefas | US$ 8,43 | US$ 10,16 | −17,0% (13,6% a 20,3%) |

**Hoje o jev não passa no critério de acerto.** A perda medida, de 1,46 ponto, está quase em cima do limite, e o intervalo vai até 3,5. Na economia, o valor medido passa.

**Se essa perda for a real, nenhum tamanho de teste viável aprova o jev.** Ele só tem boa chance de passar se, no uso real, a perda for bem menor que 1,5 ponto. A próxima tabela mostra quanto isso custa.

## Quantos pedidos testar

Conta pareada, com 80% de poder. Usa a discordância das 342 tarefas: em 3,8% delas, só um dos dois acertou.

| Situação verdadeira | Pares necessários |
|---|---|
| O jev acerta igual ao Sonnet médio | cerca de 1.330 |
| O jev é 0,5 ponto pior | cerca de 2.980 |
| O jev é 1,5 ponto pior | não há tamanho que o aprove |

O uso real pode discordar mais que as tarefas de programação. Nesse caso, os números sobem.

## Como fazer o teste

1. **Escolher os pedidos por sorteio,** e não à mão. Só entram pedidos que abrem uma conversa e se resolvem sozinhos.
2. **Deixar de fora** pedidos com dado pessoal de terceiros.
3. **Rodar cada pedido duas vezes,** a partir da mesma cópia do projeto: uma com o jev, outra com o Sonnet médio fixo.
4. **Dar a nota.** Se o projeto tem testes, eles decidem. Se não tem, o dono julga "serve" ou "não serve" sem saber qual modo respondeu, com a ordem sorteada.
5. **Registrar** acerto, custo de tabela e dias em que a assinatura bateu no limite.

| Etapa | Pares | Para quê |
|---|---|---|
| Piloto, até 31/01/2027 | 30 | Medir custo e tempo, e achar defeito no procedimento. Não aprova nem reprova |
| Parada | 300 | Desligar se a perda medida passar de 1,5 ponto. Aqui não se aprova |
| Leitura final | 1.330, ou mais se a discordância na parada passar de 3,8% | Aplicar a tabela "Quando manter e quando desligar", uma vez só |

O tamanho final supõe o jev igual ao Sonnet médio, com 80% de poder, e nunca é menor que 1.330 pares. O piloto não serve para calculá-lo: com 30 pares, a chance de nenhum discordar é de 31%.

A parada não aumenta o risco de manter um jev ruim, mas pode desligar um jev bom. Isso acontece em cerca de 9% das vezes se ele for igual ao Sonnet médio e em 19% se for 0,5 ponto pior. Por isso, o poder real fica abaixo de 80%.

Ao fim do piloto, o dono fixa a data da leitura final e a registra no "Histórico", antes de ver o acerto.

## Como ler o sorteio A/B

- **O que ele responde:** se a regra nova dá mais ou menos sinais negativos que a antiga. Ele **não** diz se o jev deve existir.
- **Quando ler:** uma vez, no fim. Em 30/12/2026, o braço novo tinha 297 turnos difíceis, em 9 sessões; o antigo, 512, em 13.
- **O que decide:** o intervalo de 95% da diferença por sessão (novo − antigo), nos pedidos difíceis, com todo o período. Se ele ficar inteiro acima de zero, a regra nova perdeu e a antiga vai para o teste contra o Sonnet médio. Nos outros casos, vai a nova. Com poucas sessões, isso não prova que as duas são iguais.
- **Antes e depois do conserto** de 30/12/2026, às 17:06 (20:06 UTC): informar os dois períodos, sem que decidam. Para separá-los, copie o log em dois arquivos pelo campo `ts` e use `--log <arquivo>`. Sessões abertas antes do conserto seguiram com o código antigo até serem reabertas.
- **Se o fim vier pelo prazo:** `jev-router ab` só mostra o andamento enquanto um braço tiver menos de 450 turnos. Use `jev-router ab --json`, que traz a média por sessão (`negativeByConversation`) e o erro padrão (`se`). O intervalo é a diferença das médias ± 1,96 × √(se_novo² + se_antigo²).
- **Até lá:** não rodar `jev-router ab`, com ou sem `--json`, e não mudar os cortes nem a regra da palavra "prova".

Para contar os turnos sem ver resultado, com a mesma regra do `ab`:

```bash
node -e "const r=[];for(const l of require('fs').readFileSync(require('os').homedir()+'/.jev-router/eval.jsonl','utf8').split('\n')){try{r.push(JSON.parse(l))}catch{}}const f=new Set(r.filter(o=>o.type==='outcome').map(o=>o.turnId)),c={};for(const o of r)if(o.type==='decision'&&o.arm&&o.session&&f.has(o.turnId)&&o.metrics?.reasoningRequired>=0.4)c[o.arm]=(c[o.arm]??0)+1;console.log(c)"
```

Por padrão, o proxy apaga do log, ao iniciar, as linhas com mais de 30 dias. Os primeiros turnos do sorteio são de 23/12/2026 e começam a sair em 22/01/2027, depois do prazo final.

## Limites deste critério

- O custo é de tabela e não inclui a chamada ao Jev. A assinatura cobra em cota, e o consumo de cota por modelo não é medido.
- As 342 tarefas são de código, em inglês e sem ferramentas. As notas vieram de uma versão anterior do Jev.
- O teste refaz pedidos que abrem conversa. Ele não mede a subida de modelo em conversas longas.

## Histórico

| Versão | Data | Mudança |
|---|---|---|
| 1 | 30/12/2026 | Primeira versão |

Contas: `criterio.py`, na pasta `analise` da pesquisa de 30/12/2026 (fora deste repositório).
