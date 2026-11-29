// The eight flags the free answer stopped carrying (is_bot, is_carrier, is_satellite, is_ssh,
// is_smtp, is_web, is_dns_resolver, is_bittorrent), `asn.type` with them, and `company` and
// `abuse`: an answer may omit each, a present one is still read for its type, and what an absent
// one reads as is held at the type `Result` always had.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { InternetData } from '../dist/index.js';

const data = JSON.parse(readFileSync(new URL('../testdata/testdata.json', import.meta.url), 'utf8'));

const IP = '146.70.116.130';
const OTHER = '9.9.9.9';

const FLAGS = [
    'is_bot', 'is_carrier', 'is_satellite', 'is_ssh', 'is_smtp', 'is_web', 'is_dns_resolver', 'is_bittorrent',
];
// Typed boolean on `Result`, so an absent one reads false; `isBot` is optional there and reads absent.
const HELD = FLAGS.filter((flag) => flag !== 'is_bot');

const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

const FREE = data.lookup.find((c) => c.name === 'free-answer').body;
const PAID = data.lookup.find((c) => c.name === 'paid-full-shape').body;
const PAID_ASN = PAID.asn;
const DOMAIN_PAID = data.lookup.find((c) => c.name === 'domain-paid-answer').body;
const served = (ip, extra = {}) => ({ ...FREE, ip: ip, ...extra });
const without = (object, member) => Object.fromEntries(Object.entries(object).filter(([k]) => k !== member));

function clientFor(reply, options = {}) {
    const fetch = async (input) => {
        const path = new URL(input.url).pathname;
        if (path === '/batch') {
            return Response.json(reply(JSON.parse(await input.text()).ips));
        }
        return Response.json(reply([decodeURIComponent(path.slice(1))]));
    };
    return new InternetData({ fetch: fetch, retries: 0, cache: false, ...options });
}

const lookupReply = (extra) => ([ip]) => served(ip, extra);

test('an answer without the eight flags is read, and what it lacks reads as the type Result has', async () => {
    for (const flag of FLAGS) {
        assert.ok(!(flag in FREE), `the corpus's free answer carries ${flag}`);
    }
    const client = clientFor(lookupReply({}));
    for (const r of [await client.lookup(IP), await client.myIp()]) {
        assert.ok(!('isBot' in r), 'isBot is absent: not in this plan');
        for (const flag of HELD) {
            assert.equal(r[camel(flag)], false, `${flag} is typed boolean, so it reads false`);
            assert.ok(!(flag in r.raw), `${flag} is not in raw`);
        }
        assert.equal(r.isTor, false);
    }
});

test('a batch entry without the eight flags is read the same way', async () => {
    const client = clientFor(([...ips]) => ({
        results: Object.fromEntries(ips.map((ip) => [ip, served(ip)])), errors: {},
    }));
    const got = await client.lookupBatch([IP, OTHER]);
    for (const ip of [IP, OTHER]) {
        const r = got.get(ip);
        assert.equal(r.ip, ip);
        assert.ok(!('isBot' in r));
        for (const flag of HELD) {
            assert.equal(r[camel(flag)], false, `${ip} ${flag}`);
        }
    }
});

test('an answer carrying the eight flags reads each as served', async () => {
    for (const value of [true, false]) {
        const extra = Object.fromEntries(FLAGS.map((flag) => [flag, value]));
        const r = await clientFor(lookupReply(extra)).lookup(IP);
        for (const flag of FLAGS) {
            assert.equal(r[camel(flag)], value, flag);
            assert.equal(r.raw[flag], value, flag);
        }
    }
});

test('a flag that is present is still refused when it is no boolean, or null', async () => {
    for (const flag of FLAGS) {
        for (const bad of ['yes', 1, 0, null, [], {}]) {
            const client = clientFor(lookupReply({ [flag]: bad }));
            for (const call of [(c) => c.lookup(IP), (c) => c.myIp()]) {
                await assert.rejects(() => call(client), (err) => {
                    assert.equal(err.kind, 'server_error', `${flag} ${JSON.stringify(bad)}`);
                    assert.equal(err.status, 200, `${flag} ${JSON.stringify(bad)}`);
                    return true;
                });
            }
            const batch = clientFor(() => ({
                results: { [IP]: served(IP), [OTHER]: served(OTHER, { [flag]: bad }) }, errors: {},
            }));
            const got = await batch.lookupBatch([IP, OTHER]);
            assert.equal(got.get(IP).ip, IP);
            assert.equal(got.get(OTHER).kind, 'server_error', `${flag} ${JSON.stringify(bad)} in a batch`);
        }
    }
});

test('a cached answer without the flags reads false from the persistent store as from the network', async () => {
    const entries = new Map();
    const store = {
        get: (key) => entries.get(key),
        set: (key, result) => {
            entries.set(key, structuredClone(result));
        },
    };
    await clientFor(lookupReply({}), { cache: { store: store } }).lookup(IP);
    assert.equal(entries.size, 1);
    const offline = new InternetData({
        cache: { store: store },
        fetch: () => {
            throw new Error('the stored answer was not used');
        },
    });
    const r = await offline.lookup(IP);
    assert.ok(!('isBot' in r));
    for (const flag of HELD) {
        assert.equal(r[camel(flag)], false, flag);
    }
});

test('the asn type is read when served, may be absent, and is refused when it is no string', async () => {
    assert.ok(!('type' in FREE.asn), "the corpus's free answer carries asn.type");
    const asn = PAID_ASN;
    assert.equal(typeof asn.type, 'string');
    const present = await clientFor(lookupReply({ asn: asn })).lookup(IP);
    assert.equal(present.asn.type, asn.type);

    const absent = await clientFor(lookupReply({ asn: without(asn, 'type') })).lookup(IP);
    assert.ok(!('type' in absent.asn), 'an absent type is not made up');
    assert.deepEqual(absent.raw.asn, without(asn, 'type'));

    for (const bad of [null, 5, true, []]) {
        await assert.rejects(
            () => clientFor(lookupReply({ asn: { ...asn, type: bad } })).lookup(IP),
            (err) => err.kind === 'server_error' && err.status === 200,
            `asn.type ${JSON.stringify(bad)}`,
        );
    }
    const gone = without(asn, 'name');
    await assert.rejects(
        () => clientFor(lookupReply({ asn: gone })).lookup(IP), (err) => err.kind === 'server_error',
        'asn.name is still required',
    );
});

test("a domain's host network may omit its type, and still refuses one that is no string", async () => {
    const [host] = DOMAIN_PAID.hosting;
    assert.equal(typeof host.asn.type, 'string');
    const reply = (hosting) => () => ({ ...DOMAIN_PAID, hosting: hosting });
    const client = (hosting) => clientFor(reply(hosting));

    const absent = await client([{ ...host, asn: without(host.asn, 'type') }]).lookupDomain('example.com');
    assert.ok(!('type' in absent.hosting[0].asn));
    for (const bad of [null, 5]) {
        await assert.rejects(
            () => client([{ ...host, asn: { ...host.asn, type: bad } }]).lookupDomain('example.com'),
            (err) => err.kind === 'server_error' && err.status === 200,
            `type ${JSON.stringify(bad)}`,
        );
    }
});

// What `Result` reads for each object the free answer omits: every required member empty.
const EMPTY = { company: { name: '', domain: '' }, abuse: { email: '' } };

test('an answer without company and abuse is read, and each reads empty', async () => {
    for (const member of Object.keys(EMPTY)) {
        assert.ok(!(member in FREE), `the corpus's free answer carries ${member}`);
        assert.ok(data.lookup.find((c) => c.name === 'free-answer').expect.absent.includes(member), member);
    }
    const client = clientFor(lookupReply({}));
    for (const r of [await client.lookup(IP), await client.myIp()]) {
        for (const [member, empty] of Object.entries(EMPTY)) {
            assert.deepEqual(r[member], empty, `${member} is typed as an object, so it reads empty`);
            assert.ok(!(member in r.raw), `${member} is not in raw`);
        }
        assert.equal(r.hostname, '');
        assert.equal(r.asn.asn, FREE.asn.asn);
    }
    const batch = clientFor(([...ips]) => ({
        results: Object.fromEntries(ips.map((ip) => [ip, served(ip)])), errors: {},
    }));
    const got = await batch.lookupBatch([IP, OTHER]);
    for (const ip of [IP, OTHER]) {
        for (const [member, empty] of Object.entries(EMPTY)) {
            assert.deepEqual(got.get(ip)[member], empty, `${ip} ${member}`);
        }
    }
    const [first, second] = [await client.lookup(IP), await client.lookup(IP)];
    for (const member of Object.keys(EMPTY)) {
        assert.notEqual(first[member], second[member], `${member} is a fresh object for each answer`);
    }
});

test('each of company and abuse alone may be absent, and a present one is read as served', async () => {
    for (const member of Object.keys(EMPTY)) {
        const other = member === 'company' ? 'abuse' : 'company';
        const r = await clientFor(lookupReply({ [other]: PAID[other] })).lookup(IP);
        assert.deepEqual(r[other], PAID[other], `${other} is read as served`);
        assert.deepEqual(r[member], EMPTY[member], `${member} reads empty`);
        assert.deepEqual(r.raw[other], PAID[other]);
    }
    const both = await clientFor(lookupReply({ company: PAID.company, abuse: PAID.abuse })).lookup(IP);
    assert.deepEqual(both.company, PAID.company);
    assert.deepEqual(both.abuse, PAID.abuse);
});

test('a company or abuse that is present is still refused when null, no object, or short a member', async () => {
    const bad = {
        company: [null, 'M247', 5, true, [], {}, without(PAID.company, 'name'), without(PAID.company, 'domain'),
            { ...PAID.company, name: null }, { ...PAID.company, domain: 5 }, { ...PAID.company, type: 5 }],
        abuse: [null, 'abuse@m247.ro', 5, true, [], {}, without(PAID.abuse, 'email'), { ...PAID.abuse, email: null },
            { ...PAID.abuse, email: 5 }, { ...PAID.abuse, phone: 5 }],
    };
    for (const [member, values] of Object.entries(bad)) {
        for (const value of values) {
            const label = `${member} ${JSON.stringify(value)}`;
            const client = clientFor(lookupReply({ [member]: value }));
            for (const call of [(c) => c.lookup(IP), (c) => c.myIp()]) {
                await assert.rejects(() => call(client), (err) => err.kind === 'server_error' && err.status === 200, label);
            }
            const batch = clientFor(() => ({
                results: { [IP]: served(IP), [OTHER]: served(OTHER, { [member]: value }) }, errors: {},
            }));
            const got = await batch.lookupBatch([IP, OTHER]);
            assert.equal(got.get(IP).ip, IP);
            assert.equal(got.get(OTHER).kind, 'server_error', `${label} in a batch`);
        }
    }
});

test('a stored answer without company and abuse reads each empty, and a stored one with null is a miss', async () => {
    const entries = new Map();
    const store = {
        get: (key) => entries.get(key),
        set: (key, result) => {
            entries.set(key, structuredClone(result));
        },
    };
    await clientFor(lookupReply({}), { cache: { store: store } }).lookup(IP);
    const offline = new InternetData({
        cache: { store: store },
        fetch: () => {
            throw new Error('the stored answer was not used');
        },
    });
    const r = await offline.lookup(IP);
    for (const [member, empty] of Object.entries(EMPTY)) {
        assert.deepEqual(r[member], empty, member);
    }

    const [key] = entries.keys();
    const stored = entries.get(key);
    entries.set(key, { ...stored, raw: { ...stored.raw, company: null } });
    let asked = 0;
    const online = clientFor(([ip]) => {
        asked += 1;
        return served(ip);
    }, { cache: { store: store } });
    await online.lookup(IP);
    assert.equal(asked, 1, 'a stored answer with a null company is a miss');
});
