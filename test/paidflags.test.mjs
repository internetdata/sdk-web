// The eight flags the free answer stopped carrying (is_bot, is_carrier, is_satellite, is_ssh,
// is_smtp, is_web, is_dns_resolver, is_bittorrent), `asn.type` with them, and `company` and
// `abuse`: an answer may omit each, a present one is still read for its type, and an absent one
// reads absent in `Result`: never false, an empty string or an empty object.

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

test('an answer without the eight flags is read, and each reads absent', async () => {
    for (const flag of FLAGS) {
        assert.ok(!(flag in FREE), `the corpus's free answer carries ${flag}`);
    }
    const client = clientFor(lookupReply({}));
    for (const r of [await client.lookup(IP), await client.myIp()]) {
        for (const flag of FLAGS) {
            assert.ok(!(camel(flag) in r), `${flag} is absent: not in this answer`);
            assert.equal(r[camel(flag)], undefined, `${flag} is neither false nor null`);
            assert.ok(!(flag in r.raw), `${flag} is not in raw`);
        }
        assert.equal(r.isTor, false);
    }
});

test('a batch entry without the eight flags reads each absent', async () => {
    const client = clientFor(([...ips]) => ({
        results: Object.fromEntries(ips.map((ip) => [ip, served(ip)])), errors: {},
    }));
    const got = await client.lookupBatch([IP, OTHER]);
    for (const ip of [IP, OTHER]) {
        const r = got.get(ip);
        assert.equal(r.ip, ip);
        for (const flag of FLAGS) {
            assert.ok(!(camel(flag) in r), `${ip} ${flag}`);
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

test('a stored answer without the flags reads each absent, as from the network', async () => {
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
    for (const flag of FLAGS) {
        assert.ok(!(camel(flag) in r), flag);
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

// The objects the free answer omits.
const OBJECTS = ['company', 'abuse'];

test('an answer without company and abuse is read, and each reads absent', async () => {
    for (const member of OBJECTS) {
        assert.ok(!(member in FREE), `the corpus's free answer carries ${member}`);
        assert.ok(data.lookup.find((c) => c.name === 'free-answer').expect.absent.includes(member), member);
    }
    const client = clientFor(lookupReply({}));
    for (const r of [await client.lookup(IP), await client.myIp()]) {
        for (const member of OBJECTS) {
            assert.ok(!(member in r), `${member} is absent, never an empty object`);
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
        for (const member of OBJECTS) {
            assert.ok(!(member in got.get(ip)), `${ip} ${member}`);
        }
    }
});

test('each of company and abuse alone may be absent, and a present one is read as served', async () => {
    for (const member of OBJECTS) {
        const other = member === 'company' ? 'abuse' : 'company';
        const r = await clientFor(lookupReply({ [other]: PAID[other] })).lookup(IP);
        assert.deepEqual(r[other], PAID[other], `${other} is read as served`);
        assert.ok(!(member in r), `${member} reads absent`);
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

test('a stored answer without company and abuse reads each absent, and a stored one with null is a miss', async () => {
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
    for (const member of OBJECTS) {
        assert.ok(!(member in r), member);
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

// An ISP proxy is a paid plan's answer: `is_ispproxy` and `ispproxy` read as served, a free key's answer lacks
// both, a bogon carries both empty, and a `confidence` the spec does not list yet comes back as served.
const ISP = data.lookup.find((c) => c.name === 'paid-every-detail').body;

test('an ISP proxy reads as served, a free answer lacks it, and a bogon carries it empty', async () => {
    assert.equal(ISP.is_ispproxy, true);
    // One address is a lookup, two a batch.
    const batchOf = (answer) => ([...ips]) => (
        ips.length === 1
            ? answer(ips[0])
            : { results: Object.fromEntries(ips.map((ip) => [ip, answer(ip)])), errors: {} }
    );
    const client = clientFor(batchOf((ip) => ({ ...ISP, ip: ip })));
    for (const r of [await client.lookup(IP), await client.myIp(), (await client.lookupBatch([IP, OTHER])).get(OTHER)]) {
        assert.equal(r.isIspproxy, true);
        assert.deepEqual(r.ispproxy, ISP.ispproxy);
        assert.equal(r.raw.is_ispproxy, true);
        assert.deepEqual(Object.keys(r.ispproxy).sort(),
            ['confidence', 'first_seen', 'last_seen', 'provider', 'provider_name']);
    }
    const free = clientFor(batchOf((ip) => served(ip)));
    for (const r of [await free.lookup(IP), await free.myIp(), (await free.lookupBatch([IP, OTHER])).get(OTHER)]) {
        assert.ok(!('isIspproxy' in r));
        assert.ok(!('ispproxy' in r));
        assert.ok(!('is_ispproxy' in r.raw));
        assert.ok(!('ispproxy' in r.raw));
    }
    const off = clientFor(([ip]) => ({ ...PAID, ip: ip, is_ispproxy: false, ispproxy: {} }));
    const flagOff = await off.lookup(IP);
    assert.equal(flagOff.isIspproxy, false);
    assert.deepEqual(flagOff.ispproxy, {});
    const bogon = await new InternetData().lookup('10.0.0.1');
    assert.equal(bogon.isIspproxy, false);
    assert.deepEqual(bogon.ispproxy, {});
    assert.equal(bogon.raw.is_ispproxy, false);
    assert.deepEqual(bogon.raw.ispproxy, {});
    for (const confidence of ['high', 'low', 'certain', '']) {
        const served = clientFor(([ip]) => ({ ...ISP, ip: ip, ispproxy: { ...ISP.ispproxy, confidence: confidence } }));
        assert.equal((await served.lookup(IP)).ispproxy.confidence, confidence);
    }
});

// IP Place is a paid plan's answer: `is_place` and `place` read as served, a free key's answer lacks both and a
// bogon carries both empty. The place's point is a double, or `null` where it is not known, and is never read as 0.
const PLACE = ISP.place;

test('a place reads as served, its point a double or null, and a free answer and a bogon read as sent', async () => {
    assert.equal(ISP.is_place, true);
    assert.equal(typeof PLACE.latitude, 'number');
    assert.equal(typeof PLACE.longitude, 'number');
    // One address is a lookup, two a batch.
    const batchOf = (answer) => ([...ips]) => (
        ips.length === 1
            ? answer(ips[0])
            : { results: Object.fromEntries(ips.map((ip) => [ip, answer(ip)])), errors: {} }
    );
    const readers = (client) => async () => [
        await client.lookup(IP), await client.myIp(), (await client.lookupBatch([IP, OTHER])).get(OTHER),
    ];
    const read = (place) => readers(clientFor(batchOf((ip) => ({ ...ISP, ip: ip, place: place }))))();
    for (const r of await read(PLACE)) {
        assert.equal(r.isPlace, true);
        assert.deepEqual(r.place, PLACE);
        assert.equal(r.place.latitude, PLACE.latitude);
        assert.equal(r.place.longitude, PLACE.longitude);
        assert.equal(r.raw.is_place, true);
        assert.deepEqual(Object.keys(r.place).sort(), [
            'brand', 'category', 'city', 'confidence', 'coord_precision', 'country', 'iata', 'latitude', 'longitude',
            'name', 'region',
        ]);
    }
    const points = {
        'no known point': { latitude: null, longitude: null },
        'a known latitude alone': { latitude: 51.4775, longitude: null },
        'a known longitude alone': { latitude: null, longitude: -0.46139 },
        'whole degrees': { latitude: 51, longitude: -1 },
        'the equator and the meridian': { latitude: 0, longitude: 0 },
        'the extremes': { latitude: -90, longitude: 180 },
        'a double to its last digit': { latitude: 1.0000000000000002, longitude: -0.1 },
    };
    for (const [name, point] of Object.entries(points)) {
        const place = { ...PLACE, ...point };
        for (const r of await read(place)) {
            assert.deepEqual(r.place, place, name);
            assert.strictEqual(r.place.latitude, point.latitude, `${name}: latitude`);
            assert.strictEqual(r.place.longitude, point.longitude, `${name}: longitude`);
            assert.deepEqual(r.raw.place, place, name);
        }
    }
    for (const r of await read({ ...PLACE, latitude: null, longitude: null })) {
        assert.notEqual(r.place.latitude, 0);
        assert.notEqual(r.place.longitude, 0);
        assert.equal(r.place.latitude ?? 'unknown', 'unknown');
    }
    // A plan without the point leaves both out, and every member of a place is optional.
    const { latitude: _latitude, longitude: _longitude, ...pointless } = PLACE;
    for (const r of await read(pointless)) {
        assert.ok(!('latitude' in r.place));
        assert.ok(!('longitude' in r.place));
        assert.equal(r.place.latitude, undefined);
        assert.deepEqual(r.place, pointless);
    }
    for (const r of await read({ category: 'airport' })) {
        assert.deepEqual(r.place, { category: 'airport' });
    }
    const free = clientFor(batchOf((ip) => served(ip)));
    for (const r of [await free.lookup(IP), await free.myIp(), (await free.lookupBatch([IP, OTHER])).get(OTHER)]) {
        assert.ok(!('isPlace' in r));
        assert.ok(!('place' in r));
        assert.ok(!('is_place' in r.raw));
        assert.ok(!('place' in r.raw));
    }
    const off = clientFor(([ip]) => ({ ...PAID, ip: ip, is_place: false, place: {} }));
    const flagOff = await off.lookup(IP);
    assert.equal(flagOff.isPlace, false);
    assert.deepEqual(flagOff.place, {});
    const bogon = await new InternetData().lookup('10.0.0.1');
    assert.equal(bogon.isPlace, false);
    assert.deepEqual(bogon.place, {});
    assert.equal(bogon.raw.is_place, false);
    assert.deepEqual(bogon.raw.place, {});
    for (const confidence of ['high', 'low', 'certain', '']) {
        const served = clientFor(([ip]) => ({ ...ISP, ip: ip, place: { ...PLACE, confidence: confidence } }));
        assert.equal((await served.lookup(IP)).place.confidence, confidence);
    }
});
