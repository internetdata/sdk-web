import type {
    AbuseContact, Asn as WireAsn, AsnHostedDomains, AsnLookupResponse, AsnPrefix, BitTorrentDetail, BotDetail,
    CarrierDetail, ClassDetail, Company,
    CohostedDomains, DisposableDetail, DnsAddressRecord, DnsCnameRecord, DnsMxRecord, DnsNsRecord, DnsResolverDetail,
    DomainBacklinks, DomainDns, DomainHost as WireDomainHost, DomainIpRange, DomainIpRanges,
    DomainLookupResponse as WireDomainLookupResponse, DomainRedirects,
    DomainWeb, DomainWebLinks, Entitlement, EntitlementApikey, EntitlementPlan,
    EntitlementUsage, HostedDomains, Location, LookupResponse as WireLookupResponse, ProxyDetail, PubproxyDetail,
    Rwhois, SatelliteDetail, SmtpDetail, SshDetail, UserAgentVerdict, WebDetail, Whois,
} from './generated/types.gen.js';

export type {
    AbuseContact, AsnHostedDomains, AsnLookupResponse, AsnPrefix, BitTorrentDetail, BotDetail, CarrierDetail,
    ClassDetail, Company,
    CohostedDomains, DisposableDetail, DnsAddressRecord, DnsCnameRecord, DnsMxRecord, DnsNsRecord, DnsResolverDetail,
    DomainBacklinks, DomainDns, DomainIpRange, DomainIpRanges, DomainRedirects,
    DomainWeb, DomainWebLinks, Entitlement, EntitlementApikey, EntitlementPlan,
    EntitlementUsage, HostedDomains, Location, ProxyDetail, PubproxyDetail, Rwhois,
    SatelliteDetail, SmtpDetail, SshDetail, UserAgentVerdict, WebDetail, Whois,
};

// Members every answer carries that a type written out by hand before 1.5.0 lacks.
// They stay optional in these types, so such code still compiles; the client
// still refuses an answer without them.

// Flags the spec made optional in 2026.11.26, when the free answer dropped them. They keep the
// type they had until the next major, so code that reads them still compiles.
type HeldFlag = 'is_carrier' | 'is_satellite' | 'is_ssh' | 'is_smtp' | 'is_web' | 'is_dns_resolver'
    | 'is_bittorrent';

/**
 * The network announcing an address. Every answer carries `country` and `rpki_status`. `type` is a paid
 * plan's: a free answer may omit it, though this type still says `string` until the next major.
 */
export type Asn = Omit<WireAsn, 'country' | 'rpki_status' | 'type'>
    & Partial<Pick<WireAsn, 'country' | 'rpki_status'>> & Required<Pick<WireAsn, 'type'>>;

/**
 * A lookup's answer as it came off the wire. `is_bot` is optional here, and the seven flags after it, `company`
 * and `abuse` are typed as they were until the next major although a free answer omits them: read them from
 * `Result`, where an absent flag is `false` and an absent `company` or `abuse` is empty.
 */
export type LookupResponse = Omit<WireLookupResponse, 'asn' | 'is_bot' | HeldFlag | 'company' | 'abuse'>
    & { asn: Asn } & Partial<Pick<WireLookupResponse, 'is_bot'>>
    & Required<Pick<WireLookupResponse, HeldFlag | 'company' | 'abuse'>>;

/** An address the domain resolves to, and the network announcing it. */
export type DomainHost = Omit<WireDomainHost, 'asn'> & { asn: Asn };

/** A domain lookup's answer as it came off the wire. */
export type DomainLookupResponse = Omit<WireDomainLookupResponse, 'hosting'> & { hosting?: DomainHost[] };

/**
 * What a lookup answers about one address.
 *
 * An **optional** member is one your plan does not include. It never means "we
 * could not check", so `undefined` and `false` are genuinely different answers:
 * `undefined` is "not in your plan", `false` is "checked, and no". Use
 * `?? false` when you only care whether the address is flagged. The same holds
 * inside `location`, `asn`, `company` and `abuse`, whose paid members are
 * absent from the basics.
 *
 * A detail object that is present but empty (`{}`, and Web IP's `[]`) means the
 * flag above it is false. A populated one always carries every one of its keys.
 */
export interface Result {
    /** The address that was looked up, as parsed: `::ffff:a.b.c.d` answers as `a.b.c.d`. */
    ip: string;
    /** Reserved space, answered from the address alone. Such an address never reaches the network. */
    isBogon: boolean;

    isVpn?: boolean;
    isTor: boolean;
    isRelay: boolean;
    isResproxy?: boolean;
    isDcproxy?: boolean;
    isMobproxy?: boolean;
    isPubproxy?: boolean;
    isHosting?: boolean;
    isCdn?: boolean;
    /**
     * In Bot IP: an automated client's address, such as a search engine's or an AI
     * company's crawler. On a paid plan or a free key's full answers; absent from the basics. `bot` says whose.
     */
    isBot?: boolean;
    isAnycast: boolean;
    /**
     * In Carrier IP, as the six flags after it are each in their own dataset: on a paid plan or a free key's
     * full answers. The basics omit them, and they read `false` there rather than absent until the next major.
     */
    isCarrier: boolean;
    isSatellite: boolean;
    isSsh: boolean;
    isSmtp: boolean;
    isWeb: boolean;
    isDnsResolver: boolean;
    isBittorrent: boolean;
    /**
     * On answers to a key on the free plan only: `false` while the organization's
     * full answers for the UTC day last, `true` once they are used and the answer has the basics.
     */
    trialExpired?: boolean;
    /**
     * On answers to a key on a paid plan only: `false` while the answer has every
     * field, `true` once the organization's overage cap is reached and the answer
     * has the basics. Lookups answered past the cap are not billed.
     */
    capReached?: boolean;

    vpn?: ClassDetail;
    tor: ClassDetail;
    relay: ClassDetail;
    resproxy?: ProxyDetail;
    dcproxy?: ProxyDetail;
    mobproxy?: ProxyDetail;
    pubproxy?: PubproxyDetail;
    hosting?: ClassDetail;
    cdn?: ClassDetail;
    /** Whose bot uses the address, what it does and whether its operator vouches for it. `{}` when `isBot` is false. */
    bot?: BotDetail;
    carrier?: CarrierDetail;
    satellite?: SatelliteDetail;
    ssh?: SshDetail;
    smtp?: SmtpDetail;
    /** A row per port that answered, lowest first. */
    web?: WebDetail[];
    dnsResolver?: DnsResolverDetail;
    bittorrent?: BitTorrentDetail;

    location: Location;
    asn: Asn;
    /**
     * Who uses the address: a paid plan's or a free key's full answers'. Typed as present until the next
     * major: the basics omit it and it reads `{ name: '', domain: '' }` there, `raw` showing it was not served.
     */
    company: Company;
    /** The name the address's reverse DNS (PTR) record points to, empty when it has none. */
    hostname: string;
    /**
     * Where to report abuse: a paid plan's or a free key's full answers'. Typed as present until the next
     * major: the basics omit it and it reads `{ email: '' }` there, `raw` showing it was not served.
     */
    abuse: AbuseContact;
    whois?: Whois;
    rwhois?: Rwhois;
    hostedDomains?: HostedDomains;
    /** Only on an answer to a request that sent a user agent: the agent it names, and whether this address bears it out. */
    userAgent?: UserAgentVerdict;

    /** The response exactly as it came off the wire, with its original names. */
    raw: LookupResponse;
}

/** What `lookupAsn` answers. An optional member is one your plan does not include, as on `Result`. */
export interface AsnResult {
    asn: number;
    name: string;
    country: string;
    registry: string;
    allocated: string;
    domain: string;
    type?: string;
    numIps?: number;
    numPrefixes4?: number;
    numPrefixes6?: number;
    rpkiValid?: number;
    rpkiInvalid?: number;
    rpkiNotFound?: number;
    whois?: { [key: string]: string };
    prefixes?: AsnPrefix[];
    /** Its rank in ASN Extended by customer cone, 1 the largest; `0` for an AS seen in no AS path. */
    rank?: number;
    tier1?: boolean;
    numUpstreams?: number;
    upstreams?: number[];
    numPeers?: number;
    peers?: number[];
    numDownstreams?: number;
    downstreams?: number[];
    hostedDomains?: AsnHostedDomains;
    trialExpired?: boolean;
    capReached?: boolean;
    /** The response exactly as it came off the wire, with its original names. */
    raw: AsnLookupResponse;
}

/** What `lookupDomain` answers. An optional member is one your plan does not include, as on `Result`. */
export interface DomainResult {
    domain: string;
    isRegistered: boolean;
    isDisposable?: boolean;
    hasA: boolean;
    hasAaaa: boolean;
    hasMx: boolean;
    hasNs: boolean;
    hasCname: boolean;
    dns?: DomainDns;
    ipRanges?: DomainIpRanges;
    /** `{}` when `isDisposable` is false. */
    disposable?: DisposableDetail;
    /** The network announcing each address in `dns.a`, then `dns.aaaa`. */
    hosting?: DomainHost[];
    /** The other registered domains on its first IPv4 address. */
    cohostedDomains?: CohostedDomains;
    /** What its home page said of itself, and the hosts it links to, when last read. */
    web?: DomainWeb;
    /** The registered domains whose home page redirects to it. */
    redirects?: DomainRedirects;
    /** The registered domains whose home page links to it. */
    backlinks?: DomainBacklinks;
    trialExpired?: boolean;
    capReached?: boolean;
    /** The response exactly as it came off the wire, with its original names. */
    raw: DomainLookupResponse;
}

// The one place the wire's snake_case becomes idiomatic camelCase. Every member
// is copied when its key is PRESENT rather than truthy, so a plan that includes a
// field and answers `false` keeps it, and a plan that does not include it stays
// undefined. A member the spec adds fails to compile here until it is named.
const RESULT_NAMES: Record<keyof LookupResponse, Exclude<keyof Result, 'raw'>> = {
    ip: 'ip', is_bogon: 'isBogon', is_vpn: 'isVpn', is_tor: 'isTor', is_relay: 'isRelay',
    is_resproxy: 'isResproxy', is_dcproxy: 'isDcproxy', is_mobproxy: 'isMobproxy', is_pubproxy: 'isPubproxy',
    is_hosting: 'isHosting', is_cdn: 'isCdn', is_anycast: 'isAnycast', is_carrier: 'isCarrier',
    is_satellite: 'isSatellite', is_ssh: 'isSsh', is_smtp: 'isSmtp', is_web: 'isWeb',
    is_dns_resolver: 'isDnsResolver', is_bittorrent: 'isBittorrent', is_bot: 'isBot', trial_expired: 'trialExpired',
    cap_reached: 'capReached', bot: 'bot', user_agent: 'userAgent',
    vpn: 'vpn', tor: 'tor', relay: 'relay', resproxy: 'resproxy', dcproxy: 'dcproxy', mobproxy: 'mobproxy',
    pubproxy: 'pubproxy', hosting: 'hosting', cdn: 'cdn', carrier: 'carrier', satellite: 'satellite', ssh: 'ssh',
    smtp: 'smtp', web: 'web', dns_resolver: 'dnsResolver', bittorrent: 'bittorrent', location: 'location',
    asn: 'asn', company: 'company', hostname: 'hostname', abuse: 'abuse', whois: 'whois', rwhois: 'rwhois',
    hosted_domains: 'hostedDomains',
};

const ASN_RESULT_NAMES: Record<keyof AsnLookupResponse, Exclude<keyof AsnResult, 'raw'>> = {
    asn: 'asn', name: 'name', country: 'country', registry: 'registry', allocated: 'allocated', domain: 'domain',
    type: 'type', num_ips: 'numIps', num_prefixes4: 'numPrefixes4', num_prefixes6: 'numPrefixes6',
    rpki_valid: 'rpkiValid', rpki_invalid: 'rpkiInvalid', rpki_not_found: 'rpkiNotFound', whois: 'whois',
    prefixes: 'prefixes', rank: 'rank', tier1: 'tier1', num_upstreams: 'numUpstreams', upstreams: 'upstreams',
    num_peers: 'numPeers', peers: 'peers', num_downstreams: 'numDownstreams', downstreams: 'downstreams',
    hosted_domains: 'hostedDomains', trial_expired: 'trialExpired', cap_reached: 'capReached',
};

const DOMAIN_RESULT_NAMES: Record<keyof DomainLookupResponse, Exclude<keyof DomainResult, 'raw'>> = {
    domain: 'domain', is_registered: 'isRegistered', is_disposable: 'isDisposable', has_a: 'hasA',
    has_aaaa: 'hasAaaa', has_mx: 'hasMx', has_ns: 'hasNs', has_cname: 'hasCname', dns: 'dns',
    ip_ranges: 'ipRanges', disposable: 'disposable', hosting: 'hosting', cohosted_domains: 'cohostedDomains',
    web: 'web', redirects: 'redirects', backlinks: 'backlinks', trial_expired: 'trialExpired',
    cap_reached: 'capReached',
};

// Typed `boolean` on `Result` until the next major, so an answer without one reads `false`, as every
// free answer said before 2026-11-26. `raw` still shows what was served.
const HELD_FLAGS = [
    'isCarrier', 'isSatellite', 'isSsh', 'isSmtp', 'isWeb', 'isDnsResolver', 'isBittorrent',
] as const;

export function toResult(body: LookupResponse): Result {
    const result = renamed<LookupResponse, Result>(body, RESULT_NAMES);
    for (const flag of HELD_FLAGS) {
        result[flag] ??= false;
    }
    // Typed as objects on `Result` until the next major: an answer without one reads each required member empty.
    result.company ??= { name: '', domain: '' };
    result.abuse ??= { email: '' };
    return result;
}

export function toAsnResult(body: AsnLookupResponse): AsnResult {
    return renamed(body, ASN_RESULT_NAMES);
}

export function toDomainResult(body: DomainLookupResponse): DomainResult {
    return renamed(body, DOMAIN_RESULT_NAMES);
}

function renamed<W extends object, R extends { raw: W }>(body: W, names: Record<keyof W, string>): R {
    const out: Record<string, unknown> = {};
    for (const [from, to] of Object.entries<string>(names)) {
        if (from in body && body[from as keyof W] !== undefined) {
            out[to] = body[from as keyof W];
        }
    }
    out['raw'] = body;
    return out as R;
}
