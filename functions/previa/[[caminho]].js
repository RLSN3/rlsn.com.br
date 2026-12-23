// Conexão Scan Prospect -> rlsn.com.br
// /previa/ID            entrega o site salvo no Scan Prospect
// /previa/nome/ID       mesma coisa, com o nome do cliente no endereço
// /previa/img/arquivo   entrega as fotos desse site
const ORIGEM = "https://scan.nexusagencya.com";
const ID = /^[A-Za-z0-9_-]{16}$/;
const NOME = /^[a-z0-9-]{1,60}$/;
const FOTO = /^[A-Za-z0-9_-]{1,80}\.(jpe?g|png|webp|gif|avif)$/i;

function aviso(status, texto) {
  return new Response(
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>RLSN</title><body style="font:18px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;padding:24px;text-align:center"><p>${texto}</p></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } }
  );
}
const naoAchou = () => aviso(404, "Esta prévia não está mais disponível.");
const foraDoAr = () => aviso(502, "A prévia não carregou agora. Tente de novo em alguns minutos.");

// O Scan às vezes recusa vários pedidos juntos: tenta até 3 vezes antes de desistir
async function buscar(url, opcoes) {
  let r, erro;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, 300 * i));
    try {
      r = await fetch(url, opcoes);
      erro = null;
      if (r.ok || r.status === 404) return r;
    } catch (e) { erro = e; }
  }
  if (erro) throw erro;
  return r;
}

export async function onRequestGet({ request, params }) {
  const partes = [].concat(params.caminho || []);
  const base = new URL(request.url).origin;
  try {
    if (partes.length === 2 && partes[0] === "img") {
      if (!FOTO.test(partes[1])) return naoAchou();
      const r = await buscar(`${ORIGEM}/img/${partes[1]}`, { redirect: "manual", cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 86400, "300-599": 0 } } });
      const tipo = r.headers.get("content-type") || "";
      if (r.status === 404) return naoAchou();
      if (!r.ok) return foraDoAr();
      if (!/^image\/(jpeg|png|webp|gif|avif)/.test(tipo)) return naoAchou();
      return new Response(r.body, { headers: { "content-type": tipo, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" } });
    }
    const id = partes[partes.length - 1] || "";
    if (partes.length > 2 || !ID.test(id) || (partes.length === 2 && !NOME.test(partes[0]))) return naoAchou();
    const r = await buscar(`${ORIGEM}/site/${id}`, { redirect: "manual" });
    if (r.status === 404) return naoAchou();
    if (!r.ok || !/^text\/html/.test(r.headers.get("content-type") || "")) return foraDoAr();
    const html = (await r.text())
      .replaceAll(`${ORIGEM}/img/`, `${base}/previa/img/`)
      .replaceAll("https:\\/\\/scan.nexusagencya.com\\/img\\/", `${base}/previa/img/`)
      .replaceAll(`${ORIGEM}/site/`, `${base}/previa/`);
    return new Response(html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-cache",
        "x-robots-tag": "noindex, nofollow",
        "referrer-policy": "no-referrer",
        // Mantém o isolamento do Scan: a prévia não acessa dados do rlsn.com.br
        "content-security-policy": "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms",
      },
    });
  } catch {
    return foraDoAr();
  }
}
