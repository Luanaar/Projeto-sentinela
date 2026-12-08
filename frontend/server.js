"use strict";

const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const cors = require("cors");

const app = express();
const FRONTEND_DIR = __dirname;
const DB_FILE = process.env.SENTINELA_DB_FILE || path.join(__dirname, "db.json");

app.use(express.json({ limit: "1mb" }));
app.use(cors());
const PRIVATE_FILES = new Set([
  "/db.json",
  "/db.json.tmp",
  "/server.js",
  "/server.test.js",
  "/package.json",
  "/package-lock.json"
]);

// Arquivos internos nunca devem ser publicados pelo servidor estático.
app.use((req, res, next) => {
  const requestedPath = decodeURIComponent(req.path).toLowerCase();
  if (
    PRIVATE_FILES.has(requestedPath) ||
    requestedPath.endsWith(".sql") ||
    requestedPath.endsWith(".code-workspace")
  ) {
    return res.status(404).end();
  }
  return next();
});

app.use(express.static(FRONTEND_DIR));

function emptyDatabase() {
  return { usuarios: [], pacientes: [], triagens: [], consultas: [], chamadas: [], estoque: [], historicoEstoque: [] };
}

function readDB() {
  if (!fs.existsSync(DB_FILE)) return emptyDatabase();

  // Nunca substitui um banco ilegível por um banco vazio: isso poderia apagar dados.
  const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Formato do banco de dados inválido.");
  }

  return {
    ...parsed,
    usuarios: Array.isArray(parsed.usuarios) ? parsed.usuarios : [],
    pacientes: Array.isArray(parsed.pacientes) ? parsed.pacientes : [],
    triagens: Array.isArray(parsed.triagens) ? parsed.triagens : [],
    consultas: Array.isArray(parsed.consultas) ? parsed.consultas : [],
    chamadas: Array.isArray(parsed.chamadas) ? parsed.chamadas : [],
    estoque: Array.isArray(parsed.estoque) ? parsed.estoque : [],
    historicoEstoque: Array.isArray(parsed.historicoEstoque) ? parsed.historicoEstoque : []
  };
}

function writeDB(data) {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const temporaryFile = DB_FILE + ".tmp";
  fs.writeFileSync(temporaryFile, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(temporaryFile, DB_FILE);
}

function handleDatabaseError(res, error) {
  console.error("Erro ao acessar o banco:", error.message);
  return res.status(500).json({ erro: "Não foi possível acessar os dados do sistema." });
}

function classificarRisco(sintoma, temperatura) {
  const sintomasVermelhos = [
    "infarto",
    "avc",
    "convulsao",
    "hemorragia",
    "falta_ar_grave"
  ];
  const sintomasAmarelos = [
    "febre",
    "vomito",
    "diarreia",
    "falta_ar_moderada"
  ];
  const temp = Number(temperatura);

  if (Number.isFinite(temp) && temp >= 39) return "vermelho";
  if (sintomasVermelhos.includes(sintoma)) return "vermelho";
  if ((Number.isFinite(temp) && temp >= 38) || sintomasAmarelos.includes(sintoma)) {
    return "amarelo";
  }
  return "verde";
}

// LOGIN
app.post("/login", (req, res) => {
  try {
    const db = readDB();
    const { usuario, senha } = req.body || {};
    const user = db.usuarios.find((item) =>
      item.usuario === usuario && item.senha === senha
    );

    if (!user) return res.status(401).json({ erro: "Usuário ou senha inválidos." });

    // Não devolve a senha ao navegador.
    return res.json({ tipo: user.tipo });
  } catch (error) {
    return handleDatabaseError(res, error);
  }
});

// ATENDIMENTO
app.post("/atendimento", (req, res) => {
  try {
    const db = readDB();
    const nome = String(req.body?.nome || "").trim();
    const cpf = String(req.body?.cpf || "").trim();
    const tipo = String(req.body?.tipo || "").trim();

    if (!nome) return res.status(400).json({ erro: "Informe o nome do paciente." });
    if (!tipo) return res.status(400).json({ erro: "Selecione o tipo de atendimento." });

    const paciente = {
      id: Date.now(),
      nome,
      cpf,
      tipo,
      status: "triagem",
      createdAt: new Date().toISOString()
    };

    db.pacientes.push(paciente);
    writeDB(db);
    return res.status(201).json(paciente);
  } catch (error) {
    return handleDatabaseError(res, error);
  }
});

// LISTAR PACIENTES AGUARDANDO TRIAGEM
app.get("/pacientes", (req, res) => {
  try {
    const db = readDB();
    return res.json(db.pacientes);
  } catch (error) {
    return handleDatabaseError(res, error);
  }
});

// TRIAGEM
app.post("/triagem", (req, res) => {
  try {
    const db = readDB();
    const nome = String(req.body?.nome || "").trim();
    if (!nome) return res.status(400).json({ erro: "Informe o nome do paciente." });

    const sintoma = String(req.body?.sintoma || req.body?.sintomas || "");
    const temperaturaInformada = req.body?.temperatura ?? req.body?.temp ?? "";
    const temperatura = temperaturaInformada === "" ? null : Number(temperaturaInformada);

    if (temperatura !== null && (!Number.isFinite(temperatura) || temperatura < 25 || temperatura > 45)) {
      return res.status(400).json({ erro: "Informe uma temperatura válida." });
    }

    // Vincula a triagem ao paciente da fila (FIFO para nomes repetidos).
    const pacienteRelacionado = db.pacientes.find((item) =>
      String(item.nome || "").toLocaleLowerCase("pt-BR") === nome.toLocaleLowerCase("pt-BR") &&
      item.status === "triagem"
    );
    const triagem = {
      id: Date.now(),
      pacienteId: pacienteRelacionado?.id ?? null,
      nome,
      sintoma,
      temperatura,
      alergia: String(req.body?.alergia || ""),
      observacao: String(req.body?.observacao || ""),
      risco: classificarRisco(sintoma, temperatura),
      status: "aguardando_medico",
      createdAt: new Date().toISOString()
    };

    if (pacienteRelacionado) pacienteRelacionado.status = "aguardando_medico";
    db.triagens.push(triagem);
    writeDB(db);
    return res.status(201).json(triagem);
  } catch (error) {
    return handleDatabaseError(res, error);
  }
});

// LISTAR TRIAGENS (inclui registros antigos com os nomes de campos anteriores)
app.get("/triagens", (req, res) => {
  try {
    const db = readDB();
    const triagens = db.triagens.map((item) => ({
      ...item,
      sintoma: item.sintoma || item.sintomas || "",
      temperatura: item.temperatura ?? item.temp ?? null,
      alergia: item.alergia || "",
      observacao: item.observacao || ""
    }));
    return res.json(triagens);
  } catch (error) {
    return handleDatabaseError(res, error);
  }
});

// LISTA DE MEDICAÇÕES DISPONÍVEIS (dados fixos já usados pelo projeto)
app.get("/lista-medicacoes", (req, res) => {
  return res.json([
    "Dipirona",
    "Paracetamol",
    "Ibuprofeno",
    "Amoxicilina",
    "Azitromicina",
    "Loratadina",
    "Omeprazol",
    "Buscopan",
    "Dramin",
    "Soro fisiológico"
  ]);
});

// CONSULTA
app.post("/consulta", (req, res) => {
  try {
    const db = readDB();
    const paciente = String(req.body?.paciente || "").trim();
    const medicacao = String(req.body?.medicacao || "").trim();

    if (!paciente) return res.status(400).json({ erro: "Selecione um paciente." });
    if (!medicacao) return res.status(400).json({ erro: "Selecione uma medicação." });

    const triagemId = req.body?.triagemId;
    const triagemSelecionada = triagemId
      ? db.triagens.find((item) => String(item.id) === String(triagemId))
      : null;
    if (triagemId && !triagemSelecionada) {
      return res.status(404).json({ erro: "A triagem selecionada não foi encontrada." });
    }
    if (triagemSelecionada && triagemSelecionada.status === "atendido") {
      return res.status(409).json({ erro: "Este paciente já foi atendido." });
    }

    const consulta = {
      id: Date.now(),
      triagemId: triagemSelecionada?.id ?? null,
      paciente,
      diagnostico: String(req.body?.diagnostico || ""),
      medicacao,
      obs: String(req.body?.obs || ""),
      createdAt: new Date().toISOString()
    };

    if (triagemSelecionada) {
      triagemSelecionada.status = "atendido";
      const pacienteRelacionado = db.pacientes.find((item) =>
        String(item.id) === String(triagemSelecionada.pacienteId)
      );
      if (pacienteRelacionado) pacienteRelacionado.status = "atendido";
    }
    db.consultas.push(consulta);
    writeDB(db);
    return res.status(201).json(consulta);
  } catch (error) {
    return handleDatabaseError(res, error);
  }
});

// HISTÓRICO DE MEDICAÇÕES PRESCRITAS
app.get("/medicacoes", (req, res) => {
  try {
    const db = readDB();
    return res.json(db.consultas);
  } catch (error) {
    return handleDatabaseError(res, error);
  }
});

// CHAMAR PACIENTE NA TV
app.post("/tv/chamar", (req, res) => {
  try {
    const db = readDB();
    const paciente = String(req.body?.paciente || "").trim();
    if (!paciente) return res.status(400).json({ erro: "Informe o paciente que será chamado." });

    const chamada = {
      id: Date.now(),
      localTipo: String(req.body?.localTipo || "GUICHÊ").trim(),
      localNumero: String(req.body?.localNumero || "01").trim(),
      paciente,
      createdAt: new Date().toISOString()
    };

    db.chamadas.push(chamada);
    // Mantém um histórico limitado sem apagar os outros dados do sistema.
    if (db.chamadas.length > 30) db.chamadas = db.chamadas.slice(-30);
    writeDB(db);
    return res.status(201).json({ chamada });
  } catch (error) {
    return handleDatabaseError(res, error);
  }
});

// DADOS ATUAIS E HISTÓRICO PARA A TELA DA TV
app.get("/tv/chamada", (req, res) => {
  try {
    const db = readDB();
    const historico = db.chamadas.slice(-10).reverse();
    return res.set("Cache-Control", "no-store").json({
      chamada: historico[0] || null,
      historico
    });
  } catch (error) {
    return handleDatabaseError(res, error);
  }
});

// ALMOXARIFADO — gestão de estoque com persistência no banco do projeto
app.get("/estoque", (req, res) => {
  try { return res.set("Cache-Control", "no-store").json(readDB().estoque); }
  catch (error) { return handleDatabaseError(res, error); }
});

app.post("/estoque", (req, res) => {
  try {
    const db = readDB();
    const nome = String(req.body?.nome || "").trim();
    const unidade = String(req.body?.unidade || "unidades").trim();
    const categoria = String(req.body?.categoria || "Geral").trim();
    const quantidade = Number(req.body?.quantidade);
    if (!nome) return res.status(400).json({ erro: "Informe o nome do item." });
    if (!Number.isInteger(quantidade) || quantidade <= 0) return res.status(400).json({ erro: "Quantidade deve ser um inteiro positivo." });
    let item = db.estoque.find(x => x.nome.toLowerCase() === nome.toLowerCase());
    if (item) item.quantidade += quantidade;
    else {
      item = { id: Date.now(), nome, unidade, categoria, quantidade, createdAt: new Date().toISOString() };
      db.estoque.push(item);
    }
    db.historicoEstoque.unshift({ id: Date.now(), tipo: "entrada", itemId: item.id, nome: item.nome, quantidade, unidade, createdAt: new Date().toISOString() });
    db.historicoEstoque = db.historicoEstoque.slice(0, 100);
    writeDB(db);
    return res.status(201).json({ mensagem: "Entrada registrada com sucesso.", medicamento: item });
  } catch (error) { return handleDatabaseError(res, error); }
});

app.patch("/estoque/:id", (req, res) => {
  try {
    const db = readDB();
    const item = db.estoque.find(x => String(x.id) === String(req.params.id));
    if (!item) return res.status(404).json({ erro: "Item não encontrado." });
    const quantidade = Number(req.body?.quantidade);
    if (!Number.isInteger(quantidade) || quantidade === 0) return res.status(400).json({ erro: "Informe uma quantidade inteira diferente de zero." });
    const antes = item.quantidade;
    if (antes + quantidade < 0) {
      return res.status(400).json({ erro: "A quantidade não pode ficar abaixo de zero." });
    }
    item.quantidade = antes + quantidade;
    db.historicoEstoque.unshift({ id: Date.now(), tipo: quantidade > 0 ? "reposicao" : "ajuste", itemId: item.id, nome: item.nome, quantidade, unidade: item.unidade, createdAt: new Date().toISOString() });
    db.historicoEstoque = db.historicoEstoque.slice(0, 100);
    writeDB(db);
    return res.json({ medicamento: item });
  } catch (error) { return handleDatabaseError(res, error); }
});

app.delete("/estoque/:id", (req, res) => {
  try {
    const db = readDB();
    const index = db.estoque.findIndex(x => String(x.id) === String(req.params.id));
    if (index < 0) return res.status(404).json({ erro: "Item não encontrado." });
    const [removido] = db.estoque.splice(index, 1);
    db.historicoEstoque.unshift({
      id: Date.now(), tipo: "remocao", itemId: removido.id, nome: removido.nome,
      quantidade: -Number(removido.quantidade || 0), unidade: removido.unidade || "unidades",
      createdAt: new Date().toISOString()
    });
    db.historicoEstoque = db.historicoEstoque.slice(0, 100);
    writeDB(db);
    return res.json({ mensagem: "Item removido." });
  } catch (error) { return handleDatabaseError(res, error); }
});

app.get("/estoque/historico", (req, res) => {
  try { return res.set("Cache-Control", "no-store").json(readDB().historicoEstoque); }
  catch (error) { return handleDatabaseError(res, error); }
});

// STATUS DA API
app.get("/health", (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.json({
    status: "ok",
    service: "Sentinela API",
    timestamp: new Date().toISOString()
  });
});

// Resposta clara para rotas de API inexistentes.
app.use((req, res) => {
  if (req.path.startsWith("/")) {
    return res.status(404).json({ erro: "Rota não encontrada." });
  }
});

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log("Sentinela disponível na porta " + PORT));
}

module.exports = app;
