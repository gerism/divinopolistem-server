// Trava o tamanho das letras do app (ignora "Tamanho da fonte" do celular).
// Funciona no React Native novo (0.86): intercepta a criacao de todo <Text> e <TextInput>.
// Uso: node travar-fonte.js <pasta do app>
const fs = require('fs'), path = require('path')
const raiz = process.argv[2]
if (!raiz) { console.log('Uso: node travar-fonte.js D:\\ClaudioTem'); process.exit(1) }
const f = path.join(raiz, 'index.js')
if (!fs.existsSync(f)) { console.log('ERRO: index.js nao encontrado em ' + raiz); process.exit(1) }
const bruto = fs.readFileSync(f, 'utf8'), crlf = bruto.includes('\r\n')
let s = bruto.replace(/\r\n/g, '\n')
if (s.includes('TRAVAR-FONTE-V3')) { console.log('OK  ja estava feito (versao nova)'); process.exit(0) }

// tira as versoes anteriores (a 1 nao funcionava no RN 0.86; a 2 usava require(variavel), que o Metro nao aceita)
const velho = s.indexOf('// TRAVAR-FONTE')
if (velho >= 0) {
  const fimVelho = s.indexOf('\n})();', velho)
  if (fimVelho < 0) { console.log('ERRO: bloco antigo nao reconhecido (me mande o index.js)'); process.exit(1) }
  s = s.slice(0, velho) + s.slice(fimVelho + '\n})();'.length).replace(/^\n+/, '')
}

const bloco = `// TRAVAR-FONTE-V3: o tamanho das letras nao muda com a configuracao de fonte do celular
;(() => {
  const RN = require('react-native');
  const React = require('react');
  const alvos = [RN.Text, RN.TextInput].filter(Boolean);
  const mexer = (type, props) =>
    alvos.includes(type) && props && props.allowFontScaling === undefined
      ? { ...props, allowFontScaling: false }
      : props;
  const criar = React.createElement;
  React.createElement = function (type, props, ...resto) {
    return criar.call(this, type, mexer(type, props), ...resto);
  };
  const trocar = (rt) => {
    ['jsx', 'jsxs', 'jsxDEV'].forEach((fn) => {
      const orig = rt[fn];
      if (typeof orig === 'function') {
        rt[fn] = function (type, props, ...resto) {
          return orig.call(this, type, mexer(type, props), ...resto);
        };
      }
    });
  };
  try { trocar(require('react/jsx-runtime')); } catch (e) {}
  try { trocar(require('react/jsx-dev-runtime')); } catch (e) {}
})();

`
const i = s.indexOf('AppRegistry.registerComponent')
if (i < 0) { console.log('ERRO: AppRegistry.registerComponent nao encontrado (me mande o index.js)'); process.exit(1) }
const ini = s.lastIndexOf('\n', i) + 1
s = s.slice(0, ini) + bloco + s.slice(ini)
if (!fs.existsSync(f + '.bak-fonte3')) fs.copyFileSync(f, f + '.bak-fonte3')
fs.writeFileSync(f, crlf ? s.replace(/\n/g, '\r\n') : s)
console.log('OK  index.js: letras travadas. Gere o app de novo (ou recarregue o debug) para valer.')
