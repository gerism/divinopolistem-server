CREATE TABLE prestadores (
  id SERIAL PRIMARY KEY,
  device_id TEXT NOT NULL,
  nome TEXT NOT NULL,
  categoria TEXT NOT NULL,
  bairro TEXT NOT NULL,
  whatsapp TEXT NOT NULL,
  descricao TEXT,
  foto_url TEXT,
  galeria TEXT[] DEFAULT '{}',
  instagram_url TEXT,
  tiktok_url TEXT,
  youtube_url TEXT,
  horario_funcionamento TEXT,
  pago BOOLEAN DEFAULT FALSE,
  purchase_token TEXT,
  ativo BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_prestadores_categoria ON prestadores (LOWER(categoria));
CREATE INDEX idx_prestadores_bairro ON prestadores (LOWER(bairro));
CREATE INDEX idx_prestadores_device ON prestadores (device_id);