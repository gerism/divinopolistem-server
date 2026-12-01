// ============================================
// FOFOCAS DE CLÁUDIO — mural anônimo com comentários, reações e denúncia.
// Regras:
//  - Sem nome de pessoa, palavrão, telefone, link ou @ (filtro abaixo).
//  - Post ou comentário com 2 denúncias de aparelhos diferentes some sozinho.
//  - As tabelas são criadas sozinhas na primeira vez que o servidor sobe.
// ============================================
const express = require('express');

// --------------------------------------------
// FILTRO
// --------------------------------------------
const NOMES = new Set(`
maria ana juliana marcia fernanda patricia aline sandra camila amanda bruna jessica leticia julia luciana
vanessa mariana gabriela vera simone renata tatiane tatiana priscila rafaela carla claudia cristina adriana
daniela debora eliane elisangela fabiana fatima flavia gisele helena ingrid isabela isabel jaqueline joana
karina lais larissa lilian luana luiza luisa marcela marta michele monica natalia paula rita roberta rosana
rosangela sabrina samara silvia sonia suelen tais tereza teresa thais valeria viviane wanessa alessandra
andreia andrea angela beatriz bianca carolina caroline cecilia celia cintia denise diana edna elaine elisa
erica evelyn francisca geralda heloisa ines irene janaina joice kelly lara laura lourdes lucia magda
margarida marlene neide nilza olivia paloma raquel rosemeire sara solange stefany sueli telma terezinha zilda
joao jose antonio francisco carlos paulo pedro lucas luiz luis marcos luan gabriel rafael daniel marcelo
bruno eduardo felipe raimundo rodrigo manoel manuel mateus matheus andre fernando fabio leonardo gustavo
guilherme leandro tiago thiago anderson ricardo jorge sergio roberto rogerio alexandre adriano alex alan
alisson wellington wesley willian william diego diogo douglas edson edilson elias emerson everton evandro
fabricio flavio geraldo gilberto gilson henrique hugo igor ivan jair jeferson jefferson joaquim jonas
jonathan junior kleber leonel lourival mauricio mauro miguel nelson nilton osvaldo otavio patrick renato
renan reinaldo ronaldo samuel sebastiao silvio valdemar valter walter vanderlei vicente victor vinicius
vitor wagner washington welington ze zeca chico tonho tiao juninho nando beto dudu davi david israel isaac
moises benedito cesar
`.split(/\s+/).filter(Boolean));

const TITULOS = new Set([
  'dona', 'seu', 'sr', 'sra', 'senhor', 'senhora', 'tio', 'tia', 'doutor', 'doutora',
  'dr', 'dra', 'professor', 'professora', 'prof', 'vizinho', 'vizinha',
]);

const PALAVROES = new Set(`
puta putas putinha puto putaria caralho caralhos krl porra merda merdas merdinha foda fodas foder fodeu
fodido fodida fodase fodasse fdp vsf vtnc vtmnc pqp tnc buceta boceta bucetas xoxota xereca ppk piroca
cuzao cuzinho cu arrombado arrombada viado viadinho viadao otario otaria babaca imbecil retardado
retardada mongoloide vagabundo vagabunda vadia corno corna cornudo chifrudo prostituta meretriz
crioulo sapatao traveco bichona estuprador estupradora pedofilo pedofila
`.split(/\s+/).filter(Boolean));

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's' };

function semAcento(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

// "puuuta" -> "puta", "caralho" -> "caralho", "porra" -> "pora"
function colapsar(s) {
  return s.replace(/(.)\1+/g, '$1');
}

const NOMES_COLAPSADOS = new Set([...NOMES].map(colapsar));
const PALAVROES_COLAPSADOS = new Set([...PALAVROES].map(colapsar));

// Texto -> lista de palavras normalizadas (minúsculas, sem acento, leet destrocado)
function palavrasNormalizadas(texto) {
  const base = semAcento(texto.toLowerCase());
  let tokens = base.split(/[^a-z0-9@$]+/).filter(Boolean).map((t) => {
    if (!/[a-z]/.test(t)) return t;
    return t.replace(/[0-9@$]/g, (c) => LEET[c] || c);
  });

  // junta letras separadas: "p u t a" ou "p.u.t.a" -> "puta"
  const juntos = [];
  let corrida = [];
  const fecharCorrida = () => {
    if (corrida.length >= 3) juntos.push(corrida.join(''));
    corrida = [];
  };
  for (const t of tokens) {
    if (t.length === 1 && /[a-z]/.test(t)) corrida.push(t);
    else fecharCorrida();
  }
  fecharCorrida();

  return tokens.concat(juntos);
}

// Palavra que parece digitada ao acaso (ex.: "jpbwyw", "qynovx") — é o que os
// robôs de teste e os spammers mandam. Palavra de verdade tem vogais.
function palavraAleatoria(p) {
  const w = colapsar(semAcento(String(p).toLowerCase()).replace(/[^a-z]/g, ''));
  if (w.length < 5) return false;
  if (/^(.{1,3})\1+$/.test(w)) return false; // "rsrsrs", "hahaha" etc.
  const vogais = (w.match(/[aeiou]/g) || []).length;
  return vogais / w.length < 0.25 || /[^aeiou]{5,}/.test(w);
}

function contarPalavras(texto) {
  return String(texto || '').split(/\s+/).filter((x) => /[A-Za-zÀ-ÿ0-9]/.test(x)).length;
}

// Usado também na limpeza do admin: tem alguma palavra aleatória?
function ehLixo(texto) {
  return String(texto || '').split(/[^A-Za-zÀ-ÿ]+/).some(palavraAleatoria);
}

function validarTexto(texto) {
  const original = String(texto || '');

  if (ehLixo(original)) {
    return { ok: false, erro: 'Não deu pra entender esse texto. Escreve de um jeito que as pessoas possam ler 😉' };
  }

  // telefone, link, @usuario
  const digitos = (original.match(/\d/g) || []).length;
  if (digitos >= 8 || /https?:|www\.|\.com|\.br\b|(^|\s)@\w/i.test(original)) {
    return { ok: false, erro: 'Não pode colocar telefone, link ou @ aqui.' };
  }

  const palavras = palavrasNormalizadas(original);

  for (const p of palavras) {
    if (PALAVROES_COLAPSADOS.has(colapsar(p))) {
      return { ok: false, erro: 'Opa! Sem palavrão por aqui. Vamos manter o clima bom 😉' };
    }
  }

  for (const p of palavras) {
    if (NOMES_COLAPSADOS.has(colapsar(p))) {
      return { ok: false, erro: 'Não pode citar nome de pessoas. Conta o babado sem dizer quem é 😉' };
    }
  }

  // "seu Fulano", "dona Fulana": título seguido de palavra com inicial maiúscula
  const brutos = original.split(/\s+/);
  for (let i = 0; i < brutos.length - 1; i++) {
    const titulo = semAcento(brutos[i].toLowerCase()).replace(/[^a-z]/g, '');
    if (!TITULOS.has(titulo)) continue;
    // "Nossa Senhora Aparecida" não é pessoa
    if (titulo === 'senhora' && i > 0 && semAcento(brutos[i - 1].toLowerCase()).replace(/[^a-z]/g, '') === 'nossa') continue;
    const proxima = brutos[i + 1].replace(/^[^A-Za-zÀ-ÿ]+/, '');
    if (/^[A-ZÀ-Ý]/.test(proxima)) {
      return { ok: false, erro: 'Não pode citar nome de pessoas. Conta o babado sem dizer quem é 😉' };
    }
  }

  return { ok: true };
}

// --------------------------------------------
// ROTAS
// --------------------------------------------
const REACOES_VALIDAS = ['fogo', 'riso', 'susto'];
const DENUNCIAS_PARA_ESCONDER = 3;
const LIMITE_DENUNCIAS_POR_HORA = 3;
// Fofoca velha perde a graça: depois desse tempo ela some do mural e é
// apagada de vez (com comentários, reações e denúncias).
const DIAS_DE_VIDA = 3;
const LIMITE_POSTS_POR_HORA = 5;
const LIMITE_COMENTARIOS_POR_HORA = 20;

// Limite por IP (robôs trocam de device_id a cada post, mas o IP quase sempre
// é o mesmo). Fica na memória — zera quando o servidor reinicia.
const LIMITE_POSTS_POR_HORA_IP = 8;
const LIMITE_COMENTARIOS_POR_HORA_IP = 30;
const acessosPorIp = new Map();
function ipDe(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || req.ip || 'desconhecido';
}
function limiteIp(tipo, req, max) {
  const chave = tipo + ':' + ipDe(req);
  const agora = Date.now();
  const lista = (acessosPorIp.get(chave) || []).filter((t) => agora - t < 60 * 60 * 1000);
  if (lista.length >= max) { acessosPorIp.set(chave, lista); return false; }
  lista.push(agora);
  acessosPorIp.set(chave, lista);
  return true;
}
setInterval(() => {
  const agora = Date.now();
  for (const [k, v] of acessosPorIp) {
    const nova = v.filter((t) => agora - t < 60 * 60 * 1000);
    if (nova.length) acessosPorIp.set(k, nova); else acessosPorIp.delete(k);
  }
}, 10 * 60 * 1000).unref();

function deviceIdValido(d) {
  return typeof d === 'string' && d.length >= 8 && d.length <= 128;
}

function criarRotasFofocas(pool) {
  const router = express.Router();

  async function criarTabelas() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS fofocas (
        id SERIAL PRIMARY KEY,
        device_id TEXT NOT NULL,
        texto TEXT NOT NULL,
        oculto BOOLEAN NOT NULL DEFAULT false,
        criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS fofocas_comentarios (
        id SERIAL PRIMARY KEY,
        fofoca_id INTEGER NOT NULL REFERENCES fofocas(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL,
        texto TEXT NOT NULL,
        oculto BOOLEAN NOT NULL DEFAULT false,
        criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS fofocas_reacoes (
        fofoca_id INTEGER NOT NULL REFERENCES fofocas(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL,
        tipo TEXT NOT NULL,
        PRIMARY KEY (fofoca_id, device_id)
      );
      CREATE TABLE IF NOT EXISTS fofocas_denuncias (
        tipo TEXT NOT NULL,
        alvo_id INTEGER NOT NULL,
        device_id TEXT NOT NULL,
        motivo TEXT,
        criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (tipo, alvo_id, device_id)
      );
      CREATE INDEX IF NOT EXISTS idx_fofocas_comentarios_fofoca ON fofocas_comentarios (fofoca_id);
      ALTER TABLE fofocas ADD COLUMN IF NOT EXISTS editado_em TIMESTAMPTZ;
      ALTER TABLE fofocas_comentarios ADD COLUMN IF NOT EXISTS editado_em TIMESTAMPTZ;
    `);
  }
  // Apaga de vez o que passou do prazo. Os comentários e reações saem junto
  // (ON DELETE CASCADE); as denúncias não têm vínculo, então limpa à parte.
  async function limparAntigas() {
    const r = await pool.query(
      `DELETE FROM fofocas WHERE criado_em < now() - interval '${DIAS_DE_VIDA} days'`
    );
    await pool.query(
      `DELETE FROM fofocas_denuncias
       WHERE (tipo = 'post' AND alvo_id NOT IN (SELECT id FROM fofocas))
          OR (tipo = 'comentario' AND alvo_id NOT IN (SELECT id FROM fofocas_comentarios))`
    );
    if (r.rowCount > 0) console.log(`Fofocas: ${r.rowCount} fofoca(s) antiga(s) apagada(s).`);
  }

  criarTabelas()
    .then(limparAntigas)
    .catch((err) => console.error('Erro ao criar tabelas/limpar fofocas:', err));
  // e de novo a cada 6 horas enquanto o servidor estiver no ar
  setInterval(
    () => limparAntigas().catch((err) => console.error('Erro ao limpar fofocas antigas:', err)),
    6 * 60 * 60 * 1000
  ).unref();

  // Lista o mural (mais novas primeiro). ?antes=<id> pagina.
  router.get('/fofocas', async (req, res) => {
    const { device_id, antes } = req.query;
    if (!deviceIdValido(device_id)) return res.status(400).json({ erro: 'device_id obrigatório' });

    try {
      const params = [device_id];
      let filtroAntes = '';
      // só mostra o que ainda está dentro do prazo (a limpeza apaga o resto)
      if (antes) {
        params.push(parseInt(antes, 10));
        filtroAntes = `AND f.id < $${params.length}`;
      }
      const result = await pool.query(
        `SELECT f.id, f.texto, f.criado_em,
                (f.editado_em IS NOT NULL) AS editado,
                (f.device_id = $1) AS meu,
                (SELECT COUNT(*) FROM fofocas_comentarios c WHERE c.fofoca_id = f.id AND c.oculto = false)::int AS comentarios,
                (SELECT COUNT(*) FROM fofocas_reacoes r WHERE r.fofoca_id = f.id AND r.tipo = 'fogo')::int AS fogo,
                (SELECT COUNT(*) FROM fofocas_reacoes r WHERE r.fofoca_id = f.id AND r.tipo = 'riso')::int AS riso,
                (SELECT COUNT(*) FROM fofocas_reacoes r WHERE r.fofoca_id = f.id AND r.tipo = 'susto')::int AS susto,
                (SELECT r.tipo FROM fofocas_reacoes r WHERE r.fofoca_id = f.id AND r.device_id = $1) AS minha_reacao
         FROM fofocas f
         WHERE f.oculto = false
           AND f.criado_em > now() - interval '${DIAS_DE_VIDA} days' ${filtroAntes}
         ORDER BY f.id DESC
         LIMIT 20`,
        params
      );
      res.json(result.rows);
    } catch (err) {
      console.error('Erro ao listar fofocas:', err);
      res.status(500).json({ erro: 'Erro no servidor' });
    }
  });

  // Nova fofoca
  router.post('/fofocas', async (req, res) => {
    const { device_id } = req.body || {};
    const texto = String((req.body && req.body.texto) || '').trim();
    if (!deviceIdValido(device_id)) return res.status(400).json({ erro: 'device_id obrigatório' });
    if (texto.length < 5) return res.status(400).json({ erro: 'Escreve um pouquinho mais 😅' });
    if (texto.length > 280) return res.status(400).json({ erro: 'Máximo de 280 letras.' });
    if (contarPalavras(texto) < 2) return res.status(400).json({ erro: 'Escreve pelo menos duas palavras 😅' });
    if (!limiteIp('post', req, LIMITE_POSTS_POR_HORA_IP)) {
      return res.status(429).json({ erro: 'Calma! Muitas postagens seguidas. Tenta de novo daqui a pouco.' });
    }

    const check = validarTexto(texto);
    if (!check.ok) return res.status(400).json({ erro: check.erro });

    try {
      const recentes = await pool.query(
        `SELECT COUNT(*) FROM fofocas WHERE device_id = $1 AND criado_em > now() - interval '1 hour'`,
        [device_id]
      );
      if (parseInt(recentes.rows[0].count, 10) >= LIMITE_POSTS_POR_HORA) {
        return res.status(429).json({ erro: 'Calma! Você já postou bastante. Tenta de novo daqui a pouco.' });
      }
      const result = await pool.query(
        `INSERT INTO fofocas (device_id, texto) VALUES ($1, $2) RETURNING id, texto, criado_em`,
        [device_id, texto]
      );
      res.json({ ...result.rows[0], editado: false, meu: true, comentarios: 0, fogo: 0, riso: 0, susto: 0, minha_reacao: null });
    } catch (err) {
      console.error('Erro ao criar fofoca:', err);
      res.status(500).json({ erro: 'Erro no servidor' });
    }
  });

  // Editar a própria fofoca (passa pelo mesmo filtro de nomes e palavrões).
  // As denúncias que ela já recebeu continuam valendo.
  router.put('/fofocas/:id', async (req, res) => {
    const { device_id } = req.body || {};
    const texto = String((req.body && req.body.texto) || '').trim();
    if (!deviceIdValido(device_id)) return res.status(400).json({ erro: 'device_id obrigatório' });
    if (texto.length < 5) return res.status(400).json({ erro: 'Escreve um pouquinho mais 😅' });
    if (texto.length > 280) return res.status(400).json({ erro: 'Máximo de 280 letras.' });

    const check = validarTexto(texto);
    if (!check.ok) return res.status(400).json({ erro: check.erro });

    try {
      const result = await pool.query(
        `UPDATE fofocas SET texto = $1, editado_em = now()
         WHERE id = $2 AND device_id = $3 AND oculto = false
         RETURNING id, texto`,
        [texto, req.params.id, device_id]
      );
      if (result.rows.length === 0) return res.status(404).json({ erro: 'Não encontrada' });
      res.json({ ...result.rows[0], editado: true });
    } catch (err) {
      console.error('Erro ao editar fofoca:', err);
      res.status(500).json({ erro: 'Erro no servidor' });
    }
  });

  // Editar o próprio comentário
  router.put('/fofocas/comentarios/:id', async (req, res) => {
    const { device_id } = req.body || {};
    const texto = String((req.body && req.body.texto) || '').trim();
    if (!deviceIdValido(device_id)) return res.status(400).json({ erro: 'device_id obrigatório' });
    if (texto.length < 2) return res.status(400).json({ erro: 'Escreve um pouquinho mais 😅' });
    if (texto.length > 200) return res.status(400).json({ erro: 'Máximo de 200 letras.' });

    const check = validarTexto(texto);
    if (!check.ok) return res.status(400).json({ erro: check.erro });

    try {
      const result = await pool.query(
        `UPDATE fofocas_comentarios SET texto = $1, editado_em = now()
         WHERE id = $2 AND device_id = $3 AND oculto = false
         RETURNING id, texto`,
        [texto, req.params.id, device_id]
      );
      if (result.rows.length === 0) return res.status(404).json({ erro: 'Não encontrado' });
      res.json({ ...result.rows[0], editado: true });
    } catch (err) {
      console.error('Erro ao editar comentário:', err);
      res.status(500).json({ erro: 'Erro no servidor' });
    }
  });

  // Apagar a própria fofoca
  router.delete('/fofocas/:id', async (req, res) => {
    const { device_id } = req.query;
    if (!deviceIdValido(device_id)) return res.status(400).json({ erro: 'device_id obrigatório' });
    try {
      const result = await pool.query(
        'DELETE FROM fofocas WHERE id = $1 AND device_id = $2 RETURNING id',
        [req.params.id, device_id]
      );
      if (result.rows.length === 0) return res.status(404).json({ erro: 'Não encontrada' });
      res.json({ ok: true });
    } catch (err) {
      console.error('Erro ao apagar fofoca:', err);
      res.status(500).json({ erro: 'Erro no servidor' });
    }
  });

  // Comentários de uma fofoca (mais antigos primeiro)
  router.get('/fofocas/:id/comentarios', async (req, res) => {
    const { device_id } = req.query;
    if (!deviceIdValido(device_id)) return res.status(400).json({ erro: 'device_id obrigatório' });
    try {
      const result = await pool.query(
        `SELECT id, texto, criado_em, (editado_em IS NOT NULL) AS editado, (device_id = $2) AS meu
         FROM fofocas_comentarios
         WHERE fofoca_id = $1 AND oculto = false
         ORDER BY id ASC
         LIMIT 200`,
        [req.params.id, device_id]
      );
      res.json(result.rows);
    } catch (err) {
      console.error('Erro ao listar comentários:', err);
      res.status(500).json({ erro: 'Erro no servidor' });
    }
  });

  // Novo comentário
  router.post('/fofocas/:id/comentarios', async (req, res) => {
    const { device_id } = req.body || {};
    const texto = String((req.body && req.body.texto) || '').trim();
    if (!deviceIdValido(device_id)) return res.status(400).json({ erro: 'device_id obrigatório' });
    if (texto.length < 2) return res.status(400).json({ erro: 'Escreve um pouquinho mais 😅' });
    if (texto.length > 200) return res.status(400).json({ erro: 'Máximo de 200 letras.' });
    if (!limiteIp('comentario', req, LIMITE_COMENTARIOS_POR_HORA_IP)) {
      return res.status(429).json({ erro: 'Calma! Muitos comentários seguidos. Tenta de novo daqui a pouco.' });
    }

    const check = validarTexto(texto);
    if (!check.ok) return res.status(400).json({ erro: check.erro });

    try {
      const post = await pool.query('SELECT id FROM fofocas WHERE id = $1 AND oculto = false', [req.params.id]);
      if (post.rows.length === 0) return res.status(404).json({ erro: 'Fofoca não encontrada' });

      const recentes = await pool.query(
        `SELECT COUNT(*) FROM fofocas_comentarios WHERE device_id = $1 AND criado_em > now() - interval '1 hour'`,
        [device_id]
      );
      if (parseInt(recentes.rows[0].count, 10) >= LIMITE_COMENTARIOS_POR_HORA) {
        return res.status(429).json({ erro: 'Calma! Muitos comentários seguidos. Tenta de novo daqui a pouco.' });
      }
      const result = await pool.query(
        `INSERT INTO fofocas_comentarios (fofoca_id, device_id, texto) VALUES ($1, $2, $3)
         RETURNING id, texto, criado_em`,
        [req.params.id, device_id, texto]
      );
      res.json({ ...result.rows[0], editado: false, meu: true });
    } catch (err) {
      console.error('Erro ao comentar:', err);
      res.status(500).json({ erro: 'Erro no servidor' });
    }
  });

  // Apagar o próprio comentário
  router.delete('/fofocas/comentarios/:id', async (req, res) => {
    const { device_id } = req.query;
    if (!deviceIdValido(device_id)) return res.status(400).json({ erro: 'device_id obrigatório' });
    try {
      const result = await pool.query(
        'DELETE FROM fofocas_comentarios WHERE id = $1 AND device_id = $2 RETURNING id',
        [req.params.id, device_id]
      );
      if (result.rows.length === 0) return res.status(404).json({ erro: 'Não encontrado' });
      res.json({ ok: true });
    } catch (err) {
      console.error('Erro ao apagar comentário:', err);
      res.status(500).json({ erro: 'Erro no servidor' });
    }
  });

  // Reagir (toca na mesma reação de novo = tira; outra = troca)
  router.post('/fofocas/:id/reagir', async (req, res) => {
    const { device_id, tipo } = req.body || {};
    if (!deviceIdValido(device_id)) return res.status(400).json({ erro: 'device_id obrigatório' });
    if (!REACOES_VALIDAS.includes(tipo)) return res.status(400).json({ erro: 'Reação inválida' });

    try {
      const atual = await pool.query(
        'SELECT tipo FROM fofocas_reacoes WHERE fofoca_id = $1 AND device_id = $2',
        [req.params.id, device_id]
      );
      if (atual.rows.length > 0 && atual.rows[0].tipo === tipo) {
        await pool.query('DELETE FROM fofocas_reacoes WHERE fofoca_id = $1 AND device_id = $2', [req.params.id, device_id]);
      } else {
        await pool.query(
          `INSERT INTO fofocas_reacoes (fofoca_id, device_id, tipo) VALUES ($1, $2, $3)
           ON CONFLICT (fofoca_id, device_id) DO UPDATE SET tipo = EXCLUDED.tipo`,
          [req.params.id, device_id, tipo]
        );
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('Erro ao reagir:', err);
      res.status(500).json({ erro: 'Erro no servidor' });
    }
  });

  // Denunciar (post ou comentário). 3 aparelhos diferentes = some.
  async function denunciar(tipo, req, res) {
    const { device_id, motivo } = req.body || {};
    if (!deviceIdValido(device_id)) return res.status(400).json({ erro: 'device_id obrigatório' });
    const tabela = tipo === 'post' ? 'fofocas' : 'fofocas_comentarios';

    try {
      const alvo = await pool.query(`SELECT id FROM ${tabela} WHERE id = $1`, [req.params.id]);
      if (alvo.rows.length === 0) return res.status(404).json({ erro: 'Não encontrado' });

      // Aparelho que denuncia muita coisa em pouco tempo (ex.: robô de teste
      // do Google clicando em tudo) tem as denúncias ignoradas.
      const recentes = await pool.query(
        `SELECT COUNT(*) FROM fofocas_denuncias WHERE device_id = $1 AND criado_em > now() - interval '1 hour'`,
        [device_id]
      );
      if (parseInt(recentes.rows[0].count, 10) >= LIMITE_DENUNCIAS_POR_HORA) {
        return res.json({ ok: true });
      }

      await pool.query(
        `INSERT INTO fofocas_denuncias (tipo, alvo_id, device_id, motivo) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING`,
        [tipo, req.params.id, device_id, (motivo || 'Não especificado').toString().slice(0, 100)]
      );
      const contagem = await pool.query(
        'SELECT COUNT(*) FROM fofocas_denuncias WHERE tipo = $1 AND alvo_id = $2',
        [tipo, req.params.id]
      );
      const total = parseInt(contagem.rows[0].count, 10);
      if (total >= DENUNCIAS_PARA_ESCONDER) {
        await pool.query(`UPDATE ${tabela} SET oculto = true WHERE id = $1`, [req.params.id]);
        console.log(`Fofocas: ${tipo} ${req.params.id} escondido (${total} denúncias).`);
      }
      res.json({ ok: true });
    } catch (err) {
      console.error('Erro ao denunciar:', err);
      res.status(500).json({ erro: 'Erro no servidor' });
    }
  }

  router.post('/fofocas/:id/denunciar', (req, res) => denunciar('post', req, res));
  router.post('/fofocas/comentarios/:id/denunciar', (req, res) => denunciar('comentario', req, res));

  return router;
}

module.exports = { criarRotasFofocas, validarTexto, ehLixo };
