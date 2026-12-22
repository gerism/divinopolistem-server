// Service worker do Admin: so existe para permitir instalar como app.
// Nao guarda nada em cache (o painel sempre busca a versao mais nova).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
