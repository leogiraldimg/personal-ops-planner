#!/usr/bin/env node
/**
 * Diagnóstico seguro da conexão Businessmap (sem credenciais reais).
 *
 * Uso: npm run diagnose:businessmap -- <subdomínio-ou-url>
 * Ex.: npm run diagnose:businessmap -- minha-empresa
 *      npm run diagnose:businessmap -- https://minha-empresa.businessmap.io
 *
 * Testa DNS e faz POST /oauth/token + GET /api/v2/cards com credenciais
 * FALSAS, usando as mesmas variáveis de proxy/CA do dev
 * (HTTPS_PROXY/HTTP_PROXY/NO_PROXY, BUSINESSMAP_CA_CERT_PATH,
 * NODE_EXTRA_CA_CERTS). O resultado esperado é 401 invalid_client no token:
 * prova que rede/proxy/TLS chegam ao Businessmap. Nunca informe nem envie
 * Client Secret real; compartilhe só status/causa impressos aqui.
 * Verificação TLS fica sempre ligada (sem verify=false).
 */
import { lookup } from 'node:dns/promises';
import {
  normalizeBusinessmapSubdomainInput,
  sanitizeUpstreamCause,
} from './businessmap-proxy.mjs';
import {
  createCorporateFetch,
  isBusinessmapTlsVerifyDisabled,
  selectCorporateProxy,
} from './corporate-proxy.mjs';

const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TIMEOUT_MS = 15_000;

function guidance(cause) {
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(cause)) {
    return 'DNS não resolveu: confira subdomínio, VPN/DNS corporativo e HTTPS_PROXY/NO_PROXY.';
  }
  if (cause.includes('TIMEOUT') || cause === 'ETIMEDOUT') {
    return 'Timeout: provável firewall/proxy corporativo. O navegador pode usar proxy/PAC que o Node não usa sozinho; defina HTTPS_PROXY no terminal.';
  }
  if (/CERT|TLS|SSL|EPROTO|SELF_SIGNED/.test(cause)) {
    return 'Certificado/CA: use NODE_EXTRA_CA_CERTS ou BUSINESSMAP_CA_CERT_PATH com o PEM da CA corporativa, ou npm run diagnose:businessmap:system-ca / dev:system-ca se o Node suportar --use-system-ca. verify=false só como opt-in local explícito BUSINESSMAP_TLS_VERIFY=false (risco de MITM no Client Secret/token); prefira a CA.';
  }
  if (cause === 'BUSINESSMAP_PROXY_CONFIG_INVALID') {
    return 'Variável HTTPS_PROXY/HTTP_PROXY malformada ou esquema não suportado (use http:// ou https://).';
  }
  if (cause === 'BUSINESSMAP_CA_CONFIG_INVALID') {
    return 'BUSINESSMAP_CA_CERT_PATH ilegível ou PEM inválido.';
  }
  if (/ECONN|EHOST|ENET|UND_ERR_SOCKET/.test(cause)) {
    return 'Conexão recusada/interrompida: confira proxy corporativo, firewall e VPN.';
  }
  return 'Confira rede/VPN/proxy corporativo e tente novamente.';
}

async function timedFetch(fetchFn, url, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetchFn(url, { ...init, redirect: 'manual', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const input = process.argv[2] ?? '';
  const subdomain = normalizeBusinessmapSubdomainInput(input);
  if (!SUBDOMAIN_RE.test(subdomain)) {
    console.error('Uso: npm run diagnose:businessmap -- <subdomínio-ou-url>');
    console.error('Ex.: npm run diagnose:businessmap -- minha-empresa');
    process.exitCode = 2;
    return;
  }
  const host = `${subdomain}.kanbanize.com`;
  const tokenUrl = `https://${host}/oauth/token`;
  console.log(`Businessmap diagnose: host=${host}`);
  console.log(`Node: ${process.version}`);
  console.log(`--use-system-ca ativo: ${process.execArgv.includes('--use-system-ca') ? 'sim' : 'não'}`);
  console.log(`NODE_EXTRA_CA_CERTS configurado: ${process.env.NODE_EXTRA_CA_CERTS ? 'sim' : 'não'}`);
  console.log(`BUSINESSMAP_CA_CERT_PATH configurado: ${process.env.BUSINESSMAP_CA_CERT_PATH ? 'sim' : 'não'}`);
  if (isBusinessmapTlsVerifyDisabled(process.env)) {
    console.log('AVISO: BUSINESSMAP_TLS_VERIFY=false ativo neste processo local — verificação TLS desativada só para o upstream Businessmap (risco MITM para Client Secret/token).');
  }

  let proxyConfigured = false;
  try {
    proxyConfigured = Boolean(selectCorporateProxy(process.env, tokenUrl));
  } catch (error) {
    const cause = sanitizeUpstreamCause(error);
    console.log(`Proxy corporativo: configuração inválida (causa ${cause})`);
    console.log(`Orientação: ${guidance(cause)}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Proxy corporativo para este host: ${proxyConfigured ? 'configurado (valor oculto)' : 'não (conexão direta ou NO_PROXY)'}`);

  try {
    const { address, family } = await lookup(host);
    console.log(`DNS: resolveu (IPv${family}, ${address ? 'endereço omitido' : 'sem endereço'})`);
  } catch (error) {
    const cause = sanitizeUpstreamCause(error);
    console.log(`DNS: falhou (causa ${cause})${proxyConfigured ? ' — com proxy, a resolução pode ocorrer no proxy' : ''}`);
    if (!proxyConfigured) console.log(`Orientação: ${guidance(cause)}`);
  }

  const fetchFn = createCorporateFetch(process.env);
  let tokenOk = false;
  try {
    const res = await timedFetch(fetchFn, tokenUrl, {
      method: 'POST',
      headers: {
        // Credenciais deliberadamente falsas; nenhum segredo real é usado.
        Authorization: `Basic ${Buffer.from('diagnose-fake:diagnose-fake').toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: 'grant_type=client_credentials',
    });
    let code = '';
    try {
      const data = await res.clone().json();
      if (typeof data?.error === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(data.error)) {
        code = data.error;
      }
    } catch { /* corpo não-JSON: só o status importa */ }
    console.log(`POST /oauth/token (credenciais falsas): HTTP ${res.status}${code ? `, erro ${code}` : ''}`);
    if (res.status === 401 && code === 'invalid_client') {
      tokenOk = true;
      console.log('Resultado: rede/proxy/TLS OK — o Businessmap respondeu e recusou as credenciais falsas, como esperado.');
    } else if (res.status >= 300 && res.status < 400) {
      console.log(`Resultado: redirect HTTP ${res.status} (causa UPSTREAM_REDIRECT).`);
      console.log('Orientação: provável portal de login/inspeção/proxy corporativo interceptando; confira proxy/VPN.');
    } else {
      console.log('Resultado: resposta inesperada para credenciais falsas; compartilhe só este status/erro.');
    }
  } catch (error) {
    const cause = sanitizeUpstreamCause(error);
    console.log(`POST /oauth/token (credenciais falsas): falhou (causa ${cause})`);
    console.log(`Orientação: ${guidance(cause)}`);
  }

  try {
    const res = await timedFetch(fetchFn, `https://${host}/api/v2/cards?per_page=1`, {
      method: 'GET',
      headers: { Authorization: 'Bearer diagnose-fake', Accept: 'application/json' },
    });
    console.log(`GET /api/v2/cards (token falso): HTTP ${res.status} (401/403 esperado)`);
  } catch (error) {
    const cause = sanitizeUpstreamCause(error);
    console.log(`GET /api/v2/cards (token falso): falhou (causa ${cause})`);
    console.log(`Orientação: ${guidance(cause)}`);
  }

  console.log('Compartilhe somente status/causa acima. Nunca envie Client Secret real.');
  process.exitCode = tokenOk ? 0 : 1;
}

await main();
