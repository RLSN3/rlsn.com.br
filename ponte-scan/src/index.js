// Ponte Scan Prospect -> Cloudflare.
// Responde às chamadas de hospedagem (formato cPanel UAPI) que o Scan faz,
// guarda os sites no KV e entrega cada um em nome.rlsn.com.br.
const DOMINIO = "rlsn.com.br";
const USUARIO = "rlsn";
const CASA = `/home/${USUARIO}`;
const NOME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const LIMITE = 5 * 1024 * 1024;
// Endereços que já existem ou são da RLSN: a ponte nunca cria nem altera.
const RESERVADOS = new Set("www app api admin mail email ftp smtp cpanel webmail painel ns1 ns2 proposta propostas propostasite propostavideomaker gestaoderedes previa modelo casadesaude seuboteco aguasoloautopecas bioclinic brandaogabriel clinicadrasagelamelo drabrunadepra dradianamatoso draelenizamororo nadiacraveiro alinemoutinho avecacademy rsend send samarapereira sementedobem servicosavulcos servicosavulsos siteteste".split(" "));
const TIPOS = { html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", txt: "text/plain; charset=utf-8", xml: "application/xml", pdf: "application/pdf", mp4: "video/mp4" };

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const ok = (data) => ({ data, erro: null });
const falha = (erro) => ({ data: null, erro });

function caminho(p) {
  let s = String(p || "").replace(/^~\/?/, "");
  if (s === CASA) s = ""; else if (s.startsWith(CASA + "/")) s = s.slice(CASA.length + 1);
  const partes = s.split("/").filter((x) => x && x !== ".");
  if (partes.includes("..") || s.length > 300) throw new Error("Caminho inválido.");
  return partes.join("/");
}

async function igual(a, b) {
  const h = async (x) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x)));
  const [x, y] = [await h(a), await h(b)];
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

// Primeiro pareamento: até este horário, e só se ainda não houver token, a ponte
// adota o token enviado na primeira conexão. Guarda apenas o hash dele.
const PAREAR_ATE = Date.parse("2026-12-23T15:45:00Z");
async function hash(x) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function autorizado(req, env) {
  const m = /^cpanel\s+([^:]+):(.+)$/i.exec(req.headers.get("authorization") || "");
  if (!m || m[1].trim() !== USUARIO) return false;
  const token = m[2].trim();
  if (token.length < 24) return false;
  if (env.TOKEN) return igual(token, env.TOKEN);
  const salvo = await env.SITES.get("token:hash");
  if (salvo) return igual(await hash(token), salvo);
  if (Date.now() > PAREAR_ATE) return false;
  await env.SITES.put("token:hash", await hash(token));
  console.log(JSON.stringify({ evento: "PAREADO" }));
  return true;
}

async function parametros(req, url) {
  const p = Object.fromEntries(url.searchParams), arquivos = [];
  const tipo = req.headers.get("content-type") || "";
  if (req.method === "POST") {
    if (tipo.includes("json")) Object.assign(p, await req.json());
    else if (/form/.test(tipo)) for (const [k, v] of await req.formData()) typeof v === "string" ? (p[k] = v) : arquivos.push(v);
  }
  return { p, arquivos };
}

const dadosDominio = (d, dir, type) => ({ domain: d, servername: d, documentroot: `${CASA}/${dir}`, homedir: CASA, user: USUARIO, type, status: "not redirected" });

async function subdominios(env) {
  const r = [];
  let cursor;
  do {
    const l = await env.SITES.list({ prefix: "sub:", cursor });
    for (const k of l.keys) r.push({ nome: k.name.slice(4), dir: k.metadata?.dir || "" });
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  return r;
}

async function gravar(env, dir, nome, conteudo) {
  const c = caminho(`${dir}/${nome}`);
  const tam = typeof conteudo === "string" ? new TextEncoder().encode(conteudo).length : conteudo.byteLength;
  if (!nome || String(nome).includes("/")) throw new Error("Nome de arquivo inválido.");
  if (tam > LIMITE) throw new Error("Arquivo maior que 5 MB.");
  await env.SITES.put(`arq:${c}`, conteudo, { metadata: { tam } });
  return { file: nome, path: `${CASA}/${c}`, size: tam, status: 1, reason: "" };
}

async function executar(env, modulo, funcao, p, arquivos) {
  switch (`${modulo}::${funcao}`.toLowerCase()) {
    case "domaininfo::list_domains":
      return ok({ main_domain: DOMINIO, addon_domains: [], parked_domains: [], sub_domains: (await subdominios(env)).map((s) => `${s.nome}.${DOMINIO}`) });
    case "domaininfo::domains_data":
      return ok({ main_domain: dadosDominio(DOMINIO, "public_html", "main_domain"), addon_domains: [], parked_domains: [], sub_domains: (await subdominios(env)).map((s) => dadosDominio(`${s.nome}.${DOMINIO}`, s.dir, "sub_domain")) });
    case "variables::get_user_information":
      return ok({ user: USUARIO, home: CASA, domain: DOMINIO, main_domain: DOMINIO });
    case "subdomain::addsubdomain": {
      const raiz = (p.rootdomain || DOMINIO).toLowerCase();
      let nome = String(p.domain || "").toLowerCase();
      if (nome.endsWith("." + DOMINIO)) nome = nome.slice(0, -DOMINIO.length - 1);
      if (raiz !== DOMINIO || !NOME.test(nome)) return falha("Subdomínio inválido.");
      if (RESERVADOS.has(nome) || (await env.SITES.get(`sub:${nome}`)) !== null) return falha(`The subdomain “${nome}.${DOMINIO}” already exists.`);
      const dir = caminho(p.dir || `public_html/${nome}`);
      if (!dir) return falha("Pasta inválida.");
      await env.SITES.put(`sub:${nome}`, dir, { metadata: { dir } });
      return ok(null);
    }
    case "subdomain::delsubdomain": {
      const nome = String(p.domain || "").toLowerCase().replace("." + DOMINIO, "").replace("_" + DOMINIO, "");
      await env.SITES.delete(`sub:${nome}`);
      return ok(null);
    }
    case "fileman::save_file_content":
      return ok(await gravar(env, p.dir, p.file, String(p.content ?? "")));
    case "fileman::upload_files": {
      if (!arquivos.length) return falha("Nenhum arquivo recebido.");
      const uploads = [];
      for (const a of arquivos) uploads.push(await gravar(env, p.dir, a.name, await a.arrayBuffer()));
      return ok({ uploads, succeeded: uploads.length, warned: 0, failed: 0 });
    }
    case "fileman::get_file_content": {
      const content = await env.SITES.get(`arq:${caminho(`${p.dir}/${p.file}`)}`);
      return content === null ? falha("O arquivo não existe.") : ok({ content, filename: p.file, dir: p.dir });
    }
    case "fileman::list_files": {
      const dir = caminho(p.dir);
      const l = await env.SITES.list({ prefix: `arq:${dir}/` });
      return ok(l.keys.map((k) => ({ file: k.name.split("/").pop(), type: "file", path: `${CASA}/${dir}`, fullpath: `${CASA}/${k.name.slice(4)}`, size: k.metadata?.tam || 0 })));
    }
    case "fileman::mkdir":
    case "ssl::start_autossl_check":
      return ok([]);
    default:
      return null;
  }
}

async function api(req, url, env) {
  if (!(await autorizado(req, env))) {
    console.log(JSON.stringify({ evento: "RECUSADO", caminho: url.pathname, temAutorizacao: req.headers.has("authorization") }));
    return json({ status: 0, data: null, errors: ["Access denied"], messages: null }, 401);
  }
  let modulo, funcao, v2 = false;
  try {
    const { p, arquivos } = await parametros(req, url);
    const m = /^\/execute\/(\w+)\/(\w+)\/?$/.exec(url.pathname);
    if (m) [, modulo, funcao] = m;
    else { v2 = p.cpanel_jsonapi_apiversion !== "3"; modulo = p.cpanel_jsonapi_module; funcao = p.cpanel_jsonapi_func; }
    const r = await executar(env, modulo, funcao, p, arquivos);
    // Registro sem token e sem conteúdo dos sites
    console.log(JSON.stringify({ metodo: req.method, caminho: url.pathname, modulo, funcao, campos: Object.keys(p), dir: p.dir, arquivos: arquivos.map((a) => a.name), resultado: r ? r.erro || "ok" : "FUNCAO DESCONHECIDA" }));
    const { data, erro } = r || falha(`A função ${modulo}::${funcao} não existe nesta hospedagem.`);
    if (v2) return json({ cpanelresult: { apiversion: 2, module: modulo, func: funcao, data: erro ? [{ result: 0, reason: erro }] : Array.isArray(data) && data.length ? data : [{ result: 1, reason: "", ...(data || {}) }], event: { result: erro ? 0 : 1 }, ...(erro ? { error: erro } : {}) } });
    return json({ apiversion: 3, module: modulo, func: funcao, status: erro ? 0 : 1, data, errors: erro ? [erro] : null, messages: null, warnings: null, metadata: {} });
  } catch (e) {
    console.log(JSON.stringify({ caminho: url.pathname, modulo, funcao, excecao: String(e.message || e) }));
    return json({ status: 0, data: null, errors: [String(e.message || e)], messages: null, warnings: null, metadata: {} });
  }
}

async function site(req, url, env, dir) {
  let rota;
  try { rota = caminho(decodeURIComponent(url.pathname)); } catch { rota = null; }
  if (rota === null || rota.split("/").some((x) => x.startsWith("."))) return new Response("Não encontrado.", { status: 404 });
  const tentativas = !rota || url.pathname.endsWith("/") ? [`${rota ? rota + "/" : ""}index.html`] : [rota, `${rota}/index.html`];
  for (const t of tentativas) {
    let corpo = await env.SITES.get(`arq:${dir}/${t}`, "arrayBuffer");
    if (corpo === null) continue;
    const tipo = TIPOS[t.split(".").pop().toLowerCase()] || "application/octet-stream";
    const h = { "content-type": tipo, "cache-control": "no-cache", "x-robots-tag": "noindex, nofollow", "x-content-type-options": "nosniff" };
    if (tipo.startsWith("text/html")) {
      corpo = new TextDecoder().decode(corpo)
        .replaceAll("https://scan.nexusagencya.com/img/", `https://${DOMINIO}/previa/img/`)
        .replaceAll("https:\\/\\/scan.nexusagencya.com\\/img\\/", `https://${DOMINIO}/previa/img/`);
      h["content-security-policy"] = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms";
    }
    return new Response(req.method === "HEAD" ? null : corpo, { headers: h });
  }
  return new Response("Não encontrado.", { status: 404 });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const host = url.hostname.toLowerCase();
    if (host.endsWith("." + DOMINIO)) {
      const nome = host.slice(0, -DOMINIO.length - 1);
      const dir = RESERVADOS.has(nome) || !NOME.test(nome) ? null : await env.SITES.get(`sub:${nome}`);
      // Não é site da ponte: segue para o destino normal, sem alterar nada
      if (dir === null) return fetch(req);
      return site(req, url, env, dir);
    }
    if (url.pathname.startsWith("/execute/") || url.pathname.startsWith("/json-api/")) return api(req, url, env);
    return new Response("Ponte RLSN ativa.", { headers: { "content-type": "text/plain; charset=utf-8" } });
  },
};
