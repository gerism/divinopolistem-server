// Aumenta o texto dos nomes das categorias (tela inicial do app).
// Uso: node aumentar-categorias.js <pasta do app> [aumento em pontos, padrao 2]
const fs = require('fs'), path = require('path')
const raiz = process.argv[2], mais = parseFloat(process.argv[3] || '2')
if (!raiz) { console.log('Uso: node aumentar-categorias.js D:\\ClaudioTem'); process.exit(1) }
const f = path.join(raiz, 'src', 'screens', 'ListaPrestadores.tsx')
const bruto = fs.readFileSync(f, 'utf8'), crlf = bruto.includes('\r\n')
let s = bruto.replace(/\r\n/g, '\n')
const erro = t => { console.log('ERRO: ' + t + ' (me mande esse arquivo)'); process.exit(1) }
if (s.includes('/* cat+ */')) { console.log('OK  ja estava feito'); process.exit(0) }
const m = s.match(/(\n\s*catNome:\s*\{)([^}]*)(\})/)
if (!m) erro('estilo catNome nao encontrado')
let corpo = m[2]
const fs1 = corpo.match(/fontSize:\s*([\d.]+)/)
if (fs1) corpo = corpo.replace(fs1[0], 'fontSize: ' + (parseFloat(fs1[1]) + mais))
else corpo += ' fontSize: ' + (11.5 + mais) + ','
const lh = corpo.match(/lineHeight:\s*([\d.]+)/)
if (lh) corpo = corpo.replace(lh[0], 'lineHeight: ' + (parseFloat(lh[1]) + mais))
s = s.replace(m[0], m[1] + corpo.replace(/\s*$/, ' ') + '/* cat+ */' + ' ' + m[3])
// nomes compridos (Contabilidade, Supermercado) encolhem um pouco em vez de quebrar no meio
const t = '<Text style={[styles.catNome, ativa && styles.catNomeAtivo]} numberOfLines={2}>'
if (s.includes(t)) s = s.replace(t, '<Text style={[styles.catNome, ativa && styles.catNomeAtivo]} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8}>')
else console.log('AVISO: Text do nome da categoria nao encontrado (so o tamanho foi alterado)')
if (!fs.existsSync(f + '.bak-cat')) fs.copyFileSync(f, f + '.bak-cat')
fs.writeFileSync(f, crlf ? s.replace(/\n/g, '\r\n') : s)
console.log('OK  nomes das categorias +' + mais + ' pontos')
