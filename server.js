require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const cloudinary = require('cloudinary').v2;
const multer = require('multer');
const { google } = require('googleapis');
const crypto = require('crypto');

// Base do site, usada pra montar os links de convite dos anúncios.
const SITE_BASE = 'https://divinopolistem-server-production.up.railway.app';

const app = express();
app.use(cors());
app.use(express.json());

// ============================================
// FOTO PADRAO: perfil sem foto aparece com o icone do DivinopolisTem.
// O app publicado usa um avatar embutido (do ClaudioTem), entao o servidor
// devolve a URL do avatar certo quando foto_url esta vazio. Na gravacao
// (POST/PUT), se voltar essa URL, ela vira null de novo (nao fica salva).
// ============================================
const RE_FOTO_PADRAO = /\/avatar-placeholder\.png(\?.*)?$/;
function urlFotoPadrao(req) {
  return `https://${req.get('host')}/avatar-placeholder.png`;
}
function aplicarFotoPadrao(valor, url) {
  if (Array.isArray(valor)) return valor.map(v => aplicarFotoPadrao(v, url));
  if (valor && typeof valor === 'object' && 'foto_url' in valor && 'categoria' in valor && !valor.foto_url) {
    return { ...valor, foto_url: url };
  }
  return valor;
}
app.use('/prestadores', (req, res, next) => {
  if ((req.method === 'POST' || req.method === 'PUT') && req.body && typeof req.body.foto_url === 'string'
      && RE_FOTO_PADRAO.test(req.body.foto_url)) {
    req.body.foto_url = null;
  }
  if (req.method === 'GET') {
    const jsonOriginal = res.json.bind(res);
    res.json = (corpo) => jsonOriginal(aplicarFotoPadrao(corpo, urlFotoPadrao(req)));
  }
  next();
});

// ============================================
// GALERIA: limite por categoria + limpeza de fotos que sairam de uso
// (Supermercado pode ter mais fotos, de promocao). Quando uma foto some de
// um perfil (foi removida, trocada ou o perfil foi excluido), ela e apagada
// do Cloudinary, mas SO se nenhum outro perfil/anuncio estiver usando.
// ============================================
const LIMITE_GALERIA_PADRAO = 6;
const LIMITE_GALERIA_SUPERMERCADO = 20;
function limiteGaleriaDaCategoria(cat) {
  const c = String(cat || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return c.includes('supermercado') ? LIMITE_GALERIA_SUPERMERCADO : LIMITE_GALERIA_PADRAO;
}
function publicIdCloudinary(url) {
  try {
    const nuvem = process.env.CLOUDINARY_CLOUD_NAME;
    const base = `https://res.cloudinary.com/${nuvem}/image/upload/`;
    const u = String(url || '');
    if (!nuvem || !u.startsWith(base)) return null;
    let resto = u.slice(base.length).split('?')[0];
    resto = resto.replace(/^v\d+\//, '').replace(/\.[a-zA-Z0-9]+$/, '');
    return resto.startsWith('divinopolistem/') ? resto : null; // so mexe na pasta do app
  } catch (e) {
    return null;
  }
}
async function imagemEmUso(url) {
  const r = await pool.query(
    `SELECT 1 FROM prestadores WHERE foto_url = $1 OR $1 = ANY(galeria)
     UNION ALL
     SELECT 1 FROM anuncios WHERE imagem_url = $1
     LIMIT 1`,
    [url]
  );
  return r.rows.length > 0;
}
async function apagarImagemSeOrfa(url) {
  const id = publicIdCloudinary(url);
  if (!id) return false;
  if (await imagemEmUso(url)) return false;
  await cloudinary.uploader.destroy(id, { resource_type: 'image', invalidate: true });
  console.log('Imagem orfa apagada do Cloudinary:', id);
  return true;
}

// O app chama esta rota ao remover uma foto. So apaga se a foto estiver orfa.
app.post('/upload/excluir', async (req, res) => {
  try {
    const apagada = await apagarImagemSeOrfa(req.body && req.body.url);
    res.json({ apagada });
  } catch (err) {
    console.error('Erro em /upload/excluir:', err.message);
    res.json({ apagada: false });
  }
});

// Antes de criar/editar/excluir perfil: valida o limite da galeria e guarda
// as fotos de antes; depois da resposta, apaga as que sairam de uso.
app.use(async (req, res, next) => {
  try {
    const ehPerfil = req.path.match(/^\/prestadores\/(\d+)$/);
    const criando = req.method === 'POST' && req.path === '/prestadores';
    const editando = req.method === 'PUT' && ehPerfil;
    if (criando || editando) {
      const g = req.body && req.body.galeria;
      const limite = limiteGaleriaDaCategoria(req.body && req.body.categoria);
      if (Array.isArray(g) && g.length > limite) {
        return res.status(400).json({ erro: `Essa categoria permite no maximo ${limite} fotos na galeria.` });
      }
    }
    if ((editando || (req.method === 'DELETE' && ehPerfil)) && ehPerfil) {
      const antes = await pool.query('SELECT foto_url, galeria FROM prestadores WHERE id = $1', [ehPerfil[1]]);
      const velho = antes.rows[0];
      if (velho) {
        res.on('finish', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) return;
          const urls = [...new Set([velho.foto_url, ...(velho.galeria || [])].filter(Boolean))];
          urls.forEach(u => apagarImagemSeOrfa(u).catch(e => console.error('Erro ao apagar imagem orfa:', e.message)));
        });
      }
    }
  } catch (e) {
    console.error('Middleware da galeria:', e.message);
  }
  next();
});

// Site aberto/fechado: enquanto o app esta em teste na Play Store, o site fica
// fechado e as paginas mostram "em breve". A API (usada pelo app), o admin e
// as paginas legais continuam funcionando. O dono abre/fecha pelo painel admin
// (aba Anuncios); o valor fica na tabela configuracoes (chave 'site_aberto').
const PAGINAS_SEMPRE_ABERTAS = new Set([
  '/admin.html', '/privacidade.html', '/exclusao-dados.html', '/seguranca-infantil.html', '/em-breve.html',
]);
let siteAbertoCache = { valor: false, em: 0 };
async function siteEstaAberto() {
  if (Date.now() - siteAbertoCache.em < 5000) return siteAbertoCache.valor;
  try {
    const { rows } = await pool.query(`SELECT valor FROM configuracoes WHERE chave = 'site_aberto'`);
    siteAbertoCache = { valor: rows.length > 0 && rows[0].valor === '1', em: Date.now() };
  } catch (err) {
    console.error('Erro ao ler site_aberto:', err.message);
    siteAbertoCache.em = Date.now();
  }
  return siteAbertoCache.valor;
}
app.use(async (req, res, next) => {
  if (req.method !== 'GET') return next();
  const caminho = req.path;
  const ehPagina = caminho === '/' || caminho.endsWith('.html');
  if (!ehPagina || PAGINAS_SEMPRE_ABERTAS.has(caminho)) return next();
  if ((caminho === '/cacapalavras.html' || caminho === '/memoria.html') && req.query.app === '1') return next();   // jogo aberto de dentro do app
  if (await siteEstaAberto()) return next();
  return res.status(200).sendFile(require('path').join(__dirname, 'public', 'em-breve.html'));
});
app.get('/config/site-status', async (req, res) => {
  res.json({ aberto: await siteEstaAberto() });
});
app.post('/admin/config/site-aberto', async (req, res) => {
  const { senha, aberto } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  const valor = aberto ? '1' : '0';
  try {
    await pool.query(
      `INSERT INTO configuracoes (chave, valor) VALUES ('site_aberto', $1)
       ON CONFLICT (chave) DO UPDATE SET valor = $1`,
      [valor]
    );
    siteAbertoCache = { valor: valor === '1', em: Date.now() };
    res.json({ aberto: valor === '1' });
  } catch (err) {
    console.error('Erro ao salvar site_aberto:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});
app.use(express.static(require('path').join(__dirname, 'public')));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// Banco novo: cria as tabelas/colunas ANTES de qualquer outra consulta. Todas
// as consultas do servidor esperam o esquema ficar pronto (só na partida).
const consultaBruta = pool.query.bind(pool);
const esquemaPronto = require('./esquema').garantirEsquema({ query: consultaBruta });
pool.query = (...args) => esquemaPronto.then(() => consultaBruta(...args));

// Autenticação com a Google Play Developer API, usada pra validar de
// verdade as compras de assinatura feitas via Google Play Billing (em vez
// de confiar cegamente no purchaseToken que o app manda). As credenciais
// vêm de uma variável de ambiente (GOOGLE_SERVICE_ACCOUNT_JSON, o
// conteúdo inteiro do arquivo JSON da service account, numa linha só) —
// não do arquivo em disco, porque o Railway não tem acesso a esse arquivo.
const ANDROID_PACKAGE_NAME = 'com.divinopolistem';

// Cada perfil de uma pessoa ocupa uma "vaga" (1, 2 ou 3), e cada vaga tem o
// seu próprio produto de assinatura no Google Play.
const MAX_PERFIS = 3;
const SKU_BASE = 'assinatura_mensal_divinopolistem';
function skuDaVaga(vaga) {
  return vaga <= 1 ? SKU_BASE : `${SKU_BASE}_${vaga}`;
}
let androidPublisherClient = null;

function getAndroidPublisher() {
  if (androidPublisherClient) return androidPublisherClient;
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON não configurado');
  }
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/androidpublisher'],
  });
  androidPublisherClient = google.androidpublisher({ version: 'v3', auth });
  return androidPublisherClient;
}

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const upload = multer({ storage: multer.memoryStorage() });

// Categorias que mostram o selo "Aberto agora / Fechado" — comércio com
// horário fixo, onde essa informação é útil de verdade. Se um dia quiser
// liberar pra mais categorias, é só adicionar nessa lista.
const CATEGORIAS_COM_HORARIO = ['Farmácia', 'Posto de Combustíveis', 'Supermercado'];

// Calcula se está aberto AGORA, com base no horario_estruturado salvo
// (um objeto por dia da semana, com aberto:true/false e um intervalo
// abre/fecha em formato "HH:MM"). Usa o horário de Brasília, já que o
// servidor no Railway roda em UTC.
// Aceita "7", "07", "7h", "7hs", "7:30", "07:30", "7h30"
function paraMinutosHorario(txt) {
  const m = String(txt || '').trim().match(/^(\d{1,2})(?:\s*(?:[:h]|hs)\s*(\d{2})?)?\s*(?:hs?)?$/i);
  if (!m) return NaN;
  const h = Number(m[1]), mi = Number(m[2] || 0);
  if (h > 24 || mi > 59) return NaN;
  return h * 60 + mi;
}

function calcularAbertoAgora(horarioEstruturado) {
  if (!horarioEstruturado) return null;

  const agora = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' })
  );
  const dias = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
  const diaHoje = dias[agora.getDay()];
  const config = horarioEstruturado[diaHoje];

  if (!config || !config.aberto || !config.abre || !config.fecha) return false;

  const minutosAgora = agora.getHours() * 60 + agora.getMinutes();
  const minutosAbre = paraMinutosHorario(config.abre);
  const minutosFecha = paraMinutosHorario(config.fecha);
  if (isNaN(minutosAbre) || isNaN(minutosFecha)) return false;
  // vira a meia-noite (ex.: 18:00 as 02:00)
  if (minutosFecha <= minutosAbre) return minutosAgora >= minutosAbre || minutosAgora < minutosFecha;
  return minutosAgora >= minutosAbre && minutosAgora < minutosFecha;
}

// Acrescenta o campo aberto_agora num prestador (ou lista de prestadores),
// só pras categorias que usam esse selo.
function comStatusAberto(prestador) {
  if (!CATEGORIAS_COM_HORARIO.includes(prestador.categoria)) {
    return { ...prestador, aberto_agora: null };
  }
  return { ...prestador, aberto_agora: calcularAbertoAgora(prestador.horario_estruturado) };
}

// Espelha a lista em src/constants/categorias.ts do app — se adicionar uma
// categoria lá, adiciona aqui também.
const CATEGORIAS_VALIDAS = [
  'Academia', 'Açougue', 'Advocacia', 'Autopeças e Pneus', 'Bar', 'Barbeiro', 'Cabeleireiro',
  'Chaveiro', 'Clínica', 'Confeitaria', 'Contabilidade', 'Costureira',
  'Dentista', 'Depósito de Gás', 'Diarista', 'Eletricista', 'Encanador', 'Engenheiro', 'Estúdio de Beleza', 'Eventos e Festas',
  'Farmácia', 'Fotógrafo', 'Frete e Mudança', 'Fundições',
  'Funilaria e Lanternagem', 'Jardineiro', 'Lanchonete', 'Lava Jato',
  'Loja', 'Manicure', 'Marceneiro', 'Martelinho de Ouro', 'Material de Construção', 'Mecânico', 'Motos', 'Música e Bandas',
  'Oficina Mecânica', 'Padaria', 'Pedreiro', 'Personal Trainer', 'Pet Shop e Veterinário', 'Pintor',
  'Posto de Combustíveis', 'Professor Particular', 'Refrigeração',
  'Restaurante', 'Salão de Festas e Chácaras', 'Saúde', 'Serralheria', 'Supermercado', 'Táxi',
  'Técnico de Informática', 'Tecnologia', 'Transporte', 'Uber', 'Outro',
];

// Aceita as categorias da lista fixa OU um texto livre (usado quando a
// pessoa escolhe "Outro" e digita a própria profissão) — só recusa se
// vier vazio, muito curto ou muito longo.
function categoriaValida(categoria) {
  if (!categoria) return false;
  if (CATEGORIAS_VALIDAS.includes(categoria)) return true;
  const limpo = categoria.trim();
  return limpo.length >= 2 && limpo.length <= 40;
}

const enviarParaCloudinary = (buffer) => {
  return new Promise((resolve, reject) => {
    console.log('Iniciando upload pro Cloudinary, tamanho:', buffer.length, 'bytes');

    const timeoutId = setTimeout(() => {
      reject(new Error('Timeout: Cloudinary não respondeu em 20 segundos'));
    }, 20000);

    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'divinopolistem',
        resource_type: 'image',
        timeout: 20000,
      },
      (err, result) => {
        clearTimeout(timeoutId);
        if (err) {
          console.error('Cloudinary retornou erro:', err);
          reject(err);
        } else {
          console.log('Upload concluído:', result.secure_url);
          resolve(result);
        }
      }
    );
    stream.end(buffer);
  });
};

// Autocomplete de categoria
app.get('/categorias', async (req, res) => {
  const { q } = req.query;
  try {
    const result = await pool.query(
      `SELECT categoria, COUNT(*) as total
       FROM prestadores
       WHERE ativo = true AND categoria ILIKE $1
       GROUP BY categoria
       ORDER BY total DESC
       LIMIT 8`,
      [`%${q || ''}%`]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao buscar categorias' });
  }
});

// ============================================
// SUGESTÕES DE BUSCA — categorias e perfis enquanto a pessoa digita
// ============================================
// Palavras que levam a cada categoria (sem acento, minúsculas), pra achar
// "chuveiro" => Eletricista mesmo que ninguém tenha escrito isso no perfil.
const PALAVRAS_DA_CATEGORIA = {
  'Academia': ['musculacao', 'treino', 'malhar', 'ginastica', 'fitness', 'crossfit', 'pilates'],
  'Açougue': ['carne', 'churrasco', 'frango', 'linguica', 'picanha', 'boi', 'porco'],
  'Advocacia': ['advogado', 'advogada', 'processo', 'justica', 'divorcio', 'inventario', 'trabalhista', 'direito'],
  'Bar': ['cerveja', 'petisco', 'boteco', 'bebida', 'drink', 'lanchonete'],
  'Barbeiro': ['barba', 'corte masculino', 'cabelo masculino', 'degrade', 'barbearia'],
  'Cabeleireiro': ['cabelo', 'corte', 'escova', 'tintura', 'progressiva', 'salao', 'coloracao', 'luzes'],
  'Chaveiro': ['chave', 'copia de chave', 'fechadura', 'cadeado', 'abrir porta', 'tetra', 'cofre'],
  'Confeitaria': ['bolo', 'doce', 'docinho', 'torta', 'brigadeiro', 'salgado', 'festa', 'cupcake', 'brownie'],
  'Costureira': ['costura', 'conserto de roupa', 'bainha', 'barra', 'ajuste', 'vestido', 'cortina', 'zíper', 'ziper'],
  'Dentista': ['dente', 'dentes', 'aparelho', 'canal', 'ortodontia', 'limpeza dental', 'odontologia', 'siso', 'clareamento'],
  'Diarista': ['faxina', 'limpeza', 'faxineira', 'domestica', 'passar roupa', 'lavar roupa', 'empregada'],
  'Eletricista': ['chuveiro', 'tomada', 'fiacao', 'disjuntor', 'lampada', 'curto', 'energia', 'luz', 'quadro de luz', 'ventilador', 'interruptor', 'fio', 'instalacao eletrica'],
  'Encanador': ['vazamento', 'cano', 'torneira', 'caixa dagua', 'caixa d agua', 'esgoto', 'entupimento', 'desentupir', 'registro', 'agua', 'hidraulica', 'privada', 'vaso sanitario', 'pia'],
  'Engenheiro': ['engenheiro', 'projeto', 'planta', 'laudo', 'art', 'obra', 'construcao', 'reforma', 'alvara', 'habite-se', 'estrutura', 'calculo estrutural'],
  'Autopeças e Pneus': ['peca', 'pecas', 'autopecas', 'pneu', 'pneus', 'bateria de carro', 'amortecedor', 'freio', 'filtro', 'oleo', 'roda', 'alinhamento', 'balanceamento'],
  'Eventos e Festas': ['festa', 'evento', 'buffet', 'decoracao', 'aniversario', 'casamento', 'formatura', 'salgadinho', 'som e iluminacao', 'aluguel de mesas', 'cadeiras', 'pula pula', 'cerimonial'],
  'Material de Construção': ['material de construcao', 'cimento', 'tijolo', 'areia', 'telha', 'piso', 'argamassa', 'ferragem', 'tinta', 'brita', 'construcao'],
  'Motos': ['moto', 'motos', 'motocicleta', 'capacete', 'pneu de moto', 'peca de moto', 'oficina de moto', 'mototaxi'],
  'Música e Bandas': ['musica', 'musico', 'cantor', 'cantora', 'banda', 'show', 'violao', 'dj', 'sanfona', 'sertanejo', 'barzinho', 'ao vivo', 'animacao', 'teclado', 'bateria', 'guitarra'],
  'Pet Shop e Veterinário': ['pet', 'petshop', 'cachorro', 'gato', 'racao', 'veterinario', 'banho e tosa', 'tosa', 'animal'],
  'Salão de Festas e Chácaras': ['salao de festa', 'chacara', 'espaco para festa', 'espaco de eventos', 'sitio', 'churrasqueira', 'area de lazer', 'aluguel de espaco'],
  'Estúdio de Beleza': ['unha', 'sobrancelha', 'maquiagem', 'depilacao', 'cilios', 'design', 'estetica', 'limpeza de pele'],
  'Farmácia': ['remedio', 'medicamento', 'drogaria', 'vacina', 'receita'],
  'Fotógrafo': ['foto', 'fotografia', 'ensaio', 'casamento', 'filmagem', 'video', 'book', 'aniversario'],
  'Frete e Mudança': ['frete', 'mudanca', 'carreto', 'caminhao', 'transporte de moveis', 'carga', 'caminhonete'],
  'Fundições': ['fundicao', 'aluminio', 'ferro fundido', 'bronze', 'peca fundida'],
  'Jardineiro': ['jardim', 'grama', 'poda', 'planta', 'capinar', 'roçada', 'rocada', 'paisagismo', 'arvore', 'cortar grama'],
  'Loja': ['comprar', 'roupa', 'sapato', 'presente', 'variedades', 'material'],
  'Manicure': ['unha', 'unhas', 'esmalte', 'pedicure', 'gel', 'alongamento', 'mao', 'pe'],
  'Marceneiro': ['madeira', 'movel', 'moveis', 'armario', 'guarda roupa', 'sob medida', 'porta', 'cozinha planejada', 'mesa'],
  'Mecânico': ['carro', 'motor', 'freio', 'oleo', 'suspensao', 'moto', 'revisao', 'pneu', 'embreagem', 'bateria', 'oficina', 'alinhamento'],
  'Padaria': ['pao', 'paes', 'bolo', 'salgado', 'cafe da manha', 'lanche', 'broa'],
  'Pedreiro': ['obra', 'reforma', 'construcao', 'laje', 'reboco', 'tijolo', 'piso', 'azulejo', 'muro', 'alvenaria', 'telhado', 'ceramica'],
  'Personal Trainer': ['personal', 'treino', 'emagrecer', 'emagrecimento', 'condicionamento', 'treinador'],
  'Pintor': ['pintura', 'tinta', 'parede', 'textura', 'grafiato', 'massa corrida', 'pintar', 'verniz'],
  'Posto de Combustíveis': ['gasolina', 'etanol', 'diesel', 'combustivel', 'abastecer', 'posto', 'gnv'],
  'Professor Particular': ['aula', 'reforco', 'professora', 'matematica', 'ingles', 'explicacao', 'escola', 'vestibular', 'enem', 'tarefa'],
  'Refrigeração': ['geladeira', 'ar condicionado', 'ar-condicionado', 'freezer', 'camara fria', 'split', 'refrigerador', 'climatizacao'],
  'Serralheria': ['portao', 'grade', 'solda', 'ferro', 'estrutura metalica', 'corrimao', 'janela de ferro', 'serralheiro'],
  'Supermercado': ['mercado', 'compras', 'feira', 'mercearia', 'hortifruti', 'atacado'],
  'Táxi': ['taxi', 'corrida', 'taxista'],
  'Técnico de Informática': ['computador', 'notebook', 'celular', 'formatar', 'formatacao', 'virus', 'wifi', 'internet', 'impressora', 'tela', 'pc', 'conserto de celular'],
  'Tecnologia': ['sistema', 'app', 'site', 'software', 'programacao', 'desenvolvimento', 'aplicativo', 'tv box'],
  'Transporte': ['viagem', 'van', 'onibus', 'excursao', 'transporte escolar', 'fretamento', 'passageiros'],
  'Uber': ['motorista', 'carro de aplicativo', 'corrida', 'viagem'],
};
function semAcentoMin(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

app.get('/busca-sugestoes', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 40);
  const qn = semAcentoMin(q);
  if (qn.length < 2) return res.json({ categorias: [], perfis: [] });
  const like = '%' + qn.replace(/[\\%_]/g, c => '\\' + c) + '%';
  const visivel = `ativo = true AND sinalizado = false AND assinatura_status != 'vencido' AND (assinatura_vence_em IS NULL OR assinatura_vence_em >= NOW())`;
  try {
    // quantos prestadores visiveis existem em cada categoria
    const tot = await pool.query(`SELECT categoria, COUNT(*)::int AS n FROM prestadores WHERE ${visivel} GROUP BY categoria`);
    const totais = {};
    for (const r of tot.rows) totais[r.categoria] = r.n;

    // 1) categorias oficiais: pelo nome ou por uma palavra ligada a ela
    const achadas = new Map(); // nome -> palavra que bateu (ou null)
    for (const cat of CATEGORIAS_VALIDAS) {
      if (cat === 'Outro') continue;
      if (semAcentoMin(cat).includes(qn)) { achadas.set(cat, null); continue; }
      const palavras = PALAVRAS_DA_CATEGORIA[cat] || [];
      const bateu = palavras.find(p => { const pn = semAcentoMin(p); return pn.startsWith(qn) || (qn.length >= 3 && pn.includes(qn)); });
      if (bateu) achadas.set(cat, bateu);
    }

    // 2) perfis: pelo nome, pela descricao ou pela categoria digitada
    const pf = await pool.query(
      `SELECT id, nome, categoria, bairro, foto_url,
              CASE WHEN unaccent(lower(nome)) LIKE $1 THEN 'nome'
                   WHEN unaccent(lower(categoria)) LIKE $1 THEN 'categoria'
                   ELSE 'descricao' END AS achou
       FROM prestadores
       WHERE ${visivel}
         AND (unaccent(lower(nome)) LIKE $1 OR unaccent(lower(COALESCE(descricao, ''))) LIKE $1 OR unaccent(lower(categoria)) LIKE $1)
       ORDER BY (unaccent(lower(nome)) LIKE $1) DESC, unaccent(nome) ASC
       LIMIT 30`,
      [like]
    );
    // categorias dos perfis achados pela descricao tambem entram nas sugestoes
    for (const p of pf.rows) {
      if (!achadas.has(p.categoria) && CATEGORIAS_VALIDAS.includes(p.categoria) && p.achou === 'descricao') {
        achadas.set(p.categoria, q);
      }
    }

    const categorias = [...achadas.entries()]
      .map(([nome, motivo]) => ({ nome, motivo, total: totais[nome] || 0 }))
      .filter(c => c.total > 0)
      .sort((a, b) => (a.motivo === null ? 0 : 1) - (b.motivo === null ? 0 : 1) || b.total - a.total)
      .slice(0, 4);
    const perfis = pf.rows.filter(p => p.achou !== 'categoria').slice(0, 5)
      .map(p => ({ id: p.id, nome: p.nome, categoria: p.categoria, bairro: p.bairro, foto_url: p.foto_url, achou: p.achou }));
    const fotoPadrao = urlFotoPadrao(req);
    res.json({ categorias, perfis: perfis.map(p => ({ ...p, foto_url: p.foto_url || fotoPadrao })) });
  } catch (err) {
    console.error('Erro em /busca-sugestoes:', err.message);
    res.json({ categorias: [], perfis: [] });
  }
});

// Busca de prestadores (categoria + bairro) — tolerante a acentos e a
// pequenos erros de digitação, usando unaccent + pg_trgm (similarity).
app.get('/prestadores', async (req, res) => {
  const { categoria, bairro } = req.query;
  const params = [];
  // Esconde da busca quem já venceu a assinatura/trial — usa a DATA
  // direto (não só o campo assinatura_status), porque esse campo só é
  // atualizado quando alguém visita /prestadores/:id/assinatura, então
  // um perfil vencido que ninguém checou ainda continuaria aparecendo
  // se a gente confiasse só no status salvo.
  const cond = [
    'ativo = true',
    `assinatura_status != 'vencido'`,
    `(assinatura_vence_em IS NULL OR assinatura_vence_em >= NOW())`,
  ];

  if (categoria) {
    params.push(categoria);
    const i = params.length;

    if (CATEGORIAS_VALIDAS.includes(categoria)) {
      // Veio de um clique em chip (é uma categoria oficial da lista) —
      // busca só por categoria, sem olhar nome, pra não confundir
      // negócios diferentes que só têm palavras parecidas no nome
      // (ex: "Frete e Mudança" batendo com "Frete BH e região").
      cond.push(`unaccent(categoria) ILIKE '%' || unaccent($${i}) || '%'`);
    } else {
      // Texto livre digitado pela pessoa (não é categoria oficial) —
      // aí sim busca também por nome, com tolerância a erro de digitação.
      cond.push(`(
        unaccent(categoria) ILIKE '%' || unaccent($${i}) || '%'
        OR unaccent(nome) ~* ('\\y' || unaccent($${i}) || '\\y')
        OR similarity(unaccent(nome), unaccent($${i})) > 0.3
      )`);
    }
  }

  if (bairro) {
    params.push(bairro);
    const i = params.length;
    cond.push(`(
      unaccent(bairro) ILIKE '%' || unaccent($${i}) || '%'
      OR similarity(unaccent(bairro), unaccent($${i})) > 0.3
    )`);
  }

  const sql = `SELECT * FROM prestadores WHERE sinalizado = false AND ${cond.join(' AND ')} ORDER BY unaccent(nome) ASC`;

  try {
    const result = await pool.query(sql, params);
    res.json(result.rows.map(comStatusAberto));
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao buscar prestadores' });
  }
});

// Um perfil pode ter varios aparelhos/navegadores ligados (app + site), todos
// confirmados pelo SMS do numero. O aparelho que criou continua em prestadores.device_id;
// os outros ficam nesta tabela.
pool.query(
  `CREATE TABLE IF NOT EXISTS prestador_dispositivos (
     prestador_id INTEGER NOT NULL,
     device_id TEXT NOT NULL,
     criado_em TIMESTAMPTZ DEFAULT NOW(),
     PRIMARY KEY (prestador_id, device_id)
   )`
).catch(err => console.error('Erro ao criar prestador_dispositivos:', err.message));
// Pedaco de SQL: "este aparelho e dono do perfil" (criou ou foi ligado por SMS).
const SQL_DONO = (p) =>
  `(device_id = ${p} OR EXISTS (SELECT 1 FROM prestador_dispositivos pd WHERE pd.prestador_id = prestadores.id AND pd.device_id = ${p}))`;

// Buscar o(s) cadastro(s) do próprio device — precisa vir ANTES de
// '/prestadores/:id', senão o Express confunde "meu" com um ID e a busca
// falha silenciosamente (foi um bug real: o app sempre mostrava
// "+ Cadastre-se" mesmo pra quem já tinha cadastro).
app.get('/prestadores/meu', async (req, res) => {
  const { device_id } = req.query;
  if (!device_id) return res.status(400).json({ erro: 'device_id obrigatório' });

  try {
    const result = await pool.query(
      `SELECT * FROM prestadores WHERE ${SQL_DONO('$1')} AND ativo = true ORDER BY created_at DESC`,
      [device_id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao buscar seu cadastro' });
  }
});

// Busca pública por nome — usada na tela de assinatura, pra quem perdeu
// acesso ao próprio cadastro (device_id) achar o perfil sem saber o
// número. Não exige senha (diferente da busca do admin), mas também não
// devolve dados sensíveis como whatsapp ou status de assinatura — só o
// necessário pra reconhecer qual é o perfil certo antes de escolher.
// Precisa vir ANTES de '/prestadores/:id' pelo mesmo motivo de
// '/prestadores/meu' acima — senão o Express trata "buscar-por-nome"
// como se fosse um :id.
// Reivindica um cadastro existente pra esse navegador/aparelho — usado
// quando a pessoa perdeu o device_id (limpou dados, trocou de navegador,
// cadastrou em aba anônima etc). Confirma que é dona de verdade exigindo
// o mesmo WhatsApp cadastrado, que já foi verificado por SMS no frontend
// antes de chamar essa rota (mesmo padrão de confiança usado no cadastro
// original, que também não reverifica o código de SMS no servidor).
app.post('/prestadores/:id/reivindicar', async (req, res) => {
  const { id } = req.params;
  const { whatsapp, device_id } = req.body;

  if (!whatsapp || !device_id) {
    return res.status(400).json({ erro: 'Dados incompletos.' });
  }

  try {
    const prestador = await pool.query('SELECT whatsapp FROM prestadores WHERE id = $1', [id]);
    if (prestador.rows.length === 0) {
      return res.status(404).json({ erro: 'Cadastro não encontrado.' });
    }

    const whatsappSalvo = (prestador.rows[0].whatsapp || '').replace(/\D/g, '');
    const whatsappInformado = whatsapp.replace(/\D/g, '');
    if (whatsappSalvo !== whatsappInformado) {
      return res.status(403).json({ erro: 'O WhatsApp não corresponde a esse cadastro.' });
    }

    await pool.query('UPDATE prestadores SET device_id = $1 WHERE id = $2', [device_id, id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Erro ao reivindicar cadastro:', err);
    res.status(500).json({ erro: 'Erro no servidor' });
  }
});

// ------------------------------------------
// Cadastro que já existe pro mesmo celular
//
// O app/site confirma o número por SMS (Firebase) e manda o "id_token" do
// Firebase. O servidor confere a assinatura desse token com os certificados
// públicos do Google (sem confiar só no que o navegador diz) e descobre o
// número verificado de verdade. Só então mostra os cadastros desse número.
// ------------------------------------------
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'claudiotem-c8cc2';
let certsGoogleCache = { t: 0, certs: null };

async function certsGoogle() {
  if (certsGoogleCache.certs && Date.now() - certsGoogleCache.t < 3600 * 1000) {
    return certsGoogleCache.certs;
  }
  const r = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
  if (!r.ok) throw new Error('certificados do Google indisponíveis');
  const certs = await r.json();
  certsGoogleCache = { t: Date.now(), certs };
  return certs;
}

// Devolve o celular (só dígitos, sem 55) de um id_token válido do Firebase,
// ou null se o token for falso, vencido ou não for de login por telefone.
async function telefoneDoToken(idToken, certsForcados) {
  try {
    if (!idToken || typeof idToken !== 'string') return null;
    const partes = idToken.split('.');
    if (partes.length !== 3) return null;
    const cabecalho = JSON.parse(Buffer.from(partes[0], 'base64url').toString('utf8'));
    const corpo = JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8'));
    if (cabecalho.alg !== 'RS256') return null;

    const certs = certsForcados || await certsGoogle();
    const pem = certs[cabecalho.kid];
    if (!pem) return null;

    const assinaturaOk = crypto.verify(
      'RSA-SHA256',
      Buffer.from(partes[0] + '.' + partes[1]),
      pem,
      Buffer.from(partes[2], 'base64url')
    );
    if (!assinaturaOk) return null;

    const agora = Math.floor(Date.now() / 1000);
    if (!corpo.exp || corpo.exp < agora) return null;
    if (corpo.aud !== FIREBASE_PROJECT_ID) return null;
    if (corpo.iss !== 'https://securetoken.google.com/' + FIREBASE_PROJECT_ID) return null;
    if (!corpo.sub || !corpo.phone_number) return null;

    let d = String(corpo.phone_number).replace(/\D/g, '');
    if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
    return d || null;
  } catch (e) {
    return null;
  }
}

// Lista os cadastros ligados ao celular verificado + quantas vagas de perfil
// ainda sobram neste aparelho/navegador.
// Antes de mandar SMS: esse numero ja tem cadastro? (so dados que ja sao publicos)
app.post('/prestadores/existe-telefone', async (req, res) => {
  const { whatsapp, device_id } = req.body;
  if (!device_id) return res.status(400).json({ erro: 'device_id obrigatório' });
  const fone = String(whatsapp || '').replace(/\D/g, '').slice(-11);
  if (fone.length < 10) return res.json({ perfis: [], vagas: 0 });
  try {
    const { rows } = await pool.query(
      `SELECT id, nome, categoria, bairro, device_id,
              ${SQL_DONO('$2')} AS dono
       FROM prestadores
       WHERE ativo = true
         AND right(regexp_replace(COALESCE(whatsapp, ''), '\\D', '', 'g'), 11) = $1
       ORDER BY created_at ASC`,
      [fone, device_id]
    );
    const meus = await pool.query(
      `SELECT COUNT(*)::int AS n FROM prestadores WHERE ${SQL_DONO('$1')} AND ativo = true`,
      [device_id]
    );
    res.json({
      perfis: rows.map(r => ({ id: r.id, nome: r.nome, categoria: r.categoria, bairro: r.bairro, seu: r.dono })),
      vagas: Math.max(0, MAX_PERFIS - meus.rows[0].n),
    });
  } catch (err) {
    console.error('Erro existe-telefone:', err);
    res.status(500).json({ erro: 'Erro no servidor' });
  }
});

app.post('/prestadores/por-telefone', async (req, res) => {
  const { id_token, device_id } = req.body;
  if (!device_id) return res.status(400).json({ erro: 'device_id obrigatório' });

  const fone = await telefoneDoToken(id_token);
  if (!fone) return res.status(401).json({ erro: 'Verificação do celular inválida ou expirada.' });

  try {
    const { rows } = await pool.query(
      `SELECT id, nome, categoria, bairro, device_id,
              ${SQL_DONO('$2')} AS dono
       FROM prestadores
       WHERE ativo = true
         AND right(regexp_replace(COALESCE(whatsapp, ''), '\\D', '', 'g'), 11) = $1
       ORDER BY created_at ASC`,
      [fone, device_id]
    );
    const meus = await pool.query(
      `SELECT COUNT(*)::int AS n FROM prestadores WHERE ${SQL_DONO('$1')} AND ativo = true`,
      [device_id]
    );
    res.json({
      perfis: rows.map(r => ({
        id: r.id, nome: r.nome, categoria: r.categoria, bairro: r.bairro,
        seu: r.dono,
      })),
      vagas: Math.max(0, MAX_PERFIS - meus.rows[0].n),
    });
  } catch (err) {
    console.error('Erro ao buscar cadastros por telefone:', err);
    res.status(500).json({ erro: 'Erro no servidor' });
  }
});

// Passa a ser dono de um cadastro existente neste aparelho/navegador —
// só com o celular confirmado por SMS e igual ao do cadastro.
app.post('/prestadores/:id/reivindicar-verificado', async (req, res) => {
  const { id } = req.params;
  const { id_token, device_id } = req.body;
  if (!device_id) return res.status(400).json({ erro: 'device_id obrigatório' });

  const fone = await telefoneDoToken(id_token);
  if (!fone) return res.status(401).json({ erro: 'Verificação do celular inválida ou expirada.' });

  try {
    const p = await pool.query('SELECT whatsapp, device_id, slot FROM prestadores WHERE id = $1 AND ativo = true', [id]);
    if (p.rows.length === 0) return res.status(404).json({ erro: 'Cadastro não encontrado.' });

    let d = String(p.rows[0].whatsapp || '').replace(/\D/g, '');
    if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
    if (d !== fone) return res.status(403).json({ erro: 'O celular não corresponde a esse cadastro.' });

    const jaDono = await pool.query(`SELECT 1 FROM prestadores WHERE id = $1 AND ${SQL_DONO('$2')}`, [id, device_id]);
    if (jaDono.rows.length > 0) return res.json({ ok: true });

    const meus = await pool.query(
      `SELECT slot FROM prestadores WHERE ${SQL_DONO('$1')} AND ativo = true`,
      [device_id]
    );
    if (meus.rows.length >= MAX_PERFIS) {
      return res.status(409).json({ erro: `Você já tem o máximo de ${MAX_PERFIS} perfis neste aparelho.` });
    }
    // Se a vaga (1, 2 ou 3) do cadastro já está ocupada aqui, usa a menor livre.
    const usadas = meus.rows.map(r => r.slot);
    let vaga = p.rows[0].slot || 1;
    if (usadas.includes(vaga)) {
      vaga = 1;
      while (usadas.includes(vaga)) vaga++;
    }
    if (vaga !== p.rows[0].slot) await pool.query('UPDATE prestadores SET slot = $1 WHERE id = $2', [vaga, id]);
    await pool.query('INSERT INTO prestador_dispositivos (prestador_id, device_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, device_id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Erro ao reivindicar cadastro verificado:', err);
    res.status(500).json({ erro: 'Erro no servidor' });
  }
});

app.get('/prestadores/buscar-por-nome', async (req, res) => {
  const { nome } = req.query;
  if (!nome || !nome.trim()) {
    return res.status(400).json({ erro: 'Digite um nome pra buscar.' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT id, nome, categoria, bairro
       FROM prestadores
       WHERE sinalizado = false
         AND (
           unaccent(nome) ILIKE '%' || unaccent($1) || '%'
           OR similarity(unaccent(nome), unaccent($1)) > 0.3
         )
       ORDER BY nome ASC
       LIMIT 10`,
      [nome.trim()]
    );
    res.json(rows);
  } catch (err) {
    console.error('Erro na busca pública por nome:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Busca um prestador específico pelo id
app.get('/prestadores/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query(
      `SELECT * FROM prestadores WHERE id = $1 AND ativo = true AND sinalizado = false`,
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ erro: 'Prestador não encontrado' });
    }
    res.json(comStatusAberto(result.rows[0]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao buscar prestador' });
  }
});

// Cadastro de prestador
app.post('/prestadores', async (req, res) => {
  const { device_id, nome, categoria, bairro, whatsapp, descricao,
    foto_url, galeria, instagram_url, tiktok_url, youtube_url, horario_funcionamento, site_url,
    horario_estruturado } = req.body;

  if (!device_id || !nome || !categoria || !bairro || !whatsapp) {
    return res.status(400).json({ erro: 'Campos obrigatórios faltando' });
  }

  if (!categoriaValida(categoria)) {
    return res.status(400).json({ erro: 'Categoria inválida' });
  }

  try {
    // Até 3 perfis por aparelho/navegador (quem tem mais de um trabalho).
    // Cada perfil ocupa uma vaga (1, 2 ou 3) — a menor que estiver livre.
    const existentes = await pool.query(
      `SELECT id, slot FROM prestadores WHERE ${SQL_DONO('$1')} AND ativo = true ORDER BY created_at ASC`,
      [device_id]
    );
    if (existentes.rows.length >= MAX_PERFIS) {
      return res.status(409).json({
        erro: `Você já tem o máximo de ${MAX_PERFIS} perfis.`,
        prestador_id: existentes.rows[0].id,
      });
    }
    const usadas = existentes.rows.map(r => r.slot);
    let vaga = 1;
    while (usadas.includes(vaga)) vaga++;

    const result = await pool.query(
      `INSERT INTO prestadores
       (device_id, nome, categoria, bairro, whatsapp, descricao, foto_url, galeria, instagram_url, tiktok_url, youtube_url, horario_funcionamento, site_url, horario_estruturado, slot)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [device_id, nome, categoria, bairro, whatsapp, descricao, foto_url,
       galeria || [], instagram_url, tiktok_url, youtube_url, horario_funcionamento, site_url,
       horario_estruturado ? JSON.stringify(horario_estruturado) : null, vaga]
    );
    res.json(comStatusAberto(result.rows[0]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao cadastrar' });
  }
});

// Excluir prestador (só o dono, validado por device_id)
app.delete('/prestadores/:id', async (req, res) => {
  const { id } = req.params;
  const { device_id } = req.query;

  if (!device_id) return res.status(400).json({ erro: 'device_id obrigatório' });

  try {
    const result = await pool.query(
      `DELETE FROM prestadores WHERE id = $1 AND ${SQL_DONO('$2')} RETURNING id`,
      [id, device_id]
    );
    if (result.rows.length === 0) {
      return res.status(403).json({ erro: 'Não autorizado a excluir este cadastro' });
    }
    res.json({ sucesso: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao excluir' });
  }
});

// Editar prestador (só o dono, validado por device_id)
app.put('/prestadores/:id', async (req, res) => {
  const { id } = req.params;
  const { device_id, nome, categoria, bairro, whatsapp, descricao,
    foto_url, galeria, instagram_url, tiktok_url, youtube_url, horario_funcionamento, site_url,
    horario_estruturado } = req.body;

  if (!device_id || !nome || !categoria || !bairro || !whatsapp) {
    return res.status(400).json({ erro: 'Campos obrigatórios faltando' });
  }

  if (!categoriaValida(categoria)) {
    return res.status(400).json({ erro: 'Categoria inválida' });
  }

  try {
    // O número de WhatsApp é verificado por SMS só no cadastro. Se desse pra
    // trocar na edição, qualquer um colocaria o número de outra pessoa sem
    // verificação. Por isso a troca é bloqueada aqui (feita só pelo admin).
    const atual = await pool.query(
      `SELECT whatsapp FROM prestadores WHERE id = $1 AND ${SQL_DONO('$2')}`,
      [id, device_id]
    );
    if (atual.rows.length === 0) {
      return res.status(403).json({ erro: 'Não autorizado a editar este cadastro' });
    }
    const normalizarFone = (n) => {
      let d = String(n || '').replace(/\D/g, '');
      if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
      return d;
    };
    const numeroMudou = normalizarFone(atual.rows[0].whatsapp) !== normalizarFone(whatsapp);
    if (numeroMudou && req.body.whatsapp_verificado !== true) {
      return res.status(400).json({
        erro: 'Pra trocar o número, é preciso confirmar o novo WhatsApp por SMS no app.'
      });
    }

    const result = await pool.query(
      `UPDATE prestadores SET
        nome = $1, categoria = $2, bairro = $3, whatsapp = $4, descricao = $5,
        foto_url = $6, galeria = $7, instagram_url = $8, tiktok_url = $9,
        youtube_url = $10, horario_funcionamento = $11, site_url = $12,
        horario_estruturado = $13
       WHERE id = $14 AND ${SQL_DONO('$15')}
       RETURNING *`,
      [nome, categoria, bairro, whatsapp, descricao, foto_url, galeria || [],
       instagram_url, tiktok_url, youtube_url, horario_funcionamento, site_url,
       horario_estruturado ? JSON.stringify(horario_estruturado) : null, id, device_id]
    );
    if (result.rows.length === 0) {
      return res.status(403).json({ erro: 'Não autorizado a editar este cadastro' });
    }
    // Trocou o número (já confirmado por SMS no app): o anúncio ligado ao
    // número antigo passa a acompanhar o novo, senão o botão "Meu anúncio"
    // sumiria do perfil.
    if (numeroMudou) {
      const antigo = normalizarFone(atual.rows[0].whatsapp);
      const novo = normalizarFone(whatsapp);
      pool.query(
        `UPDATE anuncios SET whatsapp = $1
         WHERE token IS NOT NULL
           AND right(regexp_replace(COALESCE(whatsapp, ''), '\\D', '', 'g'), 11) = $2`,
        [novo, antigo]
      ).catch(e => console.error('Erro ao acompanhar anúncio na troca de número:', e.message));
    }
    res.json(comStatusAberto(result.rows[0]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao editar' });
  }
});

// Consulta o status de assinatura de um prestador (trial/ativo/vencido).
// Se o período de teste já passou da data e ninguém confirmou pagamento
// ainda, atualiza pra "vencido" nesse momento mesmo (não precisa de uma
// tarefa agendada rodando o tempo todo).
app.get('/prestadores/:id/assinatura', async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query(
      'SELECT assinatura_status, assinatura_vence_em, slot FROM prestadores WHERE id = $1',
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ erro: 'Prestador não encontrado' });
    }
    let { assinatura_status, assinatura_vence_em, slot } = result.rows[0];
    if (assinatura_status !== 'vencido' && assinatura_vence_em && new Date(assinatura_vence_em) < new Date()) {
      await pool.query(`UPDATE prestadores SET assinatura_status = 'vencido' WHERE id = $1`, [id]);
      assinatura_status = 'vencido';
    }
    res.json({ assinatura_status, assinatura_vence_em, slot: slot || 1 });
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao consultar assinatura' });
  }
});

// Confirma uma assinatura comprada pelo app via Google Play Billing. O app
// chama isso logo depois que o Google processa a compra (no listener
// purchaseUpdated), mandando o purchaseToken. Agora valida de verdade esse
// token contra a Google Play Developer API (subscriptionsv2.get) antes de
// marcar a assinatura como ativa — evita que alguém forje uma chamada pra
// essa rota com um token falso e ganhe assinatura grátis.
app.post('/prestadores/:id/assinatura/confirmar', async (req, res) => {
  const { id } = req.params;
  const { purchaseToken } = req.body;

  if (!purchaseToken) {
    return res.status(400).json({ erro: 'purchaseToken obrigatório' });
  }

  try {
    const prestador = await pool.query('SELECT id, slot FROM prestadores WHERE id = $1', [id]);
    if (prestador.rows.length === 0) {
      return res.status(404).json({ erro: 'Prestador não encontrado' });
    }
    const vaga = prestador.rows[0].slot || 1;

    const androidPublisher = getAndroidPublisher();
    const validacao = await androidPublisher.purchases.subscriptionsv2.get({
      packageName: ANDROID_PACKAGE_NAME,
      token: purchaseToken,
    });

    const estado = validacao.data.subscriptionState;
    const estadosValidos = ['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD'];

    if (!estadosValidos.includes(estado)) {
      console.log(`Token de compra recusado pro prestador ${id} — estado: ${estado}`);
      return res.status(400).json({ erro: 'Compra não está ativa segundo o Google Play' });
    }

    // A compra precisa ser do produto DESTA vaga (perfil 1, 2 ou 3) — senão
    // dava pra pagar um perfil e ativar os outros com o mesmo comprovante.
    const produtoComprado = validacao.data.lineItems?.[0]?.productId;
    if (produtoComprado !== skuDaVaga(vaga)) {
      console.log(`Token recusado pro prestador ${id} — produto ${produtoComprado}, esperado ${skuDaVaga(vaga)}`);
      return res.status(400).json({ erro: 'Essa compra não é da assinatura deste perfil.' });
    }

    // O mesmo comprovante não pode ativar dois perfis diferentes.
    const jaUsado = await pool.query(
      'SELECT id FROM prestadores WHERE assinatura_token = $1 AND id <> $2 LIMIT 1',
      [purchaseToken, id]
    );
    if (jaUsado.rows.length > 0) {
      return res.status(409).json({ erro: 'Esse comprovante já está em uso em outro perfil.' });
    }

    const result = await pool.query(
      `UPDATE prestadores
         SET assinatura_status = 'ativo',
             assinatura_vence_em = now() + interval '30 days',
             assinatura_token = $2
       WHERE id = $1
       RETURNING id, nome, assinatura_status, assinatura_vence_em`,
      [id, purchaseToken]
    );

    console.log(`Assinatura confirmada e validada pro prestador ${id} (estado: ${estado})`);
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Erro ao confirmar assinatura (Google Play):', err?.response?.data || err);
    res.status(500).json({ erro: 'Erro ao confirmar assinatura' });
  }
});

// Cria uma cobrança de assinatura via Mercado Pago Checkout Pro. O
// front (editar.html) redireciona o usuário pro init_point retornado;
// depois que ele paga, o Mercado Pago chama o webhook abaixo pra
// confirmar e reativar a assinatura.
app.post('/prestadores/:id/assinatura-site/criar', async (req, res) => {
  const { id } = req.params;
  const { email, cpf } = req.body;

  if (!email || !email.includes('@')) {
    return res.status(400).json({ erro: 'E-mail inválido' });
  }
  if (!cpf || cpf.length !== 11) {
    return res.status(400).json({ erro: 'CPF inválido' });
  }

  try {
    const prestador = await pool.query('SELECT id, nome FROM prestadores WHERE id = $1', [id]);
    if (prestador.rows.length === 0) {
      return res.status(404).json({ erro: 'Prestador não encontrado' });
    }

    const mpResponse = await fetch('https://api.mercadopago.com/checkout/preferences', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.MP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        items: [{
          title: `Assinatura DivinópolisTem - ${prestador.rows[0].nome}`,
          quantity: 1,
          unit_price: 5.90,
          currency_id: 'BRL',
        }],
        payer: {
          email,
          identification: { type: 'CPF', number: cpf },
        },
        external_reference: `prestador_${id}`,
        back_urls: {
          success: `https://divinopolistem-server-production.up.railway.app/perfil.html?id=${id}`,
          failure: `https://divinopolistem-server-production.up.railway.app/editar.html?id=${id}`,
          pending: `https://divinopolistem-server-production.up.railway.app/editar.html?id=${id}`,
        },
        auto_return: 'approved',
        notification_url: 'https://divinopolistem-server-production.up.railway.app/webhook-pagamento-assinatura',
      }),
    });

    const mpDados = await mpResponse.json();

    if (!mpResponse.ok) {
      console.error('Erro Mercado Pago (preferência):', mpDados);
      return res.status(500).json({ erro: 'Erro ao criar assinatura' });
    }

    res.json({ init_point: mpDados.init_point });
  } catch (err) {
    console.error('Erro ao criar assinatura via site:', err);
    res.status(500).json({ erro: 'Erro no servidor' });
  }
});

// Gera um pagamento Pix DIRETO (QR code + código copia-e-cola) pra
// assinatura, sem redirecionar pro checkout hospedado do Mercado Pago —
// o usuário paga com o app do banco que quiser. Usa o mesmo padrão de
// external_reference (`prestador_${id}`) que o webhook de assinatura já
// existente já reconhece, então não precisa de um webhook novo.
app.post('/prestadores/:id/assinatura-site/pagar-pix', async (req, res) => {
  const { id } = req.params;
  const { email, cpf } = req.body;

  if (!email || !email.includes('@')) return res.status(400).json({ erro: 'E-mail inválido' });
  if (!cpf || cpf.length !== 11) return res.status(400).json({ erro: 'CPF inválido' });

  try {
    const prestador = await pool.query('SELECT id, nome FROM prestadores WHERE id = $1', [id]);
    if (prestador.rows.length === 0) {
      return res.status(404).json({ erro: 'Prestador não encontrado' });
    }

    const mpResponse = await fetch('https://api.mercadopago.com/v1/payments', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.MP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': crypto.randomUUID(),
      },
      body: JSON.stringify({
        transaction_amount: 5.90,
        description: `Assinatura DivinópolisTem - ${prestador.rows[0].nome}`,
        payment_method_id: 'pix',
        payer: { email, identification: { type: 'CPF', number: cpf } },
        external_reference: `prestador_${id}`,
        notification_url: 'https://divinopolistem-server-production.up.railway.app/webhook-pagamento-assinatura',
      }),
    });

    const mpDados = await mpResponse.json();
    if (!mpResponse.ok) {
      console.error('Erro Mercado Pago (Pix assinatura):', mpDados);
      return res.status(500).json({ erro: mpDados.message || 'Erro ao gerar Pix' });
    }

    const dadosPix = mpDados.point_of_interaction?.transaction_data;
    if (!dadosPix?.qr_code) {
      return res.status(500).json({ erro: 'Mercado Pago não retornou o QR code.' });
    }

    res.json({
      payment_id: mpDados.id,
      qr_code: dadosPix.qr_code, // código "copia e cola"
      qr_code_base64: dadosPix.qr_code_base64, // imagem do QR pronta em base64
    });
  } catch (err) {
    console.error('Erro ao gerar Pix de assinatura:', err);
    res.status(500).json({ erro: 'Erro no servidor' });
  }
});

// Recebe a notificação do Mercado Pago quando o pagamento é aprovado
// e reativa a assinatura do prestador por mais 30 dias.
app.post('/webhook-pagamento-assinatura', async (req, res) => {
  try {
    const paymentId = req.body?.data?.id;
    if (!paymentId) return res.sendStatus(200);

    const mpResponse = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
      headers: { 'Authorization': `Bearer ${process.env.MP_ACCESS_TOKEN}` },
    });
    const pagamento = await mpResponse.json();

    if (pagamento.status === 'approved') {
      const match = /^prestador_(\d+)$/.exec(pagamento.external_reference || '');
      if (match) {
        const prestadorId = match[1];
        await pool.query(
          `UPDATE prestadores
             SET assinatura_status = 'ativo',
                 assinatura_vence_em = now() + interval '30 days'
           WHERE id = $1`,
          [prestadorId]
        );
        console.log(`Assinatura reativada pro prestador ${prestadorId}`);
      }
    }

    res.sendStatus(200);
  } catch (err) {
    console.error('Erro no webhook de assinatura:', err);
    res.sendStatus(200);
  }
});

// Upload de imagem (perfil ou galeria) - retorna a URL do Cloudinary
app.post('/upload', upload.single('foto'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ erro: 'Nenhuma foto enviada' });
  }

  try {
    const resultado = await enviarParaCloudinary(req.file.buffer);
    res.json({ url: resultado.secure_url });
  } catch (err) {
    console.error('Erro no upload:', err);
    res.status(500).json({ erro: 'Erro ao enviar imagem' });
  }
});

// ============================================
// DENUNCIAR PERFIL (cadastro inteiro, tipo foto imprópria ou informação
// falsa — diferente de denunciar uma avaliação, que o DivinópolisTem não tem)
// ============================================
const denunciasPorAutor = new Map();
const colunaAutorDenuncia = pool.query('ALTER TABLE denuncias_perfil ADD COLUMN IF NOT EXISTS autor TEXT')
  .catch(err => console.error('Erro ao criar coluna autor em denuncias_perfil:', err.message));

app.post('/prestadores/:id/denunciar', async (req, res) => {
  const { id } = req.params;
  const { motivo } = req.body || {};

  try {
    const prestador = await pool.query('SELECT id FROM prestadores WHERE id = $1', [id]);
    if (prestador.rows.length === 0) {
      return res.status(404).json({ erro: 'Prestador não encontrado' });
    }

    // denuncia_autor_v1: uma denuncia por pessoa (aparelho ou IP) e limite por hora
    const autor = String(
      (req.body && req.body.device_id) || req.headers['x-device-id'] ||
      String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'desconhecido'
    ).slice(0, 100);
    const agoraMs = Date.now();
    const lista = (denunciasPorAutor.get(autor) || []).filter(t => agoraMs - t < 3600000);
    if (lista.length >= 5) return res.status(429).json({ erro: 'Muitas denuncias. Tente mais tarde.' });
    lista.push(agoraMs); denunciasPorAutor.set(autor, lista);
    await colunaAutorDenuncia;
    const jaDenunciou = await pool.query(
      'SELECT 1 FROM denuncias_perfil WHERE prestador_id = $1 AND autor = $2', [id, autor]
    );
    if (jaDenunciou.rows.length > 0) return res.json({ ok: true });

    await pool.query(
      'INSERT INTO denuncias_perfil (prestador_id, motivo, autor) VALUES ($1, $2, $3)',
      [id, motivo || 'Não especificado', autor]
    );

    const contagem = await pool.query(
      'SELECT COUNT(DISTINCT COALESCE(autor, ctid::text)) FROM denuncias_perfil WHERE prestador_id = $1',
      [id]
    );
    const total = parseInt(contagem.rows[0].count, 10);

    if (total >= 3) {
      await pool.query('UPDATE prestadores SET sinalizado = true WHERE id = $1', [id]);
      console.log(`Prestador ${id} sinalizado automaticamente (${total} denúncias) — escondido da busca.`);
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('Erro ao registrar denúncia:', err);
    res.status(500).json({ erro: 'Erro ao registrar denúncia' });
  }
});

// ============================================
// ADMIN — BUSCAR POR NOME + LIBERAR GRÁTIS (amigos/testadores)
// ============================================
// Total de cadastros — sem senha, é só uma contagem, pra mostrar no topo do painel
app.get('/admin/total-cadastros', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE device_id LIKE 'web-%')::int AS navegador,
              COUNT(*) FILTER (WHERE device_id LIKE 'admin-%')::int AS admin
       FROM prestadores`
    );
    const r = rows[0];
    res.json({ total: r.total, navegador: r.navegador, admin: r.admin, app: r.total - r.navegador - r.admin });
  } catch (err) {
    console.error('Erro ao contar cadastros:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Lista os cadastros que sumiram da busca por assinatura vencida — pra
// você decidir, um a um, se libera de novo ou deixa vencido mesmo.
app.post('/admin/vencidos', async (req, res) => {
  const { senha } = req.body;
  if (senha !== ADMIN_PASSWORD) {
    return res.status(401).json({ erro: 'Senha incorreta.' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT id, nome, categoria, bairro, whatsapp, assinatura_status, assinatura_vence_em
       FROM prestadores
       WHERE assinatura_status = 'vencido'
          OR (assinatura_vence_em IS NOT NULL AND assinatura_vence_em < NOW())
       ORDER BY assinatura_vence_em ASC NULLS LAST`
    );
    res.json(rows);
  } catch (err) {
    console.error('Erro ao listar vencidos:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || require('crypto').randomBytes(16).toString('hex');
if (!process.env.ADMIN_PASSWORD) console.warn('ATENÇÃO: defina ADMIN_PASSWORD no Railway (sem isso a senha do admin muda a cada início).');

// Busca prestadores pelo nome (tolerante a acentos e erro de digitação),
// pra você achar o número do perfil digitando só o nome que o amigo falou.
app.post('/admin/buscar-nome', async (req, res) => {
  const { senha, nome } = req.body;

  if (senha !== ADMIN_PASSWORD) {
    return res.status(401).json({ erro: 'Senha incorreta.' });
  }
  if (!nome || !nome.trim()) {
    return res.status(400).json({ erro: 'Digite um nome pra buscar.' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT id, nome, categoria, bairro, assinatura_status, assinatura_vence_em
       FROM prestadores
       WHERE unaccent(nome) ILIKE '%' || unaccent($1) || '%'
          OR similarity(unaccent(nome), unaccent($1)) > 0.3
       ORDER BY nome ASC
       LIMIT 15`,
      [nome.trim()]
    );
    res.json(rows);
  } catch (err) {
    console.error('Erro ao buscar por nome (admin):', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

app.post('/admin/prestadores/categoria', async (req, res) => {
  const { senha, id } = req.body || {};
  const categoria = String((req.body || {}).categoria || '').trim().slice(0, 40);
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  if (!id || !categoria) return res.status(400).json({ erro: 'Informe id e categoria.' });
  try {
    const r = await pool.query('UPDATE prestadores SET categoria = $1 WHERE id = $2 RETURNING id, nome, categoria', [categoria, id]);
    if (!r.rows.length) return res.status(404).json({ erro: 'Cadastro nao encontrado.' });
    res.json(r.rows[0]);
  } catch (err) {
    console.error('Erro ao mudar categoria (admin):', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Libera assinatura grátis por um número de dias (amigos/testadores)
app.post('/admin/liberar-gratis', async (req, res) => {
  const { senha, id, dias } = req.body;

  if (senha !== ADMIN_PASSWORD) {
    return res.status(401).json({ erro: 'Senha incorreta.' });
  }

  const diasNum = parseInt(dias, 10) || 30;
  if (!id || isNaN(parseInt(id, 10))) {
    return res.status(400).json({ erro: 'Número do perfil inválido.' });
  }

  try {
    const { rows } = await pool.query(
      `UPDATE prestadores
         SET assinatura_status = 'ativo',
             assinatura_vence_em = now() + make_interval(days => $2)
       WHERE id = $1
       RETURNING id, nome, assinatura_status, assinatura_vence_em`,
      [id, diasNum]
    );

    if (rows.length === 0) {
      return res.status(404).json({ erro: 'Nenhum perfil encontrado com esse número.' });
    }

    res.json(rows[0]);
  } catch (err) {
    console.error('Erro ao liberar assinatura grátis:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Libera assinatura grátis pra TODOS os cadastros de uma vez — útil
// enquanto o app tem poucos usuários, pra evitar que fique "vazio" de anúncios
app.post('/admin/liberar-gratis-todos', async (req, res) => {
  const { senha, dias } = req.body;

  if (senha !== ADMIN_PASSWORD) {
    return res.status(401).json({ erro: 'Senha incorreta.' });
  }

  const diasNum = parseInt(dias, 10) || 30;

  try {
    const { rows } = await pool.query(
      `UPDATE prestadores
         SET assinatura_status = 'ativo',
             assinatura_vence_em = now() + make_interval(days => $1)
       RETURNING id`,
      [diasNum]
    );

    res.json({ total: rows.length });
  } catch (err) {
    console.error('Erro ao liberar assinatura grátis pra todos:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Cria um cadastro direto, sem passar pela verificação de SMS — pra você
// liberar na hora quando um amigo pedir e o app estiver com algum problema
// de verificação (tipo o bloqueio temporário da Play Store).
app.post('/admin/criar-cadastro', async (req, res) => {
  const { senha, nome, categoria, bairro, whatsapp, descricao,
    horario_funcionamento, instagram_url, youtube_url, tiktok_url, site_url } = req.body;

  if (senha !== ADMIN_PASSWORD) {
    return res.status(401).json({ erro: 'Senha incorreta.' });
  }
  if (!nome || !categoria || !bairro || !whatsapp) {
    return res.status(400).json({ erro: 'Preenche nome, categoria, bairro e WhatsApp.' });
  }
  if (!categoriaValida(categoria)) {
    return res.status(400).json({ erro: 'Categoria inválida' });
  }

  try {
    // device_id fictício — como foi criado pelo admin, ninguém "é dono"
    // desse cadastro no app até a pessoa confirmar o telefone dela um dia
    // (ela pode editar pelo site normalmente, sem precisar ser dona).
    const deviceIdAdmin = `admin-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const result = await pool.query(
      `INSERT INTO prestadores
       (device_id, nome, categoria, bairro, whatsapp, descricao, foto_url, galeria, instagram_url, tiktok_url, youtube_url, horario_funcionamento, site_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [deviceIdAdmin, nome, categoria, bairro, whatsapp, descricao || null, null,
       [], instagram_url || null, tiktok_url || null, youtube_url || null, horario_funcionamento || null, site_url || null]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Erro ao criar cadastro (admin):', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Exclui um cadastro direto pelo admin, sem precisar do device_id do dono
// (útil quando alguém pede pra remover e não tem mais acesso ao aparelho
// que criou o cadastro, ou foi criado pelo próprio admin).
app.post('/admin/excluir', async (req, res) => {
  const { senha, id } = req.body;

  if (senha !== ADMIN_PASSWORD) {
    return res.status(401).json({ erro: 'Senha incorreta.' });
  }
  if (!id || isNaN(parseInt(id, 10))) {
    return res.status(400).json({ erro: 'Número do perfil inválido.' });
  }

  try {
    const result = await pool.query(
      `DELETE FROM prestadores WHERE id = $1 RETURNING nome`,
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ erro: 'Nenhum perfil encontrado com esse número.' });
    }
    res.json({ sucesso: true, nome: result.rows[0].nome });
  } catch (err) {
    console.error('Erro ao excluir (admin):', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Admin: ver e remover fotos da galeria de um perfil (apaga do Cloudinary se ficar orfa)
app.post('/admin/galeria/listar', async (req, res) => {
  const { senha, id } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  if (!id || isNaN(parseInt(id, 10))) return res.status(400).json({ erro: 'Número do perfil inválido.' });
  try {
    const r = await pool.query(`SELECT id, nome, galeria FROM prestadores WHERE id = $1`, [id]);
    if (r.rows.length === 0) return res.status(404).json({ erro: 'Perfil não encontrado.' });
    res.json({ id: r.rows[0].id, nome: r.rows[0].nome, galeria: r.rows[0].galeria || [] });
  } catch (err) {
    console.error('Erro ao listar galeria (admin):', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

app.post('/admin/galeria/remover', async (req, res) => {
  const { senha, id, url } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  if (!id || isNaN(parseInt(id, 10)) || !url) return res.status(400).json({ erro: 'Dados inválidos.' });
  try {
    const r = await pool.query(
      `UPDATE prestadores SET galeria = array_remove(galeria, $2) WHERE id = $1 RETURNING galeria`,
      [id, url]
    );
    if (r.rows.length === 0) return res.status(404).json({ erro: 'Perfil não encontrado.' });
    let apagada = false;
    try { apagada = await apagarImagemSeOrfa(url); } catch (e) { console.error('Cloudinary (admin galeria):', e); }
    res.json({ sucesso: true, galeria: r.rows[0].galeria || [], apagada });
  } catch (err) {
    console.error('Erro ao remover foto da galeria (admin):', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// ============================================
// ADMIN — DENÚNCIAS
// ============================================

app.post('/admin/denuncias/listar', async (req, res) => {
  const { senha } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });

  try {
    const perfis = await pool.query(`
      SELECT p.id, p.nome,
             json_agg(json_build_object('motivo', d.motivo, 'criado_em', d.criado_em) ORDER BY d.criado_em DESC) AS denuncias
      FROM prestadores p
      JOIN denuncias_perfil d ON d.prestador_id = p.id
      WHERE p.sinalizado = true
      GROUP BY p.id, p.nome
      ORDER BY p.id DESC
    `);

    // Fofocas e comentários escondidos por denúncia (se falhar, não derruba
    // a lista de perfis)
    let fofocas = [];
    try {
      const f = await pool.query(`
        SELECT * FROM (
          SELECT 'post' AS tipo, f.id, f.texto, f.criado_em, NULL::int AS fofoca_id,
                 (SELECT json_agg(json_build_object('motivo', d.motivo, 'criado_em', d.criado_em) ORDER BY d.criado_em DESC)
                  FROM fofocas_denuncias d WHERE d.tipo = 'post' AND d.alvo_id = f.id) AS denuncias
          FROM fofocas f WHERE f.oculto = true
          UNION ALL
          SELECT 'comentario' AS tipo, c.id, c.texto, c.criado_em, c.fofoca_id,
                 (SELECT json_agg(json_build_object('motivo', d.motivo, 'criado_em', d.criado_em) ORDER BY d.criado_em DESC)
                  FROM fofocas_denuncias d WHERE d.tipo = 'comentario' AND d.alvo_id = c.id) AS denuncias
          FROM fofocas_comentarios c WHERE c.oculto = true
        ) t
        ORDER BY criado_em DESC
      `);
      fofocas = f.rows;
    } catch (e) {
      console.error('Erro ao listar fofocas denunciadas:', e);
    }

    res.json({ perfis: perfis.rows, fofocas });
  } catch (err) {
    console.error('Erro ao listar denúncias:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Libera uma fofoca/comentário escondido por engano (volta a aparecer e
// zera as denúncias dele)
app.post('/admin/denuncias/fofoca/liberar', async (req, res) => {
  const { senha, tipo, id } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  if (tipo !== 'post' && tipo !== 'comentario') return res.status(400).json({ erro: 'Tipo inválido.' });

  try {
    const tabela = tipo === 'post' ? 'fofocas' : 'fofocas_comentarios';
    await pool.query(`UPDATE ${tabela} SET oculto = false WHERE id = $1`, [id]);
    await pool.query('DELETE FROM fofocas_denuncias WHERE tipo = $1 AND alvo_id = $2', [tipo, id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Erro ao liberar fofoca:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Apaga de vez uma fofoca/comentário denunciado
app.post('/admin/denuncias/fofoca/excluir', async (req, res) => {
  const { senha, tipo, id } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  if (tipo !== 'post' && tipo !== 'comentario') return res.status(400).json({ erro: 'Tipo inválido.' });

  try {
    const tabela = tipo === 'post' ? 'fofocas' : 'fofocas_comentarios';
    await pool.query(`DELETE FROM ${tabela} WHERE id = $1`, [id]);
    await pool.query('DELETE FROM fofocas_denuncias WHERE tipo = $1 AND alvo_id = $2', [tipo, id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Erro ao excluir fofoca:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

app.post('/admin/denuncias/perfil/liberar', async (req, res) => {
  const { senha, prestador_id } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });

  try {
    await pool.query('UPDATE prestadores SET sinalizado = false WHERE id = $1', [prestador_id]);
    await pool.query('DELETE FROM denuncias_perfil WHERE prestador_id = $1', [prestador_id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Erro ao liberar perfil:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Lista as fofocas mais recentes (inclusive as escondidas por denúncia)
// pro admin conferir e apagar o que for ofensivo, mesmo sem denúncia.
app.post('/admin/fofocas/listar', async (req, res) => {
  const { senha, antes } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });

  try {
    const params = [];
    let filtro = '';
    if (antes) {
      params.push(parseInt(antes, 10));
      filtro = 'WHERE f.id < $1';
    }
    const r = await pool.query(
      `SELECT f.id, f.texto, f.criado_em, f.oculto, (f.editado_em IS NOT NULL) AS editado,
              (SELECT COUNT(*) FROM fofocas_comentarios c WHERE c.fofoca_id = f.id)::int AS comentarios,
              (SELECT COUNT(*) FROM fofocas_denuncias d WHERE d.tipo = 'post' AND d.alvo_id = f.id)::int AS denuncias
       FROM fofocas f ${filtro}
       ORDER BY f.id DESC
       LIMIT 20`,
      params
    );
    res.json(r.rows);
  } catch (err) {
    console.error('Erro ao listar fofocas (admin):', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Comentários de uma fofoca (todos, inclusive escondidos) pro admin
app.post('/admin/fofocas/comentarios', async (req, res) => {
  const { senha, fofoca_id } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });

  try {
    const r = await pool.query(
      `SELECT c.id, c.texto, c.criado_em, c.oculto,
              (SELECT COUNT(*) FROM fofocas_denuncias d WHERE d.tipo = 'comentario' AND d.alvo_id = c.id)::int AS denuncias
       FROM fofocas_comentarios c
       WHERE c.fofoca_id = $1
       ORDER BY c.id ASC
       LIMIT 200`,
      [fofoca_id]
    );
    res.json(r.rows);
  } catch (err) {
    console.error('Erro ao listar comentários (admin):', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Preço mensal do anúncio no carrossel — fica salvo no banco (não no
// código) pra você poder ajustar sem precisar subir uma versão nova.
// Limpeza do mural: apaga posts/comentarios de lixo (texto aleatorio de robo).
// modo "tudo" apaga TODAS as fofocas e comentarios.
app.post('/admin/fofocas/limpar-lixo', async (req, res) => {
  const { senha, modo } = req.body || {};
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  try {
    const { ehLixo } = require('./fofocas');
    const tudo = modo === 'tudo';
    const palavras = (t) => String(t || '').split(/\s+/).filter((x) => /[A-Za-z0-9]/.test(x)).length;

    const posts = await pool.query('SELECT id, texto FROM fofocas');
    const idsPosts = posts.rows.filter((p) => tudo || ehLixo(p.texto) || palavras(p.texto) < 2).map((p) => p.id);
    if (idsPosts.length) await pool.query('DELETE FROM fofocas WHERE id = ANY($1::int[])', [idsPosts]);

    const coms = await pool.query('SELECT id, texto FROM fofocas_comentarios');
    const idsComs = coms.rows.filter((c) => tudo || ehLixo(c.texto)).map((c) => c.id);
    if (idsComs.length) await pool.query('DELETE FROM fofocas_comentarios WHERE id = ANY($1::int[])', [idsComs]);

    await pool.query(`DELETE FROM fofocas_denuncias
      WHERE (tipo = 'post' AND alvo_id NOT IN (SELECT id FROM fofocas))
         OR (tipo = 'comentario' AND alvo_id NOT IN (SELECT id FROM fofocas_comentarios))`);

    console.log('Mural: limpeza apagou ' + idsPosts.length + ' post(s) e ' + idsComs.length + ' comentario(s).');
    res.json({ ok: true, posts_apagados: idsPosts.length, comentarios_apagados: idsComs.length });
  } catch (err) {
    console.error('Erro ao limpar mural:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});
app.get('/config/preco-anuncio', async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT valor FROM configuracoes WHERE chave = 'preco_anuncio'`);
    const preco = rows.length > 0 ? parseFloat(rows[0].valor) : 19.90;
    res.json({ preco });
  } catch (err) {
    console.error('Erro ao buscar preço do anúncio:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

app.post('/admin/config/preco-anuncio', async (req, res) => {
  const { senha, preco } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });

  const precoNum = parseFloat(preco);
  if (isNaN(precoNum) || precoNum <= 0) {
    return res.status(400).json({ erro: 'Valor inválido.' });
  }

  try {
    await pool.query(
      `INSERT INTO configuracoes (chave, valor) VALUES ('preco_anuncio', $1)
       ON CONFLICT (chave) DO UPDATE SET valor = $1`,
      [precoNum.toFixed(2)]
    );
    res.json({ preco: precoNum });
  } catch (err) {
    console.error('Erro ao salvar preço do anúncio:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// ============================================
// ANÚNCIOS (carrossel de banners no topo do app/site)
// ============================================

// Lista pública dos anúncios ativos, na ordem certa — usada pelo
// carrossel do app e do site. Limite de 6 pra não ficar muito distante
// a primeira imagem da última no rodízio.
// Só mostra quem está com pagamento confirmado (status ativo) e dentro
// do prazo pago — anúncios vencidos somem sozinhos, igual assinatura.
app.get('/anuncios', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, imagem_url,
              COALESCE(NULLIF(whatsapp, ''), '37991988119') AS whatsapp,
              link,
              COALESCE(so_imagem, false) AS so_imagem
       FROM anuncios
       WHERE ativo = true
         AND status = 'ativo'
         AND (vence_em IS NULL OR vence_em >= NOW())
       ORDER BY ordem ASC, criado_em ASC
       LIMIT 15`
    );
    res.json(rows);
  } catch (err) {
    console.error('Erro ao listar anúncios:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// ------------------------------------------
// Convite do cliente (link protegido por token) — o cliente sobe a
// própria imagem e paga, sem precisar de senha nenhuma. A segurança vem
// do token: um código aleatório enorme, gerado só por você no admin, que
// ninguém consegue adivinhar ou tentar por tentativa e erro.
// ------------------------------------------

// Gera um convite novo — cria uma linha "vazia" (sem imagem ainda,
// aguardando pagamento) e devolve o link pra você mandar pro cliente.
app.post('/admin/anuncios/gerar-link', async (req, res) => {
  const { senha } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });

  try {
    const token = crypto.randomBytes(24).toString('hex'); // 48 caracteres, impossível de adivinhar
    const maiorOrdem = await pool.query('SELECT COALESCE(MAX(ordem), 0) AS max FROM anuncios');
    const proximaOrdem = maiorOrdem.rows[0].max + 1;

    await pool.query(
      `INSERT INTO anuncios (token, status, ativo, ordem)
       VALUES ($1, 'aguardando_pagamento', false, $2)`,
      [token, proximaOrdem]
    );

    res.json({ token, link: `${SITE_BASE}/anunciar.html?token=${token}` });
  } catch (err) {
    console.error('Erro ao gerar link de anúncio:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// O cliente abre o link e essa rota confere se o token existe e mostra
// o preço atual + o que já foi preenchido (se ele saiu e voltou depois).
app.get('/anuncios/convite/:token', async (req, res) => {
  const { token } = req.params;
  try {
    const { rows } = await pool.query(
      `SELECT imagem_url, whatsapp, status, vence_em FROM anuncios WHERE token = $1`,
      [token]
    );
    if (rows.length === 0) {
      return res.status(404).json({ erro: 'Link inválido ou expirado.' });
    }

    const precoRows = await pool.query(`SELECT valor FROM configuracoes WHERE chave = 'preco_anuncio'`);
    const preco = precoRows.rows.length > 0 ? parseFloat(precoRows.rows[0].valor) : 19.90;

    res.json({ ...rows[0], preco });
  } catch (err) {
    console.error('Erro ao consultar convite:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Salva a imagem (já enviada antes pra /upload) e o WhatsApp do cliente,
// vinculado ao token — ainda não ativa o anúncio, só guarda os dados
// esperando o pagamento confirmar.
app.post('/anuncios/convite/:token/salvar-dados', async (req, res) => {
  const { token } = req.params;
  const { imagem_url, whatsapp } = req.body;

  if (!imagem_url || !whatsapp) {
    return res.status(400).json({ erro: 'Imagem e WhatsApp são obrigatórios.' });
  }

  try {
    const result = await pool.query(
      `UPDATE anuncios SET imagem_url = $1, whatsapp = $2 WHERE token = $3 RETURNING id`,
      [imagem_url, whatsapp.replace(/\D/g, ''), token]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ erro: 'Link inválido ou expirado.' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Erro ao salvar dados do convite:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Cria a cobrança no Mercado Pago pra esse convite específico. Precisa
// que a imagem e o WhatsApp já tenham sido salvos antes.
app.post('/anuncios/convite/:token/pagar', async (req, res) => {
  const { token } = req.params;
  const { email, cpf } = req.body;

  if (!email || !email.includes('@')) return res.status(400).json({ erro: 'E-mail inválido' });
  if (!cpf || cpf.length !== 11) return res.status(400).json({ erro: 'CPF inválido' });

  try {
    const anuncio = await pool.query(
      `SELECT id, imagem_url, whatsapp FROM anuncios WHERE token = $1`,
      [token]
    );
    if (anuncio.rows.length === 0) {
      return res.status(404).json({ erro: 'Link inválido ou expirado.' });
    }
    if (!anuncio.rows[0].imagem_url) {
      return res.status(400).json({ erro: 'Envie a imagem antes de pagar.' });
    }

    const precoRows = await pool.query(`SELECT valor FROM configuracoes WHERE chave = 'preco_anuncio'`);
    const preco = precoRows.rows.length > 0 ? parseFloat(precoRows.rows[0].valor) : 19.90;

    const mpResponse = await fetch('https://api.mercadopago.com/checkout/preferences', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.MP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        items: [{
          title: 'Anúncio DivinópolisTem - 30 dias no carrossel',
          quantity: 1,
          unit_price: preco,
          currency_id: 'BRL',
        }],
        payer: { email, identification: { type: 'CPF', number: cpf } },
        external_reference: `anuncio_${token}`,
        back_urls: {
          success: `${SITE_BASE}/anunciar.html?token=${token}&pago=1`,
          failure: `${SITE_BASE}/anunciar.html?token=${token}`,
          pending: `${SITE_BASE}/anunciar.html?token=${token}`,
        },
        auto_return: 'approved',
        notification_url: `${SITE_BASE}/webhook-pagamento-anuncio`,
      }),
    });

    const mpDados = await mpResponse.json();
    if (!mpResponse.ok) {
      console.error('Erro Mercado Pago (anúncio):', mpDados);
      return res.status(500).json({ erro: 'Erro ao criar cobrança' });
    }

    res.json({ init_point: mpDados.init_point });
  } catch (err) {
    console.error('Erro ao criar pagamento de anúncio:', err);
    res.status(500).json({ erro: 'Erro no servidor' });
  }
});

// Gera um pagamento Pix DIRETO (QR code + código copia-e-cola), sem
// precisar do cliente ser redirecionado pro checkout do Mercado Pago nem
// estar logado em nenhuma conta específica — o Pix funciona com o
// aplicativo de qualquer banco.
app.post('/anuncios/convite/:token/pagar-pix', async (req, res) => {
  const { token } = req.params;
  const { email, cpf } = req.body;

  if (!email || !email.includes('@')) return res.status(400).json({ erro: 'E-mail inválido' });
  if (!cpf || cpf.length !== 11) return res.status(400).json({ erro: 'CPF inválido' });

  try {
    const anuncio = await pool.query(
      `SELECT id, imagem_url, whatsapp FROM anuncios WHERE token = $1`,
      [token]
    );
    if (anuncio.rows.length === 0) {
      return res.status(404).json({ erro: 'Link inválido ou expirado.' });
    }
    if (!anuncio.rows[0].imagem_url) {
      return res.status(400).json({ erro: 'Envie a imagem antes de pagar.' });
    }

    const precoRows = await pool.query(`SELECT valor FROM configuracoes WHERE chave = 'preco_anuncio'`);
    const preco = precoRows.rows.length > 0 ? parseFloat(precoRows.rows[0].valor) : 19.90;

    const mpResponse = await fetch('https://api.mercadopago.com/v1/payments', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.MP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': crypto.randomUUID(),
      },
      body: JSON.stringify({
        transaction_amount: preco,
        description: 'Anúncio DivinópolisTem - 30 dias no carrossel',
        payment_method_id: 'pix',
        payer: { email, identification: { type: 'CPF', number: cpf } },
        external_reference: `anuncio_${token}`,
        notification_url: `${SITE_BASE}/webhook-pagamento-anuncio`,
      }),
    });

    const mpDados = await mpResponse.json();
    if (!mpResponse.ok) {
      console.error('Erro Mercado Pago (Pix anúncio):', mpDados);
      return res.status(500).json({ erro: mpDados.message || 'Erro ao gerar Pix' });
    }

    const dadosPix = mpDados.point_of_interaction?.transaction_data;
    if (!dadosPix?.qr_code) {
      return res.status(500).json({ erro: 'Mercado Pago não retornou o QR code.' });
    }

    res.json({
      payment_id: mpDados.id,
      qr_code: dadosPix.qr_code, // código "copia e cola"
      qr_code_base64: dadosPix.qr_code_base64, // imagem do QR pronta em base64
    });
  } catch (err) {
    console.error('Erro ao gerar Pix de anúncio:', err);
    res.status(500).json({ erro: 'Erro no servidor' });
  }
});

// Recebe a confirmação do Mercado Pago e ativa o anúncio por 30 dias.
app.post('/webhook-pagamento-anuncio', async (req, res) => {
  try {
    const paymentId = req.body?.data?.id;
    if (!paymentId) return res.sendStatus(200);

    const mpResponse = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
      headers: { 'Authorization': `Bearer ${process.env.MP_ACCESS_TOKEN}` },
    });
    const pagamento = await mpResponse.json();

    if (pagamento.status === 'approved') {
      const match = /^anuncio_([a-f0-9]{48})$/.exec(pagamento.external_reference || '');
      if (match) {
        const token = match[1];
        // Soma 30 dias ao que o cliente ainda tem (renovar antes de vencer
        // não perde dias). O ultimo_pagamento_id evita somar duas vezes
        // quando o Mercado Pago manda o mesmo aviso mais de uma vez.
        await pool.query(
          `UPDATE anuncios
             SET status = 'ativo', ativo = true,
                 vence_em = GREATEST(COALESCE(vence_em, now()), now()) + interval '30 days',
                 ultimo_pagamento_id = $2
           WHERE token = $1
             AND ultimo_pagamento_id IS DISTINCT FROM $2`,
          [token, String(paymentId)]
        );
        console.log(`Anúncio ativado pro token ${token}`);
      }
    }

    res.sendStatus(200);
  } catch (err) {
    console.error('Erro no webhook de anúncio:', err);
    res.sendStatus(200);
  }
});

// Edita um anúncio que ainda está dentro do mês pago: troca a imagem e/ou
// o WhatsApp sem pagar de novo. Vencido não edita — tem que renovar.
app.post('/anuncios/convite/:token/editar', async (req, res) => {
  const { token } = req.params;
  const { imagem_url, whatsapp } = req.body;

  try {
    const atual = await pool.query(
      `SELECT status, vence_em FROM anuncios WHERE token = $1`,
      [token]
    );
    if (atual.rows.length === 0) {
      return res.status(404).json({ erro: 'Link inválido ou expirado.' });
    }
    const a = atual.rows[0];
    if (a.status !== 'ativo' || !a.vence_em || new Date(a.vence_em) < new Date()) {
      return res.status(403).json({ erro: 'Seu anúncio venceu. Renove pra poder editar.' });
    }

    const fone = whatsapp ? String(whatsapp).replace(/\D/g, '') : '';
    if (!imagem_url && !fone) {
      return res.status(400).json({ erro: 'Nada pra alterar.' });
    }

    await pool.query(
      `UPDATE anuncios
         SET imagem_url = COALESCE($1, imagem_url),
             whatsapp = COALESCE(NULLIF($2, ''), whatsapp)
       WHERE token = $3`,
      [imagem_url || null, fone, token]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Erro ao editar anúncio:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Anúncio ligado a este perfil (pelo WhatsApp) — alimenta o botão
// "Meu anúncio" na tela Editar Perfil do app. Só o dono do perfil
// (device_id) consegue consultar.
app.get('/prestadores/:id/anuncio', async (req, res) => {
  const { id } = req.params;
  const { device_id } = req.query;
  if (!device_id) return res.status(400).json({ erro: 'device_id obrigatório' });

  try {
    const p = await pool.query(
      `SELECT whatsapp FROM prestadores WHERE id = $1 AND ${SQL_DONO('$2')}`,
      [id, device_id]
    );
    if (p.rows.length === 0) {
      return res.status(403).json({ erro: 'Não autorizado.' });
    }
    const fone = (n) => {
      let d = String(n || '').replace(/\D/g, '');
      if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
      return d;
    };
    const meu = fone(p.rows[0].whatsapp);
    if (!meu) return res.json({ existe: false });

    const { rows } = await pool.query(
      `SELECT token, status, vence_em, whatsapp
       FROM anuncios
       WHERE token IS NOT NULL AND whatsapp IS NOT NULL AND whatsapp <> ''
       ORDER BY criado_em DESC`
    );
    const meus = rows.filter(r => fone(r.whatsapp) === meu);
    if (meus.length === 0) return res.json({ existe: false });

    const agora = new Date();
    const vigente = meus.find(r => r.status === 'ativo' && r.vence_em && new Date(r.vence_em) >= agora);
    const escolhido = vigente || meus[0];
    let situacao = 'aguardando';
    if (escolhido.status === 'ativo') {
      situacao = escolhido.vence_em && new Date(escolhido.vence_em) >= agora ? 'ativo' : 'vencido';
    }

    res.json({
      existe: true,
      token: escolhido.token,
      link: `${SITE_BASE}/anunciar.html?token=${escolhido.token}`,
      situacao,
      vence_em: escolhido.vence_em,
    });
  } catch (err) {
    console.error('Erro ao buscar anúncio do perfil:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Lista TODOS os anúncios (ativos e inativos) — só pro admin gerenciar.
// Tela de bloqueio do admin: confere a senha (com limite de tentativas erradas por IP).
const tentativasAdmin = new Map();
app.post('/admin/verificar-senha', (req, res) => {
  const ip = req.ip || 'x';
  const agora = Date.now();
  const t = (tentativasAdmin.get(ip) || []).filter(x => agora - x < 10 * 60 * 1000);
  if (t.length >= 10) return res.status(429).json({ erro: 'Muitas tentativas. Espere 10 minutos.' });
  if (!ADMIN_PASSWORD || (req.body || {}).senha !== ADMIN_PASSWORD) {
    t.push(agora); tentativasAdmin.set(ip, t);
    return res.status(401).json({ erro: 'Senha incorreta.' });
  }
  tentativasAdmin.delete(ip);
  res.json({ ok: true });
});

app.post('/admin/anuncios/listar', async (req, res) => {
  const { senha } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });

  try {
    const { rows } = await pool.query(
      `SELECT id, imagem_url, whatsapp, link, ativo, ordem, criado_em, COALESCE(so_imagem, false) AS so_imagem
       FROM anuncios
       ORDER BY ordem ASC, criado_em ASC`
    );
    res.json(rows);
  } catch (err) {
    console.error('Erro ao listar anúncios (admin):', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Cria um anúncio novo. A imagem já deve ter sido enviada antes pela rota
// /upload (a mesma usada pros perfis) — aqui só recebe a URL do Cloudinary.
app.post('/admin/anuncios/criar', async (req, res) => {
  const { senha, imagem_url, whatsapp, link, so_imagem } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  const soImagem = so_imagem === true || so_imagem === 'true';
  const linkLimpo = soImagem ? '' : (link || '').trim();
  const whatsLimpo = soImagem ? '' : (whatsapp || '').replace(/\D/g, '');
  if (!imagem_url || (!soImagem && !whatsLimpo && !linkLimpo)) {
    return res.status(400).json({ erro: 'Preenche a imagem e o WhatsApp ou o link (ou marque "só imagem").' });
  }
  if (linkLimpo && !/^https?:\/\/\S+$/i.test(linkLimpo)) {
    return res.status(400).json({ erro: 'O link precisa começar com http:// ou https://' });
  }

  try {
    const maiorOrdem = await pool.query('SELECT COALESCE(MAX(ordem), 0) AS max FROM anuncios');
    const proximaOrdem = maiorOrdem.rows[0].max + 1;

    const result = await pool.query(
      `INSERT INTO anuncios (imagem_url, whatsapp, link, ativo, ordem, status, so_imagem)
       VALUES ($1, $2, $3, true, $4, 'ativo', $5) RETURNING *`,
      [imagem_url, whatsLimpo, linkLimpo || null, proximaOrdem, soImagem]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Erro ao criar anúncio:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Ativa/desativa um anúncio sem precisar excluir (útil pra pausar
// temporariamente sem perder os dados).
app.post('/admin/anuncios/alternar', async (req, res) => {
  const { senha, id } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });

  try {
    const result = await pool.query(
      `UPDATE anuncios SET ativo = NOT ativo WHERE id = $1 RETURNING *`,
      [id]
    );
    if (result.rows.length === 0) return res.status(404).json({ erro: 'Anúncio não encontrado.' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Erro ao alternar anúncio:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Exclui um anúncio (a imagem em si continua no Cloudinary — se quiser
// liberar espaço, apaga ela de lá manualmente também).
app.post('/admin/anuncios/excluir', async (req, res) => {
  const { senha, id } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });

  try {
    const result = await pool.query('DELETE FROM anuncios WHERE id = $1 RETURNING id', [id]);
    if (result.rows.length === 0) return res.status(404).json({ erro: 'Anúncio não encontrado.' });
    res.json({ sucesso: true });
  } catch (err) {
    console.error('Erro ao excluir anúncio:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// Vagas de emprego (antes um servidor à parte, o Trampo): app usa /vagas...,
// site usa /vagas-api/vagas... — mesmas rotas nos dois caminhos.
const rotasVagas = require('./vagas')({ pool, telefoneDoToken, adminSenha: () => ADMIN_PASSWORD });
app.use('/vagas-api', rotasVagas);
app.use('/', rotasVagas);

// Fofocas de Divinópolis (mural anônimo) — rotas e tabelas em fofocas.js
app.use(require('./fofocas').criarRotasFofocas(pool));

// Caça-palavras (desafio online com recorde) — rotas e tabela em cacapalavras.js
app.use(require('./cacapalavras').criarRotasCacapalavras({
  pool,
  categorias: CATEGORIAS_VALIDAS.filter(c => c !== 'Outro'),
  marca: 'DivinópolisTem',
  cores: { azul: '#6d28d9', azul2: '#8b5cf6', escuro: '#4c1d95' },
  adminSenha: () => ADMIN_PASSWORD,
  validarTexto: require('./fofocas').validarTexto,
}));

// Anúncio pode ter um link (ex.: Play Store) no lugar do WhatsApp.
pool.query('ALTER TABLE anuncios ADD COLUMN IF NOT EXISTS ultimo_pagamento_id TEXT')
  .catch(err => console.error('Erro ao criar coluna ultimo_pagamento_id em anuncios:', err.message));
pool.query('ALTER TABLE anuncios ADD COLUMN IF NOT EXISTS so_imagem BOOLEAN DEFAULT false')
  .catch(err => console.error('Erro ao criar coluna so_imagem em anuncios:', err.message));
pool.query('ALTER TABLE anuncios ADD COLUMN IF NOT EXISTS link TEXT')
  .catch(err => console.error('Erro ao criar coluna link em anuncios:', err.message));

// Perfis múltiplos: vaga (1-3) e comprovante da assinatura do Google Play.
pool.query('ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS slot INT NOT NULL DEFAULT 1')
  .catch(err => console.error('Erro ao criar coluna slot:', err.message));
pool.query('ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS assinatura_token TEXT')
  .catch(err => console.error('Erro ao criar coluna assinatura_token:', err.message));

// ============================================
// ABERTURAS DO APP — quantas pessoas abriram o app por dia
// ============================================
// Uma linha por aparelho por dia (fuso de Brasília). Se a mesma pessoa abrir
// 10 vezes no dia, conta 1.
pool.query(
  `CREATE TABLE IF NOT EXISTS aberturas (
     device_id TEXT NOT NULL,
     dia DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'America/Sao_Paulo')::date,
     PRIMARY KEY (device_id, dia)
   )`
).then(() => pool.query(`ALTER TABLE aberturas ADD COLUMN IF NOT EXISTS origem TEXT NOT NULL DEFAULT 'app'`))
 .catch(err => console.error('Erro ao criar tabela aberturas:', err.message));

// O app chama isso toda vez que é aberto; o site também (origem 'iphone'
// ou 'site', que é PC/outros).
const ORIGENS_ABERTURA = ['app', 'iphone', 'site'];
app.post('/abertura', async (req, res) => {
  const deviceId = String(req.body?.deviceId || '').trim().slice(0, 200);
  const origem = ORIGENS_ABERTURA.includes(req.body?.origem) ? req.body.origem : 'app';
  if (!deviceId) return res.sendStatus(204);
  try {
    await pool.query(
      'INSERT INTO aberturas (device_id, origem) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [deviceId, origem]
    );
  } catch (err) {
    console.error('Erro ao registrar abertura:', err.message);
  }
  res.sendStatus(204);
});

// Painel: pessoas por dia nos últimos 30 dias.
app.post('/admin/aberturas', async (req, res) => {
  const { senha } = req.body;
  if (senha !== ADMIN_PASSWORD) {
    return res.status(401).json({ erro: 'Senha incorreta.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT to_char(dia, 'DD/MM/YYYY') AS dia, COUNT(*)::int AS pessoas,
              COUNT(*) FILTER (WHERE origem = 'app')::int AS app,
              COUNT(*) FILTER (WHERE origem = 'iphone')::int AS iphone,
              COUNT(*) FILTER (WHERE origem = 'site')::int AS site
       FROM aberturas
       WHERE dia >= (NOW() AT TIME ZONE 'America/Sao_Paulo')::date - 29
       GROUP BY aberturas.dia
       ORDER BY aberturas.dia DESC`
    );
    const total = await pool.query(
      `SELECT COUNT(DISTINCT device_id)::int AS unicos FROM aberturas
       WHERE dia >= (NOW() AT TIME ZONE 'America/Sao_Paulo')::date - 29`
    );
    res.json({ dias: rows, unicos30: total.rows[0].unicos });
  } catch (err) {
    console.error('Erro ao listar aberturas:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

// ============================================
// AVISOS DE VENCIMENTO POR WHATSAPP
// ============================================
// Avisa por WhatsApp (API oficial da Meta, mensagem modelo) quem esta com a
// assinatura do perfil ou o anuncio do banner PERTO de vencer ou ja vencido.
// Liga/desliga no painel admin (aba Avisos). Comeca DESLIGADO.
// Cada aviso sai uma unica vez por vencimento ('quase' e 'venceu'); se a pessoa
// renovar, o novo vencimento gera novos avisos.
// Variaveis no Railway: WHATSAPP_TOKEN, WHATSAPP_PHONE_ID (obrigatorias),
// WHATSAPP_TEMPLATE_ASSINATURA, WHATSAPP_TEMPLATE_ANUNCIO, WHATSAPP_IDIOMA.
const AVISO_DIAS_ANTES = 3;       // avisa quando faltam ate 3 dias
const AVISO_DIAS_DEPOIS = 7;      // ainda avisa "venceu" ate 7 dias depois
const AVISO_MAX_POR_RODADA = 100;
const WPP_TOKEN = process.env.WHATSAPP_TOKEN;
const WPP_PHONE_ID = process.env.WHATSAPP_PHONE_ID;
const WPP_TPL_ASSINATURA = process.env.WHATSAPP_TEMPLATE_ASSINATURA || 'aviso_assinatura';
const WPP_TPL_ANUNCIO = process.env.WHATSAPP_TEMPLATE_ANUNCIO || 'aviso_anuncio';
const WPP_IDIOMA = process.env.WHATSAPP_IDIOMA || 'pt_BR';
const wppConfigurado = () => !!(WPP_TOKEN && WPP_PHONE_ID);

pool.query(
  `CREATE TABLE IF NOT EXISTS avisos_vencimento (
     tipo TEXT NOT NULL,
     ref_id INTEGER NOT NULL,
     etapa TEXT NOT NULL,
     vence_em TEXT NOT NULL,
     enviado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     PRIMARY KEY (tipo, ref_id, etapa, vence_em)
   )`
).catch(err => console.error('Erro ao criar tabela avisos_vencimento:', err.message));

async function avisosAtivo() {
  const r = await pool.query(`SELECT valor FROM configuracoes WHERE chave = 'avisos_zap_ativo'`);
  return r.rows.length > 0 && r.rows[0].valor === 'true';
}

function foneWpp(bruto) {
  const d = String(bruto || '').replace(/\D/g, '');
  if (d.startsWith('55') && d.length >= 12) return d;
  if (d.length === 10 || d.length === 11) return '55' + d;
  return null;
}

function textoSituacao(venceEm) {
  const diff = new Date(venceEm).getTime() - Date.now();
  if (diff <= 0) return 'venceu';
  if (diff < 24 * 3600 * 1000) return 'vence hoje';
  const dias = Math.ceil(diff / (24 * 3600 * 1000));
  return dias === 1 ? 'vence amanhã' : `vence em ${dias} dias`;
}

// Texto do aviso quando voce envia pelo seu proprio WhatsApp (wa.me).
function textoAvisoManual(i) {
  if (i.tipo === 'assinatura') {
    return `Olá, ${i.nome}! Aqui é do DivinópolisTem. Seu cadastro ${i.situacao}. Para renovar é só abrir o app ou acessar ${i.link} Qualquer dúvida, é só responder aqui.`;
  }
  return `Olá! Aqui é do DivinópolisTem. Seu anúncio no banner ${i.situacao}. Para renovar, acesse ${i.link} Qualquer dúvida, é só responder aqui.`;
}

async function enviarModeloWpp(para, modelo, parametros) {
  const resp = await fetch(`https://graph.facebook.com/v20.0/${WPP_PHONE_ID}/messages`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${WPP_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: para,
      type: 'template',
      template: {
        name: modelo,
        language: { code: WPP_IDIOMA },
        components: [{ type: 'body', parameters: parametros.map(t => ({ type: 'text', text: String(t) })) }]
      }
    })
  });
  const dados = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error((dados.error && dados.error.message) || `HTTP ${resp.status}`);
  return dados;
}

// Quem deve receber aviso agora (e que ainda nao recebeu).
async function avisosPendentes() {
  const lista = [];
  const janela = `BETWEEN NOW() - INTERVAL '${AVISO_DIAS_DEPOIS} days' AND NOW() + INTERVAL '${AVISO_DIAS_ANTES} days'`;

  const p = await pool.query(
    `SELECT id, nome, whatsapp, assinatura_vence_em AS vence_em
       FROM prestadores
      WHERE ativo = true AND assinatura_vence_em IS NOT NULL AND assinatura_vence_em ${janela}`
  );
  for (const r of p.rows) {
    lista.push({ tipo: 'assinatura', ref_id: r.id, nome: r.nome, fone: foneWpp(r.whatsapp), vence_em: r.vence_em, link: `${SITE_BASE}/meus-perfis.html` });
  }
  const a = await pool.query(
    `SELECT id, whatsapp, token, vence_em
       FROM anuncios
      WHERE status = 'ativo' AND vence_em IS NOT NULL AND vence_em ${janela}
        AND COALESCE(whatsapp, '') <> '' AND token IS NOT NULL`
  );
  for (const r of a.rows) {
    lista.push({ tipo: 'anuncio', ref_id: r.id, nome: 'Anúncio #' + r.id, fone: foneWpp(r.whatsapp), vence_em: r.vence_em, link: `${SITE_BASE}/anunciar.html?token=${r.token}` });
  }

  const pendentes = [];
  for (const it of lista) {
    it.etapa = new Date(it.vence_em).getTime() > Date.now() ? 'quase' : 'venceu';
    it.situacao = textoSituacao(it.vence_em);
    it.venceChave = new Date(it.vence_em).toISOString();
    const ja = await pool.query(
      `SELECT 1 FROM avisos_vencimento WHERE tipo = $1 AND ref_id = $2 AND etapa = $3 AND vence_em = $4`,
      [it.tipo, it.ref_id, it.etapa, it.venceChave]
    );
    if (ja.rows.length === 0) pendentes.push(it);
  }
  return pendentes;
}

let avisosRodando = false;
async function rodarAvisos(simular) {
  const pendentes = await avisosPendentes();
  if (simular) {
    return { simulacao: true, total: pendentes.length, lista: pendentes.map(i => ({
      tipo: i.tipo, ref_id: i.ref_id, nome: i.nome, fone: i.fone, etapa: i.etapa, situacao: i.situacao,
      vence_em: i.venceChave, texto: textoAvisoManual(i)
    })) };
  }
  if (avisosRodando) return { enviados: 0, erros: 0, ocupado: true };
  avisosRodando = true;
  let enviados = 0, erros = 0, semFone = 0;
  const detalhes = [];
  try {
    for (const it of pendentes.slice(0, AVISO_MAX_POR_RODADA)) {
      if (!it.fone) { semFone++; continue; }
      try {
        if (it.tipo === 'assinatura') await enviarModeloWpp(it.fone, WPP_TPL_ASSINATURA, [it.nome, it.situacao, it.link]);
        else await enviarModeloWpp(it.fone, WPP_TPL_ANUNCIO, [it.situacao, it.link]);
        await pool.query(
          `INSERT INTO avisos_vencimento (tipo, ref_id, etapa, vence_em) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
          [it.tipo, it.ref_id, it.etapa, it.venceChave]
        );
        enviados++;
      } catch (e) {
        erros++;
        detalhes.push(`${it.nome}: ${e.message}`);
        console.error('Aviso WhatsApp falhou:', it.tipo, it.ref_id, e.message);
      }
      await new Promise(ok => setTimeout(ok, 1000));
    }
  } finally {
    avisosRodando = false;
  }
  return { enviados, erros, semFone, detalhes: detalhes.slice(0, 5) };
}

// Roda de 30 em 30 minutos, so das 9h as 19h (Brasilia) e so se estiver ligado.
setInterval(async () => {
  try {
    const hora = parseInt(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hour12: false }), 10) % 24;
    if (hora < 9 || hora >= 19) return;
    if (!wppConfigurado() || !(await avisosAtivo())) return;
    const r = await rodarAvisos(false);
    if (r.enviados || r.erros) console.log('Avisos de vencimento:', JSON.stringify(r));
  } catch (err) {
    console.error('Erro na rotina de avisos:', err.message);
  }
}, 30 * 60 * 1000);

app.post('/admin/avisos/status', async (req, res) => {
  const { senha } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  try {
    const ult = await pool.query(
      `SELECT tipo, etapa, to_char(enviado_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI') AS quando
         FROM avisos_vencimento ORDER BY enviado_em DESC LIMIT 8`
    );
    res.json({ ativo: await avisosAtivo(), configurado: wppConfigurado(), ultimos: ult.rows });
  } catch (err) {
    console.error('Erro status avisos:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

app.post('/admin/avisos/alternar', async (req, res) => {
  const { senha, ativo } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  try {
    await pool.query(
      `INSERT INTO configuracoes (chave, valor) VALUES ('avisos_zap_ativo', $1)
       ON CONFLICT (chave) DO UPDATE SET valor = $1`,
      [ativo ? 'true' : 'false']
    );
    res.json({ ativo: !!ativo, configurado: wppConfigurado() });
  } catch (err) {
    console.error('Erro ao alternar avisos:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

app.post('/admin/avisos/simular', async (req, res) => {
  const { senha } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  try {
    res.json(await rodarAvisos(true));
  } catch (err) {
    console.error('Erro ao simular avisos:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

app.post('/admin/avisos/marcar', async (req, res) => {
  const { senha, tipo, ref_id, etapa, vence_em } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  if (!['assinatura', 'anuncio'].includes(tipo) || !['quase', 'venceu'].includes(etapa) || !ref_id || !vence_em) {
    return res.status(400).json({ erro: 'Dados inválidos.' });
  }
  try {
    await pool.query(
      `INSERT INTO avisos_vencimento (tipo, ref_id, etapa, vence_em) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [tipo, parseInt(ref_id, 10), etapa, String(vence_em)]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Erro ao marcar aviso:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

app.post('/admin/avisos/enviar-agora', async (req, res) => {
  const { senha } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  if (!wppConfigurado()) return res.status(400).json({ erro: 'WhatsApp ainda não configurado no servidor (WHATSAPP_TOKEN e WHATSAPP_PHONE_ID).' });
  try {
    if (!(await avisosAtivo())) return res.status(400).json({ erro: 'Os avisos estão desligados. Ligue o botão primeiro.' });
    res.json(await rodarAvisos(false));
  } catch (err) {
    console.error('Erro ao enviar avisos:', err);
    res.status(500).json({ erro: 'Erro no servidor.' });
  }
});

app.post('/admin/avisos/teste', async (req, res) => {
  const { senha, numero, tipo } = req.body;
  if (senha !== ADMIN_PASSWORD) return res.status(401).json({ erro: 'Senha incorreta.' });
  if (!wppConfigurado()) return res.status(400).json({ erro: 'WhatsApp ainda não configurado no servidor (WHATSAPP_TOKEN e WHATSAPP_PHONE_ID).' });
  const fone = foneWpp(numero);
  if (!fone) return res.status(400).json({ erro: 'Número inválido. Use DDD + número.' });
  try {
    if (tipo === 'anuncio') await enviarModeloWpp(fone, WPP_TPL_ANUNCIO, ['vence em 3 dias', `${SITE_BASE}/anunciar.html`]);
    else await enviarModeloWpp(fone, WPP_TPL_ASSINATURA, ['Teste', 'vence em 3 dias', `${SITE_BASE}/meus-perfis.html`]);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ erro: 'Falha ao enviar: ' + err.message });
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`DivinópolisTem server rodando na porta ${PORT}`));
