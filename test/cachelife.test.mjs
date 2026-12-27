// A capped answer ends once the quota resets or the plan changes, so it is cached for a
// minute at most, in memory and in a store, rather than for the client's TTL, and
// each hit raises quota_exceeded again.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { InternetData, InternetDataError } from '../dist/index.js';

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

const data = JSON.parse(readFileSync(new URL('../testdata/testdata.json', import.meta.url), 'utf8'));

// A served answer for any address: the free plan's basics, as the corpus spells it.
const FREE = data.lookup.find((c) => c.name === 'free-answer').body;

const FLAGS = {
    '45.83.91.1': {},
    '45.83.91.2': { cap_reached: false },
    '45.83.91.3': { cap_reached: true },
};

// Answers a lookup and a batch with each address's flags, counting requests.
function api() {
    const state = { requests: 0 };
    const answer = (ip) => ({ ...FREE, ip: ip, ...FLAGS[ip] });
    const fetch = async (input) => {
        state.requests += 1;
        const path = new URL(input.url).pathname;
        if (path === '/batch') {
            const ips = JSON.parse(await input.text()).ips;
            return Response.json({ results: Object.fromEntries(ips.map((ip) => [ip, answer(ip)])), errors: {} });
        }
        return Response.json(answer(decodeURIComponent(path.slice(1))));
    };
    return { fetch: fetch, state: state };
}

function recordingStore() {
    const sets = new Map();
    return {
        sets: sets,
        get: () => undefined,
        set: (key, _result, ttlMs) => {
            sets.set(key.slice(key.lastIndexOf(':') + 1), ttlMs);
        },
    };
}

const CASES = [
    ['45.83.91.1', HOUR, HOUR],
    ['45.83.91.2', HOUR, HOUR],
    ['45.83.91.3', HOUR, MINUTE],
    ['45.83.91.3', 5000, 5000],
    ['45.83.91.1', 5000, 5000],
];

for (const how of ['lookup', 'lookupBatch']) {
    test(`${how}: each answer is cached as long as its flags allow`, async () => {
        for (const [ip, ttlMs, want] of CASES) {
            const store = recordingStore();
            const client = new InternetData({ fetch: api().fetch, cache: { ttlMs: ttlMs, store: store } });

            // A capped answer raises, and is cached all the same.
            if (how === 'lookup') {
                await client.lookup(ip).catch((err) => assert.equal(err.kind, 'quota_exceeded'));
            } else {
                await client.lookupBatch([ip, '45.83.91.1']);
            }

            const left = client.cache.getRemainingTTL(ip);
            assert.ok(left <= want && left > want - 1000, `${ip} under ${ttlMs} ms held ${left} ms`);
            assert.equal(store.sets.get(ip), want, `${ip} under ${ttlMs} ms stored`);
        }
    });
}

test('a capped answer is still cached, so a repeat sends nothing and raises again', async () => {
    const server = api();
    const client = new InternetData({ fetch: server.fetch });

    const raised = [];
    for (let i = 0; i < 2; i++) {
        await assert.rejects(() => client.lookup('45.83.91.3'), (err) => {
            raised.push(err);
            return true;
        });
    }

    assert.equal(server.state.requests, 1);
    assert.equal(raised[0].kind, 'quota_exceeded');
    assert.equal(raised[1].kind, 'quota_exceeded');
    assert.equal(raised[1].result.capReached, true);
    assert.notEqual(raised[0], raised[1], 'each hit raises its own error');
});

// A capped answer a store holds raises as a fresh one does, and is never handed back as an answer.
test('a capped answer read from the store raises again', async () => {
    const entries = new Map();
    const store = {
        get: (key) => entries.get(key),
        set: (key, result) => {
            entries.set(key, structuredClone(result));
        },
    };
    await new InternetData({ fetch: api().fetch, cache: { store: store } }).lookup('45.83.91.3').catch(() => undefined);
    assert.equal(entries.size, 1);

    const offline = new InternetData({
        cache: { store: store },
        fetch: () => {
            throw new Error('the stored answer was not used');
        },
    });
    await assert.rejects(() => offline.lookup('45.83.91.3'), (err) => {
        assert.equal(err.kind, 'quota_exceeded');
        assert.equal(err.result.capReached, true);
        return true;
    });
});

// Cloudflare Workers among other runtimes drop a timer still pending when a request ends, so a time
// kept until a timer clears it is kept for good, and nothing expires.
test('an answer past its TTL is asked for again where timers never fire', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let now = 1000;
    t.mock.method(performance, 'now', () => now);
    const server = api();
    const client = new InternetData({ fetch: server.fetch, cache: { ttlMs: 5000 } });

    await client.lookup('45.83.91.1');
    await client.lookup('45.83.91.1');
    assert.equal(server.state.requests, 1);

    now += 5001;
    await client.lookup('45.83.91.1');
    assert.equal(server.state.requests, 2, 'lookup answered from an entry past its TTL');

    now += 5001;
    await client.lookupBatch(['45.83.91.1']);
    assert.equal(server.state.requests, 3, 'lookupBatch answered from an entry past its TTL');
});

// lru-cache reads a zero or NaN TTL as none, so a reduced answer would stay for good.
test('a cache TTL or size that is not a whole number from 1 is refused where it is set', () => {
    const refused = [
        ['ttlMs', 0], ['ttlMs', NaN], ['ttlMs', -1], ['ttlMs', 1.5], ['ttlMs', Infinity], ['ttlMs', '1000'],
        ['max', 0], ['max', NaN], ['max', -1], ['max', 1.5], ['max', Infinity], ['max', '10'],
    ];
    for (const [name, value] of refused) {
        assert.throws(() => new InternetData({ fetch: api().fetch, cache: { [name]: value } }), (err) => {
            assert.ok(err instanceof InternetDataError, `${name} ${String(value)}: wrong error type`);
            assert.equal(err.kind, 'bad_request', `${name} ${String(value)}`);
            assert.match(err.message, new RegExp(`cache\\.${name}`), `${name} ${String(value)}`);
            return true;
        });
    }
    for (const cache of [{ ttlMs: null, max: null }, { ttlMs: 1, max: 1 }]) {
        assert.doesNotThrow(() => new InternetData({ fetch: api().fetch, cache: cache }));
    }
});

// A Map holds 2^24 entries at most in V8, so no larger cache could fill; lru-cache allocates room
// for `max` at once, and threw a bare RangeError from 2^32.
test('a cache size past what a Map holds is refused where it is set', () => {
    for (const max of [2 ** 24 + 1, 2 ** 31, 2 ** 32, Number.MAX_SAFE_INTEGER]) {
        assert.throws(() => new InternetData({ fetch: api().fetch, cache: { max: max } }), (err) => {
            assert.ok(err instanceof InternetDataError, `${max}: ${err}`);
            assert.equal(err.kind, 'bad_request', String(max));
            assert.equal(err.message, 'cache.max must be at most 16777216', String(max));
            return true;
        });
    }
    // Allowed, and held to what a full cache can evict from: past 2^23 a set threw a bare RangeError.
    assert.equal(new InternetData({ fetch: api().fetch, cache: { max: 2 ** 24 } }).cache.max, 2 ** 23);
});
