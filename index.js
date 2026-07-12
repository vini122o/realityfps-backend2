// Servidor mínimo que guarda "quem está online com o RealityFPS agora"
// e verifica chaves de licença Premium (Gumroad ou Payhip).
// Roda em qualquer host Node.js (Render, Railway, Fly.io, uma VPS, etc).
//
// Endpoints:
//   POST /heartbeat        { uuid }                     -> marca esse UUID como online
//   POST /check             { uuids: [...] }              -> retorna quais desses UUIDs estão online
//   POST /license/verify    { uuid, licenseKey }          -> valida uma chave Premium
//   POST /license/admin/reset { licenseKey, adminSecret } -> libera uma chave pra trocar de conta (suporte)

const fs = require('fs');
const path = require('path');
const express = require('express');
const app = express();
app.use(express.json());

// Quanto tempo sem heartbeat até considerar "offline" (evita ficar preso online pra sempre)
const ONLINE_TIMEOUT_MS = 90 * 1000;

// uuid (string) -> timestamp do último heartbeat
const lastSeen = new Map();

app.post('/heartbeat', (req, res) => {
    const { uuid } = req.body || {};
    if (typeof uuid !== 'string' || uuid.length < 10) {
        return res.status(400).json({ error: 'uuid inválido' });
    }
    lastSeen.set(uuid, Date.now());
    res.json({ ok: true });
});

app.post('/check', (req, res) => {
    const { uuids } = req.body || {};
    if (!Array.isArray(uuids)) {
        return res.status(400).json({ error: 'uuids deve ser uma lista' });
    }
    const now = Date.now();
    const online = uuids.filter((u) => {
        const t = lastSeen.get(u);
        return t !== undefined && (now - t) < ONLINE_TIMEOUT_MS;
    });
    res.json({ online });
});

// Limpeza periódica pra não acumular memória com jogadores que já saíram
setInterval(() => {
    const now = Date.now();
    for (const [uuid, t] of lastSeen.entries()) {
        if (now - t > ONLINE_TIMEOUT_MS) {
            lastSeen.delete(uuid);
        }
    }
}, 60 * 1000);

// =====================================================================
// Licença Premium (Gumroad ou Payhip)
// =====================================================================
//
// Configure via variáveis de ambiente (no painel do Render/Railway/etc,
// NUNCA no código):
//   PAYMENT_PROVIDER = "gumroad" ou "payhip"
//   GUMROAD_PRODUCT_ID = id do produto no Gumroad (aba Products > seu produto > "Product ID")
//   PAYHIP_PRODUCT_LINK = o "link" do produto no Payhip
//   ADMIN_SECRET = uma senha só sua, pra poder resetar chave de cliente
//   MAX_ACCOUNTS_PER_KEY = quantas contas de Minecraft diferentes uma chave
//                           pode usar antes de bloquear (padrão: 2, pra
//                           cobrir gente que troca de conta ou reinstala)

const PROVIDER = process.env.PAYMENT_PROVIDER || 'gumroad';
const MAX_ACCOUNTS_PER_KEY = parseInt(process.env.MAX_ACCOUNTS_PER_KEY || '2', 10);
const ADMIN_SECRET = process.env.ADMIN_SECRET || '';

// Persistência simples em arquivo JSON. Em hosts com disco efêmero (Render free
// tier redeploy, por exemplo) isso zera nos redeploys - pra produção séria,
// trocar por um banco de verdade (Postgres grátis no Render/Supabase já resolve).
const BINDINGS_FILE = path.join(__dirname, 'license-bindings.json');

function loadBindings() {
    try {
        return JSON.parse(fs.readFileSync(BINDINGS_FILE, 'utf8'));
    } catch (e) {
        return {};
    }
}

function saveBindings(bindings) {
    try {
        fs.writeFileSync(BINDINGS_FILE, JSON.stringify(bindings, null, 2));
    } catch (e) {
        console.warn('Não consegui salvar license-bindings.json', e);
    }
}

let bindings = loadBindings();

/** Pergunta pro Gumroad ou Payhip se essa chave é válida (comprada, não reembolsada). */
async function verifyWithProvider(licenseKey) {
    if (PROVIDER === 'payhip') {
        const resp = await fetch('https://payhip.com/api/v2/license/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                product_link: process.env.PAYHIP_PRODUCT_LINK,
                license_key: licenseKey,
            }),
        });
        const data = await resp.json();
        // Payhip: data.data.enabled === true quando a chave é válida e não foi desativada
        return { ok: !!(data && data.data && data.data.enabled), raw: data };
    }

    // Gumroad (padrão)
    const params = new URLSearchParams({
        product_id: process.env.GUMROAD_PRODUCT_ID || '',
        license_key: licenseKey,
        increment_uses_count: 'false', // só contamos manualmente via bindings, não via Gumroad
    });
    const resp = await fetch('https://api.gumroad.com/v2/licenses/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
    });
    const data = await resp.json();
    const purchase = data && data.purchase;
    const ok = !!(data && data.success && purchase && !purchase.refunded && !purchase.disputed
        && !purchase.chargebacked);
    return { ok, raw: data };
}

app.post('/license/verify', async (req, res) => {
    const { uuid, licenseKey } = req.body || {};
    if (typeof uuid !== 'string' || typeof licenseKey !== 'string' || !licenseKey.trim()) {
        return res.status(400).json({ valid: false, reason: 'parametros_invalidos' });
    }

    let providerResult;
    try {
        providerResult = await verifyWithProvider(licenseKey.trim());
    } catch (e) {
        console.warn('Falha ao consultar provedor de pagamento', e);
        // Provedor fora do ar não deveria travar quem já é cliente válido: se essa
        // chave+conta já tinha sido validada antes, deixa passar; senão, recusa.
        const existing = bindings[licenseKey];
        const alreadyBound = existing && existing.uuids.includes(uuid);
        return res.json({ valid: !!alreadyBound, reason: alreadyBound ? 'cache' : 'provedor_indisponivel' });
    }

    if (!providerResult.ok) {
        return res.json({ valid: false, reason: 'chave_invalida_ou_reembolsada' });
    }

    const now = Date.now();
    const entry = bindings[licenseKey] || { uuids: [], firstSeen: now };

    if (!entry.uuids.includes(uuid)) {
        if (entry.uuids.length >= MAX_ACCOUNTS_PER_KEY) {
            // Mais contas diferentes usando a mesma chave do que o permitido:
            // provável compartilhamento. Recusa e loga pra você decidir se reseta.
            console.warn(`[license] Chave ${licenseKey} recusada para nova conta ${uuid} (já tem ${entry.uuids.length} contas vinculadas)`);
            return res.json({ valid: false, reason: 'chave_em_uso_em_outra_conta' });
        }
        entry.uuids.push(uuid);
    }
    entry.lastSeen = now;
    bindings[licenseKey] = entry;
    saveBindings(bindings);

    res.json({ valid: true });
});

/** Suporte: libera uma chave presa (ex: cliente comprovou que é dele, trocou de PC). */
app.post('/license/admin/reset', (req, res) => {
    const { licenseKey, adminSecret } = req.body || {};
    if (!ADMIN_SECRET || adminSecret !== ADMIN_SECRET) {
        return res.status(403).json({ ok: false, error: 'admin_secret invalido' });
    }
    if (typeof licenseKey === 'string' && bindings[licenseKey]) {
        delete bindings[licenseKey];
        saveBindings(bindings);
    }
    res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`RealityFPS backend rodando na porta ${PORT}`));
