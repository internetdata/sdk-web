// The conformance corpus in testdata/, which every InternetData client library
// asserts, so a behavior that drifts fails here rather than two libraries quietly
// disagreeing about one address. This library has no database calls, so the
// corpus's database cases run against a lookup alone. Runs against dist/, which
// is what ships.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';

import { InternetData, InternetDataError, isBogon } from '../dist/index.js';

const data = JSON.parse(readFileSync(new URL('../testdata/testdata.json', import.meta.url), 'utf8'));

const KEY = 'test-key';

const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

// A served answer for any address: the free plan's basics, as the corpus spells it.
const FREE = data.lookup.find((c) => c.name === 'free-answer').body;
const served = (ip) => ({ ...FREE, ip: ip });

// A lookup stand-in that answers from a table and counts what it was asked for,
// so "never touched the network" is asserted rather than assumed.
function routedFetch(routes) {
    const calls = [];
    const fn = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        calls.push(url);
        if (new URL(url).pathname === '/batch') {
            return batchResponse(routes, await bodyOf(input, init));
        }
        const ip = decodeURIComponent(new URL(url).pathname.slice(1));
        const r = routes[ip];
        if (r === undefined) {
            return new Response(JSON.stringify({ error: 'not a valid IP address, AS number or domain' }), {
                status: 400, headers: { 'content-type': 'application/json' },
            });
        }
        return new Response(JSON.stringify(r.body), {
            status: r.status ?? 200,
            headers: { 'content-type': 'application/json', ...(r.headers ?? {}) },
        });
    };
    return { fetch: fn, calls: calls };
}

// The request body, whichever way the client handed it to fetch: as a Request
// object, or as an init alongside a URL string.
async function bodyOf(input, init) {
    if (typeof input !== 'string' && typeof input.text === 'function') {
        return input.text();
    }
    return typeof init?.body === 'string' ? init.body : '';
}

// A POST /batch is answered the way the API answers one: every address the
// table knows is a result if its route is a 200 and an entry error otherwise,
// and an unknown address is the 400 the API gives a string that is not one.
function batchResponse(routes, body) {
    const results = {};
    const errors = {};
    for (const ip of JSON.parse(body || '{}').ips ?? []) {
        const r = routes[ip];
        if (r === undefined) {
            errors[ip] = { status: 400, error: 'not a valid IP address, AS number or domain' };
        } else if ((r.status ?? 200) === 200) {
            results[ip] = r.body;
        } else {
            errors[ip] = { status: r.status, error: r.body.error };
        }
    }
    return new Response(JSON.stringify({ results: results, errors: errors }), {
        status: 200, headers: { 'content-type': 'application/json' },
    });
}

// A fetch stand-in answering one canned response, recording every request so a
// test can assert what did NOT happen as well as what did.
function stubFetch(reply) {
    const calls = [];
    const fn = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        const headers = input?.headers ?? new Headers(init?.headers ?? {});
        calls.push({ url: url, authorization: headers.get('authorization') });
        const r = typeof reply === 'function' ? reply(calls.length) : reply;
        return new Response(JSON.stringify(r.body), {
            status: r.status ?? 200,
            headers: { 'content-type': 'application/json', ...(r.headers ?? {}) },
        });
    };
    return { fetch: fn, calls: calls };
}

function client(reply, options = {}) {
    const stub = stubFetch(reply);
    return {
        calls: stub.calls,
        client: new InternetData({ apiKey: KEY, fetch: stub.fetch, retries: 0, ...options }),
    };
}

// Every case, the database's `rc` envelope included: the lookups answer an
// `error` member, the authorization server an `rc`, and the message is either.
test('every refusal maps to the kind the corpus pins', async () => {
    const calls = {
        'lookup': (c) => c.lookup('146.70.116.130'),
        'lookupAsn': (c) => c.lookupAsn(9009),
        'lookupDomain': (c) => c.lookupDomain('example.com'),
        'myEntitlement': (c) => c.myEntitlement(),
    };
    for (const [call, invoke] of Object.entries(calls)) {
        for (const c of data.errors) {
            const c8n = client({ status: c.status, body: c.body, headers: c.headers });
            await assert.rejects(
                () => invoke(c8n.client),
                (err) => {
                    assert.ok(err instanceof InternetDataError, `${call} ${c.name}: wrong error type`);
                    assert.equal(err.kind, c.expect.kind, `${call} ${c.name}`);
                    assert.equal(err.retryable, c.expect.retryable, `${call} ${c.name}: retryable`);
                    assert.equal(err.status, c.status, `${call} ${c.name}: status`);
                    if (c.expect.message !== undefined) {
                        assert.equal(err.message, c.expect.message, `${call} ${c.name}: message`);
                    }
                    if (c.expect.retryAfterSeconds !== undefined) {
                        assert.equal(err.retryAfterSeconds, c.expect.retryAfterSeconds, `${call} ${c.name}`);
                    }
                    return true;
                },
            );
            assert.equal(c8n.calls.length, 1, `${call} ${c.name}: one attempt, retries disabled`);
        }
    }
});

// An error and an rc that are both empty say nothing, so the message is the status's.
test('an empty error and an empty rc read as the status', async () => {
    const c8n = client({ status: 403, body: { error: '', rc: '' } });
    await assert.rejects(
        () => c8n.client.lookup('146.70.116.130'),
        (err) => err.kind === 'forbidden' && err.message === 'request failed with status 403',
    );
});

// Retries on, so a classifier that marks one of these retryable sends more than
// one request.
test('a refusal the corpus pins as not retryable is sent once, with retries on', async () => {
    const calls = {
        'lookup': (c) => c.lookup('146.70.116.130'),
        'lookupAsn': (c) => c.lookupAsn(9009),
        'lookupDomain': (c) => c.lookupDomain('example.com'),
    };
    for (const [call, invoke] of Object.entries(calls)) {
        for (const c of data.errors.filter((e) => !e.expect.retryable)) {
            const c8n = client({ status: c.status, body: c.body, headers: c.headers }, { retries: 2 });
            await assert.rejects(() => invoke(c8n.client), (err) => err.kind === c.expect.kind);
            assert.equal(c8n.calls.length, 1, `${call} ${c.name}: sent again`);
        }
    }
});

test('isBogon matches the canonical ranges', () => {
    for (const c of data.isBogon) {
        assert.equal(isBogon(c.ip), c.expect, `${c.ip} (${c.why})`);
    }
});

// A server listening on :: sees every IPv4 visitor as ::ffff:a.b.c.d, which read
// whole is inside ::ffff:0:0/96, so it would be answered as a bogon with no
// request made.
test('an IPv4-mapped address is judged, sent and cached as the IPv4 address it carries', async () => {
    for (const c of data.ipv4Mapped) {
        assert.equal(isBogon(c.ip), c.expect, `${c.ip} (${c.why})`);
        const routes = { [c.carries]: { body: served(c.carries) } };

        const stub = routedFetch(routes);
        const client = new InternetData({ fetch: stub.fetch });
        const r = await client.lookup(c.ip);
        assert.equal(r.isBogon, c.expect, c.ip);
        assert.equal(r.ip, c.carries, c.ip);
        await client.lookup(c.carries);
        assert.deepEqual(stub.calls.map((u) => new URL(u).pathname), c.expect ? [] : [`/${c.carries}`], c.ip);

        const sent = [];
        const batchStub = routedFetch(routes);
        const recording = async (input, init) => {
            const url = typeof input === 'string' ? input : input.url;
            if (new URL(url).pathname === '/batch') {
                const request = typeof input === 'string' ? input : input.clone();
                sent.push(...JSON.parse(await bodyOf(request, init)).ips);
            }
            return batchStub.fetch(input, init);
        };
        const uncached = new InternetData({ fetch: recording, cache: false });
        const asked = [...new Set([c.ip, c.carries])];
        const batch = await uncached.lookupBatch(asked);
        assert.deepEqual([...batch.keys()], asked, c.ip);
        assert.equal(batch.get(c.ip).ip, c.carries, c.ip);
        assert.deepEqual(sent, c.expect ? [] : [c.carries], c.ip);
    }
});

// The API's own answer for a bogon, on a paid plan, with the address filled in.
test('a bogon is answered locally in the full paid shape', async () => {
    const stub = routedFetch({});
    const c = new InternetData({ fetch: stub.fetch });
    const want = data.bogonResponse;

    for (const ip of ['10.0.0.1', 'fe80::1']) {
        const r = await c.lookup(ip);

        assert.deepEqual(r.raw, { ...want.answer, ip: ip }, ip);
        assert.equal(r.ip, ip);
        assert.equal(r.isBogon, true);
        for (const f of want.flagsFalse) {
            assert.equal(r[camel(f)], false, `${f} must be present and false`);
        }
        for (const o of want.emptyObjects) {
            assert.deepEqual(r[camel(o)], {}, `${o} must be present and empty`);
        }
        for (const l of want.emptyLists) {
            assert.deepEqual(r[camel(l)], [], `${l} must be present and empty`);
        }
        for (const o of ['location', 'asn', 'company', 'abuse', 'whois', 'rwhois']) {
            assert.deepEqual(r[o], want[o], `${o} must carry every key, empty`);
        }
        assert.equal(r.hostname, want.hostname);
        assert.deepEqual(r.reverseIp, want.answer.reverse_ip);
        assert.deepEqual(r.hostedDomains, want.hostedDomains);
    }
    assert.equal(stub.calls.length, 0, 'a bogon must not reach the network');
});

// The address is a path of its own on the API, so `myip` is another call. The origin answers whatever it
// is asked, as the API answers `myip`, so a text that is sent reads as an answer. A batch still sends one,
// and hands the API's refusal back under it.
test('text that is no IP address is refused before anything is sent, and never repeated', async () => {
    const { texts, expect } = data.notAddresses;
    assert.ok(texts.length >= 20, 'the corpus no longer holds the texts');
    const answering = stubFetch({ body: served('8.8.8.8') });
    for (const cache of [undefined, false]) {
        const c = new InternetData({ fetch: answering.fetch, cache: cache });
        for (const text of texts) {
            const named = `notAddresses/${JSON.stringify(text)}`;
            await assert.rejects(() => c.lookup(text), (err) => {
                assert.ok(err instanceof InternetDataError, `${named}: wrong error type: ${err}`);
                assert.equal(err.kind, expect.kind, named);
                assert.equal(err.retryable, expect.retryable, `${named}: retryable`);
                assert.equal(err.status, undefined, `${named}: status`);
                assert.ok(err.message.startsWith(expect.messageStarts), `${named}: ${err.message}`);
                assert.ok(text.trim().length < 3 || !err.message.includes(text), `${named}: names the text`);
                return true;
            }, `${named}: answered, want ${expect.kind}`);
        }
    }
    assert.equal(answering.calls.length, expect.requests);

    const stub = routedFetch({});
    const got = await new InternetData({ fetch: stub.fetch, retries: 0 }).lookupBatch(texts);
    assert.deepEqual([...got.keys()], texts);
    for (const text of texts) {
        assert.equal(got.get(text).kind, 'bad_request', JSON.stringify(text));
        assert.equal(got.get(text).status, 400, `${JSON.stringify(text)}: the API's own refusal`);
    }
});

// Refusing a good address is far worse than sending a bad one, so every address the corpus holds that
// Node reads as one is looked up, zoned or not.
test('every address in the corpus is looked up, none refused', async () => {
    const addresses = new Set([
        ...data.isBogon.map((c) => c.ip),
        ...data.ipv4Mapped.flatMap((c) => [c.ip, c.carries]),
        ...data.ipv6Spellings.flatMap((g) => [...g.ips, g.carries]),
        ...data.lookup.filter((c) => c.call === 'lookup').map((c) => c.target),
        ...data.batch.flatMap((c) => c.input ?? []),
        '0000:0000:0000:0000:0000:ffff:255.255.255.255', '2606:4700:4700::1111%eth0', '::ffff:8.8.8.8%eth0',
        '1:2:3:4:5:6:7::', '::2:3:4:5:6:7:8', '64:ff9b::8.8.8.8', '2606:4700:4700::ABCD', '255.255.255.254',
    ]);
    const c = new InternetData({ cache: false, fetch: stubFetch({ body: served('8.8.8.8') }).fetch });
    let read = 0;
    for (const ip of addresses) {
        // A zone is an IPv6 address's alone.
        if (isIP(ip.replace(/^([^%]*:[^%]*)%.+$/, '$1')) !== 0) {
            await c.lookup(ip);
            read += 1;
        }
    }
    assert.ok(read > 2000, `only ${read} addresses`);
});

// A real response from a local origin, so the headers and the body are read as a browser reads them.
// `serve` answers case `i`, asked for under `/<i>/`, and `requests[i]` counts what it was sent.
async function localOrigin(serve, run) {
    const requests = [];
    const server = createServer((req, res) => {
        const i = Number(req.url.split('/')[1]);
        requests[i] = (requests[i] ?? 0) + 1;
        serve(i, res);
    });
    await new Promise((listening) => server.listen(0, '127.0.0.1', listening));
    try {
        await run((i) => `http://127.0.0.1:${server.address().port}/${i}`, requests);
    } finally {
        server.closeAllConnections();
        server.close();
    }
}

// The cases run at once, one retry each, so a table takes about the backoff before one retry.
test('Retry-After says when to come back only as digits or an HTTP date', async () => {
    const { status, body, cases } = data.retryAfter;
    assert.ok(cases.length >= 22, 'the corpus no longer holds the values');
    const serve = (i, res) => {
        res.writeHead(status, { 'content-type': 'application/json', 'retry-after': cases[i].value });
        res.end(JSON.stringify(body));
    };
    const started = Date.now();
    await localOrigin(serve, (baseUrl, requests) => Promise.all(cases.map(async (c, i) => {
        const named = `retryAfter/${c.value}`;
        const kind = c.expect === 'quota' ? 'quota_exceeded' : 'rate_limited';
        const client = new InternetData({ baseUrl: baseUrl(i), retries: 1 });
        await assert.rejects(() => client.lookup('146.70.116.130'), (err) => {
            assert.equal(err.kind, kind, `${named}: ${err.kind}, want ${kind}`);
            return true;
        });
        assert.equal(requests[i], c.expect === 'quota' ? 1 : 2, `${named}: requests`);
    })));
    // A wait longer than a client can sleep is never slept as given.
    assert.ok(Date.now() - started < 10_000, `the table took ${Date.now() - started} ms`);
});

test('a 200 that is not the documented answer is a server error, retried', async () => {
    const { status, expect, controls, cases } = data.unreadable;
    const all = [...controls, ...cases];
    const serve = (i, res) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(all[i].text);
    };
    await localOrigin(serve, (baseUrl, requests) => Promise.all(all.map(async ({ name }, i) => {
        const named = `unreadable/${name}`;
        const c = new InternetData({ baseUrl: baseUrl(i), retries: 1 });
        if (i < controls.length) {
            await assert.doesNotReject(() => c.lookup('146.70.116.130'), `${named}: a control must answer`);
            return;
        }
        await assert.rejects(() => c.lookup('146.70.116.130'), (err) => {
            assert.equal(err.kind, expect.kind, `${named}: ${err.kind}, want ${expect.kind}`);
            assert.equal(err.retryable, expect.retryable, `${named}: retryable`);
            assert.equal(err.status, status, `${named}: status`);
            return true;
        }, `${named}: answered, want ${expect.kind}`);
        assert.equal(requests[i], 2, `${named}: requests`);
    })));
});

// Absent is "not in this answer", never false or zero, at the top level and inside a shared object
// alike: the held members (the eight flags, `asn.type`, `company` and `abuse`) included, with no
// exception. An empty detail object is present.
function checkAnswer(c, expect, r) {
    for (const [k, v] of Object.entries(expect.present)) {
        assert.equal(r[camel(k)], v, `${c.name}: ${k} should be ${v}`);
    }
    for (const k of expect.objects) {
        assert.equal(typeof r[camel(k)], 'object', `${c.name}: ${k} must be present`);
        assert.notEqual(r[camel(k)], null, `${c.name}: ${k} must be present`);
    }
    for (const k of expect.empty) {
        const empty = Array.isArray(c.body[k]) ? [] : {};
        assert.deepEqual(r[camel(k)], empty, `${c.name}: ${k} must be present and empty`);
    }
    for (const k of expect.absent) {
        assert.ok(!(camel(k) in r), `${c.name}: ${k} must be ABSENT, not false, empty or zero`);
        assert.equal(r[camel(k)], undefined, `${c.name}: ${k} must read undefined`);
    }
    for (const [o, members] of Object.entries(expect.absentIn ?? {})) {
        for (const k of members) {
            assert.ok(!(k in r[camel(o)]), `${c.name}: ${o}.${k} must be ABSENT, not empty or zero`);
        }
    }
    for (const [o, members] of Object.entries(expect.presentIn ?? {})) {
        for (const [k, v] of Object.entries(members)) {
            assert.deepEqual(r[camel(o)]?.[k], v, `${c.name}: ${o}.${k} should be ${JSON.stringify(v)}`);
        }
    }
}

const LOOKUP_CALLS = {
    lookup: [(c, target) => c.lookup(target), (target) => `/${target}`],
    lookupAsn: [(c, target) => c.lookupAsn(target), (target) => `/asn/${target}`],
    lookupDomain: [(c, target) => c.lookupDomain(target), (target) => `/domain/${target}`],
};

test('a lookup keeps absent apart from false across every plan shape', async () => {
    let answered = 0;
    for (const c of data.lookup.filter((l) => l.expect.raises === undefined)) {
        const [invoke, path] = LOOKUP_CALLS[c.call] ?? [];
        assert.ok(invoke !== undefined, `the corpus adds ${c.call} and this suite does not drive it`);
        const stub = stubFetch({ status: c.status, body: c.body });
        const client = new InternetData({ fetch: stub.fetch });
        const r = await invoke(client, c.target);

        assert.equal(new URL(stub.calls[0].url).pathname, path(c.target), c.name);
        assert.deepEqual(r.raw, c.body, `${c.name}: raw is the wire answer`);
        checkAnswer(c, c.expect, r);
        answered++;
    }
    assert.ok(answered >= 9, 'the corpus no longer holds an answered lookup');
});

// An answer with cap_reached true raises quota_exceeded, never retried, status 200, with the answer as
// its result: the lookups, myIp with a key, and the AS and domain lookups, fresh or from the cache.
test('a capped answer raises quota_exceeded carrying the answer, each time it is asked', async () => {
    const capped = data.lookup.filter((l) => l.expect.raises !== undefined);
    assert.ok(capped.length >= 5, 'the corpus no longer holds a capped lookup');
    for (const c of capped) {
        const [invoke, path] = LOOKUP_CALLS[c.call] ?? [];
        assert.ok(invoke !== undefined, `the corpus adds ${c.call} and this suite does not drive it`);
        assert.equal(c.body.cap_reached, true, `${c.name}: the corpus serves a capped answer`);
        // Retries on: a raise that were retryable would send more than one request.
        const stub = stubFetch({ status: c.status, body: c.body });
        const client = new InternetData({ apiKey: KEY, fetch: stub.fetch, retries: 2 });
        const want = c.expect.raises;

        const repeat = c.repeat ?? 1;
        for (let i = 0; i < repeat; i++) {
            let seen;
            await assert.rejects(() => invoke(client, c.target), (err) => {
                seen = err;
                return true;
            }, `${c.name}: call ${i + 1} must raise`);
            assert.ok(seen instanceof InternetDataError, `${c.name}: wrong error type`);
            assert.equal(seen.kind, want.kind, c.name);
            assert.equal(seen.retryable, want.retryable, `${c.name}: retryable`);
            assert.equal(seen.status, want.status, `${c.name}: status`);
            assert.equal(seen.message, want.message, `${c.name}: message`);
            assert.equal(new URL(stub.calls[0].url).pathname, path(c.target), c.name);
            assert.ok(seen.result !== undefined, `${c.name}: the error carries the answer`);
            assert.deepEqual(seen.result.raw, c.body, `${c.name}: result.raw is the wire answer`);
            checkAnswer(c, c.expect.result, seen.result);
        }
        assert.equal(stub.calls.length, c.expect.httpRequests ?? 1, `${c.name}: requests that reached the stub`);
    }
});

// myIp is the same answer for the visitor's own address, uncached: every call asks and raises.
test('myIp with a key raises on a capped answer, and a keyless answer never does', async () => {
    const c = data.lookup.find((l) => l.name === 'cap-reached-answer');
    const stub = stubFetch({ body: c.body });
    const client = new InternetData({ apiKey: KEY, fetch: stub.fetch, retries: 2 });
    for (let i = 1; i <= 2; i++) {
        await assert.rejects(() => client.myIp(), (err) => {
            assert.equal(err.kind, 'quota_exceeded');
            assert.equal(err.retryable, false);
            assert.equal(err.status, 200);
            assert.equal(err.message, c.expect.raises.message);
            checkAnswer(c, c.expect.result, err.result);
            return true;
        });
        assert.equal(stub.calls.length, i, 'myIp is never cached, and a raise is never retried');
    }
    const free = data.lookup.find((l) => l.name === 'free-answer');
    const keyless = new InternetData({ fetch: stubFetch({ body: free.body }).fetch });
    assert.equal((await keyless.myIp()).capReached, undefined);
    assert.equal((await keyless.lookup('146.70.116.130')).isTor, false);
});

// No client option turns the raise off, and a bogon, which carries no flag, never raises.
test('no option turns the raise off, and a bogon never raises', async () => {
    const c = data.lookup.find((l) => l.name === 'cap-reached-answer');
    for (const options of [{ cache: false }, { cache: { ttlMs: 1000 } }, { retries: 0 }, { concurrency: 1 }]) {
        const stub = stubFetch({ body: c.body });
        const client = new InternetData({ apiKey: KEY, fetch: stub.fetch, ...options });
        await assert.rejects(() => client.lookup(c.target), (err) => err.kind === 'quota_exceeded');
    }
    const stub = stubFetch({ body: c.body });
    const client = new InternetData({ apiKey: KEY, fetch: stub.fetch });
    assert.equal((await client.lookup('10.0.0.1')).isBogon, true);
    assert.equal(stub.calls.length, 0);
});

test('batch dedupes, short-circuits bogons and keys by address', async () => {
    const c = data.batch.find((b) => b.name === 'dedup-bogon-and-order-free-keying');
    const stub = routedFetch({ '1.1.1.1': { body: served('1.1.1.1') }, '8.8.8.8': { body: served('8.8.8.8') } });
    const client = new InternetData({ fetch: stub.fetch });
    const got = await client.lookupBatch(c.input);

    assert.deepEqual([...got.keys()], c.expect.keys);
    assert.equal(stub.calls.length, c.expect.httpRequests);
    for (const k of c.expect.bogonKeys) {
        assert.equal(got.get(k).isBogon, true, `${k} should be a local answer`);
    }
});

test('one bad address does not lose the rest of the batch', async () => {
    const c = data.batch.find((b) => b.name === 'partial-failure-does-not-fail-the-batch');
    const stub = routedFetch({ '1.1.1.1': { body: served('1.1.1.1') } });
    const client = new InternetData({ fetch: stub.fetch, retries: 0 });
    const got = await client.lookupBatch(c.input);

    assert.deepEqual([...got.keys()], c.expect.keys);
    for (const k of c.expect.errorKeys) {
        assert.ok(got.get(k) instanceof InternetDataError, `${k} should carry its error`);
        assert.equal(got.get(k).kind, c.expect.errorKinds[k], `${k} should be ${c.expect.errorKinds[k]}`);
    }
    assert.equal(got.get('1.1.1.1').isTor, false, 'the good address still answered');
});

// An entry answered with cap_reached true is that entry's quota_exceeded, carrying its answer; the
// others are answered and the batch returns. From the cache it raises again with no request.
test('a capped batch entry raises and the batch returns, fresh or from the cache', async () => {
    for (const name of ['a-capped-entry-raises-and-the-batch-returns', 'a-capped-entry-cache-hit-raises-again']) {
        const c = data.batch.find((b) => b.name === name);
        const routes = Object.fromEntries(Object.entries(c.serve).map(([ip, body]) => [ip, { body: body }]));
        for (const ip of c.input) {
            routes[ip] ??= { body: served(ip) };
        }
        const stub = routedFetch(routes);
        const client = new InternetData({ fetch: stub.fetch, retries: 2 });

        for (let i = 0; i < (c.repeat ?? 1); i++) {
            const got = await client.lookupBatch(c.input);
            assert.deepEqual([...got.keys()], c.expect.keys, `${name}: call ${i + 1}`);
            for (const ip of c.input.filter((k) => !c.expect.errorKeys.includes(k))) {
                assert.equal(got.get(ip).ip, ip, `${name}: ${ip} still answered`);
                assert.ok(!(got.get(ip) instanceof Error), `${name}: ${ip} must not raise`);
            }
            for (const ip of c.expect.errorKeys) {
                const err = got.get(ip);
                const want = c.expect.errorRaises[ip];
                assert.ok(err instanceof InternetDataError, `${name}: ${ip} should carry its error`);
                assert.equal(err.kind, c.expect.errorKinds[ip], `${name}: ${ip}`);
                assert.equal(err.retryable, want.retryable, `${name}: ${ip} retryable`);
                assert.equal(err.status, want.status, `${name}: ${ip} status`);
                assert.equal(err.message, want.message, `${name}: ${ip} message`);
                assert.deepEqual(err.result.raw, c.serve[ip], `${name}: ${ip} result is the entry's answer`);
                for (const [k, v] of Object.entries(c.expect.errorResults[ip].present)) {
                    assert.equal(err.result[camel(k)], v, `${name}: ${ip} result ${k}`);
                }
            }
        }
        assert.equal(stub.calls.length, c.expect.httpRequests, `${name}: requests that reached the stub`);
    }
});

test('a cache hit issues no second request', async () => {
    const c = data.batch.find((b) => b.name === 'cache-hit-issues-no-second-request');
    const stub = routedFetch({ '1.1.1.1': { body: served('1.1.1.1') } });
    const client = new InternetData({ fetch: stub.fetch });

    for (let i = 0; i < c.repeat; i++) {
        await client.lookupBatch(c.input);
    }
    assert.equal(stub.calls.length, c.expect.httpRequests);
});

// One POST /batch per chunk of 1000, and no cap on what a caller passes.
test('a large batch is sent in chunks of a thousand, whatever its size', async (t) => {
    for (const name of ['chunks-of-one-thousand', 'uncapped-input-is-chunked']) {
        await t.test(name, async () => {
            const c = data.batch.find((b) => b.name === name);
            const posts = [];
            const fetchFn = async (input) => {
                const sent = JSON.parse(await input.text()).ips;
                posts.push({ method: input.method, path: new URL(input.url).pathname, ips: sent });
                const results = Object.fromEntries(sent.map((ip) => [ip, served(ip)]));
                return new Response(JSON.stringify({ results: results, errors: {} }), {
                    status: 200, headers: { 'content-type': 'application/json' },
                });
            };
            const client = new InternetData({ fetch: fetchFn, cache: false });
            const got = await client.lookupBatch(c.input);

            assert.equal(posts.length, c.expect.httpRequests, 'one request per chunk');
            for (const post of posts) {
                assert.equal(`${post.method} ${post.path}`, 'POST /batch');
                assert.ok(post.ips.length <= 1000, `a chunk carried ${post.ips.length} addresses`);
            }
            const sent = posts.flatMap((p) => p.ips);
            assert.deepEqual(sent.sort(), [...c.input].sort(), 'each address sent once');
            assert.equal(got.size, c.expect.keyCount);
            for (const ip of c.input) {
                assert.equal(got.get(ip).ip, ip, `${ip} should be answered for itself`);
            }
        });
    }
});

// A per-entry failure carries no headers, so its 429 can only be a spent
// quota, and a 500 is the server's; neither is retried per entry, because
// retries belong to the call and the call succeeded.
test('an entry error is classified by its status', async () => {
    const c = data.batch.find((b) => b.name === 'an-entry-error-is-classified-by-its-status');
    const stub = routedFetch({
        '1.1.1.1': { body: served('1.1.1.1') },
        '8.8.8.8': { status: 429, body: { error: 'overage cap reached; raise or remove it in Billing' } },
        '9.9.9.9': { status: 500, body: { error: 'lookup failed' } },
    });
    const client = new InternetData({ fetch: stub.fetch, retries: 3 });
    const got = await client.lookupBatch(c.input);

    assert.deepEqual([...got.keys()], c.expect.keys);
    for (const [ip, kind] of Object.entries(c.expect.errorKinds)) {
        assert.ok(got.get(ip) instanceof InternetDataError, `${ip} should carry its error`);
        assert.equal(got.get(ip).kind, kind, `${ip} should be ${kind}`);
    }
    assert.equal(stub.calls.length, c.expect.httpRequests);
});

test('two clients never share a cached answer', async () => {
    const stub = routedFetch({ '1.1.1.1': { body: served('1.1.1.1') } });
    const a = new InternetData({ fetch: stub.fetch, apiKey: 'key-a' });
    const b = new InternetData({ fetch: stub.fetch, apiKey: 'key-b' });

    await a.lookup('1.1.1.1');
    await b.lookup('1.1.1.1');
    // Two keys can be on different plans and so entitled to different fields;
    // a shared cache would serve one of them the other's shape.
    assert.equal(stub.calls.length, 2);
});

test('caching can be turned off', async () => {
    const stub = routedFetch({ '1.1.1.1': { body: served('1.1.1.1') } });
    const client = new InternetData({ fetch: stub.fetch, cache: false });
    await client.lookup('1.1.1.1');
    await client.lookup('1.1.1.1');
    assert.equal(stub.calls.length, 2);
});

// The AS and domain lookups are served every time: nothing about them is cached.
test('an AS or domain lookup is never cached', async () => {
    for (const [name, invoke] of [
        ['asn-free-answer', (c) => c.lookupAsn(9009)],
        ['domain-free-answer', (c) => c.lookupDomain('example.com')],
    ]) {
        const stub = stubFetch({ body: data.lookup.find((c) => c.name === name).body });
        const client = new InternetData({ fetch: stub.fetch });
        await invoke(client);
        await invoke(client);
        assert.equal(stub.calls.length, 2, name);
    }
});

// A 4xx that is not 400/401/403/429 is the case three of four VPNDetection SDKs
// got wrong by mapping an enumerated list and letting the rest fall through to a
// retryable server_error default.
test('a non-enumerated 4xx is never retried', async () => {
    const notFound = data.errors.filter((c) => c.status === 404);
    assert.ok(notFound.length > 0, 'the corpus no longer pins a 404');

    for (const c of notFound) {
        const c8n = client({ status: c.status, body: c.body }, { retries: 3 });
        await assert.rejects(() => c8n.client.lookup('146.70.116.130'));
        assert.equal(c8n.calls.length, 1, `${c.name}: a 404 must not be retried`);
    }
});

// The corpus's visibility rules are about the database catalog, which this library
// never calls, all but this one: no dataset ID is compiled into what ships.
test('no catalog is compiled into the client', () => {
    assert.ok(data.visibility.clientRules.includes('no-catalog-is-compiled-into-the-client'));
    // The shape of every database ID and family name. Wire members, and no
    // database: whether a BitTorrent peer's node ID matches its address, and the
    // reverse lookups' answers.
    const ID = /\b[a-z][a-z0-9_]*_(ip|asn|provider)(_v[0-9]+)?\b/g;
    const MEMBERS = ['id_matches_ip', 'reverse_ip', 'reverse_asn'];
    const dist = new URL('../dist/', import.meta.url);
    for (const name of readdirSync(dist).filter((f) => f.endsWith('.js'))) {
        const hits = (readFileSync(join(dist.pathname, name), 'utf8').match(ID) ?? [])
            .filter((hit) => !MEMBERS.includes(hit));
        assert.deepEqual(hits, [], `${name} names ${hits.join(', ')}`);
    }
});
