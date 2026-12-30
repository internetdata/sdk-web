// Every caller gets an answer of its own: an edit one makes never reaches another caller of the address,
// whether the answer came from the cache, a shared request, a batch or the cache's store.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { InternetData } from '../dist/index.js';

const data = JSON.parse(readFileSync(new URL('../testdata/testdata.json', import.meta.url), 'utf8'));
const FULL = data.lookup.find((c) => c.name === 'paid-every-detail').body;
const IP = '45.83.91.1';
const served = (ip) => ({ ...FULL, ip: ip });

function api(extra = {}) {
    const state = { requests: 0 };
    const fetch = async (input) => {
        state.requests++;
        await new Promise((r) => setTimeout(r, 10));
        const path = new URL(input.url).pathname;
        if (path === '/batch') {
            const ips = JSON.parse(await input.text()).ips;
            return Response.json({
                results: Object.fromEntries(ips.map((ip) => [ip, { ...served(ip), ...extra }])), errors: {},
            });
        }
        return Response.json({ ...served(decodeURIComponent(path.slice(1))), ...extra });
    };
    return { fetch: fetch, state: state };
}

// Changes an answer at every depth a caller might: a member, an object's, a list and the wire answer's.
function spoil(result) {
    result.hostname = 'spoiled';
    result.location.city = 'spoiled';
    result.web.push('spoiled');
    result.asn.name = 'spoiled';
    result.raw.location.country = 'spoiled';
    result.raw.is_tor = 'spoiled';
}

function assertUntouched(result, message) {
    assert.ok(!JSON.stringify(result).includes('spoiled'), message);
}

// A fresh answer's members are the objects of its `raw`, and a copy's are too.
function assertShape(result) {
    assert.equal(result.location, result.raw.location);
    assert.equal(result.web, result.raw.web);
}

test('an edit to a looked-up answer reaches no later lookup of the address', async () => {
    const server = api();
    const client = new InternetData({ fetch: server.fetch });
    const first = await client.lookup(IP);
    const fresh = JSON.stringify(first);
    spoil(first);
    const second = await client.lookup(IP);
    assert.equal(JSON.stringify(second), fresh);
    assertShape(second);
    assert.equal(server.state.requests, 1);
});

test('callers sharing one request each get their own answer', async () => {
    const server = api();
    const client = new InternetData({ fetch: server.fetch });
    const [one, two, batch] = await Promise.all([client.lookup(IP), client.lookup(IP), client.lookupBatch([IP])]);
    spoil(one);
    assertUntouched(two, 'a lookup sharing the request');
    assertUntouched(batch.get(IP), 'a batch sharing the request');
    assertShape(two);
    assert.equal(server.state.requests, 1);
});

test('a batch\'s answers are its own, whether served, cached or two spellings of one address', async () => {
    for (const options of [{}, { cache: false }]) {
        const server = api();
        const client = new InternetData({ fetch: server.fetch, ...options });
        const served1 = await client.lookupBatch(['2001:4860:4801:10::1', '2001:4860:4801:0010:0:0:0:1']);
        const [first, second] = [...served1.values()];
        spoil(first);
        assertUntouched(second, 'the other spelling of the address');
        assertShape(second);
        assertUntouched(await client.lookup('2001:4860:4801:10::1'), 'a lookup after the batch');

        const cached = (await client.lookupBatch([IP, '45.83.91.2'])).get(IP);
        spoil(cached);
        assertUntouched((await client.lookupBatch([IP])).get(IP), 'a later batch');
        assertUntouched(await client.lookup(IP), 'a later lookup');
    }
});

test('a capped answer\'s error carries a copy', async () => {
    const server = api({ cap_reached: true });
    const client = new InternetData({ fetch: server.fetch });
    const caught = () => client.lookup(IP).then(() => assert.fail('a capped answer was returned'), (err) => err);
    spoil((await caught()).result);
    assertUntouched((await caught()).result, 'the next error');
    const batch = await client.lookupBatch([IP]);
    assertUntouched(batch.get(IP).result, 'a batch entry');
    spoil(batch.get(IP).result);
    assertUntouched((await client.lookupBatch([IP])).get(IP).result, 'the next batch entry');
    assertUntouched((await caught()).result, 'a lookup after the batch');
});

test('a store that keeps the objects it handles shares none of them with a caller', async () => {
    const entries = new Map();
    const store = { get: (key) => entries.get(key), set: (key, result) => entries.set(key, result) };
    const one = new InternetData({ fetch: api().fetch, cache: { store: store } });
    const two = new InternetData({ fetch: api().fetch, cache: { store: store } });

    const first = await one.lookup(IP);
    const batch = await one.lookupBatch(['45.83.91.2']);
    spoil(first);
    spoil(batch.get('45.83.91.2'));
    for (const entry of entries.values()) {
        assertUntouched(entry, 'what the store holds');
    }
    const fromStore = await two.lookup(IP);
    const batchFromStore = (await two.lookupBatch(['45.83.91.2'])).get('45.83.91.2');
    spoil(fromStore);
    spoil(batchFromStore);
    for (const entry of entries.values()) {
        assertUntouched(entry, 'what the store holds, after an answer read from it');
    }
    assertShape(await two.lookup(IP));

    // Nor does what the store does to its own objects afterwards change what a client already holds.
    for (const entry of entries.values()) {
        spoil(entry);
    }
    assertUntouched(await one.lookup(IP), 'the client that wrote the entry');
    assertUntouched(await two.lookup(IP), 'the client that read the entry');
});

test('a bogon\'s answer is built for each call', async () => {
    const client = new InternetData({ fetch: api().fetch });
    const fresh = JSON.stringify(await client.lookup('10.0.0.1'));
    spoil(await client.lookup('10.0.0.1'));
    spoil((await client.lookupBatch(['10.0.0.1'])).get('10.0.0.1'));
    assert.equal(JSON.stringify(await client.lookup('10.0.0.1')), fresh);
    assert.equal(JSON.stringify((await client.lookupBatch(['10.0.0.1'])).get('10.0.0.1')), fresh);
});
