// Treningskamper samme kveld mot samme klubb hører sammen: tre lag møter
// Store Bergan på onsdag. Ingen egen tabell: kampene finner hverandre på
// dato og motstanderklubb, så kamper som alt ligger inne blir med uten at
// noe flyttes.
import { opponentOf, teamColorsForMatch, teamLabel, teamSlugs } from './matchMeta'
import { clubNameFromTeam } from './klubblogo'
import { registerReset } from '../stores/dataReset'

// Det vi alt vet om kampene samme kveld, så et bytte mellom dem tegner banen
// med én gang i stedet for å laste: oppstillingen per kamp (null = ingen
// lagret), og hvilke sesonger frafallet er hentet for.
export const kveldLager = { sesjoner: new Map(), fravaer: new Set() }
registerReset(() => { kveldLager.sesjoner.clear(); kveldLager.fravaer.clear() })

const klubb = m => clubNameFromTeam(opponentOf(m)).toLowerCase().trim()
const tid = m => (m.match_time || '').slice(0, 5) || '99:99'

// Lagnavnet vårt i kampen: «A», «B». Tom streng når laget ikke kjennes igjen.
export function lagIKamp(m) {
  return teamLabel(teamColorsForMatch(m)[0]) || ''
}

// Lagets plass i rekka (A, B, C), så kampene står i samme rekkefølge som lagene.
function plass(m) {
  const i = teamSlugs(m.season_id).indexOf(teamColorsForMatch(m)[0])
  return i < 0 ? 99 : i
}

// Alle treningskampene denne kvelden, kampen selv medregnet, i rekkefølge:
// klokkeslett først, så lagenes rekkefølge. Tom liste for alt som ikke er treningskamp.
export function kampeneSammeKveld(kamp, alle) {
  if (!kamp || kamp.kind !== 'treningskamp' || !kamp.match_date) return []
  const mot = klubb(kamp)
  if (!mot) return []
  return (alle || [])
    .filter(m => m.kind === 'treningskamp' && m.season_id === kamp.season_id &&
      m.match_date === kamp.match_date && klubb(m) === mot)
    .sort((a, b) => tid(a).localeCompare(tid(b)) || plass(a) - plass(b) || (a.id < b.id ? -1 : 1))
}

// ── Tavla: hvem spiller hvor, på tvers av kveldens lag ──────────────────────
// tilstand: { [kampId]: { plasser: { slotId: spillerId }, tropp: [spillerId] } }
// Et sted er { kamp, slot } (en plass på banen) eller { kamp, benk: spillerId }.
// Funksjonene endrer ikke det de får inn.
const kopi = t => Object.fromEntries(Object.entries(t).map(([id, k]) => [id, { plasser: { ...k.plasser }, tropp: [...k.tropp] }]))
function avBanen(k, id) {
  for (const [slot, hvem] of Object.entries(k.plasser)) if (hvem === id) delete k.plasser[slot]
}
function utAv(k, id) {
  avBanen(k, id)
  k.tropp = k.tropp.filter(x => x !== id)
}
export const hvemStar = (t, x) => (x.slot ? t[x.kamp]?.plasser[x.slot] || null : x.benk || null)

// To steder bytter innhold. To på banen bytter plass, en fra benken går inn
// for en på banen, og mellom to lag bytter spillerne lag. Er det ene stedet
// en ledig plass, flytter spilleren dit.
export function flytt(tilstand, a, b) {
  const pa = hvemStar(tilstand, a)
  const pb = hvemStar(tilstand, b)
  if ((!pa && !pb) || pa === pb) return tilstand
  const t = kopi(tilstand)
  const annetLag = a.kamp !== b.kamp
  const los = (x, id) => {
    if (!id) return
    if (annetLag) utAv(t[x.kamp], id)
    else if (x.slot) delete t[x.kamp].plasser[x.slot]
  }
  const sett = (x, id) => {
    if (!id) return
    const k = t[x.kamp]
    avBanen(k, id)
    if (x.slot) k.plasser[x.slot] = id
    if (!k.tropp.includes(id)) k.tropp.push(id)
  }
  los(a, pa); los(b, pb)
  sett(b, pa); sett(a, pb)
  return t
}

// Ut av én kamp. Plassen står ledig etterpå.
export function taUt(tilstand, kamp, id) {
  const t = kopi(tilstand)
  utAv(t[kamp], id)
  return t
}

// Inn i én kamp, på en bestemt plass eller på benken. Rører ikke andre kamper:
// en spiller kan spille for to lag samme kveld.
export function leggTil(tilstand, kamp, id, slot = null) {
  const t = kopi(tilstand)
  const k = t[kamp]
  if (slot) { avBanen(k, id); k.plasser[slot] = id }
  if (!k.tropp.includes(id)) k.tropp.push(id)
  return t
}
