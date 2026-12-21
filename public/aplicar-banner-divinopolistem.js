// DivinopolisTem: coloca o banner AdMob (TESTE) embaixo do Mural e do Caca-palavras.
// Uso (na pasta D:\ClaudioTem): node aplicar-banner.js
const fs = require('fs'), path = require('path');
const raiz = process.cwd();
const nav = path.join(raiz, 'src', 'navigation', 'AppNavigator.tsx');
const dirAds = path.join(raiz, 'src', 'ads');
if (!fs.existsSync(nav)) { console.log('ERRO: rode na pasta D:\\ClaudioTem'); process.exit(1); }

const banner = `// src/ads/BannerRodape.tsx
// Banner AdMob fixo embaixo das telas (Mural, Caca-palavras).
// POR ENQUANTO usa o ID de TESTE do Google. Antes de publicar de verdade: crie o bloco de BANNER no AdMob
// e coloque o ID em ID_REAL (e troque USAR_TESTE para false).
import React, { useState } from 'react';
import { View } from 'react-native';
import { BannerAd, BannerAdSize, TestIds } from 'react-native-google-mobile-ads';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const ID_REAL = '';
const USAR_TESTE = true;
const ID_BANNER = USAR_TESTE || __DEV__ ? TestIds.BANNER : ID_REAL;

export default function BannerRodape() {
  const [falhou, setFalhou] = useState(false);
  const insets = useSafeAreaInsets();
  if (!ID_BANNER || falhou) return null;
  return (
    <View style={{ alignItems: 'center', backgroundColor: '#ffffff', paddingBottom: insets.bottom }}>
      <BannerAd
        unitId={ID_BANNER}
        size={BannerAdSize.ANCHORED_ADAPTIVE_BANNER}
        onAdFailedToLoad={() => setFalhou(true)}
      />
    </View>
  );
}
`;
{
  const t = fs.readFileSync(nav, 'utf8');
  if (!t.includes('BANNER-RODAPE')) {
    if (!/import[^;]*\buseState\b[^;]*from 'react'/.test(t)) { console.log("ERRO: AppNavigator.tsx nao importa useState. Nada foi alterado."); process.exit(1); }
    if (!/import[^;]*\bView\b[^;]*from 'react-native'/.test(t)) { console.log("ERRO: AppNavigator.tsx nao importa View. Nada foi alterado."); process.exit(1); }
  }
}
fs.mkdirSync(dirAds, { recursive: true });
const arqBanner = path.join(dirAds, 'BannerRodape.tsx');
if (!fs.existsSync(arqBanner)) { fs.writeFileSync(arqBanner, banner); console.log('criado src/ads/BannerRodape.tsx'); }
else console.log('BannerRodape.tsx ja existe (mantido)');

let s = fs.readFileSync(nav, 'utf8');
const crlf = s.includes('\r\n');
s = s.replace(/\r\n/g, '\n');
if (s.includes('BANNER-RODAPE')) { console.log('AppNavigator ja tem o banner. Nada a fazer.'); process.exit(0); }
fs.copyFileSync(nav, nav + '.bak-banner');

const trocas = [
  ["import { NavigationContainer } from '@react-navigation/native';",
   "import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';\nimport { SafeAreaProvider } from 'react-native-safe-area-context';\nimport BannerRodape from '../ads/BannerRodape'; // BANNER-RODAPE"],
  ["export default function AppNavigator() {\n  return (\n    <NavigationContainer>",
   "const TELAS_COM_BANNER = ['Fofocas', 'Cacapalavras'];\n\nexport default function AppNavigator() {\n  const navRef = useNavigationContainerRef();\n  const [telaAtual, setTelaAtual] = useState<string>('ListaPrestadores');\n  const atualizarTela = () => setTelaAtual(navRef.getCurrentRoute()?.name ?? 'ListaPrestadores');\n  return (\n    <SafeAreaProvider>\n    <View style={{ flex: 1 }}>\n    <View style={{ flex: 1 }}>\n    <NavigationContainer ref={navRef} onReady={atualizarTela} onStateChange={atualizarTela}>"],
  ["      </Stack.Navigator>\n    </NavigationContainer>\n  );\n}",
   "      </Stack.Navigator>\n    </NavigationContainer>\n    </View>\n    {TELAS_COM_BANNER.includes(telaAtual) && <BannerRodape />}\n    </View>\n    </SafeAreaProvider>\n  );\n}"],
];
for (const [a, b] of trocas) {
  if (!s.includes(a)) { console.log('ERRO: trecho nao encontrado:\n' + a.slice(0, 80)); process.exit(1); }
  s = s.replace(a, b);
}
if (crlf) s = s.replace(/\n/g, '\r\n');
fs.writeFileSync(nav, s);
console.log('OK: AppNavigator atualizado (backup .bak-banner).');
