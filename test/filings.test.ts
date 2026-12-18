import { describe, expect, it } from 'vitest';
import { SecFilings, parseForm4 } from '../src/adapters/fundamentals/sec-filings';
import { ProviderError } from '../src/ports/errors';

/** Formulario 4 sintético con la forma del de la SEC (esquema X0508). */
const FORM4 = `<?xml version="1.0"?>
<ownershipDocument>
  <schemaVersion>X0508</schemaVersion>
  <documentType>4</documentType>
  <aff10b5One>1</aff10b5One>
  <reportingOwner>
    <reportingOwnerId><rptOwnerCik>0001234567</rptOwnerCik><rptOwnerName>Pérez Juan &amp; Cía</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship><isDirector>0</isDirector><isOfficer>1</isOfficer><officerTitle>EVP, Chief
      Financial Officer</officerTitle></reportingOwnerRelationship>
  </reportingOwner>
  <nonDerivativeTable>
    <nonDerivativeTransaction>
      <securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-10-13</value></transactionDate>
      <transactionCoding><transactionFormType>4</transactionFormType><transactionCode>S</transactionCode></transactionCoding>
      <transactionAmounts>
        <transactionShares><value>3387</value></transactionShares>
        <transactionPricePerShare><value>544.8001</value><footnoteId id="F1"/></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode>
      </transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>559314.427</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature>
    </nonDerivativeTransaction>
    <nonDerivativeTransaction>
      <securityTitle><value>Common Stock</value></securityTitle>
      <transactionDate><value>2026-10-14-05:00</value></transactionDate>
      <transactionCoding><transactionFormType>4</transactionFormType><transactionCode>G</transactionCode></transactionCoding>
      <transactionAmounts>
        <transactionShares><value>1,000</value></transactionShares>
        <transactionPricePerShare><footnoteId id="F2"/></transactionPricePerShare>
        <transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode>
      </transactionAmounts>
      <postTransactionAmounts><sharesOwnedFollowingTransaction><value>2000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
      <ownershipNature><directOrIndirectOwnership><value>I</value></directOrIndirectOwnership><natureOfOwnership><value>By Trust</value></natureOfOwnership></ownershipNature>
    </nonDerivativeTransaction>
    <nonDerivativeHolding><securityTitle><value>Common Stock</value></securityTitle></nonDerivativeHolding>
  </nonDerivativeTable>
  <derivativeTable><derivativeTransaction><transactionCoding><transactionCode>M</transactionCode></transactionCoding></derivativeTransaction></derivativeTable>
</ownershipDocument>`;
const REF = { accession: '0000789019-26-000226', filed: '2026-10-15' };

describe('formulario 4 (XML de la SEC)', () => {
  it('lee dueño, cargo, casilla 10b5-1 y la tabla de acciones no derivadas', () => {
    const f = parseForm4(FORM4, REF);
    expect(f).toMatchObject({ accession: REF.accession, filed: REF.filed, ownerCik: '1234567', ownerName: 'Pérez Juan & Cía', title: 'EVP, Chief Financial Officer', plan10b5: true });
    expect(f.transactions).toEqual([
      { date: '2026-10-13', code: 'S', shares: 3387, price: 544.8001, acquired: false, ownedAfter: 559314.427, holding: 'D' },
      { date: '2026-10-14', code: 'G', shares: 1000, price: null, acquired: true, ownedAfter: 2000, holding: 'I:By Trust' },
    ]);
  });

  it('cargo: director o accionista del 10 % si no es ejecutivo; sin plan si la casilla no está', () => {
    const director = FORM4.replace(/<officerTitle>[\s\S]*?<\/officerTitle>/, '').replace('<isDirector>0</isDirector>', '<isDirector>true</isDirector>').replace('<aff10b5One>1</aff10b5One>', '');
    const f = parseForm4(director, REF);
    expect(f.title).toBe('Director');
    expect(f.plan10b5).toBe(false);
    const big = director.replace('<isDirector>true</isDirector>', '<isTenPercentOwner>1</isTenPercentOwner>');
    expect(parseForm4(big, REF).title).toBe('Accionista del 10 %');
  });

  it('documento raro: error explícito (no se descarta en silencio)', () => {
    expect(() => parseForm4('<html>no</html>', REF)).toThrow(ProviderError);
    expect(() => parseForm4(FORM4.replace('<value>3387</value>', '<value>muchas</value>'), REF)).toThrow(/no es un número/);
    expect(() => parseForm4(FORM4.replace('<transactionCode>S</transactionCode>', ''), REF)).toThrow(/forma inesperada/);
    expect(() => parseForm4(FORM4.replace('<rptOwnerName>Pérez Juan &amp; Cía</rptOwnerName>', ''), REF)).toThrow(/forma inesperada/);
  });
});

describe('listado de presentaciones de la SEC', () => {
  const submissions = (files: unknown[] = []) => ({
    filings: {
      recent: {
        accessionNumber: ['0000789019-26-000292', '0001193125-26-177209'],
        filingDate: ['2026-12-15', '2026-11-05'],
        form: ['4', '8-K'],
        items: ['', '5.02,9.01'],
        primaryDocument: ['xslF345X06/form4.xml', 'd177209d8k.htm'],
      },
      files,
    },
  });
  function client(body: unknown) {
    const calls: { url: string; ua: string | null }[] = [];
    const sleeps: number[] = [];
    const sec = new SecFilings({
      userAgent: ' Nombre mail@example.com ',
      fetchFn: async (url, init) => (calls.push({ url, ua: new Headers(init?.headers).get('user-agent') }), new Response(typeof body === 'string' ? body : JSON.stringify(body))),
      sleep: async (ms) => void sleeps.push(ms),
      minIntervalMs: 10_000,
    });
    return { sec, calls, sleeps };
  }

  it('baja el listado con User-Agent y separa los ítems de los 8-K', async () => {
    const { sec, calls } = client(submissions());
    const out = await sec.list('789019');
    expect(calls[0]).toEqual({ url: 'https://data.sec.gov/submissions/CIK0000789019.json', ua: 'Nombre mail@example.com' });
    expect(out.filings[1]).toEqual({ accession: '0001193125-26-177209', filed: '2026-11-05', form: '8-K', items: ['5.02', '9.01'], primaryDocument: 'd177209d8k.htm' });
    expect(out.filings[0]?.items).toEqual([]);
    // sin archivos de presentaciones viejas: el listado está completo
    expect(out.coversFrom).toBe('0000-01-01');
  });

  it('con presentaciones viejas en otros archivos: dice desde cuándo cubre', async () => {
    const { sec } = client(submissions([{ name: 'CIK0000789019-submissions-001.json' }]));
    expect((await sec.list('789019')).coversFrom).toBe('2026-11-05');
  });

  it('forma rara o listas desparejas: error explícito', async () => {
    await expect(client({ x: 1 }).sec.list('1')).rejects.toThrow(/forma inesperada/);
    const bad = submissions();
    bad.filings.recent.form.pop();
    await expect(client(bad).sec.list('1')).rejects.toThrow(/desparejo/);
  });

  it('URL de los documentos: el formulario 4 sin el prefijo de estilo; nombres raros, error', () => {
    const { sec } = client({});
    expect(sec.documentUrl('0000789019', { accession: '0000789019-26-000292', filed: '2026-12-15', form: '4', items: [], primaryDocument: 'xslF345X06/form4.xml' })).toBe(
      'https://www.sec.gov/Archives/edgar/data/789019/000078901926000292/form4.xml',
    );
    expect(sec.documentUrl('789019', { accession: '0001193125-26-177209', filed: '2026-11-05', form: '8-K', items: ['5.02'], primaryDocument: 'd177209d8k.htm' })).toBe(
      'https://www.sec.gov/Archives/edgar/data/789019/000119312526177209/d177209d8k.htm',
    );
    expect(() => sec.documentUrl('1', { accession: '0000000001-26-000001', filed: '2026-01-01', form: '8-K', items: [], primaryDocument: '../x"><script>' })).toThrow();
    // solo el formulario 4 pierde la carpeta (es la del estilo); en otro documento sería un enlace equivocado: error
    expect(() => sec.documentUrl('1', { accession: '0000000001-26-000001', filed: '2026-01-01', form: '8-K', items: [], primaryDocument: 'xsl/doc.htm' })).toThrow(/nombre inesperado/);
  });

  it('espera entre pedidos (límite de la SEC) y lee el formulario 4', async () => {
    const { sec, calls, sleeps } = client(FORM4);
    const ref = { accession: '0000789019-26-000226', filed: '2026-10-15', form: '4', items: [], primaryDocument: 'xslF345X06/form4.xml' };
    await sec.insiderFiling('789019', ref);
    await sec.insiderFiling('789019', ref);
    expect(calls.map((c) => c.url)).toEqual([
      'https://www.sec.gov/Archives/edgar/data/789019/000078901926000226/form4.xml',
      'https://www.sec.gov/Archives/edgar/data/789019/000078901926000226/form4.xml',
    ]);
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThan(9000);
  });

  it('sin User-Agent: error', () => {
    expect(() => new SecFilings({ userAgent: ' ' })).toThrow(ProviderError);
  });
});
