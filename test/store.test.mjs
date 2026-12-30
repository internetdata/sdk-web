// The cache's persistent tier: read after the in-memory cache misses and before
// the network, written after each answer the API serves, and keyed so that two
// clients holding different keys never read each other's answers from it.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readFileSync } from 'node:fs';

import { InternetData, InternetDataError } from '../dist/index.js';

const HOUR = 60 * 60 * 1000;

const data = JSON.parse(readFileSync(new URL('../testdata/testdata.json', import.meta.url), 'utf8'));

// A served answer for any address: the free plan's basics, as the corpus spells it.
const FREE = data.lookup.find((c) => c.name === 'free-answer').body;
const served = (ip) => ({ ...FREE, ip: ip });

// A store in a Map, recording what it was asked. `async` makes every call answer
// a promise, as chrome.storage does; otherwise it answers at once, as
// sessionStorage does.
function mapStore({ async = false, entries = new Map() } = {}) {
    const log = { gets: [], sets: [] };
    const answer = (value) => (async ? Promise.resolve(value) : value);
    return {
        entries: entries,
        log: log,
        get: (key) => {
            log.gets.push(key);
            return answer(entries.get(key));
        },
        set: (key, result, ttlMs) => {
            log.sets.push({ key: key, ttlMs: ttlMs });
            entries.set(key, structuredClone(result));
            return answer(undefined);
        },
    };
}

// Answers a lookup, a batch, myip and the entitlement, counting what it was asked;
// an address in `refuse` is a 403, on its own and inside a batch.
function api(refuse = new Set(), delayMs = 0) {
    const state = { paths: [], batched: [] };
    const fetch = async (input) => {
        const path = new URL(input.url).pathname;
        state.paths.push(path);
        await new Promise((r) => setTimeout(r, delayMs));
        if (path === '/batch') {
            const ips = JSON.parse(await input.text()).ips;
            state.batched.push(ips);
            const results = {};
            const errors = {};
            for (const ip of ips) {
                if (refuse.has(ip)) {
                    errors[ip] = { status: 403, error: 'forbidden' };
                } else {
                    results[ip] = served(ip);
                }
            }
            return Response.json({ results: results, errors: errors });
        }
        if (path === '/api/v1/entitlement') {
            return Response.json({
                org_id: 'o', apikey: { id: 'a', expires: null, allowed_cidrs: [] },
                plan: { key: 'max', name: 'Max', tier: 'max' },
                usage: {
                    requests: 1, quota: 2, hard_limit: null,
                    window_start: '2026-10-01T00:00:00Z', window_end: '2026-11-01T00:00:00Z',
                },
            });
        }
        const ip = path === '/myip' ? '203.0.113.9' : decodeURIComponent(path.slice(1));
        if (refuse.has(ip)) {
            return Response.json({ error: 'forbidden' }, { status: 403 });
        }
        return Response.json(served(ip));
    };
    return { fetch: fetch, state: state };
}

const keyOf = (store, ip) => [...store.entries.keys()].find((key) => key.endsWith(`:${ip}`));

test('a served answer is written to the store, with the cache TTL', async () => {
    for (const async of [false, true]) {
        const store = mapStore({ async: async });
        const server = api();
        const client = new InternetData({ fetch: server.fetch, cache: { store: store, ttlMs: 5000 } });

        const result = await client.lookup('146.70.116.130');

        assert.equal(result.isTor, false);
        assert.equal(store.log.sets.length, 1, 'written once');
        assert.match(store.log.sets[0].key, /^[0-9a-f]{16}:146\.70\.116\.130$/);
        assert.equal(store.log.sets[0].ttlMs, 5000);
        const raw = store.entries.get(store.log.sets[0].key).raw;
        assert.deepEqual(raw, served('146.70.116.130'));
    }
});

// A page reload or an extension's worker starting again is a NEW client over the
// same store: it answers from the store with no request.
test('a new client over the same store answers without a request', async () => {
    for (const async of [false, true]) {
        const store = mapStore({ async: async });
        const first = api();
        await new InternetData({ fetch: first.fetch, cache: { store: store } }).lookup('146.70.116.130');

        const second = api();
        const client = new InternetData({ fetch: second.fetch, cache: { store: store } });
        const result = await client.lookup('146.70.116.130');

        assert.deepEqual(second.state.paths, [], 'the store was not read before the network');
        assert.equal(result.ip, '146.70.116.130');
        assert.equal(result.isTor, false);
        assert.equal(result.isBogon, false);
        assert.deepEqual(result.location, FREE.location);
        assert.equal(result.isHosting, undefined, 'absent stays absent through the store');
        assert.equal('city' in result.location, false, 'absent stays absent inside an object too');
        assert.equal(store.log.sets.length, 1, 'an answer from the store is not written back');
        // The in-memory tier holds it now: no second read of the store either.
        await client.lookup('146.70.116.130');
        assert.equal(store.log.gets.filter((key) => key.endsWith(':146.70.116.130')).length, 2);
    }
});

test('the in-memory cache answers before the store is read', async () => {
    const store = mapStore();
    const server = api();
    const client = new InternetData({ fetch: server.fetch, cache: { store: store } });

    await client.lookup('146.70.116.130');
    await client.lookup('146.70.116.130');
    await client.lookupBatch(['146.70.116.130']);

    assert.equal(store.log.gets.length, 1);
    assert.deepEqual(server.state.paths, ['/146.70.116.130']);
});

test('bogons, errors, myIp and myEntitlement never reach the store', async () => {
    const store = mapStore();
    const server = api(new Set(['146.70.116.131']));
    const client = new InternetData({ fetch: server.fetch, apiKey: 'k', retries: 0, cache: { store: store } });

    assert.equal((await client.lookup('10.0.0.1')).isBogon, true);
    await assert.rejects(client.lookup('146.70.116.131'), (err) => err.kind === 'forbidden');
    await client.myIp();
    await client.myEntitlement();
    const batch = await client.lookupBatch(['192.168.1.1', '146.70.116.131']);
    assert.equal(batch.get('192.168.1.1').isBogon, true);
    assert.equal(batch.get('146.70.116.131').kind, 'forbidden');

    assert.deepEqual(store.log.sets, []);
    assert.ok(store.log.gets.every((key) => key.endsWith(':146.70.116.131')),
        `read ${store.log.gets.join(', ')}`);
});

// Clients holding different keys can be on different plans and so entitled to
// different fields: a keyless answer read back by a keyed client would hand it
// the keyless shape.
test('clients with different keys or base URLs never read each other from one store', async () => {
    const store = mapStore();
    const clients = [
        new InternetData({ fetch: api().fetch, cache: { store: store } }),
        new InternetData({ fetch: api().fetch, apiKey: 'key-a', cache: { store: store } }),
        new InternetData({ fetch: api().fetch, apiKey: 'key-b', cache: { store: store } }),
        new InternetData({
            fetch: api().fetch, apiKey: 'key-a', baseUrl: 'https://api.example.test', cache: { store: store },
        }),
    ];
    for (const client of clients) {
        await client.lookup('146.70.116.130');
    }
    const scopes = new Set(store.log.sets.map((set) => set.key.split(':')[0]));
    assert.equal(scopes.size, clients.length, 'two clients wrote under one scope');
    for (const set of store.log.sets) {
        assert.ok(!set.key.includes('key-a') && !set.key.includes('key-b'), `${set.key} holds the key`);
    }

    // The same key, base URL and store: one client's answer is the other's, as
    // across a page reload. A trailing slash on the base URL is the same URL.
    const server = api();
    const again = new InternetData({
        fetch: server.fetch, apiKey: ' key-a ', baseUrl: 'https://api.internetdata.io/',
        cache: { store: store },
    });
    await again.lookup('146.70.116.130');
    assert.deepEqual(server.state.paths, []);
});

test('a batch reads the store for what it leads, sends only the rest, and writes what it got', async () => {
    for (const async of [false, true]) {
        const store = mapStore({ async: async });
        await new InternetData({ fetch: api().fetch, cache: { store: store } }).lookup('146.70.116.130');

        const server = api(new Set(['146.70.116.132']));
        const client = new InternetData({ fetch: server.fetch, retries: 0, cache: { store: store } });
        const asked = ['146.70.116.130', '146.70.116.131', '10.0.0.1', '146.70.116.132', '146.70.116.131'];
        const got = await client.lookupBatch(asked);

        assert.deepEqual([...got.keys()], ['146.70.116.130', '146.70.116.131', '10.0.0.1', '146.70.116.132']);
        assert.deepEqual(server.state.batched, [['146.70.116.131', '146.70.116.132']],
            'the stored address was sent');
        assert.equal(got.get('146.70.116.130').ip, '146.70.116.130');
        assert.equal(got.get('146.70.116.131').ip, '146.70.116.131');
        assert.equal(got.get('10.0.0.1').isBogon, true);
        assert.ok(got.get('146.70.116.132') instanceof InternetDataError);
        assert.deepEqual(store.log.sets.map((set) => set.key.split(':').slice(1).join(':')),
            ['146.70.116.130', '146.70.116.131'], 'what was written');
        assert.ok(keyOf(store, '146.70.116.131'), 'the batch answer is in the store');
    }
});

// The store is read inside the shared request, so twenty callers missing at once
// still cost one store read and one request.
test('concurrent misses share one store read and one request', async () => {
    const store = mapStore({ async: true });
    const server = api(new Set(), 100);
    const client = new InternetData({ fetch: server.fetch, cache: { store: store } });

    const answers = await Promise.all(Array.from({ length: 20 }, () => client.lookup('146.70.116.130')));

    assert.equal(answers.length, 20);
    assert.equal(store.log.gets.length, 1);
    assert.deepEqual(server.state.paths, ['/146.70.116.130']);
    assert.equal(store.log.sets.length, 1);
});

// A cache is never a source of errors: a store that fails costs a request, never
// an answer.
test('a store that throws or rejects reads as a miss, and a failed write is dropped', async () => {
    const failures = {
        'throws': () => {
            throw new Error('quota exceeded');
        },
        'rejects': () => Promise.reject(new Error('the extension context was invalidated')),
    };
    for (const [name, fail] of Object.entries(failures)) {
        const server = api();
        const client = new InternetData({ fetch: server.fetch, cache: { store: { get: fail, set: fail } } });
        assert.equal((await client.lookup('146.70.116.130')).ip, '146.70.116.130', name);
        const batch = await client.lookupBatch(['146.70.116.131', '146.70.116.132']);
        assert.equal(batch.get('146.70.116.131').ip, '146.70.116.131', name);
        assert.deepEqual(server.state.paths, ['/146.70.116.130', '/batch'], name);
    }
});

// Fails rather than hangs where a call never settles.
function soon(promise, ms = 5000) {
    let timer;
    const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms);
    });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const never = () => new Promise(() => {});

const both = (client) => soon(Promise.all([
    client.lookup('146.70.116.130'), client.lookupBatch(['146.70.116.131', '146.70.116.132']),
]));

// A store that never answered held every lookup of that address, the shared request with it.
test('a get that has not answered within a second reads as a miss', async () => {
    const server = api();
    const client = new InternetData({ fetch: server.fetch, cache: { store: { get: never, set: () => {} } } });

    const started = Date.now();
    const [one, batch] = await both(client);

    assert.ok(Date.now() - started >= 900, 'the store was given no time to answer');
    assert.equal(one.ip, '146.70.116.130');
    assert.equal(batch.get('146.70.116.132').ip, '146.70.116.132');
    assert.deepEqual(server.state.paths.sort(), ['/146.70.116.130', '/batch']);
});

test('a set that never settles holds a lookup for a second at most', async () => {
    const server = api();
    const client = new InternetData({ fetch: server.fetch, cache: { store: { get: () => undefined, set: never } } });

    const [one, batch] = await both(client);

    assert.equal(one.ip, '146.70.116.130');
    assert.equal(batch.get('146.70.116.132').ip, '146.70.116.132');
    assert.equal((await soon(client.lookup('146.70.116.130'))).ip, '146.70.116.130');
    assert.deepEqual(server.state.paths.sort(), ['/146.70.116.130', '/batch']);
});

// What the caller does with its answer comes after the store has it.
test('a set that settles is done before the lookup answers', async () => {
    const written = [];
    const set = (key) => new Promise((resolve) => setTimeout(() => {
        written.push(key);
        resolve();
    }, 50));
    const client = new InternetData({ fetch: api().fetch, cache: { store: { get: () => undefined, set: set } } });

    await client.lookup('146.70.116.130');
    assert.equal(written.length, 1);
    await client.lookupBatch(['146.70.116.131', '146.70.116.132']);
    assert.equal(written.length, 3);
});

const addresses = (count) => Array.from({ length: count }, (_, i) => `146.70.${i >> 8}.${i & 255}`);

// A store holding an answer for each of `ips`.
async function filled(ips) {
    const store = mapStore();
    await new InternetData({ fetch: api().fetch, cache: { store: store } }).lookupBatch(ips);
    return store;
}

// A batch over `get`, with how long it took and what it sent.
async function timedBatch(ips, get) {
    const server = api();
    const client = new InternetData({ fetch: server.fetch, cache: { store: { get: get, set: () => {} } } });
    const started = Date.now();
    const out = await soon(client.lookupBatch(ips));
    assert.equal(out.size, ips.length);
    return { ms: Date.now() - started, sent: server.state.batched.flat() };
}

const after = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

// Its reads share one wait, however many there are and however the store answers them.
test('a batch over a slow store takes what it can read in one second and asks for the rest', async () => {
    const ips = addresses(2000);
    const store = await filled(ips);
    const queued = () => {
        let queue = Promise.resolve();
        return (key) => (queue = queue.then(() => after(2, store.entries.get(key))));
    };
    for (const [name, get] of [['200 ms a key', (key) => after(200, store.entries.get(key))],
        ['a key at a time', queued()]]) {
        const { ms, sent } = await timedBatch(ips, get);

        assert.ok(ms >= 900 && ms < 2000, `${name}: ${ms} ms`);
        assert.ok(sent.length > 0 && sent.length < ips.length, `${name}: ${sent.length} sent`);
        // Read in the order asked, so what was read is the front of the list.
        assert.deepEqual(sent, ips.slice(ips.length - sent.length), name);
    }
});

test('a batch has at most 100 reads in flight, and reads all a quick store holds', async () => {
    const ips = addresses(700);
    const store = await filled(ips);
    let inFlight = 0;
    let peak = 0;
    const get = async (key) => {
        peak = Math.max(peak, ++inFlight);
        const value = await after(20, store.entries.get(key));
        inFlight--;
        return value;
    };

    const { sent } = await timedBatch(ips, get);

    assert.equal(peak, 100);
    assert.deepEqual(sent, [], 'a stored answer was asked for again');
});

test('reads that never answer cost a batch one wait, and the rest are still read', async () => {
    const ips = addresses(700);
    const store = await filled(ips);
    const hung = ips.filter((_, i) => i % 100 === 0);
    const get = (key) => (hung.some((ip) => key.endsWith(`:${ip}`)) ? never() : after(1, store.entries.get(key)));

    const { ms, sent } = await timedBatch(ips, get);

    assert.ok(ms < 1900, `${ms} ms`);
    assert.deepEqual(sent, hung);
});

test('a batch over a store that never answers waits for it once', { timeout: 10_000 }, async () => {
    const ips = addresses(700);
    let reads = 0;
    const get = () => {
        reads++;
        return never();
    };

    const { ms, sent } = await timedBatch(ips, get);

    assert.ok(ms < 1900, `${ms} ms`);
    assert.equal(sent.length, ips.length);
    assert.equal(reads, 100);
});

test('a get that answers well inside the second is used', async () => {
    const store = mapStore();
    await new InternetData({ fetch: api().fetch, cache: { store: store } }).lookup('146.70.116.130');
    const slow = (key) => new Promise((resolve) => setTimeout(() => resolve(store.entries.get(key)), 200));
    const server = api();
    const client = new InternetData({ fetch: server.fetch, cache: { store: { get: slow, set: () => {} } } });

    assert.equal((await client.lookup('146.70.116.130')).ip, '146.70.116.130');
    assert.deepEqual(server.state.paths, []);
});

// What a store hands back is read the way an answer off the wire is: anything
// that is not a lookup answer is a miss, and the served answer replaces it.
test('a stored entry that is not a lookup answer is a miss', async () => {
    const entries = [undefined, null, 'x', 5, {}, { raw: {} },
        { raw: { ...served('146.70.116.130'), is_tor: 'yes' } }, { ip: '146.70.116.130', isTor: false }];
    for (const entry of entries) {
        const store = mapStore();
        const server = api();
        const probe = new InternetData({ fetch: api().fetch, cache: { store: store } });
        await probe.lookup('146.70.116.130');
        const key = keyOf(store, '146.70.116.130');
        store.entries.set(key, entry);

        const client = new InternetData({ fetch: server.fetch, cache: { store: store } });
        const result = await client.lookup('146.70.116.130');

        assert.equal(result.isTor, false, JSON.stringify(entry));
        assert.deepEqual(server.state.paths, ['/146.70.116.130'], JSON.stringify(entry));
        assert.deepEqual(store.entries.get(key)?.raw, served('146.70.116.130'),
            `${JSON.stringify(entry)} was not replaced`);
    }
});

test('a store that is not a get and a set is refused where the client is built', () => {
    for (const store of [5, 'x', {}, { get: () => undefined }, { set: () => undefined }, { get: 1, set: 2 }]) {
        assert.throws(() => new InternetData({ cache: { store: store } }),
            (err) => err instanceof InternetDataError && err.kind === 'bad_request', JSON.stringify(store));
    }
    for (const store of [undefined, null]) {
        assert.doesNotThrow(() => new InternetData({ cache: { store: store } }), String(store));
    }
});

test('the default TTL reaches the store', async () => {
    const store = mapStore();
    await new InternetData({ fetch: api().fetch, cache: { store: store } }).lookup('146.70.116.130');
    assert.equal(store.log.sets[0].ttlMs, HOUR);
});
