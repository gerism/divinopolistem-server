// Rodape com 4 botoes: o texto nao quebra mais de linha (encolhe um pouco se precisar).
// Uso: node corrigir-rodape.js <pasta do app>
const fs = require('fs'), path = require('path')
const raiz = process.argv[2]
if (!raiz) { console.log('Uso: node corrigir-rodape.js D:\\DivinopolisTem'); process.exit(1) }
const f = path.join(raiz, 'src', 'screens', 'ListaPrestadores.tsx')
const bruto = fs.readFileSync(f, 'utf8'), crlf = bruto.includes('\r\n')
let s = bruto.replace(/\r\n/g, '\n')
const velho = '<Text style={styles.footerFixoBtnText}>'
const novo = '<Text style={styles.footerFixoBtnText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>'
const n = s.split(velho).length - 1
if (!n) { console.log(s.includes('adjustsFontSizeToFit') ? 'OK  ja estava corrigido' : 'ERRO: texto dos botoes nao encontrado (me mande o arquivo)'); process.exit(0) }
if (!fs.existsSync(f + '.bak-rodape')) fs.copyFileSync(f, f + '.bak-rodape')
s = s.split(velho).join(novo)
fs.writeFileSync(f, crlf ? s.replace(/\n/g, '\r\n') : s)
console.log('OK  ' + n + ' botoes do rodape corrigidos')
