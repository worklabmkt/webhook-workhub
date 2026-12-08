const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const SECRET = process.env.WEBHOOK_SECRET || "";
const FWD_URL = process.env.WORKHUB_WEBHOOK_URL || "";
const FWD_KEY = process.env.WORKHUB_API_KEY || "";
const DATA_FILE = path.join(__dirname, "leads.json");

const HEADERS = [
  "nome completo", "telefone", "e-mail", "empresa",
  "planejamento do casamento", "nome do amor",
  "cerimônia e festa no mesmo local?",
  "já possuem espaço contratado? nome do espaço",
  "data prevista do casamento", "nº de convidados (aprox.)",
  "data do lead", "campanha", "conjunto de anúncios", "anúncio",
];

let leads = [];
try {
  leads = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  if (!Array.isArray(leads)) leads = [];
} catch { leads = []; }

function save() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(leads, null, 2)); }
  catch (e) { console.error("save:", e.message); }
}

function normalize(body) {
  const flat = {};
  if (Array.isArray(body.field_data)) {
    for (const f of body.field_data) {
      if (f && f.name) flat[f.name] = Array.isArray(f.values) ? f.values[0] : f.values;
    }
  }
  const pick = (...keys) => {
    for (const k of keys) {
      const v = body[k] !== undefined ? body[k] : flat[k];
      if (v !== undefined && v !== null && String(v).trim() !== "") return String(v);
    }
    return "";
  };
  const findQ = (trecho) => {
    for (const k of Object.keys(flat)) {
      if (k.toLowerCase().includes(trecho)) return String(flat[k] || "");
    }
    return "";
  };
  return {
    lead_id: pick("lead_id", "leadId", "id"),
    form_id: pick("form_id", "formId"),
    nome: pick("nome", "full_name", "name"),
    telefone: pick("telefone", "phone_number", "phone"),
    email: pick("email", "e-mail"),
    empresa: pick("empresa", "company_name", "company"),
    planejamento: pick("planejamento") || findQ("planejamento"),
    nome_amor: pick("nome_amor") || findQ("nome do seu amor") || findQ("nome do amor"),
    mesmo_local: pick("mesmo_local") || findQ("mesmo local"),
    espaco: pick("espaco") || findQ("espaço contratado") || findQ("espaco contratado"),
    data_prevista: pick("data_prevista") || findQ("data prevista"),
    convidados: pick("convidados") || findQ("convidados"),
    data_lead: pick("data_lead", "created_time", "date_created"),
    campanha: pick("campanha", "campaign_name"),
    conjunto: pick("conjunto", "adset_name", "ad_set_name"),
    anuncio: pick("anuncio", "ad_name"),
    recebido_em: new Date().toISOString(),
  };
}

function rowOf(l) {
  return [l.nome, l.telefone, l.email, l.empresa, l.planejamento,
    l.nome_amor, l.mesmo_local, l.espaco, l.data_prevista,
    l.convidados, l.data_lead, l.campanha, l.conjunto, l.anuncio];
}
function csvCell(v) {
  const s = String(v == null ? "" : v);
  return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(list) {
  const lines = [HEADERS.map(csvCell).join(";")];
  for (const l of list) lines.push(rowOf(l).map(csvCell).join(";"));
  return lines.join("\n");
}

async function forward(lead) {
  if (!FWD_URL) return "sem destino configurado";
  try {
    const headers = { "Content-Type": "application/json" };
    if (FWD_KEY) headers.Authorization = "Bearer " + FWD_KEY;
    const r = await fetch(FWD_URL, {
      method: "POST", headers, body: JSON.stringify(lead),
    });
    return "WorkHub respondeu " + r.status;
  } catch (e) { return "falha no envio ao WorkHub: " + e.message; }
}

function authorized(req, url) {
  if (!SECRET) return true;
  const given = req.headers["x-webhook-secret"] || url.searchParams.get("secret");
  return given === SECRET;
}
function send(res, code, type, body) {
  res.writeHead(code, { "Content-Type": type });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");

  if (req.method === "GET" && url.pathname === "/health") {
    return send(res, 200, "application/json",
      JSON.stringify({ ok: true, leads: leads.length }));
  }

  if (req.method === "POST" && url.pathname === "/webhook/lead") {
    if (!authorized(req, url)) {
      return send(res, 401, "application/json",
        JSON.stringify({ ok: false, erro: "segredo inválido" }));
    }
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", async () => {
      let body;
      try { body = JSON.parse(raw || "{}"); }
      catch { return send(res, 400, "application/json",
        JSON.stringify({ ok: false, erro: "JSON inválido" })); }
      const lead = normalize(body);
      if (!lead.nome && !lead.telefone) {
        return send(res, 422, "application/json",
          JSON.stringify({ ok: false, erro: "lead sem nome nem telefone" }));
      }
      const key = lead.lead_id || (lead.telefone + "|" + lead.data_lead);
      if (leads.some((l) => (l.lead_id || (l.telefone + "|" + l.data_lead)) === key)) {
        return send(res, 200, "application/json",
          JSON.stringify({ ok: true, duplicado: true }));
      }
      leads.push(lead); save();
      const destino = await forward(lead);
      return send(res, 201, "application/json",
        JSON.stringify({ ok: true, duplicado: false, destino }));
    });
    return;
  }

  if (req.method === "GET" && (url.pathname === "/leads" || url.pathname === "/leads.csv")) {
    if (!authorized(req, url)) {
      return send(res, 401, "application/json",
        JSON.stringify({ ok: false, erro: "segredo inválido" }));
    }
    if (url.pathname === "/leads.csv") {
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="leads-workhub.csv"',
      });
      return res.end("﻿" + toCsv(leads));
    }
    return send(res, 200, "application/json", JSON.stringify(leads, null, 2));
  }

  return send(res, 404, "application/json",
    JSON.stringify({ ok: false, erro: "rota não encontrada" }));
});

server.listen(PORT, () => {
  console.log("Recetor WorkHub a ouvir na porta " + PORT);
  if (!SECRET) console.log("AVISO: WEBHOOK_SECRET não definido.");
});
