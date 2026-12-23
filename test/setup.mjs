// Carregado antes de cada arquivo de teste (npm test): sem as variáveis JEV_* do usuário, para o teste não
// gravar no log real (~/.jev-router/eval.jsonl) nem mudar de resultado conforme a máquina.
for (const name of Object.keys(process.env)) if (name.startsWith("JEV_")) delete process.env[name];
