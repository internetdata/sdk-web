// Loads dist in a real headless Chromium as a page with no bundler does, through an
// import map naming each dependency's browser build, with the API stubbed by
// page.route so nothing leaves the machine. `pnpm exec playwright-core install
// chromium` once, then `pnpm run test:browser`.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join, resolve as resolvePath, sep } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), '../..');
// Resolves nowhere, so a request the stub misses fails rather than reaching a real API.
const API = 'https://api.example.test';
// Where its sign-in goes: the apex of the base URL.
const AUTH_SERVER = 'https://example.test';
// The README's own examples use the default base URL, which the stub answers too:
// every request is routed, so none of them leaves the machine.
const STUBBED = new Set([API, AUTH_SERVER, 'https://api.internetdata.io', 'https://internetdata.io']);
const CORPUS = JSON.parse(readFileSync(join(ROOT, 'testdata/testdata.json'), 'utf8'));
// A served answer for any address: the free plan's basics, as the corpus spells it.
const FREE = CORPUS.lookup.find((c) => c.name === 'free-answer').body;
const served = (ip) => ({ ...FREE, ip: ip });
// An address whose answer carries cap_reached true.
const CAPPED = '146.70.116.200';
const capped = (ip) => ({ ...served(ip), cap_reached: true });
const ASN = CORPUS.lookup.find((c) => c.name === 'asn-free-answer').body;
const DOMAIN = CORPUS.lookup.find((c) => c.name === 'domain-free-answer').body;
const SPELLINGS = CORPUS.ipv6Spellings;
// An origin that is not a secure context: plain http on a name that is not loopback.
const PLAIN_HOST = 'plain.test';
// The headers the API's CORS policy admits, the CORS-safelisted ones, and those only
// the browser itself may set: anything else from the client would fail a real preflight.
const ADMITTED = new Set([
    'authorization', 'content-type', 'x-api-key', 'accept', 'accept-language', 'content-language',
    'user-agent', 'referer', 'origin', 'accept-encoding', 'accept-charset', 'connection', 'content-length',
    'host', 'cookie', 'date', 'dnt', 'keep-alive', 'te', 'via',
]);
const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Retry-After' };

let server;
let origin;
let browser;
let page;
const requests = [];
const escaped = [];
const problems = [];

before(async () => {
    const imports = browserImports(['lru-cache', 'p-limit', 'p-retry']);
    server = await serve(imports.roots, pageHtml(imports.map));
    origin = `http://127.0.0.1:${server.address().port}`;
    try {
        browser = await chromium.launch({
            channel: 'chromium', args: [`--host-resolver-rules=MAP ${PLAIN_HOST} 127.0.0.1`],
        });
    } catch (err) {
        const fix = '`pnpm exec playwright-core install chromium`';
        throw new Error(`no Chromium to run, so ${fix} first: ${err.message}`);
    }
    page = await browser.newPage();
    page.on('pageerror', (err) => problems.push(`page error: ${err.message}`));
    page.on('console', (msg) => {
        // A 4xx the stub answers on purpose is logged by the browser itself.
        if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) {
            problems.push(`console error: ${msg.text()}`);
        }
    });
    await page.context().route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (STUBBED.has(url.origin)) {
            await answer(route);
            return;
        }
        if (url.hostname === '127.0.0.1' || url.hostname === PLAIN_HOST) {
            await route.continue();
            return;
        }
        escaped.push(url.href);
        await route.abort();
    });
    await page.goto(`${origin}/`);
});

after(async () => {
    await browser?.close();
    server?.close();
});

test('dist loads as a module in a page, with nothing of Node to lean on', async () => {
    const loaded = await page.evaluate(async () => {
        const sdk = await import('/dist/index.js');
        return {
            exports: Object.keys(sdk).sort(),
            process: typeof globalThis.process,
            secure: window.isSecureContext,
        };
    });
    assert.deepEqual(loaded.exports, [
        'CappedAnswerError', 'DEFAULT_BASE_URL', 'InternetData', 'InternetDataError', 'OauthAccessDeniedError',
        'OauthApi', 'OauthError', 'OauthExpiredTokenError', 'isBogon',
    ]);
    assert.equal(loaded.process, 'undefined');
    assert.equal(loaded.secure, true);
});

test('a keyless lookup and myIp are served, with no Authorization header', async () => {
    const asked = requests.length;
    const got = await page.evaluate(async (api) => {
        const { InternetData } = await import('/dist/index.js');
        const client = new InternetData({ baseUrl: api });
        const result = await client.lookup('146.70.116.130');
        const me = await client.myIp();
        return {
            ip: result.ip, isTor: result.isTor, isBogon: result.isBogon, country: result.location.country,
            me: me.ip, meTor: me.isTor, company: 'company' in result, abuse: 'abuse' in result,
        };
    }, API);
    assert.deepEqual(got, {
        ip: '146.70.116.130', isTor: false, isBogon: false, country: 'AT', me: '203.0.113.9', meTor: false,
        company: false, abuse: false,
    });
    const sent = requests.slice(asked);
    assert.deepEqual(sent.map((r) => `${r.method} ${r.path}`), ['GET /146.70.116.130', 'GET /myip']);
    for (const r of sent) {
        assert.equal(r.headers.authorization, undefined, `${r.path} carried a key`);
    }
});

test('an AS and a domain are looked up at their own paths', async () => {
    const asked = requests.length;
    const got = await page.evaluate(async (api) => {
        const { InternetData } = await import('/dist/index.js');
        const client = new InternetData({ baseUrl: api });
        const asn = await client.lookupAsn(9009);
        const domain = await client.lookupDomain('example.com');
        return { asn: asn.asn, registry: asn.registry, domain: domain.domain, hasMx: domain.hasMx };
    }, API);
    assert.deepEqual(got, { asn: 9009, registry: 'ripe', domain: 'example.com', hasMx: true });
    const sent = requests.slice(asked);
    assert.deepEqual(sent.map((r) => `${r.method} ${r.path}`), ['GET /asn/9009', 'GET /domain/example.com']);
});

test('a key goes in the Authorization header and nowhere else', async () => {
    const asked = requests.length;
    await page.evaluate(async (api) => {
        const { InternetData } = await import('/dist/index.js');
        await new InternetData({ baseUrl: api, apiKey: 'pk_smoke', cache: false }).lookup('146.70.116.130');
    }, API);
    const [sent] = requests.slice(asked);
    assert.equal(sent.headers.authorization, 'Bearer pk_smoke');
    assert.equal(sent.url.includes('pk_smoke'), false, 'the key reached the URL');
});

test('a bogon is answered without a request', async () => {
    const asked = requests.length;
    const got = await page.evaluate(async (api) => {
        const { InternetData, isBogon } = await import('/dist/index.js');
        const result = await new InternetData({ baseUrl: api }).lookup('10.0.0.1');
        return { isBogon: result.isBogon, isVpn: result.isVpn, web: result.web, standalone: isBogon('fe80::1') };
    }, API);
    assert.deepEqual(got, { isBogon: true, isVpn: false, web: [], standalone: true });
    assert.equal(requests.length, asked, 'a bogon reached the network');
});

test('a zoned bogon is answered in the page, and what no request can carry is refused there', async () => {
    const asked = requests.length;
    const got = await page.evaluate(async (api) => {
        const { InternetData, isBogon } = await import('/dist/index.js');
        const client = new InternetData({ baseUrl: api });
        const refused = async (fn) => {
            try {
                await fn();
                return 'answered';
            } catch (err) {
                return `${err.kind}: ${err.message}`;
            }
        };
        const lone = String.fromCharCode(0xd800);
        return {
            zoned: (await client.lookup('fe80::1%eth0')).ip,
            notAString: isBogon(5),
            ips: await refused(() => client.lookupBatch('8.8.8.8')),
            domain: await refused(() => client.lookupDomain()),
            address: await refused(() => client.lookup(`2606:4700:4700::1111%${lone}`)),
            // Sent, as U+FFFD: a visitor's text never fails their lookup.
            agent: (await client.lookup('146.70.116.130', { userAgent: lone })).ip,
            max: await refused(async () => new InternetData({ cache: { max: 2 ** 32 } })),
        };
    }, API);
    assert.deepEqual(got, {
        zoned: 'fe80::1%eth0',
        notAString: false,
        ips: 'bad_request: ips must be an array of address strings',
        domain: 'bad_request: domain must be a string',
        address: 'bad_request: ip must be well-formed Unicode, with no lone surrogate',
        agent: '146.70.116.130',
        max: 'bad_request: cache.max must be at most 16777216',
    });
    assert.deepEqual(requests.slice(asked).map((r) => new URL(r.url).search), ['?user_agent=%EF%BF%BD'],
        'only the lookup with the agent reached the network');
});

test('a batch is one POST, keyed by address, its bogon answered locally', async () => {
    const asked = requests.length;
    const got = await page.evaluate(async (api) => {
        const { InternetData } = await import('/dist/index.js');
        const answers = await new InternetData({ baseUrl: api, cache: false })
            .lookupBatch(['146.70.116.130', '8.8.8.8', '10.0.0.1', '8.8.8.8']);
        return [...answers].map(([ip, a]) => [ip, a.ip, a.isBogon]);
    }, API);
    assert.deepEqual(got, [
        ['146.70.116.130', '146.70.116.130', false], ['8.8.8.8', '8.8.8.8', false], ['10.0.0.1', '10.0.0.1', true],
    ]);
    const sent = requests.slice(asked);
    assert.deepEqual(sent.map((r) => `${r.method} ${r.path}`), ['POST /batch']);
    assert.deepEqual(JSON.parse(sent[0].body).ips, ['146.70.116.130', '8.8.8.8']);
    assert.match(sent[0].headers['content-type'], /^application\/json/);
});

// The page's own URL parser writes the canonical text, so each spelling of an address in the corpus
// is one request, for the text the corpus carries.
test('every spelling of an IPv6 address is one request, for its canonical text', async () => {
    assert.ok(SPELLINGS.length > 0);
    for (const group of SPELLINGS) {
        const asked = requests.length;
        const got = await page.evaluate(async ([api, ips]) => {
            const { InternetData } = await import('/dist/index.js');
            const client = new InternetData({ baseUrl: api });
            const named = [];
            for (const ip of ips) {
                named.push((await client.lookup(ip)).ip);
            }
            return named;
        }, [API, group.ips]);
        assert.deepEqual(got, group.ips.map(() => group.carries), group.why);
        assert.deepEqual(requests.slice(asked).map((r) => decodeURIComponent(r.path)), [`/${group.carries}`], group.why);
    }
});

// Retry-After is not a CORS-safelisted header: a page reads it only because the
// API exposes it, and without it every throttle would read as a spent quota.
test('a 429 reads its exposed Retry-After as a throttle', async () => {
    const got = await page.evaluate(async (api) => {
        const { InternetData } = await import('/dist/index.js');
        try {
            await new InternetData({ baseUrl: api, retries: 0 }).lookup('9.9.9.9');
            return 'answered';
        } catch (err) {
            return { kind: err.kind, retryAfterSeconds: err.retryAfterSeconds, status: err.status };
        }
    }, API);
    assert.deepEqual(got, { kind: 'rate_limited', retryAfterSeconds: 7, status: 429 });
});

// An answer with cap_reached true: the call raises quota_exceeded, and a catch
// in the page reads the answer off the error, a batch entry's included.
test('a capped answer raises quota_exceeded in the page, carrying the basics', async () => {
    const asked = requests.length;
    const got = await page.evaluate(async (api) => {
        const { InternetData, InternetDataError } = await import('/dist/index.js');
        const client = new InternetData({ baseUrl: api, apiKey: 'pk_smoke', cache: false, retries: 2 });
        const read = (err) => ({
            error: err instanceof InternetDataError, kind: err.kind, retryable: err.retryable, status: err.status,
            ip: err.result.ip, capReached: err.result.capReached, isTor: err.result.isTor, isVpn: 'isVpn' in err.result,
        });
        let single;
        try {
            await client.lookup('146.70.116.200');
        } catch (err) {
            single = read(err);
        }
        const batch = await client.lookupBatch(['146.70.116.200', '146.70.116.130']);
        return { single: single, entry: read(batch.get('146.70.116.200')), other: batch.get('146.70.116.130').ip };
    }, API);
    const raised = {
        error: true, kind: 'quota_exceeded', retryable: false, status: 200, ip: '146.70.116.200', capReached: true,
        isTor: false, isVpn: false,
    };
    assert.deepEqual(got, { single: raised, entry: raised, other: '146.70.116.130' });
    assert.deepEqual(requests.slice(asked).map((r) => `${r.method} ${r.path}`), ['GET /146.70.116.200', 'POST /batch']);
});

test('createPkce and pkceChallenge run on Web Crypto', async () => {
    const corpus = JSON.parse(readFileSync(join(ROOT, 'testdata/testdata.json'), 'utf8')).oauth.deferred.pkce;
    const got = await page.evaluate(async ({ api, verifier }) => {
        const { InternetData } = await import('/dist/index.js');
        const oauth = new InternetData({ baseUrl: api }).oauth;
        return { pair: await oauth.createPkce(), vector: await oauth.pkceChallenge(verifier) };
    }, { api: API, verifier: corpus.verifier });
    assert.equal(got.vector, corpus.challenge);
    assert.match(got.pair.verifier, new RegExp(corpus.generatedVerifierPattern));
    assert.equal(got.pair.challenge, createHash('sha256').update(got.pair.verifier).digest('base64url'));
    assert.equal(got.pair.method, 'S256');
});

test('a code exchange posts its form with no key, and decodes the tokens', async () => {
    const asked = requests.length;
    const got = await page.evaluate(async (api) => {
        const { InternetData } = await import('/dist/index.js');
        const oauth = new InternetData({ baseUrl: api, apiKey: 'pk_smoke' }).oauth;
        const clientId = 'https://app.example/client.json';
        const url = oauth.authorizationUrl(clientId, 'https://app.example/cb', 'c'.repeat(43), {
            scope: 'apikeys.use', state: 's 1',
        });
        const token = await oauth.exchangeAuthorizationCode(
            clientId, 'mo_ac_smoke', 'v'.repeat(43), 'https://app.example/cb',
        );
        return { url: url, token: token };
    }, API);
    assert.ok(got.url.startsWith(`${AUTH_SERVER}/oauth/authorize?response_type=code&`), got.url);
    assert.ok(got.url.includes('&state=s%201'), got.url);
    assert.deepEqual(got.token, {
        access_token: 'mo_at_smoke', token_type: 'Bearer', expires_in: 3600, scope: '',
    });
    const [sent] = requests.slice(asked);
    assert.equal(`${sent.method} ${sent.origin}${sent.path}`, `POST ${AUTH_SERVER}/oauth/token`);
    assert.match(sent.headers['content-type'], /^application\/x-www-form-urlencoded/);
    assert.equal(sent.headers.authorization, undefined, 'the key reached the token endpoint');
    assert.equal(new URLSearchParams(sent.body).get('grant_type'), 'authorization_code');
});

// The README's sessionStorage store, run as the README prints it: a reload is a
// new client, and it answers from the store with no request.
test("the README's sessionStorage store keeps an answer across a page reload", async () => {
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
    const block = [...readme.matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1])
        .find((code) => code.includes('sessionStorage.getItem'));
    assert.ok(block !== undefined, 'the README has no sessionStorage store');
    const lookUp = () => page.evaluate(async (code) => {
        const { InternetData } = await import('/dist/index.js');
        const client = new Function('InternetData', `${code}\nreturn client;`)(InternetData);
        const result = await client.lookup('146.70.116.131');
        return { ip: result.ip, isTor: result.isTor, stored: Object.keys(sessionStorage).length };
    }, block);
    const asked = requests.length;
    assert.deepEqual(await lookUp(), { ip: '146.70.116.131', isTor: false, stored: 1 });
    assert.equal(requests.length, asked + 1);
    await page.reload();
    assert.deepEqual(await lookUp(), { ip: '146.70.116.131', isTor: false, stored: 1 });
    assert.equal(requests.length, asked + 1, 'the reloaded page asked the API again');
});

test('PKCE in a page served over plain http is refused as bad_request', async () => {
    const plain = await browser.newPage();
    try {
        await plain.goto(`http://${PLAIN_HOST}:${server.address().port}/`);
        const got = await plain.evaluate(async () => {
            const { InternetData } = await import('/dist/index.js');
            try {
                await new InternetData().oauth.createPkce();
                return { secure: window.isSecureContext, kind: 'none' };
            } catch (err) {
                return { secure: window.isSecureContext, kind: err.kind, message: err.message };
            }
        });
        assert.equal(got.secure, false);
        assert.equal(got.kind, 'bad_request', got.message);
    } finally {
        await plain.close();
    }
});

test('an aborted signal rejects with its reason, before a request and during one', async () => {
    const asked = requests.length;
    const got = await page.evaluate(async (api) => {
        const { InternetData } = await import('/dist/index.js');
        const client = new InternetData({ baseUrl: api, timeoutMs: 5000 });
        const before = await client.lookup('45.83.91.1', { signal: AbortSignal.abort() }).catch((e) => e.name);
        const controller = new AbortController();
        const pending = client.lookup('45.83.91.250', { signal: controller.signal }).catch((e) => e.name);
        setTimeout(() => controller.abort(), 100);
        return { before: before, during: await pending };
    }, API);
    assert.deepEqual(got, { before: 'AbortError', during: 'AbortError' });
    assert.deepEqual(requests.slice(asked).map((r) => r.path), ['/45.83.91.250']);
    assert.deepEqual(problems, []);
});

test('every request the client made stayed inside the CORS policy, and nothing else left', () => {
    // The thirteen the tests above make, and one for each group of IPv6 spellings, each once: nothing
    // retried or sent twice.
    assert.equal(requests.length, 13 + SPELLINGS.length, requests.map((r) => `${r.method} ${r.path}`).join(', '));
    for (const r of requests) {
        const extra = Object.keys(r.headers)
            .filter((name) => !ADMITTED.has(name) && !name.startsWith('sec-') && !name.startsWith('proxy-'));
        assert.deepEqual(extra, [], `${r.method} ${r.path} sent headers the API's CORS policy does not admit`);
    }
    assert.deepEqual(escaped, []);
    assert.deepEqual(problems, []);
});

// The stand-in API: an answer per path, with the CORS headers the real one sends.
async function answer(route) {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({
        method: request.method(), origin: url.origin, path: url.pathname, url: url.href,
        headers: request.headers(), body: request.postData() ?? '',
    });
    const json = (status, body, headers = {}) => route.fulfill({
        status: status,
        contentType: 'application/json',
        headers: { ...CORS, ...headers },
        body: JSON.stringify(body),
    });
    if (request.method() === 'POST' && url.pathname === '/batch') {
        const ips = JSON.parse(request.postData()).ips;
        const results = Object.fromEntries(ips.map((ip) => [ip, ip === CAPPED ? capped(ip) : served(ip)]));
        return json(200, { results: results, errors: {} });
    }
    if (request.method() === 'POST' && url.pathname === '/oauth/token') {
        return json(200, {
            access_token: 'mo_at_smoke', token_type: 'Bearer', expires_in: 3600, scope: '', extra: 1,
        });
    }
    if (url.pathname === '/myip') {
        return json(200, served('203.0.113.9'));
    }
    if (url.pathname === '/asn/9009') {
        return json(200, ASN);
    }
    if (url.pathname === '/domain/example.com') {
        return json(200, DOMAIN);
    }
    if (url.pathname === '/9.9.9.9') {
        return json(429, { error: 'rate limit exceeded' }, { 'retry-after': '7' });
    }
    // Never answered, for a call to be canceled while it waits.
    if (url.pathname === '/45.83.91.250') {
        return;
    }
    if (url.pathname === `/${CAPPED}`) {
        return json(200, capped(CAPPED));
    }
    if (/^\/146\.70\.116\.\d+$/.test(url.pathname)) {
        return json(200, served(url.pathname.slice(1)));
    }
    if (decodeURIComponent(url.pathname).includes(':')) {
        return json(200, served(decodeURIComponent(url.pathname.slice(1))));
    }
    return json(404, { error: 'not found' });
}

// The browser build of each dependency, and of each of theirs, as an import map
// and the directory each one is served from.
function browserImports(names) {
    const map = {};
    const roots = new Map([['dist', join(ROOT, 'dist')]]);
    const visit = (name, from) => {
        if (map[name] !== undefined) {
            return;
        }
        const root = packageRoot(name, from);
        const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
        const entry = pickEntry(manifest);
        assert.ok(entry !== undefined, `${name} names no browser entry`);
        map[name] = `/deps/${name}/${entry.replace(/^\.\//, '')}`;
        roots.set(`deps/${name}`, root);
        for (const dependency of Object.keys(manifest.dependencies ?? {})) {
            visit(dependency, root);
        }
    };
    for (const name of names) {
        visit(name, ROOT);
    }
    return { map: map, roots: roots };
}

function packageRoot(name, from) {
    let dir = dirname(createRequire(join(from, 'package.json')).resolve(name));
    for (;;) {
        try {
            if (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name === name) {
                return dir;
            }
        } catch {
            // Not the package's own directory yet.
        }
        assert.notEqual(dirname(dir), dir, `no package root for ${name}`);
        dir = dirname(dir);
    }
}

// The entry a browser build resolves: `exports` read under the browser, import
// and default conditions, in the order the package lists them.
function pickEntry(manifest) {
    const pick = (target) => {
        if (typeof target === 'string') {
            return target;
        }
        if (target === null || typeof target !== 'object') {
            return undefined;
        }
        for (const [key, value] of Object.entries(target)) {
            if (['browser', 'import', 'default', '.'].includes(key)) {
                const found = pick(value);
                if (found !== undefined) {
                    return found;
                }
            }
        }
        return undefined;
    };
    return pick(manifest.exports) ?? manifest.module ?? manifest.main;
}

function pageHtml(importMap) {
    return '<!doctype html>\n<meta charset="utf-8">\n<title>internetdata-web</title>\n'
        + `<script type="importmap">${JSON.stringify({ imports: importMap })}</script>\n`;
}

// Serves the page at / and each root's files beneath its prefix, nothing outside them.
function serve(roots, html) {
    const server = createServer(async (req, res) => {
        const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (path === '/') {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            res.end(html);
            return;
        }
        for (const [prefix, dir] of roots) {
            if (!path.startsWith(`/${prefix}/`)) {
                continue;
            }
            const file = resolvePath(dir, `.${path.slice(prefix.length + 1)}`);
            if (!file.startsWith(dir + sep) || !file.endsWith('.js')) {
                break;
            }
            try {
                const body = await readFile(file);
                res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
                res.end(body);
                return;
            } catch {
                break;
            }
        }
        res.writeHead(404);
        res.end();
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
