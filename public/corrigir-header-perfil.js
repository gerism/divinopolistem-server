// "Meu Perfil" no topo: se a consulta ao servidor falhar (internet lenta, servidor acordando),
// o app tenta de novo (4 vezes) em vez de mostrar "+ Cadastre-se", e atualiza ao voltar para a tela.
// Uso: node corrigir-header-perfil.js <pasta do app>
const fs = require('fs'), path = require('path')
const raiz = process.argv[2]
if (!raiz) { console.log('Uso: node corrigir-header-perfil.js D:\\ClaudioTem'); process.exit(1) }
const erro = t => { console.log('ERRO: ' + t + ' (me mande esse arquivo)'); process.exit(1) }
const ler = p => { const b = fs.readFileSync(p, 'utf8'); return { s: b.replace(/\r\n/g, '\n'), crlf: b.includes('\r\n') } }
const gravar = (p, s, crlf) => { if (!fs.existsSync(p + '.bak-header')) fs.copyFileSync(p, p + '.bak-header'); fs.writeFileSync(p, crlf ? s.replace(/\n/g, '\r\n') : s) }

// 1) api.ts: funcao que diz se a consulta funcionou
const fApi = path.join(raiz, 'src', 'services', 'api.ts')
let { s: api, crlf: crApi } = ler(fApi)
if (!api.includes('consultarMeuPerfil')) {
  if (!api.includes('fetchComTimeout') || !api.includes('BASE_URL')) erro('api.ts diferente do esperado')
  api = api.replace(/\n*$/, '\n') + `
// Igual a buscarMeuPerfilId, mas diz se a consulta FUNCIONOU (ok=false = erro de rede/servidor, nao "sem perfil")
export async function consultarMeuPerfil(deviceId: string): Promise<{ ok: boolean; id: number | null }> {
  try {
    const resp = await fetchComTimeout(\`\${BASE_URL}/prestadores/meu?device_id=\${encodeURIComponent(deviceId)}\`);
    if (!resp.ok) return { ok: false, id: null };
    const dados = await resp.json();
    return { ok: true, id: Array.isArray(dados) && dados.length > 0 ? dados[0].id : null };
  } catch {
    return { ok: false, id: null };
  }
}
`
  gravar(fApi, api, crApi); console.log('OK  api.ts')
} else console.log('OK  api.ts ja tinha')

// 2) AppNavigator.tsx
const fNav = path.join(raiz, 'src', 'navigation', 'AppNavigator.tsx')
let { s, crlf } = ler(fNav)
if (s.includes('consultarMeuPerfil')) { console.log('OK  AppNavigator.tsx ja estava feito'); process.exit(0) }
const imp = s.match(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/services\/api';?/)
if (!imp || !imp[1].includes('buscarMeuPerfilId')) erro('import de ../services/api nao encontrado')
s = s.replace(imp[0], imp[0].replace('buscarMeuPerfilId', 'buscarMeuPerfilId, consultarMeuPerfil'))
const marca = 'const [meuPerfilId, setMeuPerfilId] = useState<number | null>(null);'
const a = s.indexOf(marca)
const b = a < 0 ? -1 : s.indexOf('return (', a)
if (a < 0 || b < 0) erro('HeaderBotaoPerfil nao encontrado')
const novo = marca + `

  useEffect(() => {
    let ativo = true;
    const atualizar = async () => {
      const deviceId = await DeviceInfo.getUniqueId();
      // tenta ate 4 vezes: internet lenta ou servidor acordando nao pode virar "Cadastre-se"
      for (let t = 0; t < 4 && ativo; t++) {
        const r = await consultarMeuPerfil(deviceId);
        if (r.ok) { if (ativo) setMeuPerfilId(r.id); return; }
        await new Promise<void>((res) => setTimeout(res, 1500 * (t + 1)));
      }
    };
    atualizar().catch(() => {});
    // ao voltar para a tela (depois de cadastrar/recuperar), consulta de novo
    const sair = navigation.addListener('focus', () => { atualizar().catch(() => {}); });
    return () => { ativo = false; sair(); };
  }, [navigation]);

  `
s = s.slice(0, a) + novo + s.slice(b)
gravar(fNav, s, crlf); console.log('OK  AppNavigator.tsx. Gere o app de novo para valer.')
