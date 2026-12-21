// DivinopolisTem: conserta o botao "+ Cadastre-se" piscando no AppNavigator.tsx (trecho quebrado).
// Uso (na pasta D:\DivinopolisTem): node consertar-piscar.js
const fs = require('fs'), path = require('path');
const arq = path.join(process.cwd(), 'src', 'navigation', 'AppNavigator.tsx');
if (!fs.existsSync(arq)) { console.log('ERRO: rode na pasta D:\\DivinopolisTem'); process.exit(1); }
let s = fs.readFileSync(arq, 'utf8');
const crlf = s.includes('\r\n');
s = s.replace(/\r\n/g, '\n');
const quebrado = /(  \}, \[navigation\]\);\n)\n  return \(\) => anim\.stop\(\);\n  \}, \[meuPerfilId, pisca\]\);\n(  const opacidade = [^\n]*\n)/;
if (!quebrado.test(s)) {
  if (/const pisca = useRef/.test(s)) { console.log('Ja esta consertado (ou o trecho e outro). Nada alterado.'); process.exit(0); }
  console.log('ERRO: nao achei o trecho quebrado. Nada foi alterado. Me mande o resultado.'); process.exit(1);
}
fs.copyFileSync(arq, arq + '.bak-piscar');
const novo = `$1
  const pisca = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (meuPerfilId) return undefined;
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pisca, { toValue: 1, duration: 550, useNativeDriver: true }),
        Animated.timing(pisca, { toValue: 0, duration: 550, useNativeDriver: true }),
      ])
    );
    anim.start();
    return () => anim.stop();
  }, [meuPerfilId, pisca]);
$2`;
s = s.replace(quebrado, novo);
// garante o import de useRef
const imp = s.match(/import React,\s*\{([^}]*)\}\s*from 'react';/);
if (imp && !/\buseRef\b/.test(imp[1])) s = s.replace(imp[0], imp[0].replace('{', '{ useRef,').replace('{ useRef, ', '{ useRef, '));
else if (!imp && !/\buseRef\b/.test(s)) { console.log('AVISO: confira se useRef esta importado de react.'); }
if (crlf) s = s.replace(/\n/g, '\r\n');
fs.writeFileSync(arq, s);
console.log('OK: botao piscando consertado (backup .bak-piscar).');
