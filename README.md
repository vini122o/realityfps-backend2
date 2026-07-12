# Backend do indicador "quem está usando o RealityFPS"

Servidor Node.js bem simples: guarda em memória quem mandou "heartbeat" nos
últimos 90 segundos, e responde consultas de "quais desses UUIDs estão online".

## Testando localmente

```bash
cd backend
npm install
npm start
```
Vai subir em `http://localhost:3000`.

## Deploy gratuito (mais fácil: Render.com)

1. Crie uma conta em https://render.com
2. "New +" → "Web Service" → conecte um repositório Git com essa pasta
   `backend/` (suba num repo do GitHub, por exemplo), ou use o "Deploy from
   public Git repository".
3. Configurações:
   - **Build command**: `npm install`
   - **Start command**: `npm start`
   - **Instance type**: Free
4. Depois do deploy, Render te dá uma URL tipo
   `https://realityfps-badge.onrender.com` — é essa URL que vai no
   `config/realityfps.json` do mod (campo `badgeBackendUrl`).

Alternativas igualmente simples: Railway.app, Fly.io, ou uma VPS qualquer
(Node 18+, `pm2 start index.js` pra manter rodando).

## Limitações importantes

- Isso é uma versão simples **em memória** (lista de "online agora"): se o
  servidor reiniciar, todo mundo "some" da lista até mandar heartbeat de
  novo (leva no máximo ~30s pra voltar a aparecer, sem problema).
- Não guarda histórico nem dados pessoais além do UUID (que já é público no
  Minecraft) e o timestamp — não tem nome, IP, nem nada sensível.
- Para uso com muitos jogadores simultâneos (milhares), trocar o `Map` em
  memória por Redis seria o próximo passo, mas para começar isso aguenta
  tranquilamente centenas de usuários.

## Licença Premium (venda pelo Gumroad ou Payhip)

O endpoint `/license/verify` valida a chave de licença que o jogador cola no
`config/realityfps.json` (`premiumLicenseKey`), consultando o Gumroad ou o
Payhip pra confirmar que a compra existe e não foi reembolsada.

### Passo a passo (Gumroad)

1. Crie o produto no Gumroad e ative **"Generate a unique license key per
   sale"** nas configurações do produto (aba Content).
2. Pegue o **Product ID** (aba do produto, não é o nome/permalink — é um
   código tipo `AbCdEfG`).
3. No painel do seu host (Render, Railway...), defina as variáveis de
   ambiente:
   ```
   PAYMENT_PROVIDER=gumroad
   GUMROAD_PRODUCT_ID=seu_product_id_aqui
   ADMIN_SECRET=uma-senha-só-sua-pra-suporte
   MAX_ACCOUNTS_PER_KEY=2
   ```
4. Depois de uma compra, o Gumroad manda a chave pro comprador por e-mail
   automaticamente — você não precisa fazer nada manual.
5. O jogador cola a chave em `premiumLicenseKey` no config do mod.

### Passo a passo (Payhip)

Mesma ideia, mas:
```
PAYMENT_PROVIDER=payhip
PAYHIP_PRODUCT_LINK=o-link-do-seu-produto
```
Ative "License Keys" nas configurações do produto no Payhip.

### Como funciona a proteção contra compartilhamento

- Cada chave só pode ser usada por até `MAX_ACCOUNTS_PER_KEY` contas
  diferentes de Minecraft (padrão: 2, pra cobrir troca de PC/reinstall sem
  travar cliente legítimo).
- Se uma 3ª conta tentar usar a mesma chave, o backend recusa e registra um
  aviso no log — é aí que você decide se é abuso (chave vazada num grupo)
  ou se é só o cliente pedindo suporte.
- Se for suporte legítimo, chame `/license/admin/reset` com o `ADMIN_SECRET`
  pra liberar a chave de novo:
  ```bash
  curl -X POST https://seu-backend.onrender.com/license/admin/reset \
    -H "Content-Type: application/json" \
    -d '{"licenseKey":"XXXX-XXXX-XXXX","adminSecret":"uma-senha-só-sua-pra-suporte"}'
  ```

### O que isso NÃO faz

- Não impede alguém tecnicamente avançado de descompilar o mod e remover a
  verificação — nenhum sistema client-side impede isso 100%. O objetivo é
  tornar o compartilhamento casual (mandar o jar pra 10 amigos) inconveniente
  e detectável, não impossível.
- Não guarda dados de pagamento (cartão, etc) — isso fica inteiramente com
  o Gumroad/Payhip, o backend só recebe a chave de licença.
