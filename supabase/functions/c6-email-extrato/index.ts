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

// ── Quantos avisos viram linha ───────────────────────────────────────
// A comparacao com o arquivo e' por CONTAGEM, nao por existencia. Dois Pix
// de mesmo valor para a mesma pessoa no mesmo dia sao comuns (16/11/2026:
// R$ 150,00 para a mesma favorecida as 13:18 e as 22:33). "Ja existe linha
// igual, nao grava" trataria o segundo como repeticao do primeiro e
// engoliria um pagamento de verdade.
//
// Regra: para cada (data, sentido, valor, titulo), o numero de linhas de
// e-mail que devem existir e' avisos conhecidos menos linhas oficiais.
export function decidir(idsLote: string[], idsExistentes: string[], oficiais: number) {
  const exist = new Set(idsExistentes);
  const conhecidos = new Set([...idsExistentes, ...idsLote]);
  const precisa = Math.max(0, conhecidos.size - oficiais);
  let faltam = Math.max(0, precisa - exist.size);
  const inserir: string[] = [], cobertos: string[] = [], jaGravados: string[] = [];
  for (const id of [...new Set(idsLote)].sort()) {
    if (exist.has(id)) { jaGravados.push(id); continue; }
    if (faltam > 0) { inserir.push(id); faltam--; } else cobertos.push(id);
  }
  return { inserir, cobertos, jaGravados };
}

// Linhas de e-mail que o arquivo ja cobre: uma por linha oficial, no maximo
// todas as de e-mail.
export const excedente = (nEmail: number, oficiais: number) => Math.min(nEmail, oficiais);

type Linha = { id_extrato_c6: string; data_lancamento: string; titulo: string; entrada: number; saida: number; titulo_a_pagar?: string | null };
const ehEmail = (id: string) => String(id || "").startsWith("EMAIL_");
const chaveLinha = (l: Linha) => {
  const ent = (+l.entrada || 0) > 0;
  return `${l.data_lancamento}|${ent ? "entrada" : "saida"}|${(ent ? +l.entrada : +l.saida).toFixed(2)}|${l.titulo}`;
};
const chaveMov = (m: Mov) => `${m.data}|${m.direcao}|${m.valor.toFixed(2)}|${m.titulo}`;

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
  const ler = async (path: string): Promise<any[]> => {
    const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: svc });
    if (!r.ok) throw new Error(`leitura ${path.split("?")[0]} HTTP ${r.status}`);
    const j = await r.json().catch(() => []);
    return Array.isArray(j) ? j : [];
  };

  let payload: { mensagens?: Array<{ id?: string; corpo?: string }>; seco?: boolean } = {};
  try { payload = await req.json(); } catch { return json({ error: "JSON inválido." }, 400); }
  const seco = !!payload.seco;
  const msgs = Array.isArray(payload.mensagens) ? payload.mensagens : [];
  if (!msgs.length) return json({ ok: true, recebidas: 0, msg: "Nada enviado." });

  const porId = new Map<string, Mov>();
  const ignoradas: Array<{ id: string; motivo: string }> = [];
  for (const m of msgs) {
    const id = String(m?.id || "").trim();
    if (!id) { ignoradas.push({ id: "(sem id)", motivo: "mensagem sem id" }); continue; }
    const mov = parseAviso(id, String(m?.corpo || ""));
    if (!mov) { ignoradas.push({ id, motivo: "não é aviso de Pix recebido/enviado" }); continue; }
    porId.set(id, mov);
  }
  const movs = [...porId.values()];

  const gravadas: Mov[] = [];
  let jaGravadas = 0, jaNoArquivo = 0;
  const superadas: string[] = [], superadasPresas: string[] = [];

  try {
    // ── 1. O que entra ──
    if (movs.length) {
      const datas = [...new Set(movs.map((m) => m.data))];
      const linhas: Linha[] = await ler(
        `extrato_bancario?data_lancamento=in.(${datas.join(",")})` +
        `&select=id_extrato_c6,data_lancamento,titulo,entrada,saida&limit=10000`);
      const oficiais: Record<string, number> = {}, emails: Record<string, string[]> = {};
      for (const l of linhas) {
        const k = chaveLinha(l);
        if (ehEmail(l.id_extrato_c6)) (emails[k] = emails[k] || []).push(l.id_extrato_c6);
        else oficiais[k] = (oficiais[k] || 0) + 1;
      }
      const grupos: Record<string, Mov[]> = {};
      for (const m of movs) (grupos[chaveMov(m)] = grupos[chaveMov(m)] || []).push(m);

      const novas: Mov[] = [];
      for (const [k, grupo] of Object.entries(grupos)) {
        const d = decidir(grupo.map((m) => "EMAIL_" + m.gmail_id), emails[k] || [], oficiais[k] || 0);
        jaGravadas += d.jaGravados.length;
        jaNoArquivo += d.cobertos.length;
        const quais = new Set(d.inserir);
        grupo.filter((m) => quais.has("EMAIL_" + m.gmail_id)).forEach((m) => novas.push(m));
      }

      if (novas.length && !seco) {
        const ins = await fetch(`${SB_URL}/rest/v1/extrato_bancario`, {
          method: "POST", headers: { ...svc, Prefer: "return=minimal" },
          body: JSON.stringify(novas.map((mov) => ({
            id_extrato_c6: "EMAIL_" + mov.gmail_id,
            data_lancamento: mov.data,
            data_contabil: mov.data,
            mes_ano: mov.data.slice(0, 7).replace("-", ""),
            titulo: mov.titulo,
            descricao: mov.titulo,
            entrada: mov.direcao === "entrada" ? mov.valor : 0,
            saida: mov.direcao === "saida" ? mov.valor : 0,
          }))),
        });
        if (!ins.ok) return json({ error: `insert HTTP ${ins.status}`, detail: await ins.text() }, 502);
      }
      gravadas.push(...novas);
    }

    // ── 2. O que sai ──
    // Linha de e-mail que o arquivo passou a cobrir sai, para a Conciliacao
    // nao mostrar o mesmo Pix duas vezes. So sai a que ninguem conciliou:
    // apagar uma ja conciliada desfaria o vinculo do titulo, e isso e'
    // decisao de gente, nao de rotina.
    if (!seco) {
      const doEmail: Linha[] = await ler(
        `extrato_bancario?id_extrato_c6=like.EMAIL_*` +
        `&select=id_extrato_c6,data_lancamento,titulo,entrada,saida,titulo_a_pagar&limit=10000`);
      if (doEmail.length) {
        const desde = doEmail.map((l) => l.data_lancamento).sort()[0];
        const [doArquivo, vinculos] = await Promise.all([
          ler(`extrato_bancario?data_lancamento=gte.${desde}&id_extrato_c6=not.like.EMAIL_*` +
              `&select=id_extrato_c6,data_lancamento,titulo,entrada,saida&limit=10000`),
          ler(`conciliacao_receber?extrato_id=like.EMAIL_*&select=extrato_id&limit=10000`),
        ]);
        const nOficial: Record<string, number> = {};
        for (const l of doArquivo as Linha[]) nOficial[chaveLinha(l)] = (nOficial[chaveLinha(l)] || 0) + 1;
        const conciliada = new Set(vinculos.map((v) => String(v.extrato_id)));
        const porChave: Record<string, Linha[]> = {};
        for (const l of doEmail) (porChave[chaveLinha(l)] = porChave[chaveLinha(l)] || []).push(l);

        for (const [k, grupo] of Object.entries(porChave)) {
          let sobra = excedente(grupo.length, nOficial[k] || 0);
          if (!sobra) continue;
          const livres = grupo.filter((l) => !conciliada.has(l.id_extrato_c6) && !l.titulo_a_pagar);
          for (const l of livres) {
            if (!sobra) break;
            await fetch(`${SB_URL}/rest/v1/extrato_bancario?id_extrato_c6=eq.${encodeURIComponent(l.id_extrato_c6)}`,
              { method: "DELETE", headers: { ...svc, Prefer: "return=minimal" } });
            superadas.push(l.id_extrato_c6); sobra--;
          }
          if (sobra) grupo.filter((l) => !livres.includes(l)).slice(0, sobra)
            .forEach((l) => superadasPresas.push(l.id_extrato_c6));
        }
      }
    }
  } catch (e) {
    return json({ error: "Falha ao conciliar com o extrato.", detail: String(e) }, 502);
  }

  return json({
    ok: true, seco,
    recebidas: msgs.length,
    gravadas: gravadas.length,
    ja_gravadas: jaGravadas,
    ja_no_arquivo: jaNoArquivo,
    ignoradas,
    superadas_removidas: superadas.length,
    superadas_conciliadas: superadasPresas,
    detalhe: gravadas.map((m) => ({ data: m.data, direcao: m.direcao, valor: m.valor, titulo: m.titulo })),
  });
});
