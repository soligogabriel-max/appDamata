/**
 * Avisos de Pix do C6 -> extrato_bancario do appDamata.
 *
 * Roda na conta de Gmail que RECEBE os avisos. Uma edge function nao le Gmail
 * sozinha; este script e' a ponte.
 *
 * Ele nao interpreta nada: manda o texto cru do e-mail e a function decide o
 * que e' entrada, saida ou lixo. Assim, se o C6 mudar a frase do aviso, o
 * conserto e' um deploy da function -- este script nao precisa ser recolado.
 *
 * Reenviar a mesma mensagem nao duplica: a function usa o id do Gmail como
 * chave. Por isso a janela de 7 dias, que cobre uma eventual parada do
 * gatilho sem exigir nada de voce.
 *
 * O SEGREDO NAO MORA AQUI. Ele fica nas Propriedades do Script (Project
 * Settings > Script Properties, chave C6_EMAIL_SECRET), para nao acabar
 * versionado no repositorio nem visivel para quem abrir o arquivo.
 */

var URL = "https://wwnndsprpofmgbklqdgg.supabase.co/functions/v1/c6-email-extrato";
var JANELA = "newer_than:7d";
var MAX = 80;   // teto por rodada, para nao estourar o tempo do Apps Script

function enviarPixDoC6() {
  var segredo = PropertiesService.getScriptProperties().getProperty("C6_EMAIL_SECRET");
  if (!segredo) {
    Logger.log("Falta a propriedade C6_EMAIL_SECRET (Project Settings > Script Properties).");
    return;
  }

  var q = 'from:no-reply@c6bank.com.br subject:"Confira os detalhes" ' + JANELA;
  var threads = GmailApp.search(q, 0, 50);
  var msgs = [];

  // Percorre MENSAGENS, nao threads: o Gmail junta os avisos do dia numa
  // conversa so -- um dia de movimento virou uma thread de 15 mensagens.
  for (var i = 0; i < threads.length && msgs.length < MAX; i++) {
    var lista = threads[i].getMessages();
    for (var j = 0; j < lista.length && msgs.length < MAX; j++) {
      msgs.push({ id: lista[j].getId(), corpo: lista[j].getPlainBody() });
    }
  }

  if (!msgs.length) { Logger.log("nada na janela"); return; }

  var res = UrlFetchApp.fetch(URL, {
    method: "post",
    contentType: "application/json",
    headers: { Authorization: "Bearer " + segredo },
    payload: JSON.stringify({ mensagens: msgs }),
    muteHttpExceptions: true
  });

  Logger.log("enviadas %s | HTTP %s | %s", msgs.length, res.getResponseCode(), res.getContentText());
}
