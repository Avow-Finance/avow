/**
 * Every country a business can name, as its ISO 3166-1 alpha-2 code, in order. It's the 249 codes
 * ISO assigns, with `XK`, which browsers and payment systems use for Kosovo though ISO has assigned
 * it none. Two capital letters can also spell a union, such as `EU`, a code ISO only reserves, such as
 * `UK`, or nothing, such as `ZZ`, and none of those is here. The codes were checked one for one on
 * 26 December 2026 against `iso3166.tab` in IANA's time zone database, which copies ISO 3166-1.
 *
 * Whatever takes a country for a new business holds it to this list. Whatever reads one back holds
 * it to `COUNTRY_CODE` alone, so a business registered before the list, and an approval kept from
 * then, still read.
 */
export const COUNTRIES: readonly string[] = Object.freeze(
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(
    ' ',
  ),
)

const KNOWN: ReadonlySet<string> = new Set(COUNTRIES)

/** Whether a value is the code of a country on the list, in upper case. */
export const isCountry = (v: unknown): v is string => typeof v === 'string' && KNOWN.has(v)

/** What a country has to be, in words an agent or a person can act on. */
export const COUNTRY_RULE =
  'two capital letters that name a country, such as JP, or GB for the United Kingdom'
