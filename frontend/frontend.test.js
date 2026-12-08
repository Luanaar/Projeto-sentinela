"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const frontendDirectory = __dirname;
const pages = [
  "index.html",
  "atendimento.html",
  "triagem.html",
  "medico.html",
  "medicacoes.html",
  "tv.html",
  "almoxarifado.html",
  "admin.html"
];

test("todos os scripts JavaScript embutidos nas telas têm sintaxe válida", () => {
  for (const page of pages) {
    const filePath = path.join(frontendDirectory, page);
    const html = fs.readFileSync(filePath, "utf8");
    const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];

    for (const [index, match] of scripts.entries()) {
      const source = match[1].trim();
      if (!source) continue;
      assert.doesNotThrow(
        () => new vm.Script(source, { filename: page + " inline script " + (index + 1) }),
        page + " contém JavaScript inválido"
      );
    }
  }
});

test("todas as telas que usam CSS apontam para um arquivo existente", () => {
  for (const page of pages) {
    const html = fs.readFileSync(path.join(frontendDirectory, page), "utf8");
    const links = [...html.matchAll(/<link[^>]+href=["']([^"']+\.css)["'][^>]*>/gi)];

    for (const match of links) {
      const href = match[1];
      assert.equal(/^https?:\/\//i.test(href), false, page + " não deve depender de CSS remoto");
      const cssPath = path.resolve(frontendDirectory, href);
      assert.equal(fs.existsSync(cssPath), true, page + " aponta para CSS inexistente: " + href);
    }
  }
});

test("as telas não dependem de localhost para acessar a API", () => {
  for (const page of pages) {
    const html = fs.readFileSync(path.join(frontendDirectory, page), "utf8");
    assert.equal(/https?:\/\/localhost(?::\d+)?/i.test(html), false, page + " contém endereço local fixo");
  }
});
