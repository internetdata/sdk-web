// What `lookup`, `lookupBatch` and `isBogon` make of what they are handed before anything is sent: an
// IPv6 address with a zone, and a value that is no address, domain or AS number.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { InternetData, InternetDataError, isBogon } from '../dist/index.js';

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

const NOT_STRINGS = [undefined, null, 5, {}, ['1.1.1.1'], new URL('http://1.1.1.1')];

function refused(message) {
    return (err) => {
        assert.ok(err instanceof InternetDataError, `wrong error type: ${err}`);
        assert.equal(err.kind, 'bad_request');
        assert.equal(err.message, message);
        return true;
    };
}

// A string is iterable, so it was read as a batch of its characters.
test('a batch that is a string, no iterable or holding a non-string is a bad_request before any request', async () => {
    const o = origin();
    const client = new InternetData({ fetch: o.fetch });
    const batches = ['8.8.8.8', '', undefined, null, 5, {}, [8], ['1.1.1.1', null], new Set(['1.1.1.1', 5])];
    for (const ips of batches) {
        await assert.rejects(
            () => client.lookupBatch(ips), refused('ips must be an array of address strings'), String(ips),
        );
    }
    assert.deepEqual(o.seen, []);

    function* listed() {
        yield '1.1.1.1';
        yield '10.0.0.1';
    }
    assert.deepEqual([...(await client.lookupBatch(listed())).keys()], ['1.1.1.1', '10.0.0.1']);
    assert.deepEqual([...(await client.lookupBatch(new Set(['9.9.9.9']))).keys()], ['9.9.9.9']);
    assert.equal((await client.lookupBatch([])).size, 0);
});

test('a domain that is not a string, and an AS number that is neither number nor string, is a bad_request', async () => {
    const o = origin();
    const client = new InternetData({ fetch: o.fetch });
    for (const domain of NOT_STRINGS) {
        await assert.rejects(() => client.lookupDomain(domain), refused('domain must be a string'), String(domain));
    }
    for (const asn of [undefined, null, {}, [9009]]) {
        await assert.rejects(() => client.lookupAsn(asn), refused('asn must be a number'), String(asn));
    }
    assert.deepEqual(o.seen, []);
});

// The URL reads `.` and `..` as steps in the path, so `..` asked for `/`.
test('text that names no domain, as `..` or a slash, is a bad_request before any request', async () => {
    const o = origin();
    const client = new InternetData({ fetch: o.fetch, retries: 0 });
    for (const domain of ['', '.', '..', '/', '../myip', 'example.com/', 'example.com/x']) {
        await assert.rejects(() => client.lookupDomain(domain), refused('not a domain name'), JSON.stringify(domain));
    }
    assert.deepEqual(o.seen, []);

    const named = ['example.com', 'example.com.', '...', 'münchen.de', 'xn--mnchen-3ya.de', '例え.テスト'];
    for (const domain of named) {
        await client.lookupDomain(domain).catch(() => {});
    }
    assert.deepEqual(o.seen.map(decodeURIComponent), named.map((domain) => `/domain/${domain}`));
});

test('isBogon of anything but a string is false', () => {
    const client = new InternetData();
    for (const ip of NOT_STRINGS) {
        assert.equal(isBogon(ip), false, String(ip));
        assert.equal(client.isBogon(ip), false, String(ip));
    }
});

// A lone surrogate has no UTF-8 form, so no request carries it as written.
test('an address, a domain or an AS holding a lone surrogate is refused before anything is sent', async () => {
    const o = origin();
    const client = new InternetData({ fetch: o.fetch });
    const lone = String.fromCharCode(0xd800);
    for (const [name, call] of [
        ['ip', () => client.lookup(`8.8.8.8${lone}`)],
        ['ip', () => client.lookup(`2606:4700:4700::1111%${lone}`)],
        ['ip', () => client.lookup(`fe80::1%${lone}`)],
        ['domain', () => client.lookupDomain(`example.com${lone}`)],
        ['asn', () => client.lookupAsn(`9009${lone}`)],
    ]) {
        await assert.rejects(call, refused(`${name} must be well-formed Unicode, with no lone surrogate`), name);
    }
    assert.deepEqual(o.seen, []);

    // A surrogate pair is one character, and is sent.
    await client.lookupBatch([`1.1.1.1${String.fromCodePoint(0x1f600)}`]);
    assert.equal(o.seen.length, 1);
});

// Text a lenient parser takes for an address. Through 2.5.1 each was answered as a private address,
// or sent.
test('text that is no address is refused, and is no bogon', async () => {
    const o = origin();
    const client = new InternetData({ fetch: o.fetch });
    const texts = [
        '0x0a.0.0.1', '1e1.0.0.1', ' 10.0.0.1', '10.0.0.1\n', '10.0.0.01', '010.0.0.1', '::1:', ':1::2', '1:::2',
        '1:2:3:4::5:6:7:8', '::ffff:0x0a.0.0.1', '10.1', '9009',
    ];
    for (const ip of texts) {
        assert.equal(isBogon(ip), false, JSON.stringify(ip));
        await assert.rejects(() => client.lookup(ip), (err) => err.kind === 'bad_request', JSON.stringify(ip));
    }
    assert.deepEqual(o.seen, []);
    for (const ip of ['::', '::1', 'fe80::', '::ffff:10.0.0.1', '0:0:0:0:0:0:0:1', '10.0.0.1']) {
        assert.equal(isBogon(ip), true, ip);
    }
});

// The pattern that reads a dotted tail cost time quadratic in the text's length: through 2.5.1 a lookup
// of 30,000 digits after a colon held the page for seconds.
test('an address of thousands of characters is judged at once', async () => {
    const o = origin();
    const client = new InternetData({ fetch: o.fetch, cache: false });
    const long = `:${'1'.repeat(30_000)}`;
    const started = Date.now();
    assert.equal(isBogon(long), false);
    await assert.rejects(() => client.lookup(long), (err) => err.kind === 'bad_request');
    await client.lookupBatch([long, `fe80::1%${'1'.repeat(30_000)}`]);
    assert.ok(Date.now() - started < 1000, `${Date.now() - started} ms`);
});

// Through 2.5.1 one address holding a lone surrogate refused the whole batch.
test('a lone surrogate in a batch is that entry\'s bad_request, and the rest are looked up', async () => {
    const lone = String.fromCharCode(0xd800);
    const bad = [`8.8.8.8${lone}`, `2606:4700:4700::1111%${lone}`, `fe80::1%${lone}`];
    for (const cache of [undefined, false]) {
        const o = origin();
        const client = new InternetData({ fetch: o.fetch, cache: cache });
        const out = await client.lookupBatch(['1.1.1.1', ...bad, '10.0.0.1'], { userAgents: { [bad[0]]: 'a' } });
        assert.deepEqual([...out.keys()], ['1.1.1.1', ...bad, '10.0.0.1']);
        for (const ip of bad) {
            const entry = out.get(ip);
            assert.ok(entry instanceof InternetDataError, ip);
            assert.equal(entry.kind, 'bad_request');
            assert.equal(entry.message, 'ip must be well-formed Unicode, with no lone surrogate');
        }
        assert.equal(out.get('1.1.1.1').ip, '1.1.1.1');
        assert.equal(out.get('10.0.0.1').isBogon, true);
        assert.deepEqual(o.seen, [['1.1.1.1']]);
    }
});

// `String` throws a bare TypeError for an object with no prototype, so the value is never read as text.
test('a lookup of an object with no prototype is a bad_request', async () => {
    const o = origin();
    const client = new InternetData({ fetch: o.fetch });
    await assert.rejects(() => client.lookup(Object.create(null)), (err) => (
        err instanceof InternetDataError && err.kind === 'bad_request' && err.message.startsWith('not an IP address: ')
    ));
    assert.deepEqual(o.seen, []);
});
