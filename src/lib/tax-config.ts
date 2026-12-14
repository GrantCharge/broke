// Australia and Thailand tax and money rules, in one dated place.
// A human updates this file. Each value has the date it was last checked and a source link.
// General information only, not tax advice. The app shows NOT_TAX_ADVICE wherever it shows these numbers.
// No "@/" imports, so tests run with plain node.

export const NOT_TAX_ADVICE = "General information, not tax advice. Rules change. Check with a registered tax agent before you act.";

type Sourced<T> = { value: T; checked: string; source: string; note?: string };

export const AU = {
  // The Australian income year runs 1 July to 30 June.
  taxYearStart: { value: "07-01", checked: "2026-12-14", source: "https://www.ato.gov.au/individuals-and-families/your-tax-return/before-you-prepare-your-tax-return/preparing-your-tax-return" } as Sourced<string>,
  // Self-lodgers file by 31 October. A registered tax agent can file later.
  returnDue: { value: "10-31", checked: "2026-12-14", source: "https://www.ato.gov.au/individuals-and-families/your-tax-return/before-you-prepare-your-tax-return/preparing-your-tax-return" } as Sourced<string>,
  residencyTest: {
    value: "Resident or foreign resident, by the ATO residency tests.",
    checked: "2026-12-14",
    source: "https://www.ato.gov.au/individuals-and-families/coming-to-australia-or-going-overseas/your-tax-residency",
  } as Sourced<string>,
  // Super contribution caps for the 2026-27 income year, in AUD.
  superCaps: {
    value: { concessional: 32500, afterTax: 130000 },
    checked: "2026-12-14",
    source: "https://www.ato.gov.au/tax-rates-and-codes/key-superannuation-rates-and-thresholds/contributions-caps",
  } as Sourced<{ concessional: number; afterTax: number }>,
};

export const TH = {
  // The Thai tax year is the calendar year.
  taxYearStart: { value: "01-01", checked: "2026-12-14", source: "https://www.rd.go.th/english/6045.html" } as Sourced<string>,
  // 180 days or more in Thailand in a calendar year makes a person a Thai tax resident (Revenue Code section 41).
  residentDays: { value: 180, checked: "2026-12-14", source: "https://www.rd.go.th/english/37749.html" } as Sourced<number>,
  // The personal income tax return (PND 90 or PND 91) is due 31 March for the year before.
  returnDue: { value: "03-31", checked: "2026-12-14", source: "https://www.rd.go.th/english/6045.html" } as Sourced<string>,
  remittanceRule: {
    value: "Thai order Por. 161/2566. The proposed exemption is still a draft as of October 2026.",
    checked: "2026-12-14",
    source: "https://rd.go.th/fileadmin/user_upload/kormor/newlaw/dn161A.pdf",
    note: "Foreign income brought into Thailand from 1 January 2024 can be taxed in the year it comes in. Income earned before 2024 is excluded (Por. 162/2566). The source covers the order, not the draft exemption.",
  } as Sourced<string>,
};
