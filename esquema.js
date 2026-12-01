// Cria (se ainda não existirem) as tabelas e colunas que o servidor usa.
// Pode rodar a cada início do servidor: tudo aqui é "IF NOT EXISTS".
// As tabelas das fofocas são criadas pelo fofocas.js.

const COMANDOS = [
  `CREATE EXTENSION IF NOT EXISTS unaccent`,
  `CREATE EXTENSION IF NOT EXISTS pg_trgm`,

  `CREATE TABLE IF NOT EXISTS prestadores (
     id SERIAL PRIMARY KEY,
     device_id TEXT NOT NULL,
     nome TEXT NOT NULL,
     categoria TEXT NOT NULL,
     bairro TEXT NOT NULL,
     whatsapp TEXT NOT NULL
   )`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS descricao TEXT`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS foto_url TEXT`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS galeria TEXT[] DEFAULT '{}'`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS instagram_url TEXT`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS tiktok_url TEXT`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS youtube_url TEXT`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS horario_funcionamento TEXT`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS site_url TEXT`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS horario_estruturado JSONB`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS ativo BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS sinalizado BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS assinatura_status TEXT NOT NULL DEFAULT 'trial'`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS assinatura_vence_em TIMESTAMPTZ DEFAULT (now() + interval '30 days')`,
  `ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now()`,

  `CREATE TABLE IF NOT EXISTS denuncias_perfil (
     id SERIAL PRIMARY KEY,
     prestador_id INTEGER NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
     motivo TEXT,
     criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,

  `CREATE TABLE IF NOT EXISTS configuracoes (
     chave TEXT PRIMARY KEY,
     valor TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS anuncios (
     id SERIAL PRIMARY KEY,
     token TEXT UNIQUE,
     imagem_url TEXT,
     whatsapp TEXT,
     link TEXT,
     ativo BOOLEAN NOT NULL DEFAULT false,
     ordem INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'ativo',
     vence_em TIMESTAMPTZ,
     criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `ALTER TABLE anuncios ADD COLUMN IF NOT EXISTS link TEXT`,

  `CREATE TABLE IF NOT EXISTS vagas (
     id SERIAL PRIMARY KEY,
     device_id TEXT NOT NULL,
     empresa_nome TEXT NOT NULL,
     whatsapp TEXT NOT NULL,
     area TEXT NOT NULL,
     cargo TEXT NOT NULL,
     descricao TEXT,
     tipo_contrato TEXT,
     salario TEXT,
     bairro TEXT NOT NULL,
     ativa BOOLEAN NOT NULL DEFAULT true,
     sinalizada BOOLEAN NOT NULL DEFAULT false,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS denuncias_vaga (
     id SERIAL PRIMARY KEY,
     vaga_id INTEGER NOT NULL REFERENCES vagas(id) ON DELETE CASCADE,
     motivo TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS vaga_dispositivos (
     whatsapp TEXT NOT NULL,
     device_id TEXT NOT NULL,
     criado_em TIMESTAMPTZ DEFAULT NOW(),
     PRIMARY KEY (whatsapp, device_id)
   )`,
];

async function garantirEsquema(pool) {
  for (const sql of COMANDOS) {
    try {
      await pool.query(sql);
    } catch (err) {
      console.error('Esquema: erro em "' + sql.trim().split('\n')[0].slice(0, 70) + '":', err.message);
    }
  }
  console.log('Esquema do banco conferido.');
}

module.exports = { garantirEsquema, COMANDOS };
