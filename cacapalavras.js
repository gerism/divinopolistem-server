// ============================================
// CAÇA-PALAVRAS — desafio online (recorde único, vale para todos).
//  - O servidor cria uma GRADE NOVA a cada tentativa ("Começar") e guarda a hora.
//  - Ao terminar, o app manda onde achou cada palavra; o servidor confere
//    tudo e mede o tempo sozinho (o celular não consegue mexer no tempo).
//  - Só existe 1 recorde (o menor tempo). Quem passar vira o recordista.
// Usa só o próprio banco (tabela cacapalavras_recorde, criada sozinha).
// ============================================
const express = require('express');
const crypto = require('crypto');

const N = 15;
const QTD = 14;
const DIRS = [[0,1],[1,0],[1,1],[-1,1],[0,-1],[-1,0],[-1,-1],[1,-1]];
const LETRAS = 'AAAAAEEEEEIIIIOOOOUURRRSSSTTNNLLCCDDMMPPBGFHVJQXZ';
const TEMPO_MINIMO_MS = 10000;            // mais rápido que isso é impossível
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

function criarGrade(nomes) {
  const rnd = () => crypto.randomInt(0, 1e9) / 1e9;
  const sortear = arr => arr[Math.floor(rnd() * arr.length)];
  const ordenadas = nomes.slice().sort((a, b) => semAcento(b).length - semAcento(a).length);
  for (let tentativa = 0; tentativa < 80; tentativa++) {
    const g = Array.from({ length: N }, () => Array(N).fill(''));
    let falhou = false;
    for (const nome of ordenadas) {
      const w = semAcento(nome);
      let ok = false;
      for (let k = 0; k < 400 && !ok; k++) {
        const [dr, dc] = sortear(DIRS);
        const r0 = Math.floor(rnd() * N), c0 = Math.floor(rnd() * N);
        const r1 = r0 + dr * (w.length - 1), c1 = c0 + dc * (w.length - 1);
        if (r1 < 0 || r1 >= N || c1 < 0 || c1 >= N) continue;
        let cabe = true;
        for (let i = 0; i < w.length; i++) { const x = g[r0 + dr * i][c0 + dc * i]; if (x && x !== w[i]) { cabe = false; break; } }
        if (!cabe) continue;
        for (let i = 0; i < w.length; i++) g[r0 + dr * i][c0 + dc * i] = w[i];
        ok = true;
      }
      if (!ok) { falhou = true; break; }
    }
    if (falhou) continue;
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (!g[r][c]) g[r][c] = sortear(LETRAS);
    return g.map(l => l.join(''));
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
      tabelaPronta = pool.query(`
        CREATE TABLE IF NOT EXISTS cacapalavras_recorde (
          id INTEGER PRIMARY KEY DEFAULT 1,
          nome TEXT NOT NULL,
          ms INTEGER NOT NULL,
          criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
        )`).catch(e => { tabelaPronta = null; throw e; });
    }
    return tabelaPronta;
  }
  async function lerRecorde() {
    await garantirTabela();
    const { rows } = await pool.query('SELECT nome, ms FROM cacapalavras_recorde WHERE id = 1');
    return rows[0] || null;
  }
  function limparVelhas() {
    const agora = Date.now();
    for (const [id, t] of tentativas) if (agora - t.inicio > VALIDADE_TENTATIVA_MS) tentativas.delete(id);
    if (tentativas.size > 5000) tentativas.clear();
  }

  // Dados para a página: nome da marca, categorias (jogo normal) e recorde atual.
  router.get('/cacapalavras/info', async (req, res) => {
    try {
      res.json({ marca, cores: cores || null, categorias: categorias.filter(c => /^[A-Za-zÀ-ÿ]+$/.test(c) && semAcento(c).length >= 4 && semAcento(c).length <= 12), recorde: await lerRecorde() });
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
        if (txt !== w) return res.status(400).json({ erro: 'Palavra inválida.' });
      }
      const ms = fim - t.inicio;
      if (ms < TEMPO_MINIMO_MS) return res.status(400).json({ erro: 'Tempo inválido.' });
      await garantirTabela();
      const antes = await lerRecorde();
      const gravou = await pool.query(
        `INSERT INTO cacapalavras_recorde (id, nome, ms) VALUES (1, $1, $2)
         ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome, ms = EXCLUDED.ms, criado_em = now()
         WHERE cacapalavras_recorde.ms > EXCLUDED.ms
         RETURNING nome, ms`, [t.nome, ms]);
      const novoRecorde = gravou.rows.length > 0;
      res.json({ ms, novoRecorde, antes, recorde: novoRecorde ? gravou.rows[0] : antes });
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
      await pool.query('DELETE FROM cacapalavras_recorde WHERE id = 1');
      res.json({ ok: true });
    } catch (e) {
      console.error('cacapalavras/zerar:', e.message);
      res.status(500).json({ erro: 'Erro no servidor.' });
    }
  });

  return router;
}

module.exports = { criarRotasCacapalavras, palavrasDoDesafio, criarGrade };
