import { LRUCache } from 'lru-cache';
import pLimit from 'p-limit';

import { createClient, createConfig } from './generated/client/index.js';
import type { Client } from './generated/client/index.js';
import {
    lookupAsn, lookupBatch, lookupDomain, lookupIp, lookupMyIp, myEntitlement,
} from './generated/sdk.gen.js';
import type {
    AsnLookupResponse, BatchLookupRequest, BatchLookupResponse, Entitlement,
} from './generated/types.gen.js';

import { bogonResult, canonical, isAddress, isBogon, unmapped, wireAddress } from './bogon.js';
import { cappedError, errorFromEntry, InternetDataError } from './errors.js';
import { OauthApi } from './oauth.js';
import { isAsnLookup, isBatch, isBatchError, isDomainLookup, isEntitlement, isLookup } from './shapes.js';
import { isCacheStore, lifeMs, storeScope, StoreTier, type CacheStore } from './store.js';
import {
    asError, checkConcurrency, checkRetries, checkSignal, checkTimeout, deadline, readable, shown, strictEncode,
    untilAborted, withoutClientOption, withRetry,
} from './transport.js';
import {
    copyResult, toAsnResult, toDomainResult, toResult, type AsnResult, type DomainLookupResponse, type DomainResult,
    type LookupResponse, type Result,
} from './types.js';

export const DEFAULT_BASE_URL = 'https://api.internetdata.io';

// fetch has no whole-request limit of its own, so without this a hung API would
// hold a caller for as long as the browser keeps the connection open.
const DEFAULT_TIMEOUT_MS = 30_000;

// The most addresses POST /batch takes in one call; a larger batch is sent in
// chunks of this size.
const BATCH_MAX = 1000;

// The longest body POST /batch reads: a longer one is refused whole, with a 413.
const BATCH_MAX_BYTES = 512 * 1024;

// A batch's body before any entry is in it.
const BATCH_ENVELOPE = '{"ips":[],"user_agents":{}}';

// The most entries a Map holds in V8, so a larger cache could never fill. lru-cache sets room for
// `max` aside at construction, so one far past it exhausts memory or throws a bare RangeError.
const MAX_CACHE_ENTRIES = 2 ** 24;

// A Map counts a deleted entry until it compacts, and a full cache deletes one for each it adds, so it
// holds only half as many for certain: past that it threw "Map maximum size exceeded" once evicting.
const MAX_CACHE_HELD = 2 ** 23;

export interface CacheOptions {
    /**
     * Maximum number of addresses held in memory, a whole number from 1 to 16777216 (2^24, the most
     * entries a Map holds in V8). Default 10000. A full cache drops one entry to add another, which a
     * Map does reliably only to half that, so no more than 8388608 (2^23) are ever held. Room for them
     * is set aside when the client is built.
     */
    max?: number;
    /**
     * How long an answer stays fresh, in whole milliseconds from 1. Default 1 hour. An answer
     * marked `capReached` stays a minute at most, and each hit throws `quota_exceeded` again.
     */
    ttlMs?: number;
    /**
     * Where answers outlive this client: read after the in-memory cache misses and
     * before the network, and written after each answer the API serves. Bogons,
     * errors, `myIp` and `myEntitlement` are never stored. A `get` that has not
     * answered within a second reads as a miss, a batch's reads have one second
     * between them, and a `set` is waited for a second at most.
     */
    store?: CacheStore;
}

export interface Options {
    /**
     * Your API key: create a free one in the console at https://app.internetdata.io. A batch
     * needs a key on a paid plan. A key in a web page is readable by anyone who opens the page.
     */
    apiKey?: string;
    /**
     * Default `https://api.internetdata.io`. The `oauth` calls go to the apex
     * this names: `api.` dropped, and `api-<env>.` read as `<env>.`. One holding
     * a user or password is refused, since `fetch` sends nothing to it. So is any
     * `@` past the host, in the path, query or fragment, which is where a password
     * holding a raw `/`, `?` or `#` leaves one: write a literal `@` as `%40`, as
     * in `/v1/%40edge`.
     */
    baseUrl?: string;
    /** Pass `false` to disable caching. */
    cache?: CacheOptions | false;
    /** Concurrent batch requests - chunks of up to 1000 addresses - during a batch. Default 8. */
    concurrency?: number;
    /** Retry attempts for a transient failure, a whole number from 0. Default 2. */
    retries?: number;
    /**
     * How long one request may take before it is abandoned, in milliseconds.
     * Default 30000. Applies per attempt, so a retried call may take longer in
     * total.
     */
    timeoutMs?: number;
    /** Override the HTTP implementation, mostly for tests. Defaults to the global `fetch`. */
    fetch?: typeof globalThis.fetch;
}

/** Per-call overrides for one call. Anything omitted falls back to the client's setting. */
export interface CallOptions {
    /** Retry attempts for a transient failure, a whole number from 0. */
    retries?: number;
    /** How long one attempt may take before it is abandoned, in milliseconds. */
    timeoutMs?: number;
    /**
     * Cancels the call: aborting it rejects with `signal.reason` and ends its request and retries, and a
     * signal already aborted sends nothing. A request other calls are also waiting on goes on for them.
     */
    signal?: AbortSignal;
}

/** Per-call options for `lookup` and `myIp`. */
export interface LookupOptions extends CallOptions {
    /**
     * The `User-Agent` of the client that came from this address. On a paid plan that includes
     * it, the answer's `userAgent` then names the agent it claims to be and whether
     * this address bears that out. The empty string sends none, and a longer one than the API's
     * 1024 characters is sent whole for the API to cut. A lone surrogate in it, which has no
     * UTF-8 form, is sent as U+FFFD.
     */
    userAgent?: string;
}

/**
 * Per-call overrides for one batch. Anything omitted falls back to the client's setting. A batch canceled
 * by its `signal` rejects as a whole, and sends none of the chunks still waiting.
 */
export interface BatchOptions extends CallOptions {
    /** Concurrent batch requests for THIS batch only. */
    concurrency?: number;
    /**
     * Each address's `User-Agent`, keyed by the address as you pass it in `ips`, sent as
     * `lookup`'s `userAgent` is. An address left out, or given the empty string, sends none.
     * Spellings of one address are sent as one, with one user agent: the last given.
     */
    userAgents?: Readonly<Record<string, string>> | ReadonlyMap<string, string>;
}

/**
 * A client for the InternetData API, for a browser: a page's own scripts, a web
 * worker or an extension.
 *
 * The cache is per instance, so an answer is never shared between two clients
 * holding different API keys and therefore entitled to different fields.
 */
export class InternetData {
    private readonly client: Client;
    // Keyed by address, and by the user agent sent with it (`cacheKey`): an
    // answer to one carries that agent's verdict. The context is how a call
    // sends the request when the key has none in flight: `fetch()` runs it
    // synchronously, so a batch knows which addresses it leads before it builds
    // a chunk.
    private readonly cache: LRUCache<string, Result, () => Promise<Result>> | null;
    private readonly store: StoreTier | null;
    // The requests in flight behind the cache, so the last caller to cancel one can end it.
    private readonly flights = new Map<string, Flight>();
    private readonly limit: ReturnType<typeof pLimit>;
    private readonly retries: number;
    private readonly timeoutMs: number;

    /**
     * Sign a person in through their browser with the OAuth authorization code
     * flow and PKCE, at the apex of the base URL. Needs no API key.
     */
    readonly oauth: OauthApi;

    constructor(options: Options = {}) {
        const apiKey = checkApiKey(options.apiKey);
        // Every path appended starts with a slash, and a second one is another
        // path, which the API answers with a redirect.
        const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
        if (holdsLogin(baseUrl)) {
            // Never the URL itself, which holds the password.
            throw new InternetDataError(
                'bad_request',
                'baseUrl must not hold a user or password, which no request can carry, '
                + 'or an @ past its host: write a literal @ as %40',
            );
        }
        // Looked up on each request rather than bound here, so a script that wraps
        // the page's fetch after this client is built still sees its requests.
        const fetchImpl: typeof globalThis.fetch = options.fetch
            ?? ((input, init) => globalThis.fetch(input, init));
        this.client = withoutClientOption(createClient(createConfig({
            baseUrl: baseUrl,
            ...(apiKey === undefined ? {} : { auth: bearerOnly(apiKey) }),
            fetch: fetchImpl,
        })));
        this.retries = checkRetries(options.retries) ?? 2;
        this.timeoutMs = checkTimeout(options.timeoutMs) ?? DEFAULT_TIMEOUT_MS;
        this.limit = pLimit(checkConcurrency(options.concurrency) ?? 8);

        const cache = options.cache === false ? null : (options.cache ?? {});
        const ttlMs = checkCacheOption('ttlMs', cache?.ttlMs) ?? 60 * 60 * 1000;
        this.cache = cache === null ? null : new LRUCache<string, Result, () => Promise<Result>>({
            max: Math.min(checkCacheOption('max', cache.max) ?? 10_000, MAX_CACHE_HELD),
            ttl: ttlMs,
            // Read the clock each time: the timer that clears a kept time may never run on Cloudflare Workers.
            ttlResolution: 0,
            // Concurrent misses for one address share one request: every
            // `fetch()` while it is in flight gets the same promise, and a
            // failure rejects them all and is cached for none.
            fetchMethod: async (_ip, _stale, { context, options }) => {
                const result = await context();
                options.ttl = lifeMs(result, ttlMs);
                return result;
            },
            // An eviction must not fail the callers awaiting a request.
            ignoreFetchAbort: true,
        });
        // `null` is no store, as it is no key.
        const store = cache?.store ?? undefined;
        if (store !== undefined && !isCacheStore(store)) {
            throw new InternetDataError('bad_request', 'cache.store must have a get and a set function');
        }
        this.store = store === undefined ? null : new StoreTier(store, storeScope(baseUrl, apiKey), ttlMs);
        // The authorization server is the apex, not the API host, and its
        // requests carry no credential at all.
        const authServer = withoutClientOption(createClient(createConfig({
            baseUrl: apexOf(baseUrl), fetch: fetchImpl,
        })));
        this.oauth = new OauthApi(authServer, this.retries, this.timeoutMs);
    }

    /**
     * Whether an address is private, loopback, link-local, documentation,
     * multicast or otherwise not routable, including the IPv6 equivalents and
     * the 6to4 and Teredo ranges.
     *
     * These are the addresses `lookup` answers locally. Exposed here so the
     * check is reachable from the client you already hold; the same function is
     * also importable on its own.
     */
    isBogon(ip: string): boolean {
        return isBogon(ip);
    }

    /**
     * What every database says about one address.
     *
     * A bogon is answered locally and never reaches the network, one with a zone
     * (`fe80::1%eth0`) under the text as passed. Everything else is served, then
     * cached for this instance, and kept in the cache's `store` when it has one.
     * Each call gets an answer of its own, so editing one changes no other.
     * Calls that miss the cache while a request for their address is in flight, a
     * batch's included, await that request rather than sending their own, and take
     * its answer, sent under the options of the call that led it. An IPv4-mapped
     * address (`::ffff:8.8.8.8`) is the IPv4 address it carries: judged, sent and
     * cached as that, so the answer names `8.8.8.8`. Any other IPv6 address is
     * judged, sent and cached in its canonical text (RFC 5952), so every spelling of
     * one address is one cache entry, one stored entry and one request. Anything
     * that is not an IP address is refused as `bad_request` before it is sent: an AS
     * is `lookupAsn`'s, and a domain `lookupDomain`'s. So is one holding a lone
     * surrogate, as every argument a lookup sends is. The message never repeats the
     * text, which may be a visitor's. A zone on an IPv6 address is not refused here: a
     * public one is sent as passed, and the API refuses it.
     *
     * With `userAgent`, the answer is cached, stored and shared on the address and
     * that agent together: apart from the address's plain answer and from another
     * agent's. A bogon's answer carries no `userAgent`.
     *
     * A spent quota is a `429` without `Retry-After`, thrown as `quota_exceeded` and
     * never retried. An answer whose `capReached` is true (none is today) is thrown
     * as `quota_exceeded`, a `CappedAnswerError`, never retried, with the answer as
     * its `result`. It is cached for a minute at most, and each hit throws again.
     *
     * @throws CappedAnswerError, an `InternetDataError` of kind `quota_exceeded` and
     * `status` 200, with the answer as `result`.
     */
    async lookup(ip: string, options: LookupOptions = {}): Promise<Result> {
        // First, or a bogon and a cached address would answer any value.
        checkTimeout(options.timeoutMs);
        checkRetries(options.retries);
        checkWellFormed('ip', ip);
        const agent = checkUserAgent(options.userAgent);
        const signal = checkSignal(options.signal);
        // The API answers an AS or a domain at this path too, in a shape this
        // call cannot read, so one sent here would fail as three retried server errors.
        if (typeof ip !== 'string' || !isAddress(unmapped(ip))) {
            // Never the text itself, which a visitor may have written into a header the caller passes on.
            throw new InternetDataError(
                'bad_request', 'not an IP address: look up an AS with lookupAsn, and a domain with lookupDomain',
            );
        }
        signal?.throwIfAborted();
        const carried = unmapped(ip);
        if (isBogon(carried)) {
            return bogonResult(carried);
        }
        const addr = canonical(carried);
        if (this.cache === null) {
            return capped(await this.serve(addr, agent, options, signal));
        }
        const key = cacheKey(addr, agent);
        const answer = this.cache.fetch(key, {
            context: () => this.lead(key, (abandoned) => this.answer(addr, agent, options, abandoned)),
        });
        const flight = this.join(key);
        // The cache's answer stays its own: every caller gets a copy.
        return capped(copyResult((await untilAborted(answer, signal, () => this.leave(key, flight, signal!.reason)))!));
    }

    // Starts the request behind a key with none in flight.
    private lead(key: string, run: (abandoned: AbortSignal) => Promise<Result>): Promise<Result> {
        const flight: Flight = { waiting: 0, abandoned: new AbortController() };
        this.flights.set(key, flight);
        return run(flight.abandoned.signal).finally(() => {
            if (this.flights.get(key) === flight) {
                this.flights.delete(key);
            }
        });
    }

    // Counts one more caller waiting on the key's request, if it has one in flight.
    private join(key: string): Flight | undefined {
        const flight = this.flights.get(key);
        if (flight !== undefined) {
            flight.waiting++;
        }
        return flight;
    }

    // One caller canceled. The last to do so ends the request and takes it out of the cache, so that no
    // later call joins it and its answer is not kept.
    private leave(key: string, flight: Flight | undefined, reason: unknown): void {
        if (flight === undefined || --flight.waiting > 0) {
            return;
        }
        if (this.flights.get(key) === flight) {
            this.flights.delete(key);
            this.cache?.delete(key);
        }
        flight.abandoned.abort(reason);
    }

    // A miss in memory: the store's answer if it holds one, else the API's, kept.
    private async answer(
        ip: string, agent: string | undefined, options: CallOptions, abandoned: AbortSignal,
    ): Promise<Result> {
        const stored = await this.store?.get(ip, agent);
        if (stored !== undefined) {
            return stored;
        }
        const served = await this.serve(ip, agent, options, abandoned);
        await this.store?.set(ip, agent, served);
        return served;
    }

    private async serve(
        ip: string, agent: string | undefined, options: CallOptions, cancel: AbortSignal | undefined,
    ): Promise<Result> {
        const timeoutMs = options.timeoutMs ?? this.timeoutMs;
        return withRetry(options.retries ?? this.retries, async () => {
            const res = await deadline(timeoutMs, (signal) => lookupIp({
                client: this.client, path: { ip: ip }, signal: signal, ...agentQuery(agent),
            }), cancel);
            return toResult(readable<LookupResponse>(res, isLookup));
        }, cancel);
    }

    /**
     * What the databases say about the address this client is calling from: in a
     * page, the visitor's own.
     *
     * The same answer `lookup` would give for that address, at the same cost
     * against your quota. The address is the one our edge observed, so a
     * call made through a proxy or a VPN reports the exit it left through -
     * usually the point of asking.
     *
     * Deliberately NOT cached. The cache is keyed by address, and which
     * address this is IS the question: a device that moves between networks
     * would otherwise be told where it used to be. `userAgent` is sent as
     * `lookup` sends it. A capped answer is thrown as `quota_exceeded`, as `lookup`'s is.
     */
    async myIp(options: LookupOptions = {}): Promise<Result> {
        const timeoutMs = checkTimeout(options.timeoutMs) ?? this.timeoutMs;
        const retries = checkRetries(options.retries) ?? this.retries;
        const agent = checkUserAgent(options.userAgent);
        const cancel = checkSignal(options.signal);
        return capped(await withRetry(retries, async () => {
            const res = await deadline(timeoutMs, (signal) => lookupMyIp({
                client: this.client, signal: signal, ...agentQuery(agent),
            }), cancel);
            return toResult(readable<LookupResponse>(res, isLookup));
        }, cancel));
    }

    /**
     * What InternetData knows about one autonomous system, by its number: its
     * registration on every plan, and on a paid plan more, by its tier: its ASN
     * Whois record and every prefix it announces among them.
     *
     * Sent as given and not cached. The API refuses a number it cannot read as
     * `bad_request`, and anything that is neither a number nor a string is refused
     * before it is sent. A capped answer is thrown as `quota_exceeded`, as `lookup`'s is.
     */
    async lookupAsn(asn: number, options: CallOptions = {}): Promise<AsnResult> {
        checkAsn(asn);
        const timeoutMs = checkTimeout(options.timeoutMs) ?? this.timeoutMs;
        const cancel = checkSignal(options.signal);
        return capped(await withRetry(checkRetries(options.retries) ?? this.retries, async () => {
            const res = await deadline(timeoutMs, (signal) => lookupAsn({
                client: this.client, path: { asn: String(asn) }, signal: signal,
            }), cancel);
            return toAsnResult(readable<AsnLookupResponse>(res, isAsnLookup));
        }, cancel));
    }

    /**
     * What InternetData knows about one domain: on every plan whether it is
     * registered and which DNS record types it has, and on a paid plan more, by
     * its tier: the records themselves, its organization's IP ranges and
     * whether it is a disposable email domain among them.
     *
     * Sent as given and not cached. The API refuses a name it cannot read as
     * `bad_request`. Anything that is not a string is refused before it is sent,
     * and so are the empty string, `.`, `..` and text holding a `/`, none of which
     * names a domain. A capped answer is thrown as `quota_exceeded`, as
     * `lookup`'s is.
     */
    async lookupDomain(domain: string, options: CallOptions = {}): Promise<DomainResult> {
        checkDomain(domain);
        const timeoutMs = checkTimeout(options.timeoutMs) ?? this.timeoutMs;
        const cancel = checkSignal(options.signal);
        return capped(await withRetry(checkRetries(options.retries) ?? this.retries, async () => {
            const res = await deadline(timeoutMs, (signal) => lookupDomain({
                client: this.client, path: { domain: domain }, signal: signal,
            }), cancel);
            return toDomainResult(readable<DomainLookupResponse>(res, isDomainLookup));
        }, cancel));
    }

    /**
     * What this client's key is entitled to, and how much of it has been used.
     *
     * Named for what it answers rather than `me`, which sits one letter from
     * `myIp` and means something quite different: one is which address you are
     * calling FROM, the other is what the key you are calling WITH may spend.
     *
     * It answers for the key the client holds, so it needs one.
     *
     * Usage counts against your organization's quota, from `window_start` to
     * `window_end`, and it is the same number a lookup is gated on. It can lag
     * by a few seconds, because requests are counted in memory and flushed in
     * aggregate.
     *
     * Deliberately NOT cached: the whole point is what has been spent, and a
     * cached answer is a wrong one within seconds of the next request.
     */
    async myEntitlement(options: CallOptions = {}): Promise<Entitlement> {
        const timeoutMs = checkTimeout(options.timeoutMs) ?? this.timeoutMs;
        const cancel = checkSignal(options.signal);
        return withRetry(checkRetries(options.retries) ?? this.retries, async () => {
            const res = await deadline(timeoutMs, (signal) => myEntitlement({
                client: this.client, signal: signal,
            }), cancel);
            return readable<Entitlement>(res, isEntitlement);
        }, cancel);
    }

    /**
     * Look many addresses up in as few requests as possible.
     *
     * Bogons are answered locally, cached answers are reused, the cache's `store`
     * is read for the rest, and an address with a request already in flight, a
     * lookup's or another batch's, awaits that request; everything else goes to
     * the batch endpoint in chunks of up to 1000 addresses and 512 KB of body, so an
     * over-long line never fails the others, with at most `concurrency` chunks in
     * flight, and a lookup arriving meanwhile awaits this batch's answer for its
     * address. Keyed by address rather than positional, so duplicates in the input
     * collapse to a single entry and the caller never has to line two lists up.
     * An address that fails carries its error as its value,
     * so one bad entry cannot lose the rest of the answers: the API reports a
     * per-entry failure with the status the single lookup would have answered,
     * and a chunk that fails as a whole marks every address in it. An entry the
     * API answers with a `429` is its own `quota_exceeded`, and one whose `capReached`
     * is true (none is today) is `quota_exceeded` the way a lookup's is, fresh or from
     * the cache: its value is that error, carrying the entry's answer as `result`,
     * and the batch still returns. A per-call
     * `concurrency` below 1 is refused as `bad_request` before anything is sent,
     * and so is an `ips` that is a string or not iterable, or holds anything but
     * strings. Those are the caller's to fix, so the whole call is refused rather
     * than one entry. An address holding a lone surrogate, which no request can
     * carry, is that entry's `bad_request` and is never sent.
     * An IPv4-mapped address is looked up as the IPv4 address it carries, and its
     * answer keyed as you passed it. So is an IPv6 address, looked up in its
     * canonical text (RFC 5952): several spellings of one address send it once,
     * and each is a key of the answer. The batch endpoint needs a paid plan:
     * a free-plan key's request of two or more addresses is a
     * `bad_request` (HTTP 402). A request of one address is answered as its
     * lookup would be.
     *
     * `userAgents` sends each address's agent, as `user_agents` keyed by the address
     * as the request sends it (an IPv4-mapped one as the IPv4 address it carries,
     * an IPv6 one in its canonical text), and only in a request where one of its
     * addresses has one. Each address's
     * answer is cached, stored and shared on the address and its agent together,
     * as `lookup`'s is.
     */
    async lookupBatch(
        ips: Iterable<string>, options: BatchOptions = {},
    ): Promise<Map<string, Result | InternetDataError<Result>>> {
        const concurrency = checkConcurrency(options.concurrency);
        checkTimeout(options.timeoutMs);
        checkRetries(options.retries);
        const agents = checkUserAgents(options.userAgents);
        const signal = checkSignal(options.signal);
        signal?.throwIfAborted();
        const asked = [...new Set(checkAddresses(ips))];
        const sent = asked.map(wireAddress);
        const unique = [...new Set(sent)];
        const out = new Map<string, Result | InternetDataError>();
        const pending: string[] = [];
        // Every address that is neither a bogon nor cached goes through
        // `fetch()` in one synchronous pass: one with a request in flight joins
        // it, and for the rest `fetchMethod` runs at once, which is how this
        // batch learns the addresses it leads before building any chunk.
        const shared: Promise<void>[] = [];
        const led = new Map<string, Deferred<Result>>();
        const joined: [string, Flight | undefined][] = [];
        // For each address this batch leads, the signal that nobody waits for it any longer.
        const abandoned = new Map<string, AbortSignal>();
        for (const ip of unique) {
            // Its own error, never sent: one bad entry cannot lose the rest.
            if (isIllFormed(ip)) {
                out.set(ip, illFormed('ip'));
                continue;
            }
            if (isBogon(ip)) {
                out.set(ip, bogonResult(ip));
                continue;
            }
            const key = cacheKey(ip, agents.get(ip));
            const hit = this.cache?.get(key);
            if (hit !== undefined) {
                out.set(ip, hit);
                continue;
            }
            if (this.cache === null) {
                pending.push(ip);
                continue;
            }
            const answer = this.cache.fetch(key, {
                context: () => {
                    const landing = deferred<Result>();
                    led.set(ip, landing);
                    pending.push(ip);
                    return this.lead(key, (gone) => {
                        abandoned.set(ip, gone);
                        return landing.promise;
                    });
                },
            });
            joined.push([key, this.join(key)]);
            // Handled from the start: one may fail while the store is still being read.
            shared.push(answer.then(
                (result) => {
                    out.set(ip, result!);
                },
                (err) => {
                    out.set(ip, asError(err));
                },
            ));
        }
        const send = async () => {
            const sending = this.store === null ? pending : await this.unstored(pending, agents, led);
            // A per-call concurrency gets its own limiter; without one the call
            // would share the instance's budget and silently ignore the override.
            const limit = concurrency === undefined ? this.limit : pLimit(concurrency);
            const chunks = batchChunks(sending, agents);
            await Promise.all([
                ...chunks.map((chunk) => limit(async () => {
                    // A canceled batch still asks for what other calls are waiting on, and for no more.
                    const unwanted = (ip: string) => abandoned.get(ip) ?? signal;
                    const wanted = chunk.filter((ip) => unwanted(ip)?.aborted !== true);
                    if (wanted.length === 0) {
                        return;
                    }
                    const cancel = this.cache === null ? signal : allAborted(wanted.map((ip) => abandoned.get(ip)!));
                    const still = () => wanted.filter((ip) => unwanted(ip)?.aborted !== true);
                    const kept: Promise<void>[] = [];
                    for (const [ip, answer] of await this.lookupChunk(wanted, still, agents, options, cancel)) {
                        const landing = led.get(ip);
                        if (landing === undefined) {
                            out.set(ip, answer);
                        } else if (answer instanceof InternetDataError) {
                            landing.reject(answer);
                        } else {
                            landing.resolve(answer);
                        }
                        if (this.store !== null && !(answer instanceof InternetDataError)
                            && unwanted(ip)?.aborted !== true) {
                            kept.push(this.store.set(ip, agents.get(ip), answer));
                        }
                    }
                    await Promise.all(kept);
                })),
                ...shared,
            ]);
        };
        await untilAborted(send(), signal, () => {
            for (const [key, flight] of joined) {
                this.leave(key, flight, signal!.reason);
            }
        });
        // Reinstated in input order, under the addresses as passed: chunks
        // settle in completion order, and a caller iterating the map should see
        // what they passed in.
        return new Map(asked.map((ip, i) => [ip, entryOf(out.get(sent[i]!)!)]));
    }

    // The addresses this batch leads that the store does not hold, in the order
    // given. One the store holds lands at once, as a request's answer would.
    private async unstored(
        ips: string[], agents: Map<string, string>, led: Map<string, Deferred<Result>>,
    ): Promise<string[]> {
        const stored = await this.store!.getAll(ips, agents);
        return ips.filter((ip, i) => {
            const hit = stored[i];
            if (hit === undefined) {
                return true;
            }
            led.get(ip)!.resolve(hit);
            return false;
        });
    }

    // One POST /batch, mapped back onto the addresses it was asked about. A
    // chunk-level failure - the call refused, the transport failing, the
    // retries exhausted - becomes every address's error, exactly as it would
    // have been had each been looked up alone.
    private async lookupChunk(
        chunk: string[], still: () => string[], agents: Map<string, string>, options: CallOptions,
        cancel: AbortSignal | undefined,
    ): Promise<Map<string, Result | InternetDataError>> {
        const out = new Map<string, Result | InternetDataError>();
        const timeoutMs = options.timeoutMs ?? this.timeoutMs;
        let body: BatchLookupResponse;
        try {
            body = await withRetry(options.retries ?? this.retries, async () => {
                const res = await deadline(timeoutMs, (signal) => lookupBatch({
                    // Read on each attempt: a retry asks for nothing a cancel has since dropped.
                    client: this.client, body: batchRequest(still(), agents), signal: signal,
                }), cancel);
                return readable<BatchLookupResponse>(res, isBatch);
            }, cancel);
        } catch (err) {
            const failure = asError(err);
            for (const ip of chunk) {
                out.set(ip, failure);
            }
            return out;
        }
        // An entry is judged alone: one the client cannot read is that address's
        // error, and the rest of the chunk keeps its answers. Each map is read by
        // its own keys alone, so an address spelled `__proto__`, `constructor` or
        // `toString` never reads the object's prototype as an answer.
        for (const ip of chunk) {
            const served = Object.hasOwn(body.results, ip) ? body.results[ip] : undefined;
            if (served !== undefined) {
                // The batch also answers ASes and domains, which this call never sends.
                out.set(ip, isLookup(served) ? toResult(served as LookupResponse) : unreadableEntry(ip));
                continue;
            }
            const failed = Object.hasOwn(body.errors, ip) ? body.errors[ip] : undefined;
            if (failed !== undefined) {
                out.set(ip, isBatchError(failed) ? errorFromEntry(failed) : unreadableEntry(ip));
                continue;
            }
            out.set(ip, new InternetDataError(
                'server_error', `the batch answer did not include ${ip}`, 200,
            ));
        }
        return out;
    }
}

// The request in flight behind one cache key: how many calls wait on it, and what ends it once the last
// of them has canceled.
interface Flight {
    waiting: number;
    readonly abandoned: AbortController;
}

// Aborts once every one of `signals` has: a chunk goes on while any of its addresses is wanted.
function allAborted(signals: AbortSignal[]): AbortSignal {
    const controller = new AbortController();
    let left = signals.length;
    for (const signal of signals) {
        signal.addEventListener('abort', () => {
            if (--left === 0) {
                controller.abort(signal.reason);
            }
        }, { once: true });
    }
    return controller.signal;
}

// What a lookup does with a capped answer: throws it as `quota_exceeded`, the answer its `result`.
// Applied where an answer leaves the client, so a fresh one, a hit and a waiter's each throw.
function capped<R extends { capReached?: boolean }>(result: R): R {
    if (result.capReached === true) {
        throw cappedError(result);
    }
    return result;
}

// A batch entry's value: its answer, or the error it raises, as a failing address's is. Any other
// error carries no `result`, so it reads as the one typed with it. An answer is a copy: the cache
// keeps the one it has, and two spellings of an address each get their own.
function entryOf(value: Result | InternetDataError): Result | InternetDataError<Result> {
    if (value instanceof InternetDataError) {
        return value as InternetDataError<Result>;
    }
    const result = copyResult(value);
    return result.capReached === true ? cappedError(result) : result;
}

interface Deferred<T> {
    promise: Promise<T>;
    resolve(value: T): void;
    reject(reason: unknown): void;
}

// Promise.withResolvers by hand: it is newer than the browsers this library supports.
function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise: promise, resolve: resolve, reject: reject };
}

/**
 * The key without the blanks around it, and no key at all for blanks alone,
 * which would go out as `Authorization: Bearer`. A control character inside it
 * is refused here, since fetch refuses such a header and every call would fail
 * with nothing sent. `null` is no key.
 */
function checkApiKey(apiKey: unknown): string | undefined {
    if (apiKey === undefined || apiKey === null) {
        return undefined;
    }
    if (typeof apiKey !== 'string') {
        throw new InternetDataError('bad_request', `apiKey must be a string, got ${typeof apiKey}`);
    }
    const key = apiKey.trim();
    if (/[\u0000-\u001f\u007f]/.test(key)) {
        throw new InternetDataError('bad_request', 'apiKey must not contain a control character');
    }
    // fetch sends a header as Latin-1 and refuses anything past it.
    if (/[^\u0000-\u00ff]/.test(key)) {
        throw new InternetDataError('bad_request', 'apiKey must not contain a character past U+00FF');
    }
    return key === '' ? undefined : key;
}

// fetch refuses a URL holding a user or password, in an error that quotes the URL, so every call would
// fail printing the password, and `authorizationUrl` would put it in a link for the person to follow.
function holdsLogin(baseUrl: string): boolean {
    // An `@` before any slash: `user:password@host` with no `//`, which the URL parser reads as a scheme
    // and a path, or as a path of the page's own site, so the password would be sent in it.
    if (/^[^\\/?#]*@/.test(baseUrl) || holdsStrayAt(baseUrl)) {
        return true;
    }
    // Read alone and against a page, which take `//user@host` and `http:user@host` differently.
    return [undefined, 'http://page.invalid/'].some((page) => {
        let url: URL;
        try {
            url = new URL(baseUrl, page);
        } catch {
            // No request can be sent to what cannot be parsed, and fetch's error quotes that too.
            return page !== undefined && baseUrl.includes('@');
        }
        return url.username !== '' || url.password !== '';
    });
}

// A password holding a raw `/`, `?` or `#` ends the host early: `https://alice:123/456@host` is the
// host `alice` and port 123, where the key would go, with the `@` past it. So none is taken past the
// host, wherever it is.
function holdsStrayAt(baseUrl: string): boolean {
    // As the URL parser reads it: no tab or newline, no leading blank, and `\` ending a host.
    const url = baseUrl.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '').replace(/\\/g, '/');
    return url.replace(HOST, '').includes('@');
}

// A web scheme and any slashes, or a `//`, and the host after them. Any other scheme opens a host only
// with `://`, so `alice:/password@host` has none.
const HOST = /^(?:(?:https?|wss?|ftp):\/*|[a-z][a-z\d+.-]*:\/\/|\/\/+)[^/?#]*/i;

/**
 * The host the `oauth` calls go to: the apex, since the authorization server is
 * mounted there and not on the API host. `https://api.internetdata.io` is
 * `https://internetdata.io` and `https://api-<env>.internetdata.io` is
 * `https://<env>.internetdata.io`; any other base URL is used as given.
 */
function apexOf(baseUrl: string): string {
    return baseUrl.replace(/^(https?:\/\/)api(?:-([^./:@]+))?\./i, (_, scheme: string, env?: string) => (
        env === undefined ? scheme : `${scheme}${env}.`
    ));
}

/** A batch's addresses, listed. A string is iterable too, and read so is a batch of its characters. */
function checkAddresses(ips: unknown): string[] {
    const iterable = typeof ips !== 'string'
        && typeof (ips as Partial<Iterable<unknown>> | null | undefined)?.[Symbol.iterator] === 'function';
    const listed = iterable ? [...(ips as Iterable<unknown>)] : null;
    if (listed === null || !listed.every((ip): ip is string => typeof ip === 'string')) {
        throw new InternetDataError('bad_request', 'ips must be an array of address strings');
    }
    return listed;
}

// A missing domain was sent as the path's own placeholder. The URL reads `.` and `..` as steps in the
// path, so `..` asked for `/`; nor is the empty string, or text holding a slash, a domain.
function checkDomain(domain: unknown): void {
    if (typeof domain !== 'string') {
        throw new InternetDataError('bad_request', 'domain must be a string');
    }
    checkWellFormed('domain', domain);
    if (domain === '' || domain === '.' || domain === '..' || domain.includes('/')) {
        // Never the text itself, as `lookup` never repeats what it refuses.
        throw new InternetDataError('bad_request', 'not a domain name');
    }
}

/** An AS number, or the string a caller without types holds it in. */
function checkAsn(asn: unknown): void {
    if (typeof asn !== 'number' && typeof asn !== 'bigint' && typeof asn !== 'string') {
        throw new InternetDataError('bad_request', 'asn must be a number');
    }
    checkWellFormed('asn', asn);
}

/**
 * A cache size or TTL refused where it is set, `null` reading as unset. lru-cache
 * reads a zero or NaN TTL as none, which would keep every answer for good, one
 * marked `capReached` included, and a zero size as no bound; anything else not whole it throws
 * a bare TypeError for.
 */
function checkCacheOption(name: 'max' | 'ttlMs', value: number | null | undefined): number | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (!(typeof value === 'number' && Number.isSafeInteger(value) && value >= 1)) {
        throw new InternetDataError('bad_request', `cache.${name} must be a whole number from 1, got ${shown(value)}`);
    }
    if (name === 'max' && value > MAX_CACHE_ENTRIES) {
        throw new InternetDataError('bad_request', `cache.max must be at most ${MAX_CACHE_ENTRIES}`);
    }
    return value;
}

/**
 * The agent a call sends, `undefined` for none: the empty string is none, as the API reads `user_agent=`.
 * A lone surrogate has no UTF-8 form, so it becomes U+FFFD, as a UTF-8 encoder writes it: the text a
 * visitor sent never fails their lookup.
 */
function checkUserAgent(userAgent: unknown): string | undefined {
    if (userAgent === undefined || userAgent === null || userAgent === '') {
        return undefined;
    }
    if (typeof userAgent !== 'string') {
        throw new InternetDataError('bad_request', `userAgent must be a string, got ${typeof userAgent}`);
    }
    return userAgent.replace(/\p{Surrogate}/gu, '\ufffd');
}

// A lone surrogate has no UTF-8 form, so no request carries it as written. `isWellFormed` is newer
// than the browsers this library supports.
function isIllFormed(value: unknown): boolean {
    return typeof value === 'string' && /\p{Surrogate}/u.test(value);
}

function checkWellFormed(name: string, value: unknown): void {
    if (isIllFormed(value)) {
        throw illFormed(name);
    }
}

function illFormed(name: string): InternetDataError {
    return new InternetDataError('bad_request', `${name} must be well-formed Unicode, with no lone surrogate`);
}

/** A batch's user agents, keyed by each address as the batch sends it, every empty one dropped. */
function checkUserAgents(userAgents: unknown): Map<string, string> {
    const agents = new Map<string, string>();
    if (userAgents === undefined || userAgents === null) {
        return agents;
    }
    if (typeof userAgents !== 'object') {
        throw new InternetDataError('bad_request', `userAgents must map addresses to agents, got ${typeof userAgents}`);
    }
    const entries = userAgents instanceof Map ? [...userAgents.entries()] : Object.entries(userAgents);
    for (const [ip, agent] of entries) {
        const checked = checkUserAgent(agent);
        if (checked !== undefined) {
            agents.set(wireAddress(keyText(ip)), checked);
        }
    }
    return agents;
}

// A Map's key may be anything, and `String` throws a bare TypeError for one it cannot read, such as an
// object with no prototype.
function keyText(key: unknown): string {
    try {
        return String(key);
    } catch {
        throw new InternetDataError('bad_request', 'userAgents must be keyed by address strings');
    }
}

// An answer to an address with an agent carries that agent's verdict, so it is
// never served for the address alone or for another agent. The address alone
// stays the key of a lookup sending none.
function cacheKey(ip: string, agent: string | undefined): string {
    return agent === undefined ? ip : JSON.stringify([ip, agent]);
}

/**
 * One chunk's body: `user_agents` only when an address of THIS chunk has one, never
 * `{}`, keyed by each address exactly as `ips` sends it.
 */
function batchRequest(chunk: string[], agents: Map<string, string>): BatchLookupRequest {
    const sent = chunk.filter((ip) => agents.has(ip)).map((ip) => [ip, agents.get(ip)!] as const);
    return sent.length === 0 ? { ips: chunk } : { ips: chunk, user_agents: Object.fromEntries(sent) };
}

/**
 * The requests a batch is sent in, each of at most BATCH_MAX addresses and a body the API reads, so
 * over-long lines never take the rest down with them. One too long on its own is sent alone, and the
 * API's 413 is its error. Measured entry by entry and never throwing: many enormous lines together are
 * more than one string holds, and a throw here would leave the lookups awaiting this batch unsettled.
 */
function batchChunks(ips: string[], agents: Map<string, string>): string[][] {
    const utf8 = new TextEncoder();
    // A string longer than any body is not serialized at all.
    const size = (text: string) => (
        text.length > BATCH_MAX_BYTES ? text.length : utf8.encode(JSON.stringify(text)).length
    );
    const chunks: string[][] = [];
    let chunk: string[] = [];
    let bytes = BATCH_ENVELOPE.length;
    for (const ip of ips) {
        const agent = agents.get(ip);
        // Its text and a comma in `ips`, and the text again beside its agent in `user_agents`.
        const entry = size(ip) + 1 + (agent === undefined ? 0 : size(ip) + size(agent) + 2);
        if (chunk.length === BATCH_MAX || (chunk.length > 0 && bytes + entry > BATCH_MAX_BYTES)) {
            chunks.push(chunk);
            chunk = [];
            bytes = BATCH_ENVELOPE.length;
        }
        chunk.push(ip);
        bytes += entry;
    }
    if (chunk.length > 0) {
        chunks.push(chunk);
    }
    return chunks;
}

/**
 * The query a lookup sends its agent in, every reserved character percent-encoded,
 * `+` among them, which a server reads as a space. Set by hand, so nothing checks
 * the spec's 1024-character bound before the API cuts it.
 */
function agentQuery(agent: string | undefined): {
    query?: { user_agent: string };
    querySerializer?: (query: Record<string, unknown>) => string;
} {
    if (agent === undefined) {
        return {};
    }
    return { query: { user_agent: agent }, querySerializer: strictQuery };
}

function strictQuery(query: Record<string, unknown>): string {
    return Object.entries(query).filter(([, value]) => value !== undefined && value !== null)
        .map(([name, value]) => `${strictEncode(name)}=${strictEncode(String(value))}`).join('&');
}

function unreadableEntry(ip: string): InternetDataError {
    return new InternetDataError('server_error', `unreadable batch answer for ${ip}, status 200`, 200);
}

/**
 * Sends the key in the `Authorization` header and nowhere else.
 *
 * The API accepts three credential forms and the spec documents all three, so
 * the generator applies EVERY one of them - putting the key in the query string
 * of every request alongside the headers. A query string is the one place a
 * secret should never be: it lands in access logs, proxy logs and browser
 * history, none of which we control.
 *
 * Returning undefined for the other schemes is what suppresses them; the
 * generated `getAuthToken` drops a scheme whose callback yields nothing.
 */
function bearerOnly(apiKey: string): (auth: { scheme?: string }) => string | undefined {
    return (auth) => (auth.scheme === 'bearer' ? apiKey : undefined);
}
