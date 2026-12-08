"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "sentinela-test-"));
const databaseFile = path.join(testDirectory, "db.json");
process.env.SENTINELA_DB_FILE = databaseFile;

fs.writeFileSync(databaseFile, JSON.stringify({
  usuarios: [{ usuario: "demo", senha: "demo-pass", tipo: "atendimento" }],
  pacientes: [{ id: 1, nome: "Paciente de teste", cpf: "000", tipo: "Particular", status: "triagem" }],
  triagens: [{ id: 2, nome: "Paciente legado", sintomas: "tosse", temp: 36.5, risco: "verde", alergia: "Nenhuma" }],
  consultas: [],
  chamadas: []
}, null, 2));

const app = require("./server");
let server;
let baseUrl;

test.before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = "http://127.0.0.1:" + server.address().port;
});

test.after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  fs.rmSync(testDirectory, { recursive: true, force: true });
});

async function request(route, options) {
  const response = await fetch(baseUrl + route, options);
  const data = await response.json();
  return { response, data };
}

test("health informa que a API está online", async () => {
  const { response, data } = await request("/health");
  assert.equal(response.status, 200);
  assert.equal(data.status, "ok");
});

test("login retorna apenas o perfil, sem devolver a senha", async () => {
  const { response, data } = await request("/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ usuario: "demo", senha: "demo-pass" })
  });
  assert.equal(response.status, 200);
  assert.equal(data.tipo, "atendimento");
  assert.equal(Object.hasOwn(data, "senha"), false);
});

test("a listagem mantém os pacientes existentes", async () => {
  const { response, data } = await request("/pacientes");
  assert.equal(response.status, 200);
  assert.equal(data.length, 1);
  assert.equal(data[0].nome, "Paciente de teste");
});

test("cadastro cria paciente na fila de triagem", async () => {
  const { response, data } = await request("/atendimento", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nome: "Novo paciente", cpf: "111", tipo: "Convenio" })
  });
  assert.equal(response.status, 201);
  assert.equal(data.status, "triagem");

  const list = await request("/pacientes");
  assert.equal(list.data.length, 2);
});

test("triagem aceita campos atuais e mantém a classificação de risco", async () => {
  const { response, data } = await request("/triagem", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nome: "Paciente urgente", sintoma: "falta_ar_grave", temperatura: 36.8 })
  });
  assert.equal(response.status, 201);
  assert.equal(data.risco, "vermelho");
});

test("triagens antigas são normalizadas sem perder os registros", async () => {
  const { response, data } = await request("/triagens");
  assert.equal(response.status, 200);
  assert.equal(data.length, 2);
  assert.equal(data[0].sintoma, "tosse");
  assert.equal(data[0].temperatura, 36.5);
});

test("consulta é salva e aparece no histórico de medicações", async () => {
  const { response, data } = await request("/consulta", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paciente: "Paciente de teste", diagnostico: "Avaliação", medicacao: "Dipirona", obs: "" })
  });
  assert.equal(response.status, 201);
  assert.equal(data.medicacao, "Dipirona");

  const history = await request("/medicacoes");
  assert.equal(history.response.status, 200);
  assert.equal(history.data.length, 1);
});

test("chamada da TV é registrada e exibida no histórico", async () => {
  const { response, data } = await request("/tv/chamar", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paciente: "Paciente de teste", localTipo: "GUICHÊ", localNumero: "01" })
  });
  assert.equal(response.status, 201);
  assert.equal(data.chamada.paciente, "Paciente de teste");

  const current = await request("/tv/chamada");
  assert.equal(current.response.status, 200);
  assert.equal(current.data.chamada.paciente, "Paciente de teste");
  assert.equal(current.data.historico.length, 1);
});

test("arquivos internos e banco de dados não são servidos publicamente", async () => {
  for (const route of ["/db.json", "/server.js", "/server.test.js", "/package.json"]) {
    const response = await fetch(baseUrl + route);
    assert.equal(response.status, 404, route + " não deveria ser público");
  }
});

test("almoxarifado permite cadastrar, repor, ajustar e remover itens", async () => {
  const created = await request("/estoque", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nome: "Item de teste", quantidade: 8, unidade: "caixas", categoria: "Teste" })
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.medicamento.quantidade, 8);
  const id = created.data.medicamento.id;

  const listed = await request("/estoque");
  assert.equal(listed.response.status, 200);
  assert.equal(listed.data.some(item => item.id === id), true);

  const replenished = await request("/estoque/" + id, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quantidade: 4 })
  });
  assert.equal(replenished.response.status, 200);
  assert.equal(replenished.data.medicamento.quantidade, 12);

  const history = await request("/estoque/historico");
  assert.equal(history.response.status, 200);
  assert.equal(history.data.length >= 2, true);

  const removed = await fetch(baseUrl + "/estoque/" + id, { method: "DELETE" });
  assert.equal(removed.status, 200);
  const after = await request("/estoque");
  assert.equal(after.data.some(item => item.id === id), false);
});


test("o fluxo completo vincula atendimento, triagem e consulta até concluir o paciente", async () => {
  const attendance = await request("/atendimento", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nome: "Paciente fluxo completo", cpf: "", tipo: "Particular" })
  });
  assert.equal(attendance.response.status, 201);
  const triage = await request("/triagem", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nome: "Paciente fluxo completo", sintoma: "tosse", temperatura: 36.5 })
  });
  assert.equal(triage.response.status, 201);
  assert.equal(triage.data.pacienteId, attendance.data.id);

  const consultation = await request("/consulta", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paciente: "Paciente fluxo completo", triagemId: triage.data.id, medicacao: "Dipirona" })
  });
  assert.equal(consultation.response.status, 201);

  const patients = await request("/pacientes");
  const updatedPatient = patients.data.find(item => item.id === attendance.data.id);
  assert.equal(updatedPatient.status, "atendido");

  const triages = await request("/triagens");
  const updatedTriage = triages.data.find(item => item.id === triage.data.id);
  assert.equal(updatedTriage.status, "atendido");
});

test("o almoxarifado rejeita retirada acima do saldo e registra remoções no histórico", async () => {
  const created = await request("/estoque", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nome: "Material auditado", quantidade: 3, unidade: "unidades" })
  });
  const id = created.data.medicamento.id;
  const invalid = await request("/estoque/" + id, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quantidade: -5 })
  });
  assert.equal(invalid.response.status, 400);

  const removed = await fetch(baseUrl + "/estoque/" + id, { method: "DELETE" });
  assert.equal(removed.status, 200);
  const history = await request("/estoque/historico");
  assert.equal(history.data.some(item => item.itemId === id && item.tipo === "remocao"), true);
});
