# Changelog

What each release changed for you, newest first. Each line is a commit's summary, linked to its full description and diff.

## 2.8.0 - 2026-12-30

### Features

- Cancel any call with an AbortSignal ([`2c7823a`](https://github.com/internetdata/sdk-web/commit/2c7823ad66666a0fe7419e874eb3fabeed6f4409))

### Fixes

- Refuse every bare @ past the base URL's host ([`8ea02af`](https://github.com/internetdata/sdk-web/commit/8ea02af64bf1d0b0a5e384d840c7097eb9514191))
- Give each caller a copy of an answer, never the cached one ([`92e7f91`](https://github.com/internetdata/sdk-web/commit/92e7f914bf402a64e0363b97c1f2a36a506c893d))
- Give a batch's store reads one wait between them, 100 at a time ([`1736238`](https://github.com/internetdata/sdk-web/commit/1736238f5fc10829e0b8f6b816a1cc70a8bc7e3b))
- Send a lone surrogate in a user agent as U+FFFD instead of failing the lookup ([`1464078`](https://github.com/internetdata/sdk-web/commit/1464078a34451b4ac72b82a0deb361ff8141cba7))
- Take the published spec of 2026-12-29: new words for a low ISP proxy confidence ([`426a73e`](https://github.com/internetdata/sdk-web/commit/426a73eaa9fabbf1ca10e4394f52bdfaa1bc3147))

## 2.7.1 - 2026-12-29

### Fixes

- Refuse a base URL whose password holds a raw /, ? or # ([`4fa3f4e`](https://github.com/internetdata/sdk-web/commit/4fa3f4e3e40086c85b3804fb8b4e8c5161923c34))
- Refuse a domain that would ask for another path ([`5fafd98`](https://github.com/internetdata/sdk-web/commit/5fafd989b3700bb43fa811f315813fd0146fa83d))
- Stop waiting on a cache store that never answers ([`06b1a3a`](https://github.com/internetdata/sdk-web/commit/06b1a3a3289ce8b949893f0cee37b9768a7a6941))
- Keep what a slow store holds, and let its write finish ([`2959049`](https://github.com/internetdata/sdk-web/commit/29590492fc6cf478363388a9097623968989588f))

## 2.7.0 - 2026-12-28

### Features

- Type how a residential or mobile proxy matched ([`145a28f`](https://github.com/internetdata/sdk-web/commit/145a28f36f20dbd350659ac496aba978095ed205))

## 2.6.1 - 2026-12-27

### Fixes

- Keep over-long batch lines from failing the addresses sent with them ([`ebeac0f`](https://github.com/internetdata/sdk-web/commit/ebeac0fd300973d337ce2cb8fc60267afa1c92a6))
- Expire cached answers on runtimes that drop timers, such as Workers ([`83a6526`](https://github.com/internetdata/sdk-web/commit/83a6526bd32070591f6812d28dbc0dda2f1e9437))
- Refuse an option with no text form as bad_request, not a TypeError ([`b35c475`](https://github.com/internetdata/sdk-web/commit/b35c475e77ab890272ed93350e03285fcafc7e66))

## 2.6.0 - 2026-12-26

### Features

- Read a place's region, and what its latitude and longitude point at ([`a7c8a47`](https://github.com/internetdata/sdk-web/commit/a7c8a476e0b5a139a08597c52b382ca6abc8b13f))

### Fixes

- Refuse text that is no IP address without repeating it ([`6d37aca`](https://github.com/internetdata/sdk-web/commit/6d37aca8bd81436c14a1a4044af3e2ed9536f76b))
- Refuse an answer that holds a null where the API sends none ([`092e5f2`](https://github.com/internetdata/sdk-web/commit/092e5f2f1f5aef8009663350e6166d5b516bfaad))
- Refuse a userAgents key that cannot be read, not a TypeError ([`095e990`](https://github.com/internetdata/sdk-web/commit/095e990a176768c1f072134760f235fde4d3be9a))
- Refuse a base URL holding a user or password, which no request can carry ([`fb9f628`](https://github.com/internetdata/sdk-web/commit/fb9f6284066286d4d67450fa5190218515cecc40))

## 2.5.2 - 2026-12-24

### Fixes

- A batch refuses an address holding a lone surrogate alone ([`b86023a`](https://github.com/internetdata/sdk-web/commit/b86023adbcec91870fe26d6f2a45c6f625861219))
- Refuse a lookup of an object with no prototype as bad_request ([`3c268b5`](https://github.com/internetdata/sdk-web/commit/3c268b5026f33c2ea754248a3db7a6689bf3d9fa))
- Judge an address of thousands of characters at once ([`21bcf88`](https://github.com/internetdata/sdk-web/commit/21bcf88480d902e6aa9ee11dcc7e71fedfb46f60))
- Send requests under Deno, where every call failed with nothing sent ([`952791b`](https://github.com/internetdata/sdk-web/commit/952791bf54be75ad78a345c3a459d42d2ee51029))
- Read only a well-formed address, not hex, an exponent or a stray colon ([`fb68cf3`](https://github.com/internetdata/sdk-web/commit/fb68cf3d59aaf3c2ae845fb3d030c9ba44f11d35))

## 2.5.1 - 2026-12-23

### Fixes

- Refuse an address, domain or AS number holding a lone surrogate ([`dc1bd1e`](https://github.com/internetdata/sdk-web/commit/dc1bd1e14737cebe1e6f285fcad40c6ba12d0443))
- Refuse a user agent holding a lone surrogate ([`5fb6d29`](https://github.com/internetdata/sdk-web/commit/5fb6d2951e5435ca662ded9d41447c0e4855ed6d))
- Refuse an address, domain or AS number of the wrong type ([`cbb1dea`](https://github.com/internetdata/sdk-web/commit/cbb1dea145f75e260213e4d21e634d0e9d4c7a79))
- Cache: hold at most 8,388,608 addresses, so a full one can evict ([`9f1cfa7`](https://github.com/internetdata/sdk-web/commit/9f1cfa772b1e3385adfdefdd12be3af7af7cb351))
- Refuse a cache size above 16,777,216 ([`30e8e5b`](https://github.com/internetdata/sdk-web/commit/30e8e5b91facb8947f1828789c50b260eef1e228))
- Cache: one entry for every spelling of an IPv6 address ([`cf75594`](https://github.com/internetdata/sdk-web/commit/cf75594a9a6f0d89e70aaa6c138829784e1521fd))
- A zoned IPv6 address is judged without its zone ([`046866b`](https://github.com/internetdata/sdk-web/commit/046866b2356846059725ad7f487198566683f1dc))
- Spec 2026.12.22.2: a spent quota, and is_tor as any Tor node ([`28b81a9`](https://github.com/internetdata/sdk-web/commit/28b81a9fa14eb6101404b5c63baee0a732807abc))
- Spec 2026.12.22: the 429 for keyless lookups, and how sure a confidence is ([`4a1d977`](https://github.com/internetdata/sdk-web/commit/4a1d977a66d4b027a4315d40600476c38ef6c716))
- Re-pin the spec to 2026.12.19: other_origins items are int64 ([`4aa0ec0`](https://github.com/internetdata/sdk-web/commit/4aa0ec00ac0a366b4b1e02e7140d96f27e98014e))

## 2.5.0 - 2026-12-16

### Features

- Read the place an address serves: isPlace and place ([`3e91dbb`](https://github.com/internetdata/sdk-web/commit/3e91dbb7aea4758d5f729f687374a6d487cc76ec))

### Fixes

- A capped answer's message says the organization's quota is used up ([`b49c516`](https://github.com/internetdata/sdk-web/commit/b49c51665e326d1554caab392944edebebecb0ca))

## 2.4.1 - 2026-12-15

### Fixes

- An empty error message falls back to the API's rc ([`5b073e1`](https://github.com/internetdata/sdk-web/commit/5b073e1cf2ad43d42a3ec5f7c2f4a9f41dfd0d6e))
- README: a paid plan, at the volume you need, with no plan named ([`c1964e2`](https://github.com/internetdata/sdk-web/commit/c1964e29569f4da64e2e51dc6b4bfe0c8b0d0617))
- Spec 2026.12.14.2: what a paid plan answers, with no plan named ([`b1c6551`](https://github.com/internetdata/sdk-web/commit/b1c655128b7a4f65bbb6a0392ee814106ad0b015))
- Spec 2026.12.14: an ISP proxy's medium confidence, reworded ([`222c685`](https://github.com/internetdata/sdk-web/commit/222c68558b3d22f93ec2db4abd242ab6f98127bc))
- Spec 2026.12.12.2: two response examples follow what the API answers ([`c531977`](https://github.com/internetdata/sdk-web/commit/c5319778357392a1a1576319918a39091eafbd3d))

## 2.4.0 - 2026-12-11

### Features

- Read the domains an organization's IP ranges are listed under: ip_ranges.domains and a range's domain ([`20a790e`](https://github.com/internetdata/sdk-web/commit/20a790e4587b843d335e7e70eadeb27b46eb6dd6))

### Fixes

- Spec 2026.12.06: is_pubproxy names its 90-day window ([`30c4d87`](https://github.com/internetdata/sdk-web/commit/30c4d87ed115c3dffa9507c494b142a2e2482438))

## 2.3.0 - 2026-12-05

### Features

- Read whether an address is an ISP proxy: isIspproxy and ispproxy ([`c5f0286`](https://github.com/internetdata/sdk-web/commit/c5f0286a882bba1fcd0afdf081f14fbe346776e4))

### Fixes

- Docs: a free key answers the basics on its quota, and examples pass a key ([`4516977`](https://github.com/internetdata/sdk-web/commit/451697764c9dd4e79d662cd81569b7003f5a3dac))

## 2.2.0 - 2026-12-03

### Features

- Add reverse_ip, reverse_asn, reverse_ns, reverse_mx and a domain's company; deprecate hosted_domains and cohosted_domains ([`04649df`](https://github.com/internetdata/sdk-web/commit/04649df3ae7e3a0225a3d19ad20f1a2bbdedb919))

## 2.1.0 - 2026-11-29

### Features

- Export CappedAnswerError, the error a capped answer raises: an InternetDataError of kind quota_exceeded whose result is always present and typed as the call's answer, so a catch can name it ([`d315823`](https://github.com/internetdata/sdk-web/commit/d3158239e809f79bd3550907aa7637a75bcdd3bd))

### Fixes

- Spec 2026.11.29: the account endpoints take an OAuth token, members typed ([`a2a3450`](https://github.com/internetdata/sdk-web/commit/a2a3450d10d8972fa8f420363de58ce4f73be996))

## 2.0.0 - 2026-11-29

### Breaking changes

- Raise quota_exceeded on an answer with the basics ([`1af22f4`](https://github.com/internetdata/sdk-web/commit/1af22f4b528a9bbebaf956de6e43b097eb6b4116))
- Read a member an answer leaves out as absent, never false or empty ([`94249ab`](https://github.com/internetdata/sdk-web/commit/94249abe501da04f55e1965df1fe00f4061a1fe4))
- Re-pin the spec to 2026.11.29, and drop trialExpired ([`6b239e4`](https://github.com/internetdata/sdk-web/commit/6b239e42fc424762942de65d3b3cf95775cf7def))

## 1.9.0 - 2026-11-29

### Fixes

- Read a lookup answer without company or abuse ([`c6783f4`](https://github.com/internetdata/sdk-web/commit/c6783f45d534c9615ec797519d1dd97a1153ea3e))
- README: what a lookup without a key answers ([`4cbae5a`](https://github.com/internetdata/sdk-web/commit/4cbae5a1e7604cf9d880e1677fc54a3beeb81dc7))

## 1.8.0 - 2026-11-26

### Fixes

- Read a keyless answer without the bot, carrier, satellite and service flags ([`13a1ff5`](https://github.com/internetdata/sdk-web/commit/13a1ff5e4097f5985685875e4d7fdf4c9894fb9d))

## 1.7.0 - 2026-11-25

### Features

- Send a visitor's user agent with a lookup, myIp or a batch ([`159e2d6`](https://github.com/internetdata/sdk-web/commit/159e2d6859ed75a2376ac9795fc35e93be8611b1))

### Fixes

- Re-pin the spec to 2026.11.25: one paid plan, Data ([`750fb30`](https://github.com/internetdata/sdk-web/commit/750fb30de7c9563c6db475d0bcb5e5e45818fa78))

## 1.6.0 - 2026-11-24

### Fixes

- Read each first and last seen day as a date ([`0897941`](https://github.com/internetdata/sdk-web/commit/089794126963ebb48ebda6dd8368dadbac1e00af))

## 1.5.1 - 2026-11-23

### Fixes

- Re-pin the spec to 2026.11.22: whose bot an unverified address names ([`c0a586f`](https://github.com/internetdata/sdk-web/commit/c0a586f9de72a16a820d9e7294b98d49842699a7))

## 1.5.0 - 2026-11-22

### Features

- Read whether a bot uses an address, and whose: isBot and bot ([`2df25fe`](https://github.com/internetdata/sdk-web/commit/2df25feba9c2f58ab0b988ed6e371029c00620a4))
- README: the bot flag on every plan, and whose bot it is on a paid plan ([`b27316a`](https://github.com/internetdata/sdk-web/commit/b27316abd0bc1ec976d286ec000d8714bc0a284b))

### Fixes

- Refuse a cache TTL or size that is not a whole number from 1 ([`5cef7b7`](https://github.com/internetdata/sdk-web/commit/5cef7b7a859972cd6eee5d911814df4014b3c5cd))
- Comments: the free plan counts its trial by the UTC month ([`8e8d205`](https://github.com/internetdata/sdk-web/commit/8e8d2056c3bde68c091461afef928ac199e02ec6))

## 1.4.0 - 2026-11-20

### Features

- Read a paid domain answer's hosting, co-hosted domains, home page, redirects and backlinks ([`f3ae560`](https://github.com/internetdata/sdk-web/commit/f3ae56056b07467eba48c733855c4cd9770c5389))
- README: the paid domain answer's new members, and usage without a period ([`a3981cb`](https://github.com/internetdata/sdk-web/commit/a3981cbe52bf9034c774b98a53e3b5251ec54c21))

## 1.3.3 - 2026-11-20

### Fixes

- Re-pin the spec to 2026.11.20: the trial without a count, and no per-minute limit ([`f94c69a`](https://github.com/internetdata/sdk-web/commit/f94c69af8017fed5c4c6cc2dcb32bbf4ff1e275c))

## 1.3.2 - 2026-11-19

### Fixes

- Cache a spent trial's or a reached cap's answer for a minute at most ([`29f4b80`](https://github.com/internetdata/sdk-web/commit/29f4b80b2d783f201e3c843e7b7d00e503c61f7c))

## 1.3.1 - 2026-11-18

### Fixes

- Re-pin the spec to 2026.11.17 as republished: KEY_OVER_HTTP on the account 403 ([`fcf90c1`](https://github.com/internetdata/sdk-web/commit/fcf90c17caed198e924919c8c683f60a0d40dc52))
- Say ASNs, not ASes, in the package description ([`e97bac2`](https://github.com/internetdata/sdk-web/commit/e97bac2edcc4dddfbecd16fef1975e65bc93c210))

## 1.3.0 - 2026-11-17

### Features

- Read cap_reached on a paid answer past its overage cap ([`d81f4e1`](https://github.com/internetdata/sdk-web/commit/d81f4e1a4016ef3986ce3630a1c5878de73337f7))

## 1.2.0 - 2026-11-16

### Features

- Read an AS's rank, neighbors and hosted domains, and the plan's name ([`1cfff9d`](https://github.com/internetdata/sdk-web/commit/1cfff9d08cabcade04cec5eb69b2a657a29e08c1))

## 1.1.0 - 2026-11-15

### Features

- Read hosted_domains' 10 most popular domains ([`a7b11c1`](https://github.com/internetdata/sdk-web/commit/a7b11c11bf3ac1afb1f4d039c32a954d0ff1ec3d))

## 1.0.0 - 2026-11-14

### Features

- Look up an address, or many in one call, from a browser: `lookup` and `lookupBatch`, with bogons answered locally, retries, per-attempt timeouts and the errors every InternetData library raises ([`c45eea4`](https://github.com/internetdata/sdk-web/commit/c45eea479d2fee2f3fec74dcf54a33f1ef65abfc))
- Look up an AS with `lookupAsn` and a domain with `lookupDomain`, and the address the browser calls from with `myIp` ([`c45eea4`](https://github.com/internetdata/sdk-web/commit/c45eea479d2fee2f3fec74dcf54a33f1ef65abfc))
- Ask what a key may spend with `myEntitlement` ([`c45eea4`](https://github.com/internetdata/sdk-web/commit/c45eea479d2fee2f3fec74dcf54a33f1ef65abfc))
- Cache address answers per client, concurrent misses sharing one request, with an optional `store` that keeps them across a page reload or an extension's worker restart ([`c45eea4`](https://github.com/internetdata/sdk-web/commit/c45eea479d2fee2f3fec74dcf54a33f1ef65abfc))
- Sign a person in with the OAuth authorization code flow at internetdata.io: `authorizationUrl`, `exchangeAuthorizationCode`, `exchangeRefreshToken`, `revoke`, `metadata`, and PKCE from Web Crypto with `createPkce` and `pkceChallenge` ([`c45eea4`](https://github.com/internetdata/sdk-web/commit/c45eea479d2fee2f3fec74dcf54a33f1ef65abfc))
- ES modules with types and nothing of Node.js, from npm or from jsDelivr in a module script ([`c45eea4`](https://github.com/internetdata/sdk-web/commit/c45eea479d2fee2f3fec74dcf54a33f1ef65abfc))
