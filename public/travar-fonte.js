// Trava o tamanho das letras do app (ignora "Tamanho da fonte" do celular).
// Uso: node travar-fonte.js <pasta do app>
const fs = require('fs'), path = require('path')
const raiz = process.argv[2]
if (!raiz) { console.log('Uso: node travar-fonte.js D:\\ClaudioTem'); process.exit(1) }
const f = path.join(raiz, 'index.js')
if (!fs.existsSync(f)) { console.log('ERRO: index.js nao encontrado em ' + raiz); process.exit(1) }
const bruto = fs.readFileSync(f, 'utf8'), crlf = bruto.includes('\r\n')
let s = bruto.replace(/\r\n/g, '\n')
if (s.includes('TRAVAR-FONTE')) { console.log('OK  ja estava feito'); process.exit(0) }
const bloco = `// TRAVAR-FONTE: o tamanho das letras nao muda com a configuracao de fonte do celular
;(() => {
  const RN = require('react-native');
  [RN.Text, RN.TextInput].forEach((C) => {
    if (!C) return;
    if (typeof C.render === 'function') {
      const orig = C.render;
      C.render = function (props, ref) { return orig.call(this, { ...props, allowFontScaling: false }, ref); };
    } else {
      C.defaultProps = { ...(C.defaultProps || {}), allowFontScaling: false };
    }
  });
})();

`
const i = s.indexOf('AppRegistry.registerComponent')
if (i < 0) { console.log('ERRO: AppRegistry.registerComponent nao encontrado (me mande o index.js)'); process.exit(1) }
const ini = s.lastIndexOf('\n', i) + 1
s = s.slice(0, ini) + bloco + s.slice(ini)
fs.copyFileSync(f, f + '.bak-fonte')
fs.writeFileSync(f, crlf ? s.replace(/\n/g, '\r\n') : s)
console.log('OK  index.js: letras travadas. Gere o app de novo para valer.')
