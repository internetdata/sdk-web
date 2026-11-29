// The eight flags, `asn.type`, `company` and `abuse` are optional in the public types, as the answer
// leaves them out: reading one as a plain boolean, string or object is a compile error, so a program
// cannot take an absent member for false, an empty string or an empty object.

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import ts from 'typescript';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PROGRAM = `${ROOT}held-types-check.ts`;

// Each assignment is a compile error while the member is optional; a `@ts-expect-error` over one that
// compiles is itself an error, so a member typed as present again fails this test.
const SOURCE = `
import type { Asn, DomainHost, LookupResponse, Result } from './dist/index.js';

export function held(r: Result, raw: LookupResponse, asn: Asn, host: DomainHost): void {
    // @ts-expect-error absent from the basics
    const carrier: boolean = r.isCarrier;
    // @ts-expect-error absent from the basics
    const rawCarrier: boolean = raw.is_carrier;
    // @ts-expect-error absent from the basics
    const bittorrent: boolean = r.isBittorrent;
    // @ts-expect-error absent from the basics
    const dns: boolean = raw.is_dns_resolver;
    // @ts-expect-error absent from the basics
    const type: string = asn.type;
    // @ts-expect-error absent from the basics
    const hostType: string = host.asn.type;
    // @ts-expect-error absent from the basics
    const resultType: string = r.asn.type;
    // @ts-expect-error absent from the basics
    const company: string = r.company.name;
    // @ts-expect-error absent from the basics
    const rawCompany: string = raw.company.name;
    // @ts-expect-error absent from the basics
    const abuse: string = r.abuse.email;
    // @ts-expect-error absent from the basics
    const rawAbuse: string = raw.abuse.email;
    const present: (boolean | undefined)[] = [r.isCarrier, r.isSatellite, r.isSsh, r.isSmtp, r.isWeb,
        r.isDnsResolver, r.isBittorrent, r.isBot, raw.is_carrier, raw.is_bot];
    const read: (string | undefined)[] = [asn.type, r.company?.name, r.abuse?.email, raw.company?.domain];
    void [carrier, rawCarrier, bittorrent, dns, type, hostType, resultType, company, rawCompany, abuse, rawAbuse,
        present, read];
}

// \`trialExpired\` is gone from every answer, and the error carries the answer as its result.
export function gone(r: Result): void {
    // @ts-expect-error removed with the API's trial_expired
    void r.trialExpired;
}
`;

test('the members an answer may leave out are optional in the public types', () => {
    const options = {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
        strict: true, noEmit: true, skipLibCheck: true, types: [], lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    };
    const host = ts.createCompilerHost(options);
    const read = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...rest) => (
        name === PROGRAM ? ts.createSourceFile(name, SOURCE, ts.ScriptTarget.ES2022) : read(name, ...rest)
    );
    const file = host.fileExists.bind(host);
    host.fileExists = (name) => name === PROGRAM || file(name);

    const program = ts.createProgram([PROGRAM], options, host);
    const errors = ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    assert.deepEqual(errors, []);
});
