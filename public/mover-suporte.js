// Poe o botao Suporte ao lado da busca (a busca fica mais curta) e tira ele do rodape.
// Uso: node mover-suporte.js <pasta do app>
const fs = require('fs'), path = require('path')
const raiz = process.argv[2]
if (!raiz) { console.log('Uso: node mover-suporte.js D:\\DivinopolisTem'); process.exit(1) }
const f = path.join(raiz, 'src', 'screens', 'ListaPrestadores.tsx')
const bruto = fs.readFileSync(f, 'utf8'), crlf = bruto.includes('\r\n')
let s = bruto.replace(/\r\n/g, '\n')
const erro = t => { console.log('ERRO: ' + t + ' (me mande esse arquivo)'); process.exit(1) }
if (s.includes('btnSuporteBusca')) { console.log('OK  ja estava feito'); process.exit(0) }

// 1) tira o Suporte do rodape
const rodape = s.indexOf('styles.footerFixo')
const link = rodape < 0 ? -1 : s.indexOf('wa.me/5537991988119', rodape)
if (link < 0) erro('botao Suporte do rodape nao encontrado')
const ini = s.lastIndexOf('<', link)
const tag = (s.slice(ini).match(/^<([A-Za-z0-9]+)/) || [])[1]
const fimTag = s.indexOf('</' + tag + '>', link)
if (!tag || fimTag < 0) erro('fim do botao Suporte nao encontrado')
const linhaIni = s.lastIndexOf('\n', ini) + 1, linhaFim = s.indexOf('\n', fimTag) + 1
s = s.slice(0, linhaIni) + s.slice(linhaFim)

// 2) "Compartilhar" volta (agora so 3 botoes)
s = s.replace(/📤 Divulgar<\/Text>/, '📤 Compartilhar</Text>')

// 3) caixa de busca: fica numa linha com o botao Suporte
const caixa = s.indexOf('<View style={styles.searchBox}>')
if (caixa < 0) erro('caixa de busca nao encontrada')
let prof = 0, fim = -1
const re = /<View\b[^>]*?(\/?)>|<\/View>/g
re.lastIndex = caixa
for (let m; (m = re.exec(s)); ) {
  if (m[0] === '</View>') { prof--; if (prof === 0) { fim = m.index + m[0].length; break } }
  else if (m[1] !== '/') prof++
}
if (fim < 0) erro('fim da caixa de busca nao encontrado')
const trecho = s.slice(caixa, fim).replace('<View style={styles.searchBox}>', '<View style={[styles.searchBox, { flex: 1 }]}>').replace(/Buscar por categoria \(ex:\s*costureira\)\.\.\./, 'Buscar categoria...')
const botao = `<TouchableOpacity
        style={{ alignSelf: 'stretch', justifyContent: 'center', paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: '#d3def5', backgroundColor: '#eaf0ff' }}
        onPress={() => Linking.openURL('https://wa.me/5537991988119')}
      >
        <Text style={{ color: tema.azul, fontSize: 12.5, fontWeight: '700' }} numberOfLines={1}>💬 Suporte</Text>
      </TouchableOpacity>`
const novo = `<View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }} testID="btnSuporteBusca">\n      ${trecho}\n      ${botao}\n    </View>`
s = s.slice(0, caixa) + novo + s.slice(fim)

if (!/\bLinking\b/.test(s.split('\n').slice(0, 40).join('\n'))) erro('Linking nao esta importado')
if (!fs.existsSync(f + '.bak-suporte')) fs.copyFileSync(f, f + '.bak-suporte')
fs.writeFileSync(f, crlf ? s.replace(/\n/g, '\r\n') : s)
console.log('OK  Suporte ao lado da busca; rodape com 3 botoes')
