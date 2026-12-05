// The published package looking an address, an AS and a domain up against the
// live API: keyless on prod and staging, and on staging with the CI key, whose
// organization is on the free plan, so its answer is the basics while the organization's
// quota lasts, and after it a 429 without Retry-After, raised as quota_exceeded with no answer.
//
// What a served answer must satisfy whatever the plan: every member the spec
// requires; a member the plan leaves out is ABSENT, never false or empty; an
// empty detail object means its flag is false.

import assert from 'node:assert/strict';
import { test } from 'node:test';

// A namespace import, because a named import of an export the installed version
// lacks fails the whole file at link time instead of failing one test.
import * as internetdata from 'internetdata-web';

import { skipForNoKey, stagingKey } from '../lib/key.mjs';
import { INSTALLED_VERSION, PROD_API, STAGING_API, clientFor, judged, outcomeOf } from '../lib/staging.mjs';

const NO_KEY = skipForNoKey();

// A stable hosting address, and the one the README teaches.
const PROBE = '146.70.116.130';

const FLAGS = ['is_bogon', 'is_tor', 'is_relay', 'is_anycast'];
// Paid plans only: absent from the basics, the proxy flags and the detail behind each included.
const PAID = [
    'is_vpn', 'is_hosting', 'vpn', 'hosting', 'is_cdn', 'cdn', 'is_resproxy', 'is_dcproxy', 'is_mobproxy',
    'is_ispproxy', 'is_pubproxy', 'resproxy', 'dcproxy', 'mobproxy', 'ispproxy', 'pubproxy', 'bot', 'carrier',
    'satellite', 'ssh', 'smtp', 'web', 'dns_resolver', 'bittorrent', 'whois', 'rwhois', 'reverse_ip',
    'hosted_domains', 'user_agent',
];
// Paid too, and held no more: the basics omit each, and each reads absent.
const PAID_OBJECTS = ['company', 'abuse'];
const PAID_FLAGS = [
    'is_bot', 'is_carrier', 'is_satellite', 'is_ssh', 'is_smtp', 'is_web', 'is_dns_resolver', 'is_bittorrent',
];
const PAID_IN = { location: ['city', 'latitude'], asn: ['type'] };

const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

// `keyed` is a key's answer, which carries `cap_reached` (false); a keyless one carries none.
function assertBasics(result, label, { ip = PROBE, keyed = false } = {}) {
    assert.equal(result.ip, ip, label);
    for (const flag of FLAGS) {
        assert.equal(typeof result[camel(flag)], 'boolean', `${label}: ${flag} is required`);
    }
    assert.equal(result.isBogon, false, label);
    for (const flag of PAID_FLAGS) {
        assert.ok(!(flag in result.raw), `${label}: ${flag} is served without a key`);
        assert.ok(!(camel(flag) in result), `${label}: ${flag} must be absent, not false`);
    }
    for (const member of PAID) {
        assert.ok(!(member in result.raw), `${label}: ${member} is served without a key`);
        assert.ok(!(camel(member) in result), `${label}: ${member} must be absent, not false or empty`);
    }
    for (const member of PAID_OBJECTS) {
        assert.ok(!(member in result.raw), `${label}: ${member} is served without a key`);
        assert.ok(!(member in result), `${label}: ${member} must be absent, not empty`);
    }
    if (!keyed) {
        assert.ok(!('capReached' in result), `${label}: an answer without a key carries no cap_reached`);
    }
    for (const [object, members] of Object.entries(PAID_IN)) {
        for (const member of members) {
            assert.ok(!(member in result[object]), `${label}: ${object}.${member} must be absent`);
        }
    }
    assert.deepEqual(result.tor, result.isTor ? result.tor : {}, `${label}: tor is {} when is_tor is false`);
}

for (const [env, baseUrl] of [['prod', undefined], ['staging', STAGING_API]]) {
    test(`a keyless lookup on ${env} answers the basics`, async () => {
        const sent = [];
        const keyless = clientFor(baseUrl, '', (fact) => sent.push(fact));

        assertBasics(await keyless.lookup(PROBE), env);
        assert.deepEqual(sent.map((f) => `${f.origin}${f.path}`), [`${baseUrl ?? PROD_API}/${PROBE}`]);
        console.log(`testing internetdata-web@${INSTALLED_VERSION} against ${baseUrl ?? PROD_API}`);
    });

    test(`a keyless AS and domain lookup on ${env} leave the paid members out`, async () => {
        const keyless = clientFor(baseUrl, '');

        const asn = await keyless.lookupAsn(9009);
        assert.equal(asn.asn, 9009);
        assert.equal(typeof asn.registry, 'string');
        for (const member of ['numIps', 'whois', 'prefixes']) {
            assert.ok(!(member in asn), `${env}: ${member} must be absent without a key`);
        }
        const domain = await keyless.lookupDomain('example.com');
        assert.equal(domain.domain, 'example.com');
        assert.equal(typeof domain.isRegistered, 'boolean');
        for (const member of ['isDisposable', 'dns', 'ipRanges']) {
            assert.ok(!(member in domain), `${env}: ${member} must be absent without a key`);
        }
    });

    test(`myIp on ${env} answers the address it saw`, async () => {
        const me = await clientFor(baseUrl, '').myIp();
        assert.equal(typeof me.ip, 'string');
        assert.equal(me.isBogon, false);
    });
}

test('a bogon is answered without touching the network', async () => {
    const offline = new internetdata.InternetData({
        fetch: () => {
            throw new Error('the bogon path reached the network');
        },
    });

    const r = await offline.lookup('10.0.0.1');

    assert.equal(r.isBogon, true);
    assert.equal(r.isVpn, false);
    assert.deepEqual(r.vpn, {});
    assert.deepEqual(r.web, []);
    assert.equal(internetdata.isBogon('10.0.0.1'), true, 'the standalone export must agree');
});

test('a keyless batch is refused as unauthorized, once, and its bogon still answered', async () => {
    const sent = [];
    const keyless = clientFor(STAGING_API, '', (fact) => sent.push(fact));

    // Two addresses on the wire: a keyless batch of one is answered as its lookup.
    const got = await keyless.lookupBatch([PROBE, '8.8.8.8', '10.0.0.1']);

    assert.equal(got.get('10.0.0.1').isBogon, true);
    for (const ip of [PROBE, '8.8.8.8']) {
        const refused = got.get(ip);
        assert.ok(refused instanceof internetdata.InternetDataError, `${ip}: a batch without a key must fail`);
        assert.equal(refused.kind, 'unauthorized');
        assert.equal(refused.status, 401);
        assert.equal(refused.retryable, false);
    }
    assert.deepEqual(sent.map((f) => f.path), ['/batch'], 'one request, never retried');
    assert.deepEqual([...sent[0].ips].sort(), [PROBE, '8.8.8.8'].sort(), 'the bogon stayed off the wire');
});

test("the CI key's lookup is the basics, or raises quota_exceeded once its quota is spent", { skip: NO_KEY }, async () => {
    const sent = [];
    const keyed = clientFor(STAGING_API, stagingKey(), (fact) => sent.push(fact));

    const { result, spent } = await outcomeOf(() => keyed.lookup(PROBE));

    // Without this the answer is indistinguishable from a keyless one.
    assert.ok(sent.length > 0 && sent.every((f) => f.carriedKey), 'the key never reached the wire');
    assert.equal(sent.length, 1, 'a spent quota is never retried');
    if (!spent) {
        assertBasics(result, 'keyed', { keyed: true });
        assert.ok(!('trial_expired' in result.raw), 'trial_expired is gone from every answer');
        assert.ok(!('trialExpired' in result));
    }
});

test("the CI key's entitlement names its plan and its usage", { skip: NO_KEY }, async () => {
    const sent = [];
    const ent = await clientFor(STAGING_API, stagingKey(), (fact) => sent.push(fact)).myEntitlement();

    assert.ok(sent.length > 0 && sent.every((f) => f.carriedKey), 'the key never reached the wire');
    assert.equal(typeof ent.plan.key, 'string');
    assert.equal(typeof ent.usage.requests, 'number');
    assert.ok(ent.usage.hard_limit === null || typeof ent.usage.hard_limit === 'number');
});

test("the CI key's batch of two is refused as a bad request, once", { skip: NO_KEY }, async () => {
    const sent = [];
    const keyed = clientFor(STAGING_API, stagingKey(), (fact) => sent.push(fact));

    const got = await keyed.lookupBatch([PROBE, '8.8.8.8']);

    for (const ip of [PROBE, '8.8.8.8']) {
        const refused = got.get(ip);
        assert.ok(refused instanceof internetdata.InternetDataError, `${ip}: a free-plan batch of two must fail`);
        assert.equal(refused.kind, 'bad_request');
        assert.equal(refused.status, 402);
        assert.equal(refused.retryable, false);
    }
    assert.deepEqual(sent.map((f) => f.path), ['/batch'], 'one request, never retried');
    assert.ok(sent[0].carriedKey, 'the key never reached the wire');
});

test("the CI key's batch of one is answered, or is its own quota_exceeded", { skip: NO_KEY }, async () => {
    const got = await clientFor(STAGING_API, stagingKey()).lookupBatch(['8.8.4.4']);

    // The entry is the basics, or the quota's own refusal: the batch returns either way.
    const { result, spent } = judged(got.get('8.8.4.4'));
    if (!spent) {
        assertBasics(result, 'batch entry', { ip: '8.8.4.4', keyed: true });
    }
});

// From 1.7.0 the client sends a visitor's user agent. Googlebot's own from one of Google's crawler addresses
// reaches the API on the lookup and on a batch entry; the verdict that names whether the address bears it out is
// a paid plan's, so the free key's answer carries none, and neither does the answer to a lookup that sent no
// agent.
const SENDS_USER_AGENT = INSTALLED_VERSION.localeCompare('1.7.0', undefined, { numeric: true }) >= 0;

test("the CI key's user agent is sent, and a free key's answer carries no verdict", {
    skip: NO_KEY || (SENDS_USER_AGENT ? false : `internetdata-web@${INSTALLED_VERSION} sends no user agent`),
}, async () => {
    const googlebot = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
    const crawler = '66.249.66.1';
    const sent = [];
    const keyed = clientFor(STAGING_API, stagingKey(), (fact) => sent.push(fact));
    const { result, spent } = await outcomeOf(() => keyed.lookup(crawler, { userAgent: googlebot }));
    assert.ok(sent.every((f) => f.carriedKey), 'the key never reached the wire');
    assert.deepEqual(sent.map((f) => f.sentUserAgent), [true], 'the lookup carried the visitor\'s user agent');
    if (!spent) {
        assert.ok(!('user_agent' in result.raw), 'the verdict is a paid plan\'s');
        assert.equal(result.userAgent, undefined);
    }
    const plain = await outcomeOf(() => clientFor(STAGING_API, stagingKey()).lookup(crawler));
    if (!plain.spent) {
        assert.ok(!('user_agent' in plain.result.raw), 'the plain answer carries none');
    }
    const batch = await clientFor(STAGING_API, stagingKey()).lookupBatch([crawler], { userAgents: { [crawler]: googlebot } });
    const entry = judged(batch.get(crawler));
    if (!entry.spent) {
        assert.ok(!('user_agent' in entry.result.raw), "a batch entry's verdict is a paid plan's too");
    }
});
