// DivinopolisTem (app): 8 categorias novas (lista, icone e cor).
// So escreve no DivinopolisTem. Baixa os icones do servidor.
const fs = require('fs'), path = require('path'), https = require('https')
const raiz = (process.env.DT_RAIZ || 'D:\\DivinopolisTem').trim()
const SERVIDOR = 'https://divinopolistem-server-production.up.railway.app'
const NOVAS = [
  ['Ar-condicionado e Eletrodomésticos', 'ar-condicionado-e-eletrodomesticos.png', '#0ea5e9'],
  ['Autopeças e Pneus', 'autopecas-e-pneus.png', '#475569'],
  ['Eventos e Festas', 'eventos-e-festas.png', '#ec4899'],
  ['Material de Construção', 'material-de-construcao.png', '#ea580c'],
  ['Motos', 'motos.png', '#dc2626'],
  ['Música e Bandas', 'musica-e-bandas.png', '#c026d3'],
  ['Pet Shop e Veterinário', 'pet-shop-e-veterinario.png', '#0d9488'],
  ['Salão de Festas e Chácaras', 'salao-de-festas-e-chacaras.png', '#16a34a'],
]
const fCat = path.join(raiz, 'src', 'constants', 'categorias.ts')
const fIco = path.join(raiz, 'src', 'constants', 'categoriaIcones.ts')
const pastaPng = path.join(raiz, 'src', 'assets', 'categorias')
const lerf = p => { const s = fs.readFileSync(p, 'utf8'); return { s: s.replace(/\r\n/g, '\n'), crlf: s.includes('\r\n') } }
const gravar = (p, s, crlf) => { if (!fs.existsSync(p + '.bak-cat')) fs.copyFileSync(p, p + '.bak-cat'); fs.writeFileSync(p, crlf ? s.replace(/\n/g, '\r\n') : s) }
const baixar = (url, destino) => new Promise((ok, falha) => {
  https.get(url, r => {
    if (r.statusCode !== 200) { r.resume(); return falha(new Error('HTTP ' + r.statusCode + ' em ' + url)) }
    const partes = []
    r.on('data', c => partes.push(c))
    r.on('end', () => { const b = Buffer.concat(partes); if (b.length < 2000) return falha(new Error('arquivo muito pequeno: ' + url)); fs.writeFileSync(destino, b); ok() })
  }).on('error', falha)
})
;(async () => {
  let erro = 0
  // 1) icones
  fs.mkdirSync(pastaPng, { recursive: true })
  for (const [, png] of NOVAS) {
    const destino = path.join(pastaPng, png)
    const local = path.join(__dirname, png)
    try {
      if (fs.existsSync(local)) fs.copyFileSync(local, destino)
      else await baixar(SERVIDOR + '/categorias/' + png, destino)
      console.log('OK  ' + png)
    } catch (e) { console.log('ERRO ao baixar ' + png + ': ' + e.message); erro++ }
  }
  if (erro) { console.log('Nao mexi nas listas porque faltaram icones. Me mande esse texto.'); process.exit(1) }
  // 2) lista de categorias
  {
    const { s, crlf } = lerf(fCat)
    const m = s.match(/(\[\s*\n)((?:\s*'[^']+',?\s*\n)+)(\s*\])/)
    if (!m) { console.log('ERRO: lista nao encontrada em categorias.ts'); process.exit(1) }
    const itens = [...m[2].matchAll(/'([^']+)'/g)].map(x => x[1])
    let novos = 0
    for (const [nome] of NOVAS) {
      if (itens.includes(nome)) continue
      let i = itens.findIndex(x => x !== 'Outro' && x !== 'Outros' && x.localeCompare(nome, 'pt') > 0)
      if (i < 0) i = itens.findIndex(x => x === 'Outro' || x === 'Outros')
      if (i < 0) i = itens.length
      itens.splice(i, 0, nome); novos++
    }
    if (novos) gravar(fCat, s.replace(m[0], m[1] + itens.map(x => `  '${x}',\n`).join('') + m[3]), crlf)
    console.log('OK  categorias.ts (' + itens.length + ' categorias, ' + novos + ' novas)')
  }
  // 3) icones e cores
  {
    let { s, crlf } = lerf(fIco)
    const addEm = (marcador, linha) => {
      const a = s.indexOf(marcador)
      if (a < 0) return false
      const fim = s.indexOf('\n}', s.indexOf('{', a))
      if (fim < 0) return false
      s = s.slice(0, fim) + '\n' + linha + s.slice(fim); return true
    }
    let novos = 0
    for (const [nome, png, cor] of NOVAS) {
      if (s.includes(`'${nome}'`)) continue
      const ok1 = addEm('ICONES_CATEGORIAS', `  '${nome}': require('../assets/categorias/${png}'),`)
      const ok2 = addEm('CORES_CATEGORIAS', `  '${nome}': '${cor}',`)
      if (!ok1 || !ok2) { console.log('ERRO: nao achei ICONES_CATEGORIAS/CORES_CATEGORIAS'); process.exit(1) }
      novos++
    }
    if (novos) gravar(fIco, s, crlf)
    console.log('OK  categoriaIcones.ts (' + novos + ' novas)')
  }
  console.log('Tudo certo.')
})()
