// Supabase Edge Function: c6-email-extrato
//
// Recebe os avisos de Pix que o C6 manda por e-mail e os transforma em linha
// de extrato_bancario, para a tela de Conciliacao ter o que mostrar sem
// esperar a importacao do arquivo.
//
// NAO e a fonte da verdade. O arquivo do C6 continua sendo: ele traz tarifa,
// rendimento, boleto, saldo do dia -- coisas que o e-mail nao cobre. Esta
// funcao so adianta os Pix, que sao a maioria e os que mais atrasam a
// conciliacao. Quando o arquivo chega com a linha oficial, a linha de e-mail
// equivalente sai de cena (ver "superadas" abaixo).
//
// Quem alimenta e um Apps Script na conta do Gmail que recebe os avisos; uma
// edge function nao le Gmail sozinha. O script manda o corpo bruto e a
// interpretacao acontece AQUI, versionada: se o C6 mudar a frase, o conserto
// e um deploy, nao um script para recolar no navegador.
//
// Secret: C6_EMAIL_SECRET, conferido no header Authorization.
//
// Formato dos dois avisos, verificado em novembro de 2026:
//   "Sua empresa recebeu um Pix no valor de R$ 1.322,00, de FULANO, CPF
//    ***.494.438-**, em 30/11/2026."
//   "Pix enviado no valor de R$ 400,00, para FULANO, CPF ***.033.438-**,
//    em 28/11/2026."

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...CORS, "Content-Type": "application/json" },
  });
}

export type Mov = {
  gmail_id: string;
  direcao: "entrada" | "saida";
  valor: number;
  contraparte: string;
  data: string;        // YYYY-MM-DD
  titulo: string;
};

// "1.322,00" -> 1322.00. Ponto e milhar, virgula e decimal: trocar na ordem
// errada transforma 1.322,00 em 1.32200.
export function valorBR(s: string): number {
  const limpo = (s || "").replace(/\./g, "").replace(",", ".");
  const n = Number(limpo);
  return Number.isFinite(n) ? n : NaN;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function dataBR(s: string): string | null {
  const m = (s || "").match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const [, d, mes, a] = m;
  const dt = new Date(Date.UTC(+a, +mes - 1, +d));
  // rejeita 31/02: o Date normaliza em silencio e viraria 03/03
  if (dt.getUTCDate() !== +d || dt.getUTCMonth() !== +mes - 1) return null;
  return `${a}-${pad(+mes)}-${pad(+d)}`;
}

// O corpo vem com quebras de linha e pipes da tabela do HTML; normalizar
// espacos antes de casar evita regex refem da formatacao.
export function parseAviso(gmailId: string, corpo: string): Mov | null {
  const t = (corpo || "").replace(/\s+/g, " ").trim();

  const rec = t.match(
    /recebeu um Pix no valor de R\$\s*([\d.,]+),\s*de\s+(.+?),\s*(?:CPF|CNPJ)[^,]*,\s*em\s+(\d{2}\/\d{2}\/\d{4})/i);
  const env = t.match(
    /Pix enviado no valor de R\$\s*([\d.,]+),\s*para\s+(.+?),\s*(?:CPF|CNPJ)[^,]*,\s*em\s+(\d{2}\/\d{2}\/\d{4})/i);

  const m = rec || env;
  if (!m) return null;

  const valor = valorBR(m[1]);
  const data = dataBR(m[3]);
  const contraparte = m[2].trim();
  if (!Number.isFinite(valor) || valor <= 0 || !data || !contraparte) return null;

  const entrada = !!rec;
  return {
    gmail_id: gmailId,
    direcao: entrada ? "entrada" : "saida",
    valor, contraparte, data,
    // Mesmo texto que o importador do arquivo gera. A sugestao de
    // conciliacao le o titulo, entao divergir aqui mudaria o comportamento
    // da tela conforme a origem da linha.
    titulo: entrada ? `Pix recebido de ${contraparte}` : `Pix enviado para ${contraparte}`,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método não permitido" }, 405);

  const SEGREDO = Deno.env.get("C6_EMAIL_SECRET");
  if (!SEGREDO) return json({ error: "Configure o secret C6_EMAIL_SECRET." }, 500);
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (auth !== SEGREDO) return json({ error: "Não autorizado." }, 401);

  const SB_URL = Deno.env.get("SUPABASE_URL")!;
  const SB_SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const svc = { apikey: SB_SVC, Authorization: `Bearer ${SB_SVC}`, "Content-Type": "application/json" };

  let payload: { mensagens?: Array<{ id?: string; corpo?: string }>; seco?: boolean } = {};
  try { payload = await req.json(); } catch { return json({ error: "JSON inválido." }, 400); }
  const seco = !!payload.seco;
  const msgs = Array.isArray(payload.mensagens) ? payload.mensagens : [];
  if (!msgs.length) return json({ ok: true, recebidas: 0, msg: "Nada enviado." });

  const movs: Mov[] = [];
  const ignoradas: Array<{ id: string; motivo: string }> = [];
  for (const m of msgs) {
    const id = String(m?.id || "").trim();
    if (!id) { ignoradas.push({ id: "(sem id)", motivo: "mensagem sem id" }); continue; }
    const mov = parseAviso(id, String(m?.corpo || ""));
    if (!mov) { ignoradas.push({ id, motivo: "não é aviso de Pix recebido/enviado" }); continue; }
    movs.push(mov);
  }

  const gravadas: Mov[] = [], jaNoArquivo: Mov[] = [], jaGravadas: Mov[] = [];

  for (const mov of movs) {
    const eid = "EMAIL_" + mov.gmail_id;
    const col = mov.direcao === "entrada" ? "entrada" : "saida";

    // Esta mesma mensagem ja virou linha? O Apps Script reenvia a janela
    // inteira a cada rodada, entao isto acontece o tempo todo.
    const jaRes = await fetch(
      `${SB_URL}/rest/v1/extrato_bancario?id_extrato_c6=eq.${encodeURIComponent(eid)}&select=id&limit=1`, { headers: svc });
    if (jaRes.ok && (await jaRes.json().catch(() => [])).length) { jaGravadas.push(mov); continue; }

    // O arquivo ja trouxe esta movimentacao? Mesma data, mesmo valor, mesmo
    // titulo. Se sim, a oficial manda e o e-mail nao entra.
    const dupRes = await fetch(
      `${SB_URL}/rest/v1/extrato_bancario?data_lancamento=eq.${mov.data}` +
      `&${col}=eq.${mov.valor}&titulo=eq.${encodeURIComponent(mov.titulo)}&select=id_extrato_c6&limit=1`,
      { headers: svc });
    if (dupRes.ok && (await dupRes.json().catch(() => [])).length) { jaNoArquivo.push(mov); continue; }

    if (seco) { gravadas.push(mov); continue; }

    const ins = await fetch(`${SB_URL}/rest/v1/extrato_bancario`, {
      method: "POST", headers: { ...svc, Prefer: "return=minimal" },
      body: JSON.stringify({
        id_extrato_c6: eid,
        data_lancamento: mov.data,
        data_contabil: mov.data,
        mes_ano: mov.data.slice(0, 7).replace("-", ""),
        titulo: mov.titulo,
        descricao: mov.titulo,
        entrada: mov.direcao === "entrada" ? mov.valor : 0,
        saida: mov.direcao === "saida" ? mov.valor : 0,
      }),
    });
    if (ins.ok) gravadas.push(mov);
    else ignoradas.push({ id: mov.gmail_id, motivo: `insert HTTP ${ins.status}` });
  }

  // Linha de e-mail superada pela oficial do arquivo: sai, para a
  // Conciliacao nao mostrar o mesmo Pix duas vezes. So sai a que ninguem
  // conciliou ainda -- apagar uma ja conciliada desfaria o vinculo do
  // titulo, e isso e' decisao de gente, nao de rotina.
  const superadas: string[] = [], superadasPresas: string[] = [];
  if (!seco) {
    const emailRes = await fetch(
      `${SB_URL}/rest/v1/extrato_bancario?id_extrato_c6=like.EMAIL_*&select=id_extrato_c6,data_lancamento,titulo,entrada,saida&limit=2000`,
      { headers: svc });
    const linhas = emailRes.ok ? await emailRes.json().catch(() => []) : [];
    for (const l of (Array.isArray(linhas) ? linhas : [])) {
      const col = (+l.entrada || 0) > 0 ? "entrada" : "saida";
      const val = (+l.entrada || 0) > 0 ? +l.entrada : +l.saida;
      const ofRes = await fetch(
        `${SB_URL}/rest/v1/extrato_bancario?data_lancamento=eq.${l.data_lancamento}` +
        `&${col}=eq.${val}&titulo=eq.${encodeURIComponent(l.titulo)}` +
        `&id_extrato_c6=not.like.EMAIL_*&select=id_extrato_c6&limit=1`, { headers: svc });
      if (!ofRes.ok || !(await ofRes.json().catch(() => [])).length) continue;

      const cRes = await fetch(
        `${SB_URL}/rest/v1/conciliacao_receber?extrato_id=eq.${encodeURIComponent(l.id_extrato_c6)}&select=id&limit=1`,
        { headers: svc });
      if (cRes.ok && (await cRes.json().catch(() => [])).length) { superadasPresas.push(l.id_extrato_c6); continue; }

      await fetch(`${SB_URL}/rest/v1/extrato_bancario?id_extrato_c6=eq.${encodeURIComponent(l.id_extrato_c6)}`,
        { method: "DELETE", headers: { ...svc, Prefer: "return=minimal" } });
      superadas.push(l.id_extrato_c6);
    }
  }

  return json({
    ok: true, seco,
    recebidas: msgs.length,
    gravadas: gravadas.length,
    ja_gravadas: jaGravadas.length,
    ja_no_arquivo: jaNoArquivo.length,
    ignoradas,
    superadas_removidas: superadas.length,
    superadas_conciliadas: superadasPresas,
    detalhe: gravadas.map((m) => ({ data: m.data, direcao: m.direcao, valor: m.valor, titulo: m.titulo })),
  });
});
