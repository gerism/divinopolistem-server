// Caca-palavras no app: cria a tela (WebView), registra a rota e poe o botao "Jogo".
// Uso:  node aplicar-cacapalavras.js <pasta do app> <endereco do servidor>
const fs = require('fs'), path = require('path')
const raiz = process.argv[2], servidor = (process.argv[3] || '').replace(/\/+$/, '')
if (!raiz || !servidor) { console.log('Uso: node aplicar-cacapalavras.js D:\\DivinopolisTem https://divinopolistem-server-production.up.railway.app'); process.exit(1) }
const lerf = p => { const s = fs.readFileSync(p, 'utf8'); return { s: s.replace(/\r\n/g, '\n'), crlf: s.includes('\r\n') } }
const gravar = (p, s, crlf) => { if (!fs.existsSync(p + '.bak-jogo')) fs.copyFileSync(p, p + '.bak-jogo'); fs.writeFileSync(p, crlf ? s.replace(/\n/g, '\r\n') : s) }

const TELA = `// src/screens/Cacapalavras.tsx
// Caca-palavras: a tela e a mesma pagina do site (public/cacapalavras.html),
// aberta dentro do app. O recorde e a grade ficam no servidor.
import React, { useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { WebView } from 'react-native-webview';

const API_BASE = '__API__';
const URL_JOGO = API_BASE + '/cacapalavras.html?app=1';

export default function Cacapalavras() {
  const ref = useRef<WebView>(null);
  const [falhou, setFalhou] = useState(false);

  if (falhou) {
    return (
      <View style={styles.centro}>
        <Text style={styles.msg}>Sem conexao. O jogo precisa de internet.</Text>
        <TouchableOpacity style={styles.btn} onPress={() => setFalhou(false)}>
          <Text style={styles.btnTxt}>Tentar de novo</Text>
        </TouchableOpacity>
      </View>
    );
  }
  return (
    <WebView
      ref={ref}
      source={{ uri: URL_JOGO }}
      style={styles.web}
      javaScriptEnabled
      domStorageEnabled
      textZoom={100}
      overScrollMode="never"
      startInLoadingState
      renderLoading={() => (
        <View style={styles.centro}><ActivityIndicator size="large" color="#6d28d9" /></View>
      )}
      onError={() => setFalhou(true)}
      onHttpError={(e) => { if (e.nativeEvent.statusCode >= 500) setFalhou(true); }}
      onShouldStartLoadWithRequest={(req) => req.url.startsWith(API_BASE)}
    />
  );
}

const styles = StyleSheet.create({
  web: { flex: 1, backgroundColor: '#eef3ff' },
  centro: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#eef3ff', padding: 24 },
  msg: { fontSize: 16, fontWeight: '700', color: '#0f1b3d', textAlign: 'center', marginBottom: 16 },
  btn: { backgroundColor: '#6d28d9', paddingHorizontal: 24, paddingVertical: 12, borderRadius: 12 },
  btnTxt: { color: '#fff', fontWeight: '800', fontSize: 16 },
});
`.replace('__API__', servidor).split('#6d28d9').join(/divinopolis/i.test(servidor) ? '#6d28d9' : '#1d4ed8')

let erro = 0
const falha = t => { console.log('ERRO: ' + t); erro++ }

// 0) biblioteca do WebView
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(raiz, 'package.json'), 'utf8'))
  const tem = (pkg.dependencies || {})['react-native-webview']
  console.log(tem ? 'OK  react-native-webview ja esta instalado' : 'ATENCAO: falta instalar o react-native-webview (veja o comando abaixo)')
  global.faltaWebview = !tem
} catch { falha('package.json nao encontrado em ' + raiz) }

// 1) tela
const fTela = path.join(raiz, 'src', 'screens', 'Cacapalavras.tsx')
if (fs.existsSync(path.join(raiz, 'src', 'screens'))) { fs.writeFileSync(fTela, TELA); console.log('OK  src/screens/Cacapalavras.tsx') } else falha('pasta src/screens nao encontrada')

// 2) navegacao
const fNav = path.join(raiz, 'src', 'navigation', 'AppNavigator.tsx')
if (fs.existsSync(fNav)) {
  let { s, crlf } = lerf(fNav)
  if (s.includes('Cacapalavras')) console.log('OK  AppNavigator.tsx ja tinha o jogo')
  else {
    const a = "import Fofocas from '../screens/Fofocas';\n"
    const b = '  Fofocas: undefined;\n'
    const c = s.match(/<Stack\.Screen\s+name="Fofocas"[\s\S]*?\/>\n/)
    if (!s.includes(a) || !s.includes(b) || !c) falha('AppNavigator.tsx diferente do esperado (me mande esse arquivo)')
    else {
      s = s.replace(a, a + "import Cacapalavras from '../screens/Cacapalavras';\n").replace(b, b + '  Cacapalavras: undefined;\n')
      s = s.replace(c[0], c[0] + '        <Stack.Screen\n          name="Cacapalavras"\n          component={Cacapalavras}\n          options={{ title: \'Caça-palavras\' }}\n        />\n')
      gravar(fNav, s, crlf); console.log('OK  AppNavigator.tsx')
    }
  }
} else falha('AppNavigator.tsx nao encontrado')

// 3) botao na tela inicial
const fLista = path.join(raiz, 'src', 'screens', 'ListaPrestadores.tsx')
if (fs.existsSync(fLista)) {
  let { s, crlf } = lerf(fLista)
  if (s.includes("navigate('Cacapalavras')")) console.log('OK  ListaPrestadores.tsx ja tinha o botao')
  else {
    // acha o botao do Mural/Fofocas (TouchableOpacity ou Botao3D) e copia ele como botao do jogo
    const pos = s.indexOf("navigate('Fofocas')")
    const ini = pos < 0 ? -1 : s.lastIndexOf('<', pos)
    const tag = ini < 0 ? null : (s.slice(ini).match(/^<([A-Za-z0-9]+)/) || [])[1]
    const fimTag = tag ? s.indexOf('</' + tag + '>', pos) : -1
    if (!tag || fimTag < 0) falha('botao Fofocas/Mural nao encontrado em ListaPrestadores.tsx (me mande esse arquivo)')
    else {
      const fim = s.indexOf('\n', fimTag) + 1
      const original = s.slice(s.lastIndexOf('\n', ini) + 1, fim)
      let botao = original.replace("navigate('Fofocas')", "navigate('Cacapalavras')").replace(/(<Text[^>]*>)[^<]*(<\/Text>)/, '$1🧩 Jogo$2')
      s = s.slice(0, fim) + botao + s.slice(fim)
      gravar(fLista, s, crlf); console.log('OK  ListaPrestadores.tsx (botao 🧩 Jogo)')
    }
  }
} else falha('ListaPrestadores.tsx nao encontrado')

if (erro) { console.log('\nTeve erro: me mande esse texto.'); process.exit(1) }
console.log('\nPRONTO.' + (global.faltaWebview ? ' Falta rodar:  npm install react-native-webview' : ''))
