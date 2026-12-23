// What `lookup`, `lookupBatch` and `isBogon` make of what they are handed before anything is sent: an
// IPv6 address with a zone.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { InternetData } from '../dist/index.js';

const data = JSON.parse(readFileSync(new URL('../testdata/testdata.json', import.meta.url), 'utf8'));

// A served answer for any address: the free plan's basics, as the corpus spells it.
const FREE = data.lookup.find((c) => c.name === 'free-answer').body;

const ZONED_BOGONS = ['fe80::1%eth0', '::1%lo', 'fe80::1%12', '::ffff:10.0.0.1%eth0', 'FE80:0:0:0:0:0:0:1%eth0'];

// An origin that answers any address as itself and records every request: a lookup's path, or the
// addresses a batch carries.
function origin() {
    const seen = [];
    const fetch = async (input) => {
        const url = new URL(input.url);
        if (url.pathname === '/batch') {
            const body = JSON.parse(await input.text());
            seen.push(body.ips);
            const results = Object.fromEntries(body.ips.map((ip) => [ip, { ...FREE, ip: ip }]));
            return Response.json({ results: results, errors: {} });
        }
        seen.push(url.pathname);
        return Response.json({ ...FREE, ip: decodeURIComponent(url.pathname.slice(1)) });
    };
    return { seen: seen, fetch: fetch };
}

test('a zoned bogon is answered locally under the text as passed, a zoned public address sent as it was', async () => {
    for (const cache of [undefined, false]) {
        const o = origin();
        const client = new InternetData({ fetch: o.fetch, cache: cache });
        for (const ip of ZONED_BOGONS) {
            const result = await client.lookup(ip);
            assert.equal(result.isBogon, true, ip);
            assert.equal(result.ip, ip);
        }
        const out = await client.lookupBatch(ZONED_BOGONS);
        assert.deepEqual([...out.keys()], ZONED_BOGONS);
        for (const [ip, result] of out) {
            assert.equal(result.isBogon, true, ip);
            assert.equal(result.ip, ip);
        }
        assert.deepEqual(o.seen, [], 'a bogon reached the network');

        // The API refuses a zone on a public address, which is the caller's to hear.
        await client.lookup('2606:4700:4700::1111%eth0');
        await client.lookupBatch(['::ffff:8.8.8.8%eth0']);
        assert.deepEqual(o.seen, ['/2606%3A4700%3A4700%3A%3A1111%25eth0', ['::ffff:8.8.8.8%eth0']]);
    }
});

// IPv4 has no zones, so this is no address at all.
test('a zone on an IPv4 address makes no address of it', async () => {
    const o = origin();
    const client = new InternetData({ fetch: o.fetch });
    await assert.rejects(() => client.lookup('10.0.0.1%eth0'), (err) => err.kind === 'bad_request');
    assert.deepEqual(o.seen, []);
});
