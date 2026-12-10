// ============================================
// CAÇA-PALAVRAS — desafio online (recorde único, vale para todos).
//  - O servidor cria uma GRADE NOVA a cada tentativa ("Começar") e guarda a hora.
//  - Ao terminar, o app manda onde achou cada palavra; o servidor confere
//    tudo e mede o tempo sozinho (o celular não consegue mexer no tempo).
//  - Ranking Top 5 (menor tempo de cada jogador). O 1º lugar é o recorde.
// Ranking: guarda o melhor tempo de cada jogador (por nome); a página mostra os 5 primeiros.
// Usa só o próprio banco (tabela cacapalavras_ranking, criada sozinha).
// ============================================
const express = require('express');
const crypto = require('crypto');

const N = 15;
const QTD = 14;
const DIRS = [[0,1],[1,0],[1,1],[-1,1],[0,-1],[-1,0],[-1,-1],[1,-1]];
const LETRAS = 'AAAAAEEEEEIIIIOOOOUURRRSSSTTNNLLCCDDMMPPBGFHVJQXZ';
const TEMPO_MINIMO_MS = Number(process.env.CACAPALAVRAS_TEMPO_MINIMO_MS) || 30000;            // 14 palavras em menos de 30 s é impossível para uma pessoa
const VALIDADE_TENTATIVA_MS = 40 * 60 * 1000;

const semAcento = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z]/g, '');

// Palavras do desafio: as categorias de UMA palavra só, as maiores primeiro.
// Sempre as mesmas para todos os jogadores.
function palavrasDoDesafio(categorias) {
  return categorias
    .filter(c => /^[A-Za-zÀ-ÿ]+$/.test(c))
    .filter(c => semAcento(c).length >= 4 && semAcento(c).length <= N)
    .sort((a, b) => semAcento(b).length - semAcento(a).length || a.localeCompare(b, 'pt-BR'))
    .slice(0, QTD);
}

// Grade DIFICIL: palavras que se cruzam (compartilham letras), muitas na diagonal e de
// tras para frente, "iscas" quase iguais as palavras (uma letra trocada) e o resto
// preenchido com as proprias letras das palavras. Cada palavra aparece UMA vez so.
function contar(g, w) {
  let n = 0;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) for (const [dr, dc] of DIRS) {
    const r1 = r + dr * (w.length - 1), c1 = c + dc * (w.length - 1);
    if (r1 < 0 || r1 >= N || c1 < 0 || c1 >= N) continue;
    let ok = true;
    for (let i = 0; i < w.length; i++) if (g[r + dr * i][c + dc * i] !== w[i]) { ok = false; break; }
    if (ok) n++;
  }
  return n;
}

function criarGrade(nomes) {
  const rnd = () => crypto.randomInt(0, 1e9) / 1e9;
  const sortear = arr => arr[Math.floor(rnd() * arr.length)];
  const ws = nomes.map(semAcento).sort((a, b) => b.length - a.length);
  const pool = ws.join('');
  const letraDe = () => pool[Math.floor(rnd() * pool.length)];

  // tenta colocar a palavra no melhor lugar (mais cruzamentos, prefere diagonal)
  function colocar(g, w, { exigeCruzar = false } = {}) {
    let melhor = null, melhorPts = -1;
    for (let k = 0; k < 500; k++) {
      const [dr, dc] = sortear(DIRS);
      const r0 = Math.floor(rnd() * N), c0 = Math.floor(rnd() * N);
      const r1 = r0 + dr * (w.length - 1), c1 = c0 + dc * (w.length - 1);
      if (r1 < 0 || r1 >= N || c1 < 0 || c1 >= N) continue;
      let cruza = 0, cabe = true;
      for (let i = 0; i < w.length; i++) {
        const x = g[r0 + dr * i][c0 + dc * i];
        if (x) { if (x !== w[i]) { cabe = false; break; } cruza++; }
      }
      if (!cabe || (exigeCruzar && cruza === 0)) continue;
      const pts = cruza * 3 + (dr !== 0 && dc !== 0 ? 3 : 0) + rnd() * 2;
      if (pts > melhorPts) { melhorPts = pts; melhor = [r0, c0, dr, dc]; }
    }
    if (!melhor) return false;
    const [r0, c0, dr, dc] = melhor;
    for (let i = 0; i < w.length; i++) g[r0 + dr * i][c0 + dc * i] = w[i];
    return true;
  }

  for (let tentativa = 0; tentativa < 300; tentativa++) {
    const g = Array.from({ length: N }, () => Array(N).fill(''));
    if (!ws.every(w => colocar(g, w))) continue;
    // iscas: palavra com uma letra trocada / cortada, para confundir
    for (const w of ws) {
      if (rnd() < 0.2) continue;
      const pos = 2 + Math.floor(rnd() * (w.length - 3));
      let isca = w.split('');
      isca[pos] = letraDe();
      isca = isca.join('');
      if (rnd() < 0.5) isca = isca.slice(0, Math.max(4, w.length - 1 - Math.floor(rnd() * 3)));
      if (isca !== w) colocar(g, isca);
    }
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (!g[r][c]) g[r][c] = letraDe();
    if (ws.every(w => contar(g, w) === 1)) return g.map(l => l.join(''));
  }
  throw new Error('Nao foi possivel montar a grade');
}

function nomeValido(nomeBruto, validarTexto) {
  const nome = String(nomeBruto || '').replace(/\s+/g, ' ').trim();
  if (nome.length < 2 || nome.length > 16) return { ok: false, erro: 'Digite um nome de 2 a 16 letras.' };
  if (!/^[A-Za-zÀ-ÿ0-9 ._'-]+$/.test(nome)) return { ok: false, erro: 'Use só letras e números no nome.' };
  if (typeof validarTexto === 'function') {
    const v = validarTexto(nome);   // nome de pessoa pode; palavrão não
    if (!v.ok && /palavr/i.test(v.erro || '')) return { ok: false, erro: 'Escolha outro nome 😉' };
  }
  return { ok: true, nome };
}

function criarRotasCacapalavras({ pool, categorias, marca, cores, adminSenha, validarTexto }) {
  const router = express.Router();
  const palavras = palavrasDoDesafio(categorias);
  const tentativas = new Map();   // id -> { grade, palavras, inicio }
  let tabelaPronta = null;

  function garantirTabela() {
    if (!tabelaPronta) {
      tabelaPronta = (async () => {
        const { rows } = await pool.query("SELECT to_regclass('cacapalavras_ranking') AS t");
        const existia = !!(rows[0] && rows[0].t);
        await pool.query(`
          CREATE TABLE IF NOT EXISTS cacapalavras_ranking (
            chave TEXT PRIMARY KEY,
            nome TEXT NOT NULL,
            ms INTEGER NOT NULL,
            criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
          )`);
        if (!existia) {   // 1ª vez: aproveita o recorde antigo (tabela de 1 linha), se houver
          try {
            await pool.query(`INSERT INTO cacapalavras_ranking (chave, nome, ms, criado_em)
              SELECT lower(regexp_replace(nome, '\\s', '', 'g')), nome, ms, criado_em FROM cacapalavras_recorde
              ON CONFLICT (chave) DO NOTHING`);
          } catch (e) { /* tabela antiga nao existe: tudo bem */ }
        }
      })().catch(e => { tabelaPronta = null; throw e; });
    }
    return tabelaPronta;
  }
  async function lerTop5() {
    await garantirTabela();
    const { rows } = await pool.query('SELECT nome, ms FROM cacapalavras_ranking ORDER BY ms ASC, criado_em ASC LIMIT 5');
    return rows;
  }
  const chaveDoNome = nome => String(nome).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, '');
  function limparVelhas() {
    const agora = Date.now();
    for (const [id, t] of tentativas) if (agora - t.inicio > VALIDADE_TENTATIVA_MS) tentativas.delete(id);
    if (tentativas.size > 5000) tentativas.clear();
  }

  // Dados para a página: nome da marca, categorias (jogo normal) e recorde atual.
  router.get('/cacapalavras/info', async (req, res) => {
    try {
      res.json({ marca, cores: cores || null, categorias: categorias.filter(c => /^[A-Za-zÀ-ÿ]+$/.test(c) && semAcento(c).length >= 4 && semAcento(c).length <= 12), recorde: (await lerTop5())[0] || null, top5: await lerTop5() });
    } catch (e) {
      console.error('cacapalavras/info:', e.message);
      res.status(500).json({ erro: 'Erro no servidor.' });
    }
  });

  // "Começar": grade nova + relógio do servidor começa a contar AGORA.
  router.post('/cacapalavras/iniciar', (req, res) => {
    try {
      const v = nomeValido(req.body && req.body.nome, validarTexto);
      if (!v.ok) return res.status(400).json({ erro: v.erro });
      limparVelhas();
      const grade = criarGrade(palavras);
      const id = crypto.randomBytes(12).toString('hex');
      tentativas.set(id, { grade, palavras: palavras.slice(), nome: v.nome, inicio: Date.now() });
      res.json({ id, n: N, grade, palavras });
    } catch (e) {
      console.error('cacapalavras/iniciar:', e.message);
      res.status(500).json({ erro: 'Erro no servidor.' });
    }
  });

  // "Achei tudo": confere cada palavra na grade e mede o tempo.
  router.post('/cacapalavras/finalizar', async (req, res) => {
    try {
      const fim = Date.now();
      const { id, achadas } = req.body || {};
      const t = tentativas.get(String(id));
      if (!t) return res.status(410).json({ erro: 'Essa partida expirou. Toque em Começar de novo.' });
      tentativas.delete(String(id));    // cada grade vale uma vez só
      if (!Array.isArray(achadas)) return res.status(400).json({ erro: 'Dados inválidos.' });
      for (const nome of t.palavras) {
        const w = semAcento(nome);
        const a = achadas.find(x => x && x.w === w);
        if (!a) return res.status(400).json({ erro: 'Faltou palavra.' });
        const [r0, c0, r1, c1] = [a.r0, a.c0, a.r1, a.c1].map(Number);
        if (![r0, c0, r1, c1].every(Number.isInteger)) return res.status(400).json({ erro: 'Dados inválidos.' });
        const dr = Math.sign(r1 - r0), dc = Math.sign(c1 - c0);
        const len = Math.max(Math.abs(r1 - r0), Math.abs(c1 - c0)) + 1;
        const reta = (Math.abs(r1 - r0) === 0 || Math.abs(c1 - c0) === 0 || Math.abs(r1 - r0) === Math.abs(c1 - c0));
        if (!reta || len !== w.length) return res.status(400).json({ erro: 'Palavra inválida.' });
        let txt = '';
        for (let i = 0; i < len; i++) {
          const r = r0 + dr * i, c = c0 + dc * i;
          if (r < 0 || r >= N || c < 0 || c >= N) return res.status(400).json({ erro: 'Palavra inválida.' });
          txt += t.grade[r][c];
        }
        if (txt !== w && txt.split('').reverse().join('') !== w) return res.status(400).json({ erro: 'Palavra inválida.' });
      }
      const ms = fim - t.inicio;
      if (ms < TEMPO_MINIMO_MS) return res.status(400).json({ erro: 'Tempo inválido.' });
      await garantirTabela();
      const chave = chaveDoNome(t.nome);
      const antes = (await lerTop5())[0] || null;
      const gravou = await pool.query(
        `INSERT INTO cacapalavras_ranking (chave, nome, ms) VALUES ($1, $2, $3)
         ON CONFLICT (chave) DO UPDATE SET nome = EXCLUDED.nome, ms = EXCLUDED.ms, criado_em = now()
         WHERE cacapalavras_ranking.ms > EXCLUDED.ms
         RETURNING ms`, [chave, t.nome, ms]);
      const melhorou = gravou.rows.length > 0;
      const meu = (await pool.query('SELECT ms FROM cacapalavras_ranking WHERE chave = $1', [chave])).rows[0];
      const meuMelhor = meu ? meu.ms : ms;
      const acima = (await pool.query('SELECT COUNT(*)::int AS n FROM cacapalavras_ranking WHERE ms < $1 AND chave <> $2', [meuMelhor, chave])).rows[0];
      const posicao = (acima ? acima.n : 0) + 1;       // posicao do MELHOR tempo do jogador
      const top5 = await lerTop5();
      res.json({ ms, melhorou, meuMelhor, posicao, novoRecorde: melhorou && posicao === 1, antes, top5, recorde: top5[0] || null });
    } catch (e) {
      console.error('cacapalavras/finalizar:', e.message);
      res.status(500).json({ erro: 'Erro no servidor.' });
    }
  });

  // Admin: zera o recorde (ex.: depois de testes).
  router.post('/admin/cacapalavras/zerar', async (req, res) => {
    if (!req.body || req.body.senha !== adminSenha()) return res.status(401).json({ erro: 'Senha incorreta.' });
    try {
      await garantirTabela();
      await pool.query('DELETE FROM cacapalavras_ranking');
      res.json({ ok: true });
    } catch (e) {
      console.error('cacapalavras/zerar:', e.message);
      res.status(500).json({ erro: 'Erro no servidor.' });
    }
  });

  // Admin: poe (ou troca) um tempo no ranking, ex.: o recorde do dono pra desafiar os colegas.
  router.post('/admin/cacapalavras/definir', async (req, res) => {
    const b = req.body || {};
    if (b.senha !== adminSenha()) return res.status(401).json({ erro: 'Senha incorreta.' });
    const nome = String(b.nome || '').trim().slice(0, 30), ms = Math.round(Number(b.ms));
    if (!nome || !(ms > 0)) return res.status(400).json({ erro: 'Informe nome e ms.' });
    try {
      await garantirTabela();
      await pool.query(`INSERT INTO cacapalavras_ranking (chave, nome, ms) VALUES ($1, $2, $3)
        ON CONFLICT (chave) DO UPDATE SET nome = EXCLUDED.nome, ms = EXCLUDED.ms, criado_em = now()`, [chaveDoNome(nome), nome, ms]);
      res.json({ ok: true });
    } catch (e) { console.error('cacapalavras/definir:', e.message); res.status(500).json({ erro: 'Erro no servidor.' }); }
  });
  // Admin: remove um jogador do ranking pelo nome.
  router.post('/admin/cacapalavras/remover', async (req, res) => {
    const b = req.body || {};
    if (b.senha !== adminSenha()) return res.status(401).json({ erro: 'Senha incorreta.' });
    try {
      await garantirTabela();
      const r = await pool.query('DELETE FROM cacapalavras_ranking WHERE chave = $1', [chaveDoNome(String(b.nome || ''))]);
      res.json({ ok: true, removidos: r.rowCount });
    } catch (e) { console.error('cacapalavras/remover:', e.message); res.status(500).json({ erro: 'Erro no servidor.' }); }
  });

  return router;
}

module.exports = { criarRotasCacapalavras, palavrasDoDesafio, criarGrade };
