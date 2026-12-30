# [<img src="https://s3.internetdata.io/internetdata-public/brand/mark.svg" alt="InternetData" height="28"/>](https://internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=sdk-web) InternetData Web Client Library

[![npm](https://img.shields.io/npm/v/internetdata-web.svg)](https://www.npmjs.com/package/internetdata-web)
[![license](https://img.shields.io/npm/l/internetdata-web.svg)](LICENSE)

The official browser client library for the [InternetData](https://internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=sdk-web) API, for a page's own scripts and for browser extensions.

It looks up what every InternetData database says about an IP address, an AS or a domain.

## Getting Started

**An API key in a web page is public.** Anyone who opens the page can read it from the page's source or its network requests and use it as you would: spend your organization's quota and, if the key may download databases, download every database your organization is licensed for. Never put a key in a page you serve to others: call the API from your own server and hand the page its answer. A key belongs only where the person it belongs to is the only one who can read it, such as their own browser extension or an internal tool, and there a key that may only look up.

```bash
npm install internetdata-web
```

Or, with no build step, import it from jsDelivr in a module script:

```html
<script type="module">
    import { InternetData } from 'https://cdn.jsdelivr.net/npm/internetdata-web@2/+esm';

    const me = await new InternetData({ apiKey: 'your-api-key' }).myIp();
    console.log(me.location.country);
</script>
```

It runs in Chrome and Edge 109, Firefox 115 ESR and Safari 16.4 or newer. TypeScript types are included.

## Usage

**Start with a free API key**, no card needed: create one in the [console](https://app.internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=sdk-web) and pass it in. A free key answers the basics on its organization's quota: the Tor, relay and anycast flags, the hostname, `location` to the country and `asn` without its `type`, an AS's registry row, and a domain's registration and record-type flags. Past the quota, each lookup throws `quota_exceeded` until the quota resets. A paid plan answers more, the company and its abuse contact, the VPN and proxy flags, the city, WHOIS, the services and a domain's records among them, at the volume you need ([pricing](https://internetdata.io/pricing?utm_source=readme&utm_medium=referral&utm_campaign=sdk-web)). `result.company` and `result.abuse` are `undefined` on a free key, and on a paid plan that does not include them. In an extension or an internal tool the address calling is the person's own, so `myIp` tells you about them:

```js
import { InternetData } from 'internetdata-web';

const client = new InternetData({ apiKey: 'your-api-key' });

const me = await client.myIp();
console.log(me.location.country);   // where this person is

const result = await client.lookup('146.70.116.130');
console.log(result.isTor);              // false
console.log(result.location.country);   // the ISO 3166 country code
console.log(result.asn.name);           // the network announcing it
```

### On a paid plan

Where the key stays private (see above), a paid plan answers more: `is_vpn`, `is_hosting`, `is_cdn`, `is_bot`, `is_carrier`, `is_satellite`, the five proxy flags and the five service flags as well, city-level location, the whois records, `user_agent` (whether a user agent you send is borne out by the address: see below) and the detail behind each flag, each on a plan that includes it. `is_ispproxy` and `ispproxy` mark an ISP proxy, a proxy server in a datacenter on address space an internet service provider registers or announces, so you can treat it apart from a datacenter proxy. `is_place` (on a paid plan) says the address's range serves a place, such as an airport, a hotel or a campus, and `place` (on a paid plan that includes it) says which: its category, name, brand, city, region, country, an airport's IATA code and how sure the match is. Where the plan includes them it also carries `latitude` and `longitude`, and `coord_precision`, which says what that point is: the place itself, its street address, or the center of its postal code or city. A place that moves, such as a train, has `null` for both coordinates. A lookup throws `quota_exceeded` once a key's organization has spent its quota, or a paid key has reached its overage cap (see below).

```js
const result = await client.lookup('146.70.116.130');
console.log(result.isVpn);           // on a paid plan
console.log(result.vpn?.provider);   // on a paid plan
console.log(result.location.city);   // on a paid plan
console.log(result.bot?.agents);     // ['Googlebot'] for a crawler's address, on a paid plan
console.log(result.place?.name);    // 'London Heathrow Airport' for an airport's range, on a paid plan that includes it
```

An extension can sign its user in rather than ask them to paste a key: see Sign in with OAuth below.

### When the quota is spent

The API answers a spent quota with a `429`, thrown as `quota_exceeded`. An address using no key has its own quota too. An answer whose `capReached` is true (none is today) throws a `CappedAnswerError`, an `InternetDataError` of kind `quota_exceeded`, status 200, never retried, with the answer as the error's `result`, always present, so an integration never runs on without the fields it was built on. Catch it to carry on:

```js
import { CappedAnswerError, InternetData } from 'internetdata-web';

try {
    const result = await client.lookup('146.70.116.130');
    console.log(result.isVpn);
} catch (err) {
    if (err instanceof CappedAnswerError) {
        // err.result is the answer the API sent.
        console.log(err.result.location.country);
    } else {
        throw err;
    }
}
```

`myIp`, `lookupAsn` and `lookupDomain` throw it the same way, its `result` the call's own answer, and no client option turns it off. A `quota_exceeded` 429 is no `CappedAnswerError` and carries no `result`. In a batch the capped address's value is that error and the rest of the batch is answered. A private or reserved address never throws it: it carries no `capReached`. A capped answer is cached for a minute at most, and every hit throws again. Its `name` is `CappedAnswerError` from 2.1.0 and was `InternetDataError` in 2.0.0, so check `kind === 'quota_exceeded'` or `instanceof` rather than `name`.

### An AS or a domain

```js
const asn = await client.lookupAsn(9009);
console.log(asn.name);           // M247 Europe SRL
console.log(asn.prefixes);       // on a paid plan

const domain = await client.lookupDomain('example.com');
console.log(domain.isRegistered);   // true
console.log(domain.dns?.mx);        // on a paid plan
```

A free key answers an AS's registry row, and whether a domain is registered and which record types it has. A paid plan adds, by its tier, the AS's whois record, prefixes, rank, Tier 1 flag, upstreams, peers, downstreams and reverse ASN (`reverseAsn`, the domains it hosts), and the domain's records, IP ranges with the domains they are listed under (`ipRanges.domains`), whether it is disposable, the network behind each of its addresses, reverse IP (`reverseIp`, the other domains on its first IPv4 address), reverse NS and MX (`reverseNs`, `reverseMx`, the domains naming it their nameserver or mail server), its `company`, what its home page says and links to, and the domains whose home pages redirect or link to it. Each is absent on a plan that does not include it. A paid plan's address lookup carries `reverseIp` too, the domains resolving to the address, on a plan that includes it. Neither lookup is cached or batched, and `lookup` refuses an AS or a domain before sending it.

### Your own address

```js
const result = await client.myIp();
console.log(result.ip);   // the address we saw this call come from: in a page, the visitor's
```

It is never cached, since which address the browser is calling from is the question, and a laptop moves between networks.

### A visitor's user agent

Pass the `User-Agent` of the client you are deciding on, and on a paid plan that includes it the answer's `userAgent` names the agent it claims to be and whether this address bears that out: `verified` when the agent's operator vouches for the address, `spoofed` when it does not, `unverifiable` for a bot nothing can confirm, `not_bot` for a browser, an app or a script. Check for the values you know: one the API adds later comes back as the string it served.

```js
const result = await client.lookup('66.249.66.1', {
    userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
});
console.log(result.userAgent);   // { agent: 'Googlebot', kind: 'bot', verdict: 'verified' }

const mine = await client.myIp({ userAgent: navigator.userAgent });

const results = await client.lookupBatch(['66.249.66.1', '146.70.116.130'], {
    userAgents: { '66.249.66.1': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
});
```

`userAgents` is keyed by each address as you pass it in the list, as an object or a `Map`. Two spellings of one address are sent as one, with one user agent: the last you give. An empty user agent sends none, a long one is sent whole, and a lone UTF-16 surrogate in one, which has no UTF-8 form, is sent as U+FFFD. An answer to a user agent is cached apart from the address's plain answer and from another agent's. A private or reserved address is still answered locally and carries no `userAgent`; neither does a free key's answer.

### Your plan and usage

```js
const ent = await client.myEntitlement();
console.log(ent.plan.key);          // the plan's key, which is never renamed
console.log(ent.plan.name);         // the plan's name, the one to show
console.log(ent.usage.requests);    // 580
console.log(ent.usage.window_end);  // when the quota resets
```

Usage counts against your organization's quota, from `window_start` to `window_end`: the same number a lookup is gated on. `hard_limit` is where answers stop (on the free plan, the quota); null means never, the normal state of a paid plan with no overage cap, which is not the same as zero. It needs a key, so it belongs where a key does.

### Batch lookup

Look up as many addresses as you like in one call. Bogons and cached answers are handled locally, and the rest go to the batch endpoint in chunks of up to 1000 addresses and 512 KB, in parallel, so a very long line never fails the others. The batch endpoint needs a paid plan:

```js
const results = await client.lookupBatch(['146.70.116.130', '8.8.8.8', '1.1.1.1']);

for (const [ip, result] of results) {
    if (result instanceof Error) {
        console.log(`${ip}: ${result.message}`);
        continue;
    }
    console.log(`${ip}: ${result.isVpn}`);
}
```

Results are keyed by address, in the order you first listed each one, so duplicates in your list collapse into a single entry and one address failing never loses the rest: it carries its error as its value, with the status the API would have given that address on its own. A list holding a value that is not a string is refused whole as `bad_request`, with nothing sent. An address holding a lone UTF-16 surrogate, which no request can carry, is that entry's `bad_request` and is never sent, and the rest are looked up.

How many chunks are in flight at once, how many times a failed chunk is retried, and how long each request may take are configurable per call:

```js
const results = await client.lookupBatch(manyIps, { concurrency: 4, retries: 4, timeoutMs: 10_000 });
```

### Caching

Answers are cached in memory by default, so repeat lookups of the same address are free, and lookups of one address made at the same moment share a single request. Every spelling of an IPv6 address is one address here:

```js
const client = new InternetData({ apiKey: 'your-api-key' });

const result = await client.lookup('146.70.116.130');
console.log(result.isTor);   // false, API request

const result2 = await client.lookup('146.70.116.130');
console.log(result2.isTor);  // false, no API request, result was cached
```

Each call gets an answer of its own, from the cache, a batch or a `store` alike, so changing one never changes what another call reads.

You can change the default cache variables (max size, TTL, etc) on initialization, or even disable it. Each is a whole number from 1, and `max` is at most 16,777,216 (no more than 8,388,608 addresses are held, past which a full cache cannot reliably evict). Room for them is set aside when the client is built, so keep `max` near what you need:

```js
const client = new InternetData({
    apiKey: 'your-api-key',
    cache: { max: 50_000, ttlMs: 6 * 60 * 60 * 1000 },
});
const clientNoCache = new InternetData({ apiKey: 'your-api-key', cache: false });
```

An answer whose `capReached` is true (none is today) is cached for a minute at most, in memory and in a `store`, and each hit throws `quota_exceeded` again.

### Keeping answers across a reload

The in-memory cache lasts as long as the client, so a page reload starts with an empty one, and so does an extension's service worker, which the browser stops once it sits idle. Give the cache a `store` and answers outlive the client: it is read when the in-memory cache misses, before the network, and written after each answer the API serves. In a page, `sessionStorage` keeps them for the tab:

```js
const store = {
    get(key) {
        const saved = JSON.parse(sessionStorage.getItem(`internetdata:${key}`) ?? 'null');
        return saved !== null && saved.expires > Date.now() ? saved.result : undefined;
    },
    set(key, result, ttlMs) {
        const saved = { result: result, expires: Date.now() + ttlMs };
        sessionStorage.setItem(`internetdata:${key}`, JSON.stringify(saved));
    },
};

const client = new InternetData({ apiKey: 'your-api-key', cache: { store: store } });
```

In an extension's service worker, `chrome.storage.session` does the same. A store's methods may return promises, as these do:

```js
const store = {
    async get(key) {
        const saved = (await chrome.storage.session.get(key))[key];
        return saved !== undefined && saved.expires > Date.now() ? saved.result : undefined;
    },
    async set(key, result, ttlMs) {
        await chrome.storage.session.set({ [key]: { result: result, expires: Date.now() + ttlMs } });
    },
};

const client = new InternetData({ apiKey: 'your-api-key', cache: { store: store } });
```

`set` is told how long the answer stays fresh, and dropping it after that is the store's job. Each `key` carries a hash of the client's API key and base URL beside the address, and the user agent sent with it, if any, so clients holding different keys can share one store without reading each other's answers. Bogons, errors, `myIp`, `myEntitlement` and the AS and domain lookups are never stored, and a store that fails costs a request, never an answer: a `get` that throws, or has not answered within a second, reads as a miss and the API is asked, and a `set` that throws is ignored. A batch reads up to 100 keys at a time and gives all of its reads that one second between them, so a store too slow to answer them all holds a big batch no longer than a lookup, and the addresses it has not read are asked of the API. A `set` is waited for a second at most.

### Private and reserved addresses

Private, loopback, link-local, documentation and multicast addresses (and their IPv6 equivalents, including the 6to4 and Teredo ranges) are answered locally, so they cost no request and no quota. An IPv6 address with a zone, such as `fe80::1%eth0`, is judged without it. Each gets the answer the API gives one, every flag false bar `is_bogon` and every other field empty:

```js
const result = await client.lookup('192.168.1.1');
result.isBogon;   // true
result.isVpn;     // false
```

The check is available on the client, which is handy when your inputs are addresses anyway:

```js
client.isBogon('10.0.0.1');    // true
client.isBogon('8.8.8.8');     // false
```

It is also importable on its own, if you want it without a client:

```js
import { isBogon } from 'internetdata-web';

isBogon('10.0.0.1');    // true
```

### Errors

Failures throw an `InternetDataError` carrying a `kind` and a `retryable` flag:

```js
import { InternetDataError } from 'internetdata-web';

try {
    await client.lookup('1.1.1.1');
} catch (err) {
    if (err instanceof InternetDataError) {
        console.error(err.kind, err.retryable);
    }
}
```

`kind` is one of `bad_request`, `unauthorized`, `forbidden`, `rate_limited`, `quota_exceeded`, `server_error` or `network`. An address, domain or AS number holding a lone UTF-16 surrogate is a `bad_request`, with nothing sent, and so is a domain that is empty, `.`, `..` or holds a `/`.

Note that `rate_limited` and `quota_exceeded` both arrive as HTTP 429 and are not the same thing. A rate limit is when the API faces extreme traffic bursts and so retrying later works; but a 429 without `Retry-After` is `quota_exceeded`: the organization's quota is spent (or a paid key's overage cap is reached), or, with no key, your address has used its own quota. It lasts until the quota resets, so the library never retries it. It is also status 200, with the answer as `err.result`, for an answer whose `capReached` is true, as above.

A request the browser never got an answer to is a retryable `network` error carrying what the browser said: offline, blocked by an extension, or refused by the page's Content-Security-Policy.

### Timeouts

A request that hasn't finished after 30 seconds is abandoned and surfaces as a retryable `network` error. The limit applies to each attempt, so a call that gets retried can take longer in total. Set it for the client, or for a single lookup:

```js
const client = new InternetData({ apiKey: 'your-api-key', timeoutMs: 10_000 });

const result = await client.lookup('146.70.116.130', { timeoutMs: 2000 });
```

Every call that makes a request takes a `signal` in its options too, the sign-in ones included, for an answer nobody wants any more:

```js
const controller = new AbortController();
closeButton.addEventListener('click', () => controller.abort());
const answer = await client.lookup('146.70.116.130', { signal: controller.signal });
```

Aborting it rejects the call with the signal's `reason` and ends its request and retries, and a batch sends none of the chunks still waiting. A lookup that another part of the page is waiting on as well goes on for that part.

### Sign in with OAuth (authorization code)

An app or an extension that can take a browser redirect signs the person in there, with a PKCE pair made for that one sign-in:

```js
const client = new InternetData({ apiKey: 'your-api-key' });
const redirectUri = 'https://your-app.example/callback';
const pkce = await client.oauth.createPkce();

const url = client.oauth.authorizationUrl('your-client-id', redirectUri, pkce.challenge, {
    scope: 'apikeys.use', state: 'your-state',
});
// Send the browser to url. Its redirect to redirectUri carries code and state.
const token = await client.oauth.exchangeAuthorizationCode('your-client-id', code, pkce.verifier, redirectUri);
```

Check that `state` came back as you sent it before you exchange `code`, which works once. The client ID can also be the https URL of a client metadata document your app serves, and such an app is never handed a key, so `token.apikey` stays absent.

`createPkce` and `pkceChallenge` return promises, as Web Crypto does, and need a secure context: a page served over https or from localhost, or an extension. `exchangeRefreshToken` trades the refresh token for a new pair, and `revoke` with it signs the person out. The sign-in is at `https://internetdata.io`, the apex of the API's host. Any app can sign people in this way without asking us first: its client ID is the https URL of a client metadata document it serves.

### Browser support

The library is ES2022 and needs only what a browser has, `fetch` and, for PKCE, Web Crypto, so it runs in Chrome and Edge 109, Firefox 115 ESR and Safari 16.4 or newer: in a page, a web worker, or an extension's service worker. Every endpoint it calls answers CORS for any origin, so a page needs nothing from your server. A page whose Content-Security-Policy restricts `connect-src` must allow `https://api.internetdata.io`, and `https://internetdata.io` to sign in. For Node.js, use [@internetdata/internetdata](https://www.npmjs.com/package/@internetdata/internetdata) instead.

### Absent is not false

A free key's answers leave out `isVpn`, `isHosting`, `isCdn`, `isBot`, `isPlace`, `isCarrier`, `isSatellite`, the five proxy flags and the five service flags (`isSsh`, `isSmtp`, `isWeb`, `isDnsResolver` and `isBittorrent`), the detail behind them, `bot` (whose bot it is, behind `isBot`), `company` and `abuse`, and the paid members inside `location` and `asn`, such as `location.city` and `asn.type`. A member the answer leaves out is `undefined`, which means "not in this answer" rather than "checked, and no": every one of them, the flags, `company`, `abuse` and `asn.type` included, never `false`, `''` or an empty object. `result.raw` shows what was served.

```js
result.isVpn ?? false            // when you only want the flag
result.isVpn === undefined       // on a free key: not in this answer
result.isSsh === undefined       // likewise: absent, never false
result.company === undefined     // likewise: absent, never an empty object
result.asn.type === undefined    // likewise: absent, never ''
```

## Other Libraries

There are official InternetData client libraries available for many languages including PHP, Python, Go, Java, and Ruby. See our GitHub at https://github.com/internetdata for more.

## About InternetData

Geolocation, anonymity, ownership, network, service and domain data for any IP address, AS or domain, by API or as databases you download.

[<picture><source media="(prefers-color-scheme: dark)" srcset="https://s3.internetdata.io/internetdata-public/brand/logo-dark.svg"><img src="https://s3.internetdata.io/internetdata-public/brand/logo.svg" alt="InternetData" height="40"/></picture>](https://internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=sdk-web)

## License

This project is licensed under the [MIT License](LICENSE).
