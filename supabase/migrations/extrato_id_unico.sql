-- id_extrato_c6 era so uma coluna comum: a PK e a coluna id. Sem unicidade,
-- reenviar o mesmo aviso de Pix criaria uma segunda linha do mesmo lancamento,
-- e a Conciliacao mostraria o pagamento duas vezes.
--
-- A tela ja desduplica na leitura (Set por id_extrato_c6), o que escondia o
-- problema; aqui o banco passa a recusar. Conferido antes de criar: zero
-- repetidos entre as 1.032 linhas existentes.
CREATE UNIQUE INDEX IF NOT EXISTS extrato_bancario_id_c6_idx
  ON extrato_bancario (id_extrato_c6);
