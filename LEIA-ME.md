# DivinópolisTem — servidor único (prestadores + vagas de emprego + mural)

Variáveis para colocar no Railway (serviço do servidor):

- DATABASE_URL  (referência ao Postgres do mesmo projeto)
- ADMIN_PASSWORD  (senha do /admin.html — obrigatória)
- CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET
- MP_ACCESS_TOKEN  (Mercado Pago, se for cobrar)
- GOOGLE_SERVICE_ACCOUNT_JSON  (validação das assinaturas do Google Play)
- FIREBASE_PROJECT_ID  (projeto Firebase do SMS; padrão = claudiotem-c8cc2)
- WHATSAPP_TOKEN, WHATSAPP_PHONE_ID  (só se for ligar os avisos por WhatsApp)

As tabelas são criadas sozinhas na primeira vez que o servidor sobe (esquema.js).
Vagas: rotas em /vagas... (app) e /vagas-api/vagas... (site), no mesmo banco.
