<script setup>
import Ikon from '../components/Ikon.vue'
import BackLink from '../components/BackLink.vue'
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMatches } from '../composables/useMatches'
import { useFeatures } from '../composables/useFeatures'
import { useExpenses } from '../composables/useExpenses'
import { useCoaches } from '../composables/useCoaches'
import { useReferees } from '../composables/useReferees'
import { usePlayers } from '../composables/usePlayers'
import { usePlayerSeasonTeams } from '../composables/usePlayerSeasonTeams'
import { useMatchGoals } from '../composables/useMatchGoals'
import { useMatchMode } from '../composables/useMatchMode'
import { useSeasons } from '../composables/useSeasons'
import { useAuth } from '../stores/auth'
import { useToast } from '../composables/useToast'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import Sheet from '../components/Sheet.vue'
import Skeleton from '../components/Skeleton.vue'
import { kveldLager, kampeneSammeKveld } from '../lib/kveld'
import DisclosureSection from '../components/DisclosureSection.vue'
import MatchPlayingTime from '../components/MatchPlayingTime.vue'
import TeamCrest from '../components/TeamCrest.vue'
import { useKlubbmerke } from '../composables/useKlubbmerke'
import { relativeDateLabel, isPast, trimAbbrevDots } from '../lib/dateLabels'
import { matchCta, harOppstilling } from '../lib/matchCta'
import LagBane from '../components/LagBane.vue'
import { useOppstilling } from '../composables/useOppstilling'
import { PLAYERS_ON_PITCH_OPTIONS, formationFor } from '../lib/formations'
import { plasserLag } from '../lib/oppstilling'
import { positionForSlot, positionLabel, fitsPosition } from '../lib/playerPositions'
import { teamSlugFromName, teamSlugs, teamColorsForMatch, isHomeMatch as computeIsHomeMatch, isPlayed, teamLabel, isOurs } from '../lib/matchMeta'
import { formatPhone, phoneE164, parsePhone } from '../lib/phone'
import { meldEvent } from '../lib/sporing'
import { lanegrense } from '../lib/lanegrense'
import { ageClass, spillformFraKamper } from '../lib/fiks'
import { dommersats } from '../lib/dommersats'
import { useSeasonTeams } from '../composables/useSeasonTeams'

const route = useRoute()
const router = useRouter()
const { matches, matchPlayers, hentEnKamp, ensureMatches, updateMatch, setMatchCoaches, getCoachesForMatch, setMatchPlayers, fetchMatchPlayers, getPlayersForMatch, fetchMatchAbsences, fetchSeasonAbsences, getAbsencesForMatch, toggleAbsence, settFravaer, deleteMatch } = useMatches()
const { expenses, registerExpense, getExpenseForMatch, removeExpense } = useExpenses()
const { coaches, fetchCoaches } = useCoaches()
const { referees, fetchReferees, getRefereeByName, addReferee, updateReferee } = useReferees()
const { players, fetchPlayers, addPlayer, getPlayerById } = usePlayers()
const { fetchPlayerSeasonTeams, isLoanEligible, teamForSeason } = usePlayerSeasonTeams()
const { seasonTeams, teamsForSeason, seasonTeam } = useSeasonTeams()
// Laget spilleren var på i kampens sesong. players.primary_team er laget NÅ;
// en kamp fra i fjor skal ha fjorårets tropp.
const lagAv = p => teamForSeason(p, match.value?.season_id)
const { goals: allGoals, fetchMatchGoals, addGoal, removeGoal } = useMatchGoals()
const { session: mmSession, stints: mmStintsAll, statusByMatch, oppstillingFor, oppstillingAv, lagreOppstilling, fetchSession: fetchMmSession, fetchStints: fetchMmStints } = useMatchMode()
const { seasons, ensureSeasons } = useSeasons()
const { coach: currentCoach, activeCohort } = useAuth()
const { usesReferees } = useFeatures()
const { show: showToast } = useToast()
const { merkeFor } = useKlubbmerke()

// Try cache first — instant render when arriving from Dashboard.
// Skeleton only on direct-URL load when matches haven't been fetched yet.
const cachedMatch = matches.value.find(m => m.id === route.params.id)
const match = ref(cachedMatch || null)
// Treningskamper har ikke lånespillere: en spiller er med i kampen eller ikke.
const erTreningskamp = computed(() => match.value?.kind === 'treningskamp')
// De som er med i kampen: laget minus de som står over, pluss de som er hentet inn.
const troppAntall = computed(() => availableCount.value + selectedLanespillere.value.length)
const loading = ref(!cachedMatch)
const matchCoachIds = ref([])
const matchPlayerIds = ref([])
const matchAbsenceIds = ref([])
const showDeleteDialog = ref(false)
const showMatchMenu = ref(false)
const customReferee = ref(false)
const showRefereePicker = ref(false)
const showPayerPicker = ref(false)
const refereeInput = ref('')
const newPhone = ref('')
const homeScoreInput = ref('')
const awayScoreInput = ref('')
const showEditDateTime = ref(false)
const editDateInput = ref('')
const editTimeInput = ref('')

// Alle seksjoner starter lukket, hver gang. Sida gjettet før hva du kom for
// og åpnet én av fire ting ut fra dommer, utlegg, dato og resultat — samme
// trykk ga en ny side hver gang. Nå er det lukkede radene som forteller
// hvordan det står, og du åpner det du vil.
const open = ref({
  logistics: false,  // Dommer + Hvem la ut
  team: false,       // Lånespillere + Trenere
  summary: false,    // Resultat + Scorere — bare når det er jobben, eller du redigerer
  report: false,     // Kampreferat — bare når det finnes, eller du skriver
  playtime: false    // Spilletid — kun når kampen er kjørt i match mode
})

// Har kampen vært i match mode? Uten stints er det ingen spilletid å vise,
// og seksjonen skal ikke stå der som en tom lovnad. Første gjetning kommer
// fra hurtiglageret, så raden står der i første bilde og ikke skyver sida
// ned når hentingen er ferdig.
const hasPlayingTime = ref(
  mmStintsAll.value.some(s => s.match_id === route.params.id) ||
  ['running', 'paused', 'finished'].includes(statusByMatch.value[route.params.id])
)

// Scorer sheet state — tap-to-increment-flow
const showScorerSheet = ref(false)
const lastTappedPlayerId = ref('')   // siste tappet spiller — fjern-knapp i bunn refererer til denne
const showNewPlayerForm = ref(false)
const newPlayerName = ref('')
const newPlayerTeam = ref('')

// Kampreferat — eksplisitt Lagre-knapp + read/edit-modus
const reportInput = ref('')
const reportSavedAt = ref(null)
const isEditingReport = ref(false)
// En spilt kamp åpnes for å leses. Tallfeltene ligger bak «Legg inn
// resultat», menyen eller trykk på resultatet i toppen — aldri framme av seg
// selv.
const editingResult = ref(false)
const played = computed(() => isPlayed(match.value))
const showResultSection = computed(() => !isLocked.value && editingResult.value)
// Lukkes raden i headeren, er redigeringen ferdig. Ellers ble den stående som
// en tom rad med «Mangler».
watch(() => open.value.summary, v => { if (!v) editingResult.value = false })

// Kampsida skal stå ferdig i samme trykk. Kommer du fra lista, ligger kampen,
// troppen, frafallet og trenerne allerede i hurtiglageret: sida tegnes og
// seksjonene åpnes fra det med en gang. Så hentes alt på nytt i ÉN runde.
// Før var det sju runder etter hverandre (~1 s med vanlig mobilnett), og
// seksjonene åpnet seg først til slutt, så sida hoppet.
function fraKamp(m) {
  refereeInput.value = m.referee || ''
  homeScoreInput.value = m.home_score ?? ''
  awayScoreInput.value = m.away_score ?? ''
  reportInput.value = m.report || ''
  // Feltet står ikke framme før noen vil skrive. Få skriver referat, og
  // et tomt tekstfelt på hver spilte kamp var det mest plasskrevende på sida.
  isEditingReport.value = false
}

// Trenere, tropp og frafall for kampen, slik de ligger i lageret nå.
function lesTropp(id) {
  matchCoachIds.value = getCoachesForMatch(id)
  matchPlayerIds.value = getPlayersForMatch(id)
  matchAbsenceIds.value = getAbsencesForMatch(id)
}

// Tegner sida på nytt fra lageret etter en henting. `alene` er kampen hentet
// for seg selv (direkte lenke), til sesongens kamper er på plass.
function oppdater(id, alene = null) {
  const forrige = match.value
  match.value = matches.value.find(m => m.id === id) || alene || match.value
  if (!match.value) return
  lesTropp(id)
  // Feltene fylles på nytt bare hvis kampen faktisk er endret siden sist,
  // så det du rakk å skrive de første millisekundene ikke blir borte.
  const endret = !forrige || ['referee', 'home_score', 'away_score', 'report']
    .some(k => forrige[k] !== match.value[k])
  if (endret) fraKamp(match.value)
  // Show custom input if current referee is not in known list
  if (match.value.referee && !referees.value.some(r => r.name === match.value.referee) && !isLocked.value) {
    customReferee.value = true
  }
}

onMounted(async () => {
  const id = route.params.id
  // Lagets faste plasser, for laget slik appen plasserer det. Venter ikke:
  // sida står uten, og huskes de fra sist, står de i første bilde.
  hentLagOppstilling().catch(() => {})
  if (match.value) {
    lesTropp(id)
    fraKamp(match.value)
  }

  const kjentSesong = match.value?.season_id || null
  // Sesongens kamper kommer med trenere, tropp og utlegg i én rundtur, og er
  // de hentet for under 30 s siden (fra lista), gjenbrukes de. Det som bare
  // hører denne kampen til — mål, sesjon, perioder — hentes alltid.
  // Uten kampen i lageret (direkte lenke) hentes den alene, med sin tropp og
  // sitt frafall, i samme runde.
  // De to svarene som brukes, står først. Plassene ble talt før, og da et kall
  // ble fjernet fra lista (bfc594b), fikk spilletida sesjonen: raden
  // «Spilletid» forsvant fra hver spilte kamp så snart sida var hentet.
  const [alene, mmStints] = await Promise.all([
    kjentSesong ? null : hentEnKamp(id),
    fetchMmStints(id),
    Promise.all([ensureSeasons(), fetchCoaches(), fetchReferees(), fetchPlayers(), fetchPlayerSeasonTeams(), kjentSesong ? fetchSeasonAbsences(kjentSesong) : fetchMatchAbsences(id)]),
    // Sesongens kamper: grunnlag for ekstra-kamp-tall og konflikt-/uke-sjekk,
    // og de gir også en fersk utgave av denne kampen.
    kjentSesong ? ensureMatches(kjentSesong) : null,
    fetchMatchGoals(id),
    fetchMmSession(id)
  ])
  // Kampoppsettet kan tegne banen med én gang når frafallet for sesongen er hentet.
  if (kjentSesong) kveldLager.fravaer.add(kjentSesong)
  oppdater(id, alene)
  if (match.value) hasPlayingTime.value = (mmStints || []).length > 0
  loading.value = false

  // Direkte lenke: sida står nå. Sesongens kamper og frafall (ekstra-kamp-tall,
  // konflikt- og ukesjekk) kommer etterpå, uten skjelett. Før sto skjelettet
  // gjennom begge rundene, ~1,3 s med 0,6 s per kall.
  const sesong = !kjentSesong && alene?.season_id
  if (sesong) {
    await Promise.all([ensureMatches(sesong), fetchSeasonAbsences(sesong)])
    kveldLager.fravaer.add(sesong)
    oppdater(id, alene)
  }
})

const selectedReferee = computed(() => {
  if (!match.value?.referee) return null
  return getRefereeByName(match.value.referee)
})

const isValidNewPhone = computed(() => parsePhone(newPhone.value).length === 8)

watch(() => selectedReferee.value?.id, () => {
  newPhone.value = ''
})

async function saveNewPhone() {
  if (!isValidNewPhone.value || !selectedReferee.value) return
  const result = await updateReferee(selectedReferee.value.id, { phone: newPhone.value })
  if (result) {
    showToast(`Telefon lagret for ${selectedReferee.value.name}`, 'success')
    newPhone.value = ''
  }
}

const vippsMessage = computed(() => {
  if (!match.value?.match_date) return 'Dommerhonorar'
  const d = new Date(match.value.match_date + 'T12:00:00')
  const dateStr = d.toLocaleDateString('nb-NO', { day: 'numeric', month: 'numeric', year: 'numeric' })
  return `Dommerhonorar ${dateStr}`
})

const telHref = computed(() => {
  const p = selectedReferee.value?.phone
  return p ? `tel:${phoneE164(p)}` : ''
})

const smsHref = computed(() => {
  const p = selectedReferee.value?.phone
  return p ? `sms:${phoneE164(p)}` : ''
})

async function openVipps() {
  const p = selectedReferee.value?.phone
  if (!p) return

  // Auto-registrer Vipps-tapper som utlegger hvis ingen er satt fra før.
  // Antagelse: den som åpner Vipps er den som faktisk betaler.
  if (!expense.value && currentCoach.value?.id && match.value && !isLocked.value) {
    await registerExpense(
      match.value.id,
      currentCoach.value.id,
      sats.value
    )
    showToast(`${currentCoach.value.name} satt som utlegger`, 'success')
  }

  try {
    await navigator.clipboard.writeText(phoneE164(p))
    showToast('Telefonnummer kopiert — lim inn i Vipps', 'success')
  } catch {
    // Clipboard may fail silently on old browsers / insecure contexts
  }
  window.location.href = 'vipps://'
}

const expense = computed(() => getExpenseForMatch(route.params.id))

const isHomeMatch = computed(() => computeIsHomeMatch(match.value))

// Avsluttet (settled) sesong = arkivert: kampen er låst for all redigering.
const matchSeason = computed(() => seasons.value.find(s => s.id === match.value?.season_id))
const isLocked = computed(() => matchSeason.value?.status === 'settled')

const teamColors = computed(() => teamColorsForMatch(match.value))

// «Halsen G15-2» skal brekke ved mellomrommet, ikke ved bindestreken.
const hel = navn => String(navn || '').replace(/-/g, '\u2011')

// Kampmodus-sesjonen er én for hele appen. Står den på en annen kamp, sier
// den ingenting om denne — da er statusen fra kamplista det vi vet.
const mmStatus = computed(() => {
  const id = match.value?.id || route.params.id
  if (mmSession.value?.match_id === id) return mmSession.value.status
  return statusByMatch.value[id] || null
})

// Tre faser, og hver fase har ett fast oppsett:
//   før   — kampmodus-knappen, Tropp, Dommer og utlegg
//   live  — bare veien tilbake til klokka
//   etter — resultatet i toppen, så Spilletid, Referat, Tropp
// Hva som er fylt ut endrer aldri rekkefølgen eller hva som står åpent.
const phase = computed(() => {
  if (mmStatus.value === 'running' || mmStatus.value === 'paused') return 'live'
  if (played.value || mmStatus.value === 'finished' || isPast(match.value?.match_date)) return 'etter'
  return 'for'
})

const sectionOrder = computed(() => phase.value === 'etter'
  // Resultatfeltene står øverst når du har valgt å redigere dem.
  ? { summary: 0, playtime: 1, report: 2, team: 3, logistics: 4 }
  : { team: 1, logistics: 2, summary: 3, report: 4, playtime: 5 }
)

const formattedDate = computed(() => relativeDateLabel(match.value?.match_date))

// Midtkolonnen i heroen er smal. «I dag» og «Onsdag» får stå; «Lørdag 28.
// februar» blir «lør 28. feb».
const heroDate = computed(() => {
  const label = formattedDate.value
  if (!match.value?.match_date || label.length <= 12) return label
  const d = new Date(match.value.match_date + 'T12:00:00')
  return trimAbbrevDots(d.toLocaleDateString('nb-NO', { weekday: 'short', day: 'numeric', month: 'short' }))
})

const heroTime = computed(() => {
  const t = (match.value?.match_time || '').slice(0, 5)
  return t && t !== '00:00' ? t : ''
})

// Trykkene på kampsida svarer med en gang: skjermen endres først, lagringen
// går etter. Feiler den, settes det tilbake og treneren får beskjed.
const LAGRING_FEILET = 'Fikk ikke lagret. Prøv igjen.'
const feilet = () => showToast(LAGRING_FEILET, 'error')

async function selectReferee(name) {
  if (isLocked.value) return
  customReferee.value = false
  const m = match.value
  const for_ = m.referee || ''
  const ny = for_ === name ? '' : name
  m.referee = ny
  refereeInput.value = ny
  if (ny) showRefereePicker.value = false
  const ok = await updateMatch(m.id, { referee: ny })
  if (!ok) {
    m.referee = for_
    refereeInput.value = for_
    return feilet()
  }
  showToast(ny ? 'Dommer oppdatert' : 'Dommer fjernet', 'success')
}

function showCustomReferee() {
  customReferee.value = true
  const isKnown = referees.value.some(r => r.name === match.value.referee)
  refereeInput.value = isKnown ? '' : (match.value.referee || '')
  newPhone.value = ''
}

function cancelCustomReferee() {
  customReferee.value = false
  refereeInput.value = match.value.referee || ''
  newPhone.value = ''
}

async function saveCustomReferee() {
  if (isLocked.value) return
  const name = refereeInput.value.trim()
  if (!name) {
    customReferee.value = false
    return
  }
  if (newPhone.value && !isValidNewPhone.value) return

  const phone = newPhone.value
  const existing = referees.value.find(r => r.name === name)
  const m = match.value
  const for_ = m.referee || ''
  // Arket lukkes og navnet står med en gang; dommerregisteret og kampen
  // lagres parallelt etterpå.
  m.referee = name
  customReferee.value = false
  showRefereePicker.value = false
  refereeInput.value = name
  newPhone.value = ''
  const [, ok] = await Promise.all([
    !existing ? addReferee(name, phone) : (phone && !existing.phone ? updateReferee(existing.id, { phone }) : null),
    name !== for_ ? updateMatch(m.id, { referee: name }) : true
  ])
  if (!ok) {
    m.referee = for_
    refereeInput.value = for_
    return feilet()
  }
  showToast('Dommer lagret', 'success')
}

// Utlegget endres lokalt i useExpenses før lagringen, og rulles tilbake der.
async function selectPayer(coachId) {
  if (isLocked.value) return
  if (expense.value?.paid_by === coachId) {
    if (!(await removeExpense(match.value.id))) return feilet()
    showToast('Utlegg fjernet', 'success')
  } else {
    const name = coaches.value.find(c => c.id === coachId)?.name
    showPayerPicker.value = false
    if (!(await registerExpense(match.value.id, coachId, sats.value))) return feilet()
    showToast(`${name} la ut ${sats.value} kr`, 'success')
  }
}

async function toggleCoach(coachId) {
  if (isLocked.value) return
  const current = [...matchCoachIds.value]
  const idx = current.indexOf(coachId)
  if (idx > -1) {
    current.splice(idx, 1)
  } else {
    current.push(coachId)
  }
  const for_ = matchCoachIds.value
  matchCoachIds.value = current
  if (!(await setMatchCoaches(match.value.id, current))) {
    matchCoachIds.value = for_
    return feilet()
  }
  showToast('Trenere oppdatert', 'success')
}

async function togglePlayer(playerId) {
  if (isLocked.value) return
  const current = [...matchPlayerIds.value]
  const idx = current.indexOf(playerId)
  if (idx > -1) {
    current.splice(idx, 1)
  } else {
    current.push(playerId)
  }
  const for_ = matchPlayerIds.value
  matchPlayerIds.value = current
  if (!(await setMatchPlayers(match.value.id, current))) {
    matchPlayerIds.value = for_
    return feilet()
  }
  meldEvent('laguttak_endret', { type: 'hospitant', antall: current.length })
  showToast(erTreningskamp.value ? 'Troppen er oppdatert' : 'Lånespillere oppdatert', 'success')
}

// ─── Laget: basistropp for kampens Halsen-lag, med frafall ────────────────────
// Spillere med primary_team ∈ kampens lagfarger utgjør laget. Frafall (absences)
// tar dem ut av kamptroppen uten å slette dem.
const teamSquad = computed(() => {
  const colors = teamColors.value
  return players.value
    .filter(p => lagAv(p) && colors.includes(lagAv(p)))
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'no'))
})
const availableCount = computed(() =>
  teamSquad.value.filter(p => !matchAbsenceIds.value.includes(p.id)).length
)

async function handleToggleAbsence(playerId) {
  if (isLocked.value) return
  const for_ = matchAbsenceIds.value
  const meldt = !for_.includes(playerId)
  matchAbsenceIds.value = meldt ? [...for_, playerId] : for_.filter(id => id !== playerId)
  const { ok } = await toggleAbsence(match.value.id, playerId)
  if (!ok) {
    matchAbsenceIds.value = for_
    return feilet()
  }
  meldEvent('laguttak_endret', { type: 'frafall', meldt })
}

// ─── Ekstra-kamper per spiller (rettferdighetshint på lånespillere) ────────────
const playedMatchIds = computed(() => {
  const ids = new Set()
  for (const m of matches.value) if (isPlayed(m)) ids.add(m.id)
  return ids
})
const extraCountByPlayer = computed(() => {
  const counts = {}
  for (const mp of matchPlayers.value) {
    if (playedMatchIds.value.has(mp.match_id)) {
      counts[mp.player_id] = (counts[mp.player_id] || 0) + 1
    }
  }
  return counts
})
function extraCount(playerId) {
  return extraCountByPlayer.value[playerId] || 0
}

// Spillere som allerede er lånt ut i en ANNEN kamp samme uke — skal ikke
// anbefales på nytt (sprer ekstra-kamper i stedet for å belaste de samme).
function mondayOf(dateStr) {
  const d = new Date(dateStr + 'T12:00:00')
  const day = (d.getDay() + 6) % 7 // 0 = mandag
  d.setDate(d.getDate() - day)
  return d.toISOString().slice(0, 10)
}
const loanedElsewhereThisWeek = computed(() => {
  const out = new Set()
  const date = match.value?.match_date
  if (!date) return out
  const wk = mondayOf(date)
  for (const mp of matchPlayers.value) {
    if (mp.match_id === match.value.id) continue
    const m = matches.value.find(x => x.id === mp.match_id)
    if (m?.match_date && mondayOf(m.match_date) === wk) out.add(mp.player_id)
  }
  return out
})

// ─── Lånegrensa (BR § 2-12, 13–19 år) ──────────────────────────────────────
// Et lavere rangert lag kan bruke et begrenset antall spillere som var med i
// siste obligatoriske kamp til laget over. Regelen og rangen bor i
// lib/lanegrense; her kobles den til troppene slik de står i basen.
function troppFor(m, slug) {
  const ut = new Set(getAbsencesForMatch(m.id))
  const ids = new Set()
  for (const p of players.value) {
    if (teamForSeason(p, m.season_id) === slug && !ut.has(p.id)) ids.add(p.id)
  }
  for (const mp of matchPlayers.value) if (mp.match_id === m.id) ids.add(mp.player_id)
  return ids
}
function spillformFor(slug) {
  const egne = matches.value.filter(m => teamColorsForMatch(m).includes(slug))
  return spillformFraKamper(egne) || activeCohort.value?.players_on_pitch || null
}
const grense = computed(() => {
  const m = match.value
  if (!m || teamColors.value.length !== 1) return null
  return lanegrense(m, teamColors.value[0], {
    teams: teamsForSeason(m.season_id),
    matches: matches.value,
    alder: ageClass(activeCohort.value?.birth_year, Number(m.match_date.slice(0, 4))),
    lagForKamp: teamColorsForMatch,
    troppFor,
    spillformFor,
  })
})
const giverNavn = computed(() => (grense.value?.fra || []).map(f => teamLabel(f.slug)).join(' og '))
// Hvem i dagens tropp som var med i giverlagets forrige kamp.
function medSist(playerId) {
  return !!grense.value?.spillere.has(playerId)
}
// Blant lånespillerne fra laget over er det unntaket som er verdt å se:
// de som ikke var med sist, og derfor ikke teller mot grensa.
function tellerIkke(p) {
  if (!grense.value || medSist(p.id)) return false
  return grense.value.fra.some(f => f.slug === lagAv(p))
}
const brukteFraGiver = computed(() => {
  if (!grense.value) return 0
  const ut = new Set(matchAbsenceIds.value)
  const tropp = new Set([...teamSquad.value.filter(p => !ut.has(p.id)).map(p => p.id), ...matchPlayerIds.value])
  let n = 0
  for (const id of tropp) if (grense.value.spillere.has(id)) n++
  return n
})
const overGrensa = computed(() => !!grense.value && brukteFraGiver.value > grense.value.grense)
const grenseKamp = computed(() => {
  const f = grense.value?.fra?.[0]
  if (!f) return ''
  const d = new Date(f.kamp.match_date + 'T12:00:00')
  const dato = trimAbbrevDots(d.toLocaleDateString('nb-NO', { day: 'numeric', month: 'short' }))
  const mot = isOurs(f.kamp.home_team) ? f.kamp.away_team : f.kamp.home_team
  return mot ? `mot ${mot} ${dato}` : dato
})

// Lånespillere i tre grupper: Valgt (allerede på kampen), Anbefalt (egnet,
// uten konflikt, ikke allerede lånt denne uka — færrest ekstra først), Andre.
const selectedLoans = computed(() =>
  availablePlayers.value.filter(p => matchPlayerIds.value.includes(p.id))
)
const recommendedLoans = computed(() =>
  availablePlayers.value
    .filter(p =>
      !matchPlayerIds.value.includes(p.id) &&
      // Kampens egen sesong, ikke aktiv sesong — gamle kamper er fortsatt nåbare.
      isLoanEligible(p, match.value?.season_id) &&
      !playerConflicts.value[p.id] &&
      !loanedElsewhereThisWeek.value.has(p.id) &&
      // Er grensa nådd, anbefales ingen som ville gått over den.
      !(grense.value && brukteFraGiver.value >= grense.value.grense && medSist(p.id))
    )
    .sort((a, b) => extraCount(a.id) - extraCount(b.id) || a.name.localeCompare(b.name, 'no'))
)
const otherLoans = computed(() => {
  const shown = new Set([...selectedLoans.value, ...recommendedLoans.value].map(p => p.id))
  return availablePlayers.value.filter(p => !shown.has(p.id))
})


// Detect a same-day conflict for one player. Returns { time, opponent } or null.
function getConflictForPlayer(p, currentMatchId, currentDate) {
  if (!currentDate) return null

  function describeMatch(m) {
    const time = m.match_time?.slice(0, 5)
    const opponentRaw = isOurs(m.home_team)
      ? m.away_team
      : m.home_team
    return {
      time: time && time !== '00:00' ? time : null,
      opponent: opponentRaw || ''
    }
  }

  // 1. Explicit: booked as guest elsewhere same day
  const guestMatch = matchPlayers.value
    .filter(mp => mp.player_id === p.id && mp.match_id !== currentMatchId)
    .map(mp => matches.value.find(m => m.id === mp.match_id))
    .find(m => m && m.match_date === currentDate)
  if (guestMatch) return describeMatch(guestMatch)

  // 2. Implicit: player's primary team plays same day
  if (lagAv(p)) {
    const primaryMatch = matches.value.find(m => {
      if (m.id === currentMatchId) return false
      if (m.match_date !== currentDate) return false
      const homeColor = isOurs(m.home_team) ? teamSlugFromName(m.home_team, m.season_id) : null
      const awayColor = isOurs(m.away_team) ? teamSlugFromName(m.away_team, m.season_id) : null
      return homeColor === lagAv(p) || awayColor === lagAv(p)
    })
    if (primaryMatch) return describeMatch(primaryMatch)
  }

  return null
}

const availablePlayers = computed(() => {
  const matchTeams = teamColors.value
  const currentMatchId = match.value?.id
  const currentDate = match.value?.match_date

  const filtered = players.value.filter(p => {
    // Always show players already selected on this match (so they can be removed)
    if (matchPlayerIds.value.includes(p.id)) return true
    // Players without a primary team can hospitate anywhere
    if (!lagAv(p)) return true
    // Hide if the player's primary team is one of the Halsen teams playing this match
    return !matchTeams.includes(lagAv(p))
  })

  // Sort: non-conflict first, then conflict; tiebreaker alphabetical
  return filtered.slice().sort((a, b) => {
    const aConflict = !!getConflictForPlayer(a, currentMatchId, currentDate)
    const bConflict = !!getConflictForPlayer(b, currentMatchId, currentDate)
    if (aConflict !== bConflict) return aConflict ? 1 : -1
    return a.name.localeCompare(b.name)
  })
})

const playerConflicts = computed(() => {
  if (!match.value) return {}
  const out = {}
  for (const p of availablePlayers.value) {
    const c = getConflictForPlayer(p, match.value.id, match.value.match_date)
    if (c) out[p.id] = c
  }
  return out
})

const hasResult = computed(() => {
  return match.value?.home_score !== null && match.value?.home_score !== undefined
    && match.value?.away_score !== null && match.value?.away_score !== undefined
})

// ─── Match mode-CTA ──────────────────────────────────────────────────────────
// Regelen bor i lib/matchCta.js fordi Hjem-kortet bruker den samme. En kopi
// her ville blitt en andre sannhet om samme kamp.
// true/false, eller undefined til vi vet. Sesjonen i kampmodus er én for hele
// appen og sto ofte på en annen kamp; da ble «vet ikke» til «ikke satt opp».
const hasLineup = computed(() => oppstillingFor(match.value?.id || route.params.id, match.value?.season_id))

// ─── Laget på kampsida ───────────────────────────────────────────────────────
// Laget skal kunne sjekkes uten å gå inn i kampmodus. Før kampen står
// oppstillingen slik den er satt opp; mens kampen går, de som er på banen nå.
// Banen er bare til å se på. Endringer gjøres i kampoppsettet, som før.
const spillform = computed(() => {
  const n = activeCohort.value?.players_on_pitch
  return PLAYERS_ON_PITCH_OPTIONS.includes(n) ? n : 7
})
// Dommersatsen følger spillformen (lib/dommersats).
const sats = computed(() => dommersats(spillform.value))
// Troppen nøyaktig slik kampoppsettet regner den (MatchModeView `squad`):
// laget minus frafall, pluss de som er hentet inn. Laget er primary_team,
// som der, så forslaget her er det samme som står når oppsettet åpnes.
const kampTropp = computed(() => {
  const ut = new Set(matchAbsenceIds.value)
  const inn = new Set(matchPlayerIds.value)
  const farger = teamColors.value
  return players.value
    .filter(p => !ut.has(p.id) && (inn.has(p.id) || (p.primary_team && farger.includes(p.primary_team))))
    .sort((a, b) => a.name.localeCompare(b.name, 'no'))
})
// Er ingenting lagret, viser kampsida laget slik kampoppsettet plasserer det
// når det åpnes: lagets faste plasser først, resten etter posisjonene. Før
// stod sida tom til noen hadde vært innom oppsettet, selv om laget var klart.
// `lag` er sesongens lag, der justeringene fra Tropp-banen ligger.
const { hent: hentLagOppstilling, laste: lagetsPlasser } = useOppstilling()
const lagetsLag = computed(() => seasonTeam(teamColors.value[0]) || null)
const laget = computed(() => {
  const id = match.value?.id
  if (!id || phase.value === 'etter') return null
  let plasser = {}
  if (phase.value === 'live') {
    for (const s of mmStintsAll.value) {
      if (s.match_id === id && s.off_clock == null && s.position) plasser[s.position] = s.player_id
    }
  }
  // Før kampen, eller i gang uten perioder hentet ennå: oppstillingen.
  if (!Object.keys(plasser).length) {
    const lineup = oppstillingAv(id)
    if (!harOppstilling(lineup)) {
      // Bare når vi VET at ingenting er lagret. Ellers kunne forslaget stå
      // et øyeblikk før det lagrede laget tok over.
      // Og bare i treningskamper: der plasserer kampoppsettet laget selv. I
      // seriekamper starter oppsettet med tom bane, og da skal sida si det.
      if (!erTreningskamp.value || phase.value !== 'for' || hasLineup.value !== false) return null
      // Tom tropp: banen står likevel der med ledige plasser, så laget kan
      // settes opp herfra. Låst sesong har ingenting å sette opp.
      if (!kampTropp.value.length) return isLocked.value ? null : { plasser: {}, benk: [] }
      const lag = lagetsLag.value
      const forslag = plasserLag(formationFor(spillform.value), kampTropp.value, lag ? lagetsPlasser(lag.id, spillform.value) : {}, spillform.value)
      return { plasser: forslag.plasser, benk: forslag.benk }
    }
    plasser = Object.fromEntries(Object.entries(lineup).filter(([k, v]) => k !== 'plan' && v))
  }
  const pa = new Set(Object.values(plasser))
  return { plasser, benk: kampTropp.value.filter(p => !pa.has(p.id)).map(p => p.id) }
})
const lagetSpillere = computed(() => {
  if (!laget.value) return []
  const ider = new Set([...Object.values(laget.value.plasser), ...laget.value.benk])
  return players.value.filter(p => ider.has(p.id))
})

// ── Laget justeres rett på banen ────────────────────────────────────────────
// Treningskamper før avspark: trykk på to for å bytte dem, ta ut en spiller,
// legg til hvem som helst fra troppen, eller sett opp et helt lag. Uten å gå
// inn i kampmodus, og uavhengig av hvem som spiller andre kamper samme kveld.
// Seriekamper har lånespillere og lånegrense: der settes troppen i Tropp.
const kanEndreLaget = computed(() => erTreningskamp.value && phase.value === 'for' && !isLocked.value && !!laget.value)
const baneRef = ref(null)
const baneValg = ref(null)   // { slot } | { benk: id } | null
const erEget = p => !!p?.primary_team && teamColors.value.includes(p.primary_team)
const valgtSpiller = computed(() => {
  const v = baneValg.value
  if (!v || !laget.value) return null
  return getPlayerById(v.slot ? laget.value.plasser[v.slot] : v.benk) || null
})
const fornavn = p => (p?.name || '').trim().split(/\s+/)[0] || ''
const lagetTittel = computed(() => {
  if (phase.value === 'live') return 'På banen nå'
  if (!kanEndreLaget.value || !baneValg.value) return 'Laget'
  if (valgtSpiller.value) return `Bytt ${fornavn(valgtSpiller.value)} med …`
  return positionLabel(positionForSlot(baneValg.value.slot, spillform.value))
})
function slippValg() { baneRef.value?.slipp(); baneValg.value = null }

function vedValg(v) {
  baneValg.value = v
  // Ledig plass og ingen på benken: da er velgeren neste trykk uansett.
  if (v?.slot && laget.value && !laget.value.plasser[v.slot] && !laget.value.benk.length) apneVelger(v.slot)
}

// Oppstillingen som lagres: bare spillere som er med i kampen, og en
// bytteplan som fortsatt gir mening (inn fra benken, for en som står på banen).
async function lagreLaget(plasser, tropp = kampTropp.value) {
  const med = new Set(tropp.map(p => p.id))
  const ren = {}
  const sett = new Set()
  for (const [slot, id] of Object.entries(plasser || {})) {
    if (slot === 'plan' || !id || !med.has(id) || sett.has(id)) continue
    ren[slot] = id
    sett.add(id)
  }
  const plan = oppstillingAv(match.value.id)?.plan
  const lineup = {
    ...ren,
    plan: (Array.isArray(plan) ? plan : []).filter(x => Array.isArray(x) && med.has(x[0]) && !sett.has(x[0]) && sett.has(x[1]))
  }
  const ok = await lagreOppstilling(match.value.id, lineup)
  if (!ok) feilet()
  return ok
}

// Hvem som er med i kampen, satt på én gang. Troppen er fortsatt laget minus
// de som står over, pluss de som er hentet inn, så dette skriver de radene.
async function settTroppen(ider) {
  const id = match.value.id
  const vil = new Set(ider)
  const egne = players.value.filter(erEget)
  const uteNa = new Set(matchAbsenceIds.value)
  const skalUt = egne.filter(p => !vil.has(p.id)).map(p => p.id)
  const tilbake = egne.filter(p => vil.has(p.id) && uteNa.has(p.id)).map(p => p.id)
  const inn = players.value.filter(p => vil.has(p.id) && !erEget(p)).map(p => p.id)
  matchAbsenceIds.value = skalUt
  matchPlayerIds.value = inn
  const svar = await Promise.all([
    settFravaer(id, skalUt),
    ...tilbake.map(pid => toggleAbsence(id, pid).then(r => r.ok)),
    setMatchPlayers(id, inn)
  ])
  if (svar.every(Boolean)) return true
  lesTropp(id)
  feilet()
  return false
}

function troppMed(ider) {
  const vil = new Set(ider)
  return players.value.filter(p => vil.has(p.id))
}

async function byttPaBanen(ny) {
  await lagreLaget(ny)
}

// Ut av kampen. Plassen står ledig etterpå: hvem som skal inn bestemmer du.
async function taUtValgt() {
  const p = valgtSpiller.value
  if (!p || !laget.value) return
  const forPlasser = { ...laget.value.plasser }
  const forTropp = kampTropp.value.map(x => x.id)
  slippValg()
  const ider = forTropp.filter(x => x !== p.id)
  const ny = Object.fromEntries(Object.entries(forPlasser).filter(([, v]) => v !== p.id))
  meldEvent('laguttak_endret', { type: 'bane_ut' })
  const [a] = await Promise.all([settTroppen(ider), lagreLaget(ny, troppMed(ider))])
  if (!a) return
  showToast(`${fornavn(p)} er tatt ut av kampen`, 'success', 5000, {
    action: { label: 'Angre', handler: () => Promise.all([settTroppen(forTropp), lagreLaget(forPlasser, troppMed(forTropp))]) }
  })
}

// ── Velgeren: hele troppen, gruppert på lag og ingenting annet ───────────────
const visVelger = ref(false)
const velgerPlass = ref(null)
const velgerSok = ref('')
function apneVelger(slot = null) {
  velgerPlass.value = slot
  velgerSok.value = ''
  visVelger.value = true
}
function lukkVelger() { visVelger.value = false; slippValg() }
const velgerTittel = computed(() => velgerPlass.value
  ? positionLabel(positionForSlot(velgerPlass.value, spillform.value))
  : 'Legg til spillere')
const velgerLag = computed(() => teamSlugs(match.value?.season_id))
const velgerGrupper = computed(() => {
  if (!laget.value) return []
  const q = velgerSok.value.trim().toLowerCase()
  const pa = new Set(Object.values(laget.value.plasser))
  const benk = new Set(laget.value.benk)
  // Til en plass kan også de på benken velges. Ellers bare de som ikke er med.
  const kand = players.value
    .filter(p => !pa.has(p.id) && (velgerPlass.value || !benk.has(p.id)))
    .filter(p => !q || (p.name || '').toLowerCase().includes(q))
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'no'))
  const rad = p => ({
    p,
    pos: (p.positions || []).map(positionLabel).filter(Boolean).join(', '),
    hvor: benk.has(p.id) ? 'På benken' : ''
  })
  const lag = velgerLag.value
  return [
    ...lag.map(slug => ({ id: slug, tittel: teamLabel(slug), rader: kand.filter(p => p.primary_team === slug).map(rad) })),
    { id: 'uten', tittel: 'Uten lag', rader: kand.filter(p => !lag.includes(p.primary_team)).map(rad) }
  ].filter(g => g.rader.length)
})

// Til en plass: arket lukkes. Uten plass: arket står åpent, så flere kan
// legges til etter hverandre. Den nye fyller en ledig plass hvis det er en.
async function velgSpiller(p) {
  if (!laget.value) return
  const slot = velgerPlass.value
  const basis = { ...laget.value.plasser }
  const ider = [...new Set([...kampTropp.value.map(x => x.id), p.id])]
  const tropp = troppMed(ider)
  let ny
  if (slot) {
    visVelger.value = false
    slippValg()
    ny = { ...basis, [slot]: p.id }
  } else {
    const form = formationFor(spillform.value)
    const ledig = form.filter(s => !basis[s.id])
    const passer = ledig.find(s => fitsPosition(p, positionForSlot(s.id, spillform.value))) || ledig[0]
    ny = passer ? { ...basis, [passer.id]: p.id } : basis
  }
  meldEvent('laguttak_endret', { type: 'bane_inn', plass: !!slot })
  const nyITroppen = !kampTropp.value.some(x => x.id === p.id)
  await Promise.all([nyITroppen ? settTroppen(ider) : true, lagreLaget(ny, tropp)])
}

// Et ferdig lag: hele laget inn, plassert slik det pleier å stå. Et
// utgangspunkt, alt kan endres etterpå.
async function settOppLag(slug) {
  const forPlasser = laget.value ? { ...laget.value.plasser } : {}
  const forTropp = kampTropp.value.map(x => x.id)
  const tropp = players.value.filter(p => p.primary_team === slug)
  if (!tropp.length) return
  visVelger.value = false
  slippValg()
  const lag = seasonTeam(slug)
  const ny = plasserLag(formationFor(spillform.value), tropp, lag ? lagetsPlasser(lag.id, spillform.value) : {}, spillform.value).plasser
  meldEvent('laguttak_endret', { type: 'ferdig_lag' })
  const [a] = await Promise.all([settTroppen(tropp.map(p => p.id)), lagreLaget(ny, tropp)])
  if (!a) return
  showToast(`${teamLabel(slug)} er satt opp`, 'success', 5000, {
    action: { label: 'Angre', handler: () => Promise.all([settTroppen(forTropp), lagreLaget(forPlasser, troppMed(forTropp))]) }
  })
}

const matchModeCta = computed(() => matchCta({
  status: mmStatus.value,
  hasLineup: hasLineup.value,
  hasResult: hasResult.value,
  kind: match.value?.kind,
  matchDate: match.value?.match_date,
  matchTime: match.value?.match_time
}))

// Knappen under toppen er alltid neste handling. Etter kampen er det
// resultatet, hvis det mangler — på samme plass som «Start kamp» sto.
const primaryCta = computed(() => {
  if (isLocked.value) return null
  if (phase.value === 'etter') {
    return !hasResult.value && !editingResult.value
      ? { label: 'Legg inn resultat', tone: 'prep', icon: 'result', action: 'result' }
      : null
  }
  return matchModeCta.value ? { ...matchModeCta.value, action: 'live' } : null
})

// Flere treningskamper samme kveld: lagene fordeles på tvers av kampene, så
// «Endre laget» går til kvelden. Banen for én kamp åpnes derfra.
function endreLaget() {
  meldEvent('endre_laget', { fra: 'kampside' })
  const flere = kampeneSammeKveld(match.value, matches.value).length > 1
  router.push(`/kamp/${match.value.id}/${flere ? 'lagene' : 'live'}`)
}

function runPrimaryCta() {
  if (primaryCta.value?.action === 'result') focusSummaryGroup()
  else router.push(`/kamp/${match.value.id}/live`)
}

function isValidScore(v) {
  if (v === '' || v === null || v === undefined) return false
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 && n <= 99
}

const isResultValid = computed(() =>
  isValidScore(homeScoreInput.value) && isValidScore(awayScoreInput.value)
)

const isResultChanged = computed(() => {
  const h = homeScoreInput.value === '' ? null : Number(homeScoreInput.value)
  const a = awayScoreInput.value === '' ? null : Number(awayScoreInput.value)
  return h !== (match.value?.home_score ?? null) || a !== (match.value?.away_score ?? null)
})

async function saveResult() {
  if (isLocked.value || !isResultValid.value || !isResultChanged.value) return
  const home = Number(homeScoreInput.value)
  const away = Number(awayScoreInput.value)
  await updateMatch(match.value.id, { home_score: home, away_score: away })
  match.value.home_score = home
  match.value.away_score = away
  showToast(`Resultat lagret: ${home}–${away}`, 'success')
}

async function clearResult() {
  if (isLocked.value) return
  await updateMatch(match.value.id, { home_score: null, away_score: null })
  match.value.home_score = null
  match.value.away_score = null
  homeScoreInput.value = ''
  awayScoreInput.value = ''
  showToast('Resultat fjernet', 'success')
}

async function handleDelete() {
  showDeleteDialog.value = false
  if (isLocked.value) return
  await deleteMatch(match.value.id)
  showToast('Kamp slettet', 'success')
  router.push('/kamper')
}

function openEditDateTime() {
  editDateInput.value = match.value.match_date || ''
  editTimeInput.value = (match.value.match_time || '').substring(0, 5)
  showEditDateTime.value = true
}

function cancelEditDateTime() {
  showEditDateTime.value = false
}

const isDateTimeChanged = computed(() => {
  if (!match.value) return false
  const currentDate = match.value.match_date || ''
  const currentTime = (match.value.match_time || '').substring(0, 5)
  return editDateInput.value !== currentDate || editTimeInput.value !== currentTime
})

async function saveDateTime() {
  if (isLocked.value || !editDateInput.value || !isDateTimeChanged.value) return
  const newDate = editDateInput.value
  const newTime = editTimeInput.value || null
  const weekday = new Date(newDate + 'T12:00:00').toLocaleDateString('nb-NO', { weekday: 'long' })
  const updates = {
    match_date: newDate,
    match_time: newTime,
    match_day: weekday,
  }
  await updateMatch(match.value.id, updates)
  match.value.match_date = newDate
  match.value.match_time = newTime
  match.value.match_day = weekday
  showEditDateTime.value = false
  showToast('Tidspunkt oppdatert', 'success')
}

// ─── Målscorere ──────────────────────────────────────────────────────────────
const matchGoals = computed(() => {
  if (!match.value) return []
  return allGoals.value
    .filter(g => g.match_id === match.value.id)
    .slice()
    .sort((a, b) => a.position - b.position)
})

// Aggregert per spiller: { player_id, player, count, goalIds, firstPosition, timing }
const aggregatedScorers = computed(() => {
  const groups = new Map()
  for (const g of matchGoals.value) {
    if (!groups.has(g.player_id)) {
      groups.set(g.player_id, {
        player_id: g.player_id,
        player: getPlayerById(g.player_id),
        count: 0,
        goalIds: [],
        minutes: [],
        firstPosition: g.position
      })
    }
    const entry = groups.get(g.player_id)
    entry.count++
    entry.goalIds.push(g.id)
    if (g.clock_seconds != null) entry.minutes.push(Math.floor(g.clock_seconds / 60))
  }
  return Array.from(groups.values())
    .map(e => ({ ...e, timing: scorerTiming(e) }))
    .sort((a, b) => a.firstPosition - b.firstPosition)
})

// Minuttet er den eneste nye opplysninga vi faktisk har, så den skal fram.
// Men den finnes bare på mål ført i match mode — resten er lagt inn etterpå
// og har ingen klokke. Da er antallet det eneste sanne vi kan si, og et mål
// uten tid skal ikke låne et minutt fra naboen: «4′ · 29′ + 1».
function scorerTiming(entry) {
  const mins = entry.minutes.slice().sort((a, b) => a - b)
  if (mins.length === 0) return entry.count > 1 ? `${entry.count} mål` : ''
  // Hardt mellomrom foran prikken og rundt plusset: linja brekker bare etter
  // en prikk, aldri midt i «49′ + 1» eller med prikken alene på neste linje.
  const shown = mins.map(m => `${m}′`).join('\u00a0· ')
  const rest = entry.count - mins.length
  return rest > 0 ? `${shown}\u00a0+\u00a0${rest}` : shown
}

function goalCountForPlayer(playerId) {
  return matchGoals.value.filter(g => g.player_id === playerId).length
}

// player_id → antall mål, for spilletid-lista.
const goalCountByPlayer = computed(() => {
  const out = {}
  for (const g of matchGoals.value) out[g.player_id] = (out[g.player_id] || 0) + 1
  return out
})

// Kamplengda i den lukkede seksjonen. Det er tallet spilletidene summerer mot,
// så en klokke som stoppet i pausen står som «30 min» og røper seg selv.
const playingTimeSummary = computed(() => {
  const id = match.value?.id
  if (!id) return ''
  let sec = 0
  if (mmSession.value?.match_id === id) sec = mmSession.value.clock_base_seconds || 0
  // Før sesjonen er hentet: en ferdig kamp varte til siste periode sluttet.
  // Periodene huskes fra sist, så tallet står i første bilde.
  else if (statusByMatch.value[id] === 'finished') {
    sec = mmStintsAll.value.reduce((m, s) => (s.match_id === id ? Math.max(m, s.off_clock || 0) : m), 0)
  }
  return sec ? `${Math.round(sec / 60)} min` : ''
})

// Halsens mål — home_score hvis vi er hjemme, away_score hvis vi er borte
const halsenGoalCount = computed(() => {
  if (!match.value) return null
  return isHomeMatch.value ? match.value.home_score : match.value.away_score
})

const goalCountMismatch = computed(() => {
  const halsen = halsenGoalCount.value
  if (halsen === null || halsen === undefined) return false
  return matchGoals.value.length > 0 && matchGoals.value.length !== halsen
})

function openScorerSheet(preselectPlayerId = '') {
  if (isLocked.value) return
  lastTappedPlayerId.value = preselectPlayerId
  showNewPlayerForm.value = false
  newPlayerName.value = ''
  newPlayerTeam.value = ''
  showScorerSheet.value = true
}

function closeScorerSheet() {
  showScorerSheet.value = false
  lastTappedPlayerId.value = ''
}

async function tapPlayerInPicker(playerId) {
  lastTappedPlayerId.value = playerId
  await addGoal(match.value.id, { player_id: playerId })
}

const lastTappedScorerEntry = computed(() => {
  if (!lastTappedPlayerId.value) return null
  return aggregatedScorers.value.find(s => s.player_id === lastTappedPlayerId.value) || null
})

async function removeLastGoalForActivePlayer() {
  const entry = lastTappedScorerEntry.value
  if (!entry || entry.goalIds.length === 0) return
  const goalId = entry.goalIds[entry.goalIds.length - 1]
  await removeGoal(goalId)
}

async function quickAddPlayer() {
  const name = newPlayerName.value.trim()
  if (!name) return
  const p = await addPlayer(name, newPlayerTeam.value)
  if (p) {
    // Hvis spilleren har et lag som ikke er en av Halsens lag i kampen,
    // er de en lånespiller → registrer dem automatisk slik.
    if (lagAv(p) && !teamColors.value.includes(lagAv(p))) {
      const currentIds = [...matchPlayerIds.value]
      if (!currentIds.includes(p.id)) {
        currentIds.push(p.id)
        await setMatchPlayers(match.value.id, currentIds)
        matchPlayerIds.value = currentIds
      }
    }
    // Registrer mål med en gang
    await addGoal(match.value.id, { player_id: p.id })
    lastTappedPlayerId.value = p.id
    showNewPlayerForm.value = false
    newPlayerName.value = ''
    newPlayerTeam.value = ''
    showToast(`Mål til ${p.name}`, 'success')
  }
}

// Eligible scorers: spillere fra Halsen-laget(ene) i denne kampen + lånespillere.
// Spillere uten lag er alltid inkludert (ukategoriserte kan brukes overalt).
const eligiblePlayers = computed(() => {
  const matchTeams = teamColors.value
  const guestIds = new Set(matchPlayerIds.value)
  return players.value.filter(p => {
    if (guestIds.has(p.id)) return true
    if (!lagAv(p)) return true
    return matchTeams.includes(lagAv(p))
  })
})

// Lagene i kampens sesong, i visningsrekkefølge.
const lagIKampen = computed(() => teamSlugs(match.value?.season_id))
const playersByTeam = computed(() => {
  const groups = Object.fromEntries([...lagIKampen.value, 'other'].map(k => [k, []]))
  for (const p of [...eligiblePlayers.value].sort((a, b) => a.name.localeCompare(b.name))) {
    const t = lagAv(p) || 'other'
    if (groups[t]) groups[t].push(p)
    else groups.other.push(p)
  }
  return groups
})

// ─── Kampreferat — eksplisitt lagring ────────────────────────────────────────
const isReportChanged = computed(() => {
  if (!match.value) return false
  return reportInput.value !== (match.value.report || '')
})

async function saveReport() {
  if (isLocked.value || !isReportChanged.value || !match.value) return
  await updateMatch(match.value.id, { report: reportInput.value })
  match.value.report = reportInput.value
  reportSavedAt.value = new Date()
  // Etter lagring: gå til lese-modus hvis det er noe innhold
  if (reportInput.value.trim()) isEditingReport.value = false
  showToast('Referat lagret', 'success')
}

function startEditingReport() {
  if (isLocked.value) return
  isEditingReport.value = true
  open.value.report = true
  setTimeout(() => {
    document.querySelector('[data-section="report"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, 60)
}

function cancelEditingReport() {
  // Tilbakestill input til lagret versjon, gå til lese-modus
  reportInput.value = match.value.report || ''
  isEditingReport.value = false
  if (!match.value.report) open.value.report = false
}

const reportSavedLabel = computed(() => {
  if (!reportSavedAt.value) return ''
  const d = reportSavedAt.value
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `Lagret kl ${hh}:${mm}`
})

// ─── Summary-chips for collapsed disclosure-headere (lese-modus) ──────────────
const refereeSummary = computed(() => match.value?.referee || '')

const payerFull = computed(() => {
  if (!expense.value) return ''
  const c = coaches.value.find(c => c.id === expense.value.paid_by)
  if (!c) return ''
  const amt = expense.value.amount || sats.value
  return `${c.name} · ${amt} kr`
})
// Bare beløpet i den lukkede raden: dommer + hvem + beløp får ikke plass
// på en Samsung. Hvem som la ut står når raden åpnes.
const payerSummary = computed(() => payerFull.value.split(' · ').pop() || '')

// Chips i collapsed summary (lese-modus)
const selectedLanespillere = computed(() => {
  return matchPlayerIds.value
    .map(id => players.value.find(p => p.id === id))
    .filter(Boolean)
})

const selectedCoaches = computed(() => {
  return matchCoachIds.value
    .map(id => coaches.value.find(c => c.id === id))
    .filter(Boolean)
})

function focusSummaryGroup() {
  open.value.summary = true
  editingResult.value = true
  setTimeout(() => {
    const el = document.querySelector('[data-section="summary"]')
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, 60)
}

</script>

<template>
  <!-- Skjelettet har sidas egen form: samme toppstripe, samme midtakse med
       to merker og tida, og seksjonene som rader. Da tar innholdet over
       plassen uten at noe hopper. -->
  <div v-if="loading" class="desktop-container md-skel" aria-hidden="true">
    <div class="px-lg md-top">
      <span class="md-skel__back"><Skeleton :width="84" :height="18" radius="6px" /></span>
    </div>
    <header class="px-lg hero">
      <div class="hero__grid">
        <div class="hero__side">
          <Skeleton :width="56" :height="56" circle />
          <Skeleton :width="84" :height="16" />
        </div>
        <div class="hero__mid">
          <Skeleton :width="96" :height="36" radius="8px" />
          <Skeleton :width="64" :height="13" />
        </div>
        <div class="hero__side">
          <Skeleton :width="56" :height="56" circle />
          <Skeleton :width="84" :height="16" />
        </div>
      </div>
    </header>
    <div class="px-lg mt-lg md-skel__list">
      <Skeleton v-for="i in 3" :key="i" :width="'100%'" :height="56" radius="var(--ds-radius-lg)" />
    </div>
  </div>

  <div v-else-if="match" class="desktop-container">
    <div class="px-lg md-top">
      <BackLink to="/kamper" label="Kamper" historikk />
      <button
        v-if="!isLocked"
        type="button"
        class="ds-icon-btn md-icon-btn"
        aria-label="Mer"
        @click="showMatchMenu = true"
      >
        <Ikon navn="mer" vekt="bold" />
      </button>
    </div>

    <!-- Kampen som overskrift, sentrert rundt midtaksen: hjemmelag til
         venstre, tid eller resultat i midten, bortelag til høyre. Ingen
         ramme, ingen brikker. Hvor vi spiller sier plassen. -->
    <header class="px-lg hero">
      <div class="hero__grid">
        <div class="hero__side">
          <TeamCrest :name="match.home_team" :src="merkeFor(match.home_team)" :size="56" />
          <span class="hero__team">{{ hel(match.home_team) }}</span>
        </div>
        <component
          :is="hasResult && !isLocked ? 'button' : 'div'"
          :type="hasResult && !isLocked ? 'button' : undefined"
          class="hero__mid"
          :class="{ 'hero__mid--tappable': hasResult && !isLocked }"
          :aria-label="hasResult && !isLocked ? 'Rediger resultat' : undefined"
          @click="hasResult && !isLocked && focusSummaryGroup()"
        >
          <span v-if="hasResult" class="hero__big">{{ match.home_score }} – {{ match.away_score }}</span>
          <span v-else-if="heroTime" class="hero__big">{{ heroTime }}</span>
          <span v-else class="hero__big hero__big--tba">–</span>
          <span class="hero__sub">{{ heroDate }}</span>
        </component>
        <div class="hero__side">
          <TeamCrest :name="match.away_team" :src="merkeFor(match.away_team)" :size="56" />
          <span class="hero__team">{{ hel(match.away_team) }}</span>
        </div>
      </div>

      <!-- Scorerne står samlet under resultatet, én linje per spiller, så
           minuttene aldri brekker midt i en scorer. -->
      <ul v-if="aggregatedScorers.length" class="hero__scorers">
        <li v-for="s in aggregatedScorers" :key="s.player_id" class="hero__scorer">{{ s.player?.name || 'Ukjent' }}<span v-if="s.timing" class="hero__timing">{{ s.timing }}</span></li>
      </ul>
    </header>

    <!-- Låst kamp — sesongen er gjort opp -->
    <div v-if="isLocked" class="px-lg mt-lg">
      <p class="locked-note">Sesongen er avsluttet — kampen er låst.</p>
    </div>

    <!-- Neste handling. Før kampen: kampmodus, med label og tyngde etter hvor
         nær avspark det er. Etter: resultatet, hvis det mangler. Ellers ingen
         knapp — da er dette en leseflate, ikke en klokke. -->
    <div v-if="primaryCta" class="px-lg mt-lg">
      <button
        type="button"
        class="match-mode-cta"
        :class="`match-mode-cta--${primaryCta.tone}`"
        @click="runPrimaryCta"
      >
        <span v-if="primaryCta.icon === 'live'" class="match-mode-cta__dot" aria-hidden="true"></span>
        <Ikon navn="ball" v-else-if="primaryCta.icon === 'result'" />
        <Ikon navn="spill" v-else-if="primaryCta.icon === 'play'" />
        <Ikon navn="klokke" v-else-if="primaryCta.icon === 'clock'" />
        <Ikon navn="drakt" v-else-if="primaryCta.icon === 'grid'" />
        <Ikon navn="statistikk" v-else />
        {{ primaryCta.label }}
      </button>
      <p v-if="erTreningskamp && primaryCta.action === 'live' && troppAntall" class="cta-under">{{ troppAntall }} {{ troppAntall === 1 ? 'spiller' : 'spillere' }} i troppen</p>
    </div>

    <!-- Laget, åpent. Før kampen slik det er satt opp, mens den går de som er
         på banen nå. Bare til å se på; endringer gjøres i kampoppsettet. -->
    <section v-if="laget" class="px-lg mt-lg kamp-laget" :data-team="teamColors[0]">
      <div class="kamp-laget__topp">
        <h2 class="kamp-laget__tittel" :class="{ 'kamp-laget__tittel--valg': kanEndreLaget && baneValg }" aria-live="polite">{{ lagetTittel }}</h2>
        <!-- Før kampen: veien til å endre laget står alltid her, ved laget.
             Knappen over er for å starte. Under kampen byttes det i kampmodus. -->
        <!-- Treningskamper justeres rett på banen. Knappen følger det som er
             valgt: en spiller kan tas ut, en ledig plass kan fylles. -->
        <template v-if="kanEndreLaget">
          <button v-if="valgtSpiller" type="button" class="ds-link kamp-laget__endre" @click="taUtValgt">Ta ut</button>
          <button v-else-if="baneValg?.slot" type="button" class="ds-link kamp-laget__endre" @click="apneVelger(baneValg.slot)">Velg spiller</button>
          <button v-else type="button" class="ds-link kamp-laget__endre" @click="apneVelger()">Legg til</button>
        </template>
        <button v-else-if="phase === 'for' && !isLocked" type="button" class="ds-link kamp-laget__endre" @click="endreLaget">Endre laget</button>
      </div>
      <LagBane ref="baneRef" :spillere="lagetSpillere" :spillform="spillform" :plasser="laget.plasser" :benk="laget.benk" :kan-endre="kanEndreLaget" @endre="byttPaBanen" @valg="vedValg" />
    </section>

    <!-- Seksjonene, alltid lukket ved åpning. Mens kampen går hører troppen og
         dommeren hjemme i kampmodus, så her står bare veien tilbake dit. -->
    <div v-if="phase !== 'live'" class="px-lg mt-lg detail-disclosures">

      <!-- Gruppe 1: Dommer & utlegg (kun på hjemmekamper — vi har ikke dommer-ansvar borte) -->
      <DisclosureSection
        v-if="isHomeMatch && usesReferees"
        v-model="open.logistics"
        :style="{ order: sectionOrder.logistics }"
        label="Dommer og utlegg"
        empty-text="Ikke satt"
        :has-content="!!(refereeSummary || payerSummary)"
      >
        <template #summary>
          <span v-if="refereeSummary" class="sum-chip sum-chip--referee">{{ refereeSummary }}</span>
          <span v-if="payerSummary" class="sum-chip sum-chip--payer">{{ payerSummary }}</span>
        </template>

        <!-- Dommer -->
        <div class="sub-section">
          <!-- Valgt dommer — kompakt, med kontakt under -->
          <template v-if="match.referee && !showRefereePicker">
            <button type="button" class="picker-result" @click="!isLocked && (showRefereePicker = true)">
              <span class="picker-result__name">{{ match.referee }}</span>
              <span v-if="!isLocked" class="picker-result__change">Bytt</span>
            </button>
          </template>

          <!-- Picker åpen — velg blant dommere -->
          <div v-else-if="showRefereePicker" class="referee-pills">
            <button
              v-for="r in referees"
              :key="r.id"
              :class="['referee-pill', { 'referee-pill--selected': match.referee === r.name && !customReferee }]"
              @click="selectReferee(r.name)"
            >
              {{ r.name }}
            </button>
            <button
              :class="['referee-pill referee-pill--other', { 'referee-pill--selected': customReferee }]"
              @click="showCustomReferee"
            >
              <Ikon navn="pluss" vekt="bold" />
              Ny dommer
            </button>
          </div>

          <!-- Mangler dommer — én knapp -->
          <button v-else-if="!isLocked" type="button" class="picker-trigger" @click="showRefereePicker = true">
            <Ikon navn="pluss" vekt="bold" />
            Velg dommer
          </button>

          <div v-if="selectedReferee && !showRefereePicker" class="referee-contact">
            <template v-if="selectedReferee.phone">
              <div class="referee-contact__phone">{{ formatPhone(selectedReferee.phone) }}</div>
              <div class="referee-contact__actions">
                <a :href="telHref" class="contact-btn contact-btn--neutral">
                  <Ikon navn="telefon" />
                  Ring
                </a>
                <a :href="smsHref" class="contact-btn contact-btn--neutral">
                  <Ikon navn="melding" />
                  SMS
                </a>
                <button type="button" class="contact-btn contact-btn--vipps" @click="openVipps">
                  <svg class="vipps-icon" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#FF5B24"/><g transform="translate(-60, -20) scale(2)"><path d="M57.3,40.7c3.7,0,5.8-1.8,7.8-4.4c1.1-1.4,2.5-1.7,3.5-0.9s1.1,2.3,0,3.7c-2.9,3.8-6.6,6.1-11.3,6.1c-5.1,0-9.6-2.8-12.7-7.7c-0.9-1.3-0.7-2.7,0.3-3.4s2.5-0.4,3.4,1C50.5,38.4,53.5,40.7,57.3,40.7z M64.2,28.4c0,1.8-1.4,3-3,3s-3-1.2-3-3s1.4-3,3-3S64.2,26.7,64.2,28.4z" fill="white"/></g></svg>
                  Åpne Vipps
                </button>
              </div>
              <div class="referee-contact__hint-amount">Lim inn i Vipps · send {{ sats }} kr</div>
            </template>
            <template v-else-if="!isLocked">
              <div class="referee-contact__empty-title">Ingen telefon registrert</div>
              <div class="referee-add-phone__row">
                <input
                  v-model="newPhone"
                  class="ds-input"
                  type="tel"
                  inputmode="numeric"
                  autocomplete="off"
                  placeholder="8 siffer"
                  @keydown.enter="saveNewPhone"
                />
                <button
                  type="button"
                  class="ds-btn ds-btn--primary ds-btn--sm"
                  :disabled="!isValidNewPhone"
                  @click="saveNewPhone"
                >
                  Lagre
                </button>
              </div>
            </template>
          </div>
        </div>

        <!-- Hvem la ut -->
        <div class="sub-section">
          <div class="sub-section__label sub-section__label--soft">Hvem la ut?</div>

          <!-- Valgt utlegger — kompakt -->
          <button
            v-if="expense && !showPayerPicker"
            type="button"
            class="picker-result"
            @click="!isLocked && (showPayerPicker = true)"
          >
            <span class="picker-result__name">{{ payerFull }}</span>
            <span v-if="!isLocked" class="picker-result__change">Bytt</span>
          </button>

          <!-- Picker åpen — velg trener -->
          <div v-else-if="showPayerPicker" class="payer-grid">
            <button
              v-for="c in coaches"
              :key="c.id"
              :class="['payer-btn', { 'payer-btn--selected': expense?.paid_by === c.id }]"
              @click="selectPayer(c.id)"
            >
              <span class="payer-btn__name">{{ c.name }}</span>
              <Ikon navn="hake" vekt="bold" v-if="expense?.paid_by === c.id" style="width: 14px; height: 14px;" />
            </button>
          </div>

          <!-- Ingen utlegger — én knapp -->
          <button v-else-if="!isLocked" type="button" class="picker-trigger" @click="showPayerPicker = true">
            <Ikon navn="pluss" vekt="bold" />
            Velg hvem som la ut
          </button>
        </div>
      </DisclosureSection>

      <!-- Gruppe 2: Kamptropp — laget, lånespillere og trenere -->
      <DisclosureSection
        v-model="open.team"
        data-section="team"
        :style="{ order: sectionOrder.team }"
        :label="erTreningskamp ? 'Trenere' : 'Tropp'"
        empty-text="Ingen"
        :has-content="!!((!erTreningskamp && (teamSquad.length || selectedLanespillere.length)) || selectedCoaches.length)"
      >
        <template #summary>
          <span v-if="teamSquad.length && !erTreningskamp" class="sum-chip sum-chip--squad">{{ availableCount }} på laget</span>
          <span v-if="selectedLanespillere.length && !erTreningskamp" class="sum-chip sum-chip--more">{{ selectedLanespillere.length }} lån</span>
          <span v-if="overGrensa" class="sum-chip sum-chip--over">{{ brukteFraGiver }} av {{ grense.grense }} fra {{ giverNavn }}</span>
          <span v-if="selectedCoaches.length" class="coach-avatar-pile">
            <span
              v-for="c in selectedCoaches"
              :key="c.id"
              :data-coach="c.name.toLowerCase()"
              class="coach-face"
              :title="c.name"
            >
              <img v-if="c.image" :src="c.image" :alt="c.name" />
              <span v-else>{{ c.name.charAt(0) }}</span>
            </span>
          </span>
        </template>

        <!-- Lånegrensa: bare der regelen gjelder (13 år og eldre, seriekamp) -->
        <div v-if="grense" class="lanegrense" :class="{ 'lanegrense--over': overGrensa }">
          <div class="lanegrense__tall">
            <strong>{{ brukteFraGiver }} av {{ grense.grense }}</strong> fra {{ giverNavn }}s siste kamp
          </div>
          <p class="lanegrense__tekst">
            <template v-if="overGrensa">{{ brukteFraGiver - grense.grense }} for mange. {{ teamLabel(teamColors[0]) }} kan bruke maks {{ grense.grense }} spillere som var med i {{ giverNavn }}s siste seriekamp ({{ grenseKamp }}).</template>
            <template v-else>Spillere som var med {{ grenseKamp }} er merket «Med {{ giverNavn }}».</template>
          </p>
        </div>

        <!-- Laget — basistropp med frafall. Ikke i treningskamper: der velges
             spillere og plasser på banen («Se laget»), uten lånespillere. -->
        <div v-if="teamSquad.length && !erTreningskamp" class="sub-section">
          <div class="sub-section__label">
            Laget
            <span class="sub-section__count">{{ availableCount }} av {{ teamSquad.length }} tilgjengelig</span>
          </div>
          <div class="referee-pills">
            <button
              v-for="p in teamSquad"
              :key="p.id"
              :data-team="lagAv(p)"
              :class="['squad-pill', { 'squad-pill--out': matchAbsenceIds.includes(p.id) }]"
              :title="matchAbsenceIds.includes(p.id) ? 'Fravær — trykk for å ta tilbake' : 'Trykk for å melde fravær'"
              @click="handleToggleAbsence(p.id)"
            >
              {{ p.name }}
              <span v-if="matchAbsenceIds.includes(p.id)" class="squad-pill__out-tag">ute</span>
              <span v-else-if="medSist(p.id)" class="med-sist">Med {{ giverNavn }}</span>
            </button>
          </div>
        </div>

        <!-- Lånespillere -->
        <div v-if="!erTreningskamp" class="sub-section">
          <div class="sub-section__label sub-section__label--soft">Lånespillere</div>
          <div v-if="players.length === 0" class="hospitant-empty" style="margin: 0;">
            Ingen spillere å låne.
          </div>
          <template v-else>
            <!-- Valgt -->
            <div v-if="selectedLoans.length" class="loan-group">
              <div class="loan-group__label">Valgt</div>
              <div class="referee-pills">
                <button
                  v-for="p in selectedLoans"
                  :key="p.id"
                  class="referee-pill loan-pill referee-pill--selected"
                  @click="togglePlayer(p.id)"
                >
                  {{ p.name }}<span v-if="lagAv(p)" class="hospitant-pill__team"> · {{ teamLabel(lagAv(p)) }}</span>
                  <span v-if="tellerIkke(p) && !erTreningskamp" class="med-sist">Teller ikke</span>
                  <span v-if="extraCount(p.id) && !erTreningskamp" class="extra-badge" :title="`${extraCount(p.id)} ekstra kamper i sesongen`">{{ extraCount(p.id) }}</span>
                </button>
              </div>
            </div>

            <!-- Anbefalt -->
            <div v-if="recommendedLoans.length" class="loan-group">
              <div v-if="!erTreningskamp" class="loan-group__label"><span class="loan-group__star">★</span> Anbefalt</div>
              <div class="referee-pills">
                <button
                  v-for="p in recommendedLoans"
                  :key="p.id"
                  :class="['referee-pill loan-pill', { 'referee-pill--selected': matchPlayerIds.includes(p.id) }]"
                  @click="togglePlayer(p.id)"
                >
                  {{ p.name }}<span v-if="lagAv(p)" class="hospitant-pill__team"> · {{ teamLabel(lagAv(p)) }}</span>
                  <span v-if="tellerIkke(p) && !erTreningskamp" class="med-sist">Teller ikke</span>
                  <span v-if="extraCount(p.id) && !erTreningskamp" class="extra-badge" :title="`${extraCount(p.id)} ekstra kamper i sesongen`">{{ extraCount(p.id) }}</span>
                </button>
              </div>
            </div>

            <!-- Andre -->
            <div v-if="otherLoans.length" class="loan-group">
              <div v-if="selectedLoans.length || recommendedLoans.length" class="loan-group__label loan-group__label--muted">Andre</div>
              <div class="referee-pills">
                <button
                  v-for="p in otherLoans"
                  :key="p.id"
                  :class="[
                    'referee-pill loan-pill',
                    {
                      'referee-pill--selected': matchPlayerIds.includes(p.id),
                      'referee-pill--conflict': playerConflicts[p.id]
                    }
                  ]"
                  @click="togglePlayer(p.id)"
                >
                  {{ p.name }}<span v-if="lagAv(p)" class="hospitant-pill__team"> · {{ teamLabel(lagAv(p)) }}</span>
                  <span v-if="tellerIkke(p) && !erTreningskamp" class="med-sist">Teller ikke</span>
                  <span v-if="!playerConflicts[p.id] && extraCount(p.id) && !erTreningskamp" class="extra-badge" :title="`${extraCount(p.id)} ekstra kamper i sesongen`">{{ extraCount(p.id) }}</span>
                  <span v-if="playerConflicts[p.id]" class="hospitant-pill__conflict" :title="`Også kamp ${playerConflicts[p.id].time || 'samme dag'} mot ${playerConflicts[p.id].opponent}`">
                    · {{ playerConflicts[p.id].time || 'samme dag' }}
                  </span>
                </button>
              </div>
            </div>

            <div v-if="!availablePlayers.length" class="hospitant-empty" style="margin: 0;">
              Ingen tilgjengelige lånespillere for denne kampen.
            </div>
          </template>
        </div>

        <!-- Trenere -->
        <div class="sub-section">
          <div v-if="!erTreningskamp" class="sub-section__label sub-section__label--soft">Trenere</div>
          <div class="coach-pills">
            <button
              v-for="c in coaches"
              :key="c.id"
              type="button"
              :data-coach="c.name.toLowerCase()"
              :class="['coach-pill', { 'coach-pill--selected': matchCoachIds.includes(c.id) }]"
              @click="toggleCoach(c.id)"
            >
              <span class="coach-pill__avatar">
                <img v-if="c.image" :src="c.image" :alt="c.name" />
                <span v-else>{{ c.name.charAt(0) }}</span>
              </span>
              <span class="coach-pill__name">{{ c.name }}</span>
            </button>
          </div>
        </div>
      </DisclosureSection>

      <!-- Gruppe 3: Resultat og scorere. Finnes bare når den er jobben. -->
      <DisclosureSection
        v-if="showResultSection"
        v-model="open.summary"
        data-section="summary"
        :style="{ order: sectionOrder.summary }"
        :label="hasResult ? 'Rediger resultat' : 'Resultat'"
        empty-text="Mangler"
        :has-content="false"
      >

        <!-- Resultat: score + scorere som én enhet -->
        <div class="sub-section">
          <div class="sub-section__label sub-section__label--hoyre">
            <button type="button" class="report-edit-link" @click="open.summary = false">Ferdig</button>
          </div>
          <div class="score-edit">
            <div class="score-edit__side">
              <input
                v-model="homeScoreInput"
                type="number"
                min="0"
                max="99"
                inputmode="numeric"
                class="ds-input score-edit__input"
                :disabled="isLocked"
                :aria-label="`Mål for ${match.home_team}`"
                @blur="saveResult"
                @keydown.enter="$event.target.blur()"
              />
              <span class="score-edit__team">{{ match.home_team }}</span>
            </div>
            <span class="score-edit__dash">–</span>
            <div class="score-edit__side">
              <input
                v-model="awayScoreInput"
                type="number"
                min="0"
                max="99"
                inputmode="numeric"
                class="ds-input score-edit__input"
                :disabled="isLocked"
                :aria-label="`Mål for ${match.away_team}`"
                @blur="saveResult"
                @keydown.enter="$event.target.blur()"
              />
              <span class="score-edit__team">{{ match.away_team }}</span>
            </div>
          </div>
          <button
            v-if="hasResult && !isLocked"
            type="button"
            class="ds-btn ds-btn--ghost ds-btn--sm result-clear-btn"
            @click="clearResult"
          >
            Fjern resultat
          </button>

          <div class="sub-section__label scorers-label">Scorere</div>
          <div class="referee-pills scorer-pills">
            <button
              v-for="s in aggregatedScorers"
              :key="s.player_id"
              type="button"
              :class="[
                'referee-pill scorer-pill',
                s.player && lagAv(s.player) ? `scorer-pill--${lagAv(s.player)}` : ''
              ]"
              @click="openScorerSheet(s.player_id)"
            >
              {{ s.player?.name || 'Ukjent' }}<span
                v-if="s.count > 1"
                class="scorer-pill__count"
              > ×{{ s.count }}</span>
            </button>
            <button
              v-if="!isLocked"
              type="button"
              class="referee-pill referee-pill--other"
              @click="openScorerSheet()"
            >
              <Ikon navn="pluss" vekt="bold" />
              Scorer
            </button>
          </div>
          <div v-if="goalCountMismatch" class="scorers-block__hint">
            {{ matchGoals.length }} scorere, men {{ halsenGoalCount }} mål.
          </div>
        </div>

      </DisclosureSection>

      <!-- Gruppe 3b: Kampreferat. Få skriver det, så rada finnes bare når det
           er noe å lese, eller du har valgt Skriv referat i menyen. -->
      <DisclosureSection
        v-if="match.report || isEditingReport"
        v-model="open.report"
        data-section="report"
        :style="{ order: sectionOrder.report }"
        label="Kampreferat"
        :has-content="false"
        empty-text=""
      >
        <div class="sub-section">
          <!-- LESE-MODUS: vis lagret referat som tekst -->
          <template v-if="!isEditingReport && match.report">
            <div class="report-read">{{ match.report }}</div>
            <div v-if="!isLocked" class="sub-section__label sub-section__label--hoyre" style="margin-top: 10px;">
              <button type="button" class="report-edit-link" @click="startEditingReport">Rediger</button>
            </div>
          </template>

          <!-- EDIT-MODUS: textarea + Lagre/Avbryt -->
          <template v-else-if="isEditingReport && !isLocked">
            <textarea
              v-model="reportInput"
              class="ds-input report-textarea"
              rows="6"
              maxlength="1000"
              placeholder="Skriv kort om kampen — taktikk, høydepunkter, læring …"
            ></textarea>
            <div v-if="reportInput.length > 900 || (reportSavedLabel && !isReportChanged)" class="report-meta">
              <span v-if="reportInput.length > 900" class="report-meta__count">{{ reportInput.length }} / 1000</span>
              <span v-if="reportSavedLabel && !isReportChanged" class="report-meta__saved">{{ reportSavedLabel }}</span>
            </div>
            <!-- Knappene finnes bare når det er noe å gjøre. En grå «Lagret»
                 som ikke kan trykkes var det tyngste på sida. -->
            <div class="report-edit-actions">
              <button
                type="button"
                class="ds-btn ds-btn--secondary report-cancel-btn"
                @click="cancelEditingReport"
              >
                Avbryt
              </button>
              <button
                v-if="isReportChanged"
                type="button"
                class="ds-btn ds-btn--primary report-save-btn"
                @click="saveReport"
              >
                Lagre referat
              </button>
            </div>
          </template>
        </div>
      </DisclosureSection>

      <!-- Gruppe 4: Spilletid — hva match mode faktisk målte.
           Lå før bare bak live-modus, der ingen andre enn treneren kom. -->
      <DisclosureSection
        v-if="hasPlayingTime"
        v-model="open.playtime"
        data-section="playtime"
        :style="{ order: sectionOrder.playtime }"
        label="Spilletid"
        empty-text=""
        :has-content="!!playingTimeSummary"
      >
        <template #summary>
          <span class="sum-chip sum-chip--squad">{{ playingTimeSummary }}</span>
        </template>

        <div class="sub-section">
          <MatchPlayingTime :match-id="match.id" :goals-by-player="goalCountByPlayer" :locked="isLocked" />
        </div>
      </DisclosureSection>
    </div>

    <!-- Match-meny (⋯-ikon på match-card) — endre tidspunkt + slett -->
    <Sheet :show="showMatchMenu" title="Mer" @close="showMatchMenu = false">
      <div class="match-menu">
        <button
          v-if="phase === 'etter' || hasResult"
          type="button"
          class="match-menu__item"
          @click="showMatchMenu = false; focusSummaryGroup()"
        >
          {{ hasResult ? 'Rediger resultat og scorere' : 'Legg inn resultat' }}
        </button>
        <button
          v-if="phase === 'etter' || hasResult"
          type="button"
          class="match-menu__item"
          @click="showMatchMenu = false; startEditingReport()"
        >
          {{ match.report ? 'Rediger referat' : 'Skriv referat' }}
        </button>
        <button
          type="button"
          class="match-menu__item"
          @click="showMatchMenu = false; openEditDateTime()"
        >
          Endre tidspunkt
        </button>
        <button
          type="button"
          class="match-menu__item match-menu__item--danger"
          @click="showMatchMenu = false; showDeleteDialog = true"
        >
          Slett kamp
        </button>
      </div>
    </Sheet>

    <!-- Ny dommer sheet (mounted at root so disclosure-toggle ikke unmounter input-state) -->
    <Sheet :show="customReferee" title="Ny dommer" @close="cancelCustomReferee">
      <div class="custom-referee-form">
        <input
          v-model="refereeInput"
          class="ds-input"
          placeholder="Dommerens navn"
          @keydown.enter="saveCustomReferee"
        />
        <input
          v-model="newPhone"
          class="ds-input"
          type="tel"
          inputmode="numeric"
          autocomplete="off"
          placeholder="Telefon (valgfritt, 8 siffer)"
          @keydown.enter="saveCustomReferee"
        />
        <div class="custom-referee-form__actions">
          <button
            type="button"
            class="ds-btn ds-btn--secondary ds-btn--sm"
            @click="cancelCustomReferee"
          >
            Avbryt
          </button>
          <button
            type="button"
            class="ds-btn ds-btn--primary ds-btn--sm"
            :disabled="!refereeInput.trim() || (newPhone && !isValidNewPhone)"
            @click="saveCustomReferee"
          >
            Legg til
          </button>
        </div>
      </div>
    </Sheet>

    <!-- Velgeren for laget på banen: hele troppen, gruppert på lag. -->
    <Sheet :show="visVelger" :title="velgerTittel" stor @close="lukkVelger">
      <div class="lv">
        <div v-if="!velgerPlass" class="lv__ferdig">
          <span class="lv__ferdig-tittel">Ferdig lag</span>
          <div class="ds-pills" role="group" aria-label="Sett opp et ferdig lag">
            <button v-for="slug in velgerLag" :key="slug" type="button" class="ds-pill" @click="settOppLag(slug)">{{ teamLabel(slug) }}</button>
          </div>
        </div>
        <input v-model="velgerSok" class="ds-input lv__sok" type="search" autocomplete="off" enterkeyhint="search" placeholder="Søk i troppen" aria-label="Søk i troppen" />
        <template v-for="g in velgerGrupper" :key="g.id">
          <h3 class="lv__tittel">{{ g.tittel }}</h3>
          <ul class="lv__liste">
            <li v-for="r in g.rader" :key="r.p.id">
              <button type="button" class="lv__rad" @click="velgSpiller(r.p)">
                <span class="lv__hvem">
                  <span class="lv__navn">{{ r.p.name }}</span>
                  <span v-if="r.pos" class="lv__pos">{{ r.pos }}</span>
                </span>
                <span v-if="r.hvor" class="lv__hvor">{{ r.hvor }}</span>
              </button>
            </li>
          </ul>
        </template>
        <p v-if="!velgerGrupper.length" class="lv__tomt">{{ velgerSok.trim() ? 'Ingen treff' : 'Alle er med i kampen' }}</p>
      </div>
    </Sheet>

    <!-- Målscorer sheet — tap-to-increment-flow -->
    <Sheet :show="showScorerSheet" title="Mål" @close="closeScorerSheet">
      <div class="scorer-form">
        <div v-if="players.length === 0 && !showNewPlayerForm" class="hospitant-empty" style="margin: 0;">
          Ingen spillere ennå.
        </div>

        <div v-else-if="!eligiblePlayers.length && !showNewPlayerForm" class="hospitant-empty" style="margin: 0;">
          Ingen spillere på laget ennå.
        </div>

        <template v-else>
          <div class="scorer-picker">
            <template v-for="team in [...lagIKampen, 'other']" :key="team">
              <div
                v-if="playersByTeam[team].length"
                class="scorer-picker__group"
              >
                <div class="scorer-picker__group-label">
                  {{ team === 'other' ? 'Uten lag' : teamLabel(team) }}
                </div>
                <div class="scorer-picker__row">
                  <button
                    v-for="p in playersByTeam[team]"
                    :key="p.id"
                    type="button"
                    :class="[
                      'scorer-picker__chip',
                      lagAv(p) ? `scorer-picker__chip--${lagAv(p)}` : '',
                      { 'scorer-picker__chip--active': lastTappedPlayerId === p.id },
                      { 'scorer-picker__chip--has-goals': goalCountForPlayer(p.id) > 0 }
                    ]"
                    @click="tapPlayerInPicker(p.id)"
                  >
                    {{ p.name }}<span
                      v-if="goalCountForPlayer(p.id) > 0"
                      class="scorer-picker__chip-count"
                    > ×{{ goalCountForPlayer(p.id) }}</span>
                  </button>
                </div>
              </div>
            </template>
          </div>
        </template>

        <button
          v-if="!showNewPlayerForm"
          type="button"
          class="ds-btn ds-btn--ghost scorer-form__newplayer-btn"
          @click="showNewPlayerForm = true"
        >
          + Ny spiller
        </button>

        <div v-else class="scorer-form__newplayer">
          <input
            v-model="newPlayerName"
            class="ds-input"
            placeholder="Navn"
            @keydown.enter="quickAddPlayer"
          />
          <div class="scorer-form__team-row">
            <button
              v-for="team in seasonTeams.map(t => t.slug)"
              :key="team"
              type="button"
              :class="[
                'scorer-picker__chip',
                `scorer-picker__chip--${team}`,
                { 'scorer-picker__chip--selected': newPlayerTeam === team }
              ]"
              @click="newPlayerTeam = newPlayerTeam === team ? '' : team"
            >
              {{ teamLabel(team) }}
            </button>
          </div>
          <div class="scorer-form__newplayer-actions">
            <button
              type="button"
              class="ds-btn ds-btn--secondary"
              @click="showNewPlayerForm = false"
            >
              Avbryt
            </button>
            <button
              type="button"
              class="ds-btn ds-btn--primary"
              :disabled="!newPlayerName.trim()"
              @click="quickAddPlayer"
            >
              Lagre + 1 mål
            </button>
          </div>
        </div>

        <!-- Bunn-actions: fjern fra siste tappet (når den har mål) + Ferdig -->
        <div class="scorer-form__bottom">
          <button
            v-if="lastTappedScorerEntry && lastTappedScorerEntry.count > 0"
            type="button"
            class="ds-btn ds-btn--secondary scorer-form__remove"
            @click="removeLastGoalForActivePlayer"
          >
            − Fjern mål fra {{ lastTappedScorerEntry.player?.name || 'spiller' }}
          </button>
          <button
            type="button"
            class="ds-btn ds-btn--primary scorer-form__done"
            @click="closeScorerSheet"
          >
            Ferdig
          </button>
        </div>
      </div>
    </Sheet>

    <Sheet :show="showEditDateTime" title="Endre tidspunkt" @close="cancelEditDateTime">
      <div class="edit-datetime-form">
        <div class="edit-datetime-form__row">
          <div class="edit-datetime-form__group">
            <label class="ds-label">Dato</label>
            <input v-model="editDateInput" type="date" class="ds-input" />
          </div>
          <div class="edit-datetime-form__group">
            <label class="ds-label">Tid</label>
            <input v-model="editTimeInput" type="time" class="ds-input" />
          </div>
        </div>
        <div class="edit-datetime-form__actions">
          <button
            type="button"
            class="ds-btn ds-btn--secondary ds-btn--sm"
            @click="cancelEditDateTime"
          >
            Avbryt
          </button>
          <button
            type="button"
            class="ds-btn ds-btn--primary ds-btn--sm"
            :disabled="!editDateInput || !isDateTimeChanged"
            @click="saveDateTime"
          >
            Lagre
          </button>
        </div>
      </div>
    </Sheet>

    <ConfirmDialog
      :show="showDeleteDialog"
      title="Slett kamp?"
      :message="`Er du sikker på at du vil slette ${match.home_team} vs ${match.away_team}?`"
      confirm-label="Slett"
      variant="warning"
      @confirm="handleDelete"
      @cancel="showDeleteDialog = false"
    />
  </div>

  <!-- Lenke til en kamp som ikke finnes (slettet, eller feil adresse). -->
  <div v-else class="desktop-container">
    <div class="ds-empty">
      <div class="ds-empty__title">Fant ikke kampen</div>
      <button type="button" class="ds-btn ds-btn--primary ds-empty__action" @click="router.replace('/kamper')">Til kamper</button>
    </div>
  </div>
</template>

<style scoped>
.md-skel__list {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-sm);
}

/* Match detail card — reuses global .match-card classes, adds team tag locally */

/* Låst kamp (avsluttet sesong) */
.locked-note {
  font-size: var(--ds-text-xs);
  font-weight: 500;
  color: var(--ds-color-text-tertiary);
  text-align: center;
  margin: 0;
}

/* ─── Toppen: to ikonknapper, så kampen som overskrift ────────────────── */
.md-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: var(--ds-space-sm);
}

.md-icon-btn { margin-left: calc(var(--ds-space-12) * -1); }.md-top .md-icon-btn { margin-left: 0; margin-right: calc(var(--ds-space-12) * -1); }
.md-skel__back { display: flex; align-items: center; min-height: 44px; }

.hero {
  margin-top: var(--ds-space-md);
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-md);
}

.hero__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  column-gap: var(--ds-space-md);
  align-items: start;
}

.hero__side {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--ds-space-12);
  min-width: 0;
  text-align: center;
}

.hero__team {
  /* Uten max-width vokser et langt navn ut av kolonnen og forbi skjermkanten. */
  max-width: 100%;
  font-size: var(--ds-text-sm);
  overflow-wrap: break-word;
  hyphens: auto;
  font-weight: var(--ds-weight-semibold);
  line-height: 1.25;
  color: var(--ds-color-text-primary);
}

.hero__mid {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--ds-space-sm);
  min-width: 84px;
  padding: var(--ds-space-sm) 0 0;
  margin: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
}

.hero__mid--tappable { cursor: pointer; -webkit-tap-highlight-color: transparent; }
.hero__mid--tappable:active .hero__big { color: var(--ds-color-text-secondary); }

.hero__big {
  font-family: var(--ds-font-display-sans);
  font-size: var(--ds-text-2xl);
  font-weight: var(--ds-weight-bold);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  line-height: 1;
  color: var(--ds-color-text-primary);
  white-space: nowrap;
}

.hero__big--tba { color: var(--ds-color-text-tertiary); }

.hero__sub {
  font-size: var(--ds-text-xs);
  font-weight: var(--ds-weight-medium);
  color: var(--ds-color-text-secondary);
  text-align: center;
}

.hero__scorers {
  list-style: none;
  margin: calc(-1 * var(--ds-space-xs)) 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--ds-space-2xs);
  min-width: 0;
}

.hero__scorer {
  font-size: var(--ds-text-xs);
  color: var(--ds-color-text-secondary);
  line-height: 1.4;
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hero__timing { margin-left: 0.4em; color: var(--ds-color-text-tertiary); font-variant-numeric: tabular-nums; }

/* Match mode CTA */
.match-mode-cta {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--ds-space-sm);
  width: 100%;
  padding: 0 var(--ds-space-lg);
  border: 1.5px solid var(--ds-color-accent);
  border-radius: var(--ds-radius-lg);
  background: var(--ds-color-accent);
  color: var(--ds-color-accent-text);
  font-family: var(--ds-font-body);
  font-size: var(--ds-text-md);
  font-weight: var(--ds-weight-semibold);
  cursor: pointer;
  transition: transform 160ms var(--ds-ease-pop, ease), filter 0.15s ease;
  -webkit-tap-highlight-color: transparent;
  min-height: var(--ds-btn-h-lg);
}

.cta-under { margin: var(--ds-space-sm) 0 0; text-align: center; font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); }
.match-mode-cta svg {
  width: 18px;
  height: 18px;
}

.match-mode-cta:active {
  transform: scale(0.98);
}

/* Alle toner har full tyngde her. Knappen er den eneste handlingen på
   kampsida, og da er den fylt — som Del inn på Hjem. På Hjem-kortet er
   prep og quiet fortsatt dempet, fordi Del inn er den fylte der. */

.match-mode-cta__dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: currentColor;
  animation: cta-dot-pulse 1.5s ease-out infinite;
}

@keyframes cta-dot-pulse {
  0% { box-shadow: 0 0 0 0 rgba(255, 255, 255, 0.55); }
  70% { box-shadow: 0 0 0 7px rgba(255, 255, 255, 0); }
  100% { box-shadow: 0 0 0 0 rgba(255, 255, 255, 0); }
}





.edit-datetime-form {
  margin-top: var(--ds-space-12);
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-12);
}

.edit-datetime-form__row {
  display: flex;
  gap: var(--ds-space-12);
}

.edit-datetime-form__group {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-xs);
}

.edit-datetime-form__actions {
  display: flex;
  gap: var(--ds-space-sm);
  justify-content: flex-end;
}

/* Override the flex:1 spread — center teams compactly in detail view */



/* Score-blokk på match-card (tappbar — åpner Resultat-seksjonen) */








/* Referee pill buttons - compact horizontal chips */
.referee-pills {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ds-space-sm);
}

.referee-pill {
  padding: var(--ds-space-sm) var(--ds-space-md);
  border: 1.5px solid var(--ds-color-border);
  border-radius: var(--ds-radius-full);
  background: var(--ds-color-bg-elevated);
  font-family: var(--ds-font-body);
  font-size: var(--ds-text-xs);
  font-weight: 500;
  color: var(--ds-color-text-secondary);
  cursor: pointer;
  transition: all 0.15s ease;
  -webkit-tap-highlight-color: transparent;
}

.referee-pill:hover {
  border-color: var(--ds-color-text-tertiary);
  color: var(--ds-color-text-primary);
}

.referee-pill--selected {
  border-color: var(--ds-color-accent);
  background: var(--ds-color-accent);
  color: var(--ds-color-accent-text);
}

.referee-pill--selected:hover {
  background: var(--ds-color-accent);
  border-color: var(--ds-color-accent);
  color: var(--ds-color-accent-text);
}

.referee-pill--other {
  border-style: dashed;
  display: inline-flex;
  align-items: center;
  gap: var(--ds-space-xs);
}

.referee-pill--other svg {
  width: 14px;
  height: 14px;
}

/* Progressive picker — trigger-knapp når tomt, kompakt resultat når valgt */
.picker-trigger {
  display: inline-flex;
  align-items: center;
  gap: var(--ds-space-sm);
  padding: var(--ds-space-sm) var(--ds-space-md);
  border: 1.5px dashed var(--ds-color-border);
  border-radius: var(--ds-radius-full);
  background: transparent;
  font-family: var(--ds-font-body);
  font-size: var(--ds-text-xs);
  font-weight: 500;
  color: var(--ds-color-text-secondary);
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, transform 0.13s cubic-bezier(0.23, 1, 0.32, 1);
  -webkit-tap-highlight-color: transparent;
}

.picker-trigger:hover {
  border-color: var(--ds-color-text-tertiary);
  color: var(--ds-color-text-primary);
}

.picker-trigger:active,
.picker-result:active {
  transform: scale(0.97);
}

.picker-trigger svg {
  width: 14px;
  height: 14px;
}

.picker-result {
  display: inline-flex;
  align-items: center;
  gap: var(--ds-space-12);
  padding: var(--ds-space-sm) var(--ds-space-sm) var(--ds-space-sm) var(--ds-space-md);
  border: 1px solid var(--ds-color-border-light);
  border-radius: var(--ds-radius-full);
  background: var(--ds-color-bg-elevated);
  font-family: var(--ds-font-body);
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.13s cubic-bezier(0.23, 1, 0.32, 1);
  -webkit-tap-highlight-color: transparent;
}

.picker-result:hover {
  border-color: var(--ds-color-text-tertiary);
}

.picker-result__name {
  font-size: var(--ds-text-sm);
  font-weight: 600;
  color: var(--ds-color-text-primary);
}

.picker-result__change {
  font-size: var(--ds-text-2xs);
  font-weight: 600;
  color: var(--ds-color-text-tertiary);
  padding: var(--ds-space-xs) var(--ds-space-12);
  border-radius: var(--ds-radius-full);
  background: var(--ds-color-bg-subtle, var(--ds-color-border-light));
}

/* Referee contact block (phone + Ring/SMS/Vipps) */
.referee-contact {
  margin-top: var(--ds-space-md);
  padding: var(--ds-space-12) var(--ds-space-md);
  border: 1px solid var(--ds-color-border-light);
  border-radius: var(--ds-radius-md);
  background: var(--ds-color-bg-elevated);
}

.referee-contact__phone {
  font-size: var(--ds-text-sm);
  font-weight: 600;
  color: var(--ds-color-text-primary);
  margin-bottom: var(--ds-space-12);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}

.referee-contact__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ds-space-sm);
}

.referee-contact__hint {
  margin-top: var(--ds-space-12);
  font-size: var(--ds-text-xs);
  color: var(--ds-color-text-tertiary);
  font-style: italic;
}

.custom-referee-form {
  margin-top: var(--ds-space-12);
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-sm);
}

.custom-referee-form__actions {
  display: flex;
  gap: var(--ds-space-sm);
  justify-content: flex-end;
}

.referee-contact__empty-title {
  font-size: var(--ds-text-sm);
  font-weight: 600;
  color: var(--ds-color-text-primary);
  margin-bottom: var(--ds-space-2xs);
}

.referee-contact__empty-subtitle {
  font-size: var(--ds-text-2xs);
  color: var(--ds-color-text-tertiary);
  margin-bottom: var(--ds-space-12);
}

.referee-add-phone__row {
  display: flex;
  gap: var(--ds-space-sm);
  align-items: stretch;
}

.referee-add-phone__row .ds-input {
  flex: 1;
  min-width: 0;
}

.referee-contact__hint-amount {
  margin-top: var(--ds-space-sm);
  font-size: var(--ds-text-2xs);
  color: var(--ds-color-text-tertiary);
}

.contact-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--ds-space-sm);
  padding: var(--ds-space-sm) var(--ds-space-md);
  border-radius: var(--ds-radius-md);
  font-family: var(--ds-font-body);
  font-size: var(--ds-text-xs);
  font-weight: 600;
  text-decoration: none;
  border: 1.5px solid transparent;
  cursor: pointer;
  transition: all 0.15s ease;
  -webkit-tap-highlight-color: transparent;
}

.contact-btn svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.contact-btn--neutral {
  background: var(--ds-color-bg);
  border-color: var(--ds-color-border);
  color: var(--ds-color-text-primary);
}

.contact-btn--neutral:hover {
  border-color: var(--ds-color-text-tertiary);
}

.contact-btn--vipps {
  background: #FF5B24;
  color: white;
}

.contact-btn--vipps:hover {
  background: #E85419;
}

.contact-btn .vipps-icon {
  width: 18px;
  height: 18px;
  border-radius: 4px;
}

/* Payer buttons - compact name-only row */
.payer-grid {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ds-space-sm);
}

.payer-btn {
  display: flex;
  align-items: center;
  gap: var(--ds-space-sm);
  padding: var(--ds-space-sm) var(--ds-space-md);
  border: 1px solid var(--ds-color-border);
  border-radius: var(--ds-radius-full);
  background: var(--ds-color-bg-elevated);
  cursor: pointer;
  transition:
    border-color var(--ds-duration-fast) var(--ds-ease-out),
    background-color var(--ds-duration-fast) var(--ds-ease-out);
  font-family: var(--ds-font-body);
  -webkit-tap-highlight-color: transparent;
}

@media (hover: hover) and (pointer: fine) {
  .payer-btn:hover {
    border-color: var(--ds-color-border-strong);
  }
}

.payer-btn:active {
  transform: scale(0.98);
}

.payer-btn__name {
  font-size: var(--ds-text-sm);
  font-weight: var(--ds-weight-medium);
  color: var(--ds-color-text-primary);
}

.payer-btn--selected {
  border-color: var(--ds-color-accent);
  background: var(--ds-color-accent);
  color: var(--ds-color-accent-text);
}

.payer-btn--selected .payer-btn__name {
  color: var(--ds-color-accent-text);
}

.payer-btn--selected svg {
  color: var(--ds-color-accent-text);
}

/* Resultat-form */
/* Score som helten — ekko-er kort-scoren, lagnavn som caption */
.score-edit {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: var(--ds-space-md);
  margin-top: var(--ds-space-xs);
}

.score-edit__side {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--ds-space-sm);
  min-width: 0;
  flex: 1;
  max-width: 120px;
}

.score-edit__input {
  width: 72px;
  height: 60px;
  padding: 0;
  text-align: center;
  font-family: var(--ds-font-display-sans, var(--ds-font-body));
  font-size: 1.75rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
  -moz-appearance: textfield;
}

.score-edit__input::-webkit-outer-spin-button,
.score-edit__input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.score-edit__dash {
  font-size: var(--ds-text-xl);
  font-weight: 500;
  color: var(--ds-color-text-tertiary);
  margin-top: var(--ds-space-md);
}

.score-edit__team {
  font-size: var(--ds-text-2xs);
  color: var(--ds-color-text-tertiary);
  text-align: center;
  line-height: 1.25;
}

/* Scorerne under resultatet i toppkortet. Én rad per spiller, minuttene
   høyrestilt i tabular-nums så de danner en kolonne uansett navnelengde.
   Ingen farget prikk: den viste primary_team, altså hvilket lag spilleren
   tilhører — i en kamprapport for ett lag betydde den i praksis «lånt inn». */






.sub-section__label--hoyre { justify-content: flex-end; }

.result-clear-btn {
  display: block;
  margin: var(--ds-space-sm) auto 0;
  color: var(--ds-color-text-tertiary);
}

/* Hospitanter */
.hospitant-empty {
  margin-top: var(--ds-space-12);
  font-size: var(--ds-text-xs);
  color: var(--ds-color-text-tertiary);
  font-style: italic;
}

.hospitant-pill__team {
  font-weight: 400;
  opacity: 0.8;
}

/* Same-day conflict: stille tekst, ikke en feilmarkering. */
.hospitant-pill__conflict {
  color: var(--ds-color-text-tertiary);
  font-weight: var(--ds-weight-regular);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.referee-pill--selected .hospitant-pill__conflict {
  color: inherit;
  opacity: 0.75;
}

/* ─── Kamptropp: laget (frafall) + lånespiller-grupper ──────────────── */
.sub-section__count {
  margin-left: var(--ds-space-sm);
  font-weight: var(--ds-weight-regular);
  font-size: var(--ds-text-xs);
  color: var(--ds-color-text-tertiary);
}

/* Laget-chips — lagfarget (egen tropp), trykk veksler frafall */
.squad-pill {
  display: inline-flex; align-items: center; gap: var(--ds-space-sm);
  padding: var(--ds-space-sm) var(--ds-space-md);
  border: 1.5px solid transparent; border-radius: var(--ds-radius-full);
  background: var(--ds-color-bg-subtle); color: var(--ds-color-text-secondary);
  font-family: var(--ds-font-body); font-size: var(--ds-text-xs); font-weight: var(--ds-weight-semibold);
  cursor: pointer; transition: all 0.15s ease; -webkit-tap-highlight-color: transparent;
}
.squad-pill[data-team="gronn"] { background: var(--ds-team-gronn-bg); color: var(--ds-team-gronn); }
.squad-pill[data-team="rod"]   { background: var(--ds-team-rod-bg);   color: var(--ds-team-rod); }
.squad-pill[data-team="hvit"]  { background: var(--ds-team-hvit-bg);  color: var(--ds-team-hvit); border-color: var(--ds-team-hvit-border); }
.squad-pill--out {
  text-decoration: line-through;
  opacity: 0.45;
  border-style: dashed;
  background: var(--ds-color-bg-subtle) !important;
  color: var(--ds-color-text-tertiary) !important;
}
.squad-pill__out-tag {
  text-decoration: none;
  font-size: var(--ds-text-2xs);
  font-weight: var(--ds-weight-bold);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ds-color-error);
}

/* Lånespiller-grupper */
.loan-group { margin-top: var(--ds-space-sm); }
.loan-group:first-child { margin-top: 0; }
.loan-group__label {
  display: flex; align-items: center; gap: var(--ds-space-xs);
  font-size: var(--ds-text-xs); font-weight: var(--ds-weight-semibold);
  color: var(--ds-color-text-secondary);
  margin-bottom: var(--ds-space-sm);
}
.loan-group__label--muted { color: var(--ds-color-text-tertiary); }
.loan-group__star { color: var(--ds-color-warning); font-size: var(--ds-text-2xs); }

/* Ekstra-kamper-badge på lånespiller-chip */
.extra-badge {
  display: inline-grid; place-items: center;
  min-width: 18px; height: 18px; padding: 0 var(--ds-space-xs); margin-left: var(--ds-space-2xs);
  border-radius: var(--ds-radius-full);
  background: var(--ds-color-bg-subtle); color: var(--ds-color-text-secondary);
  font-size: var(--ds-text-2xs); font-weight: var(--ds-weight-bold); font-variant-numeric: tabular-nums;
}
.referee-pill--selected .extra-badge { background: rgba(255,255,255,0.22); color: #fff; }

.loan-hint {
  margin: var(--ds-space-sm) 0 0;
  font-size: var(--ds-text-xs); color: var(--ds-color-text-tertiary);
}

.sum-chip--squad { color: var(--ds-color-text-secondary); }
.sum-chip--over { color: var(--ds-color-warm-text); font-weight: 600; }

/* Lånegrensa: nøytral når den holder, varm når den er passert. Ingen rød —
   det er et varsel, ikke en feil, og treneren kan ha grunn. */
.lanegrense {
  margin-bottom: var(--ds-space-md);
  padding: var(--ds-space-sm) var(--ds-space-md);
  border-radius: var(--ds-radius-lg);
  background: var(--ds-color-bg-subtle);
}
.lanegrense--over { background: var(--ds-color-warm-bg); }
.lanegrense__tall {
  font-size: var(--ds-text-sm);
  color: var(--ds-color-text-secondary);
}
.lanegrense__tall strong {
  color: var(--ds-color-text-primary);
  font-variant-numeric: tabular-nums;
}
.lanegrense--over .lanegrense__tall strong { color: var(--ds-color-warm-text); }
.lanegrense__tekst {
  margin: var(--ds-space-2xs) 0 0;
  font-size: var(--ds-text-xs);
  color: var(--ds-color-text-tertiary);
  text-wrap: pretty;
}
.lanegrense--over .lanegrense__tekst { color: var(--ds-color-text-secondary); }
.med-sist {
  margin-left: var(--ds-space-xs);
  font-size: var(--ds-text-2xs);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ds-color-text-tertiary);
}

/* ─── Match-meny (⋯-sheet) ──────────────────────────────────────────── */
.match-menu {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-xs);
  padding: var(--ds-space-xs) 0;
}

.match-menu__item {
  display: flex;
  align-items: center;
  gap: var(--ds-space-md);
  width: 100%;
  padding: var(--ds-space-md) var(--ds-space-xs);
  background: transparent;
  border: none;
  border-radius: 10px;
  font-family: var(--ds-font-body);
  font-size: var(--ds-text-sm);
  font-weight: 500;
  color: var(--ds-color-text-primary);
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  min-height: 48px;
  transition: background 0.15s ease, transform 160ms cubic-bezier(0.23, 1, 0.32, 1);
}

.match-menu__item:active {
  transform: scale(0.99);
}

@media (hover: hover) and (pointer: fine) {
  .match-menu__item:hover {
    background: var(--ds-color-bg-elevated);
  }
}

.match-menu__item--danger {
  color: var(--ds-color-error);
}

.match-menu__item svg {
  flex-shrink: 0;
}

/* ─── Summary-chips i collapsed disclosure-headere (lese-modus) ───────── */
/* Sammendraget er tekst, ikke brikker. */
.sum-chip {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: var(--ds-text-xs);
  font-weight: 500;
  color: var(--ds-color-text-secondary);
  white-space: nowrap;
}

/* Raden er høyrejustert. Uten krymping renner den over mot venstre og kutter
   starten av navnet («edrik V»). Nå er det dommernavnet som krymper; beløpet
   står helt. */
.sum-chip--squad, .sum-chip--more, .sum-chip--score, .sum-chip--payer { flex: none; }
.sum-chip--referee { flex: 0 1 auto; min-width: 0; }
/* På de smaleste skjermene får ikke dommernavnet plass ved siden av beløpet.
   Da står beløpet alene; navnet står når raden åpnes. */
@media (max-width: 359px) {
  .sum-chip--referee:has(+ .sum-chip--payer) { display: none; }
}

.sum-chip--score {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
}

.sum-chip--more {
  color: var(--ds-color-text-tertiary);
  font-weight: 600;
}




/* ─── Seksjonene: myke grupper, som dagene i kamplista ─────────────────── */
/* Laget på banen. Drakta får lagets farge; Hvit og lag uten egen farge får
   tekstfargen, så kanten syns på hvit drakt. */
.kamp-laget { --accent-text: var(--ds-color-text-primary); }
.kamp-laget[data-team="gronn"] { --accent-text: var(--ds-team-gronn); }
.kamp-laget[data-team="rod"] { --accent-text: var(--ds-team-rod); }
.kamp-laget__topp {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ds-space-sm);
  margin-bottom: var(--ds-space-md);
}
.kamp-laget__tittel {
  margin: 0;
  font-size: var(--ds-text-sm);
  font-weight: 600;
  letter-spacing: normal;
  color: var(--ds-color-text-secondary);
}
.kamp-laget__tittel { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kamp-laget__tittel--valg { color: var(--ds-color-text-primary); }
.kamp-laget__endre { flex: none; }
.kamp-laget :deep(.lb) { max-width: 380px; }

/* Velgeren for laget på banen */
.lv { display: flex; flex-direction: column; }
.lv__ferdig {
  display: flex; align-items: center; justify-content: space-between; gap: var(--ds-space-md);
  margin-bottom: var(--ds-space-lg);
}
.lv__ferdig-tittel { font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-primary); }
.lv__sok { min-height: 52px; border-radius: var(--ds-radius-full); padding-inline: var(--ds-space-20); }
.lv__tittel {
  margin: var(--ds-space-lg) 0 var(--ds-space-xs);
  font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold); letter-spacing: normal;
  color: var(--ds-color-text-tertiary);
}
.lv__liste { list-style: none; margin: 0; padding: 0; }
.lv__liste li + li { border-top: var(--ds-border-width) solid var(--ds-color-border-light); }
.lv__rad {
  width: 100%; min-height: 60px; padding: var(--ds-space-sm) 0;
  display: flex; align-items: center; gap: var(--ds-space-12);
  border: 0; background: none; text-align: left; font: inherit; color: var(--ds-color-text-primary);
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.lv__hvem { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.lv__navn { font-weight: var(--ds-weight-semibold); }
.lv__pos { font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lv__hvor { flex: none; font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); }
.lv__tomt { margin: var(--ds-space-lg) 0; color: var(--ds-color-text-tertiary); }

.detail-disclosures {
  display: flex;
  flex-direction: column;
  /* Seksjonene byttes om med `order` etter kampens fase, så alle får strek
     over — også den øverste, som da skiller lista fra knappen. */
}

.detail-disclosures :deep(.disclosure),
.detail-disclosures :deep(.disclosure--open) {
  border: none;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}

/* Rader med strek mellom, som på Hjem. Ingen grå bokser. */
.detail-disclosures :deep(.disclosure) {
  border-top: 1px solid var(--ds-color-border);
}

.detail-disclosures :deep(.disclosure__header) {
  padding: 0;
  min-height: 60px;
}

@media (hover: hover) and (pointer: fine) {
  .detail-disclosures :deep(.disclosure__header:hover) { background: transparent; }
}

.detail-disclosures :deep(.disclosure__label) {
  font-size: var(--ds-text-md);
  font-weight: var(--ds-weight-medium);
  letter-spacing: 0;
  text-transform: none;
  color: var(--ds-color-text-primary);
}

.detail-disclosures :deep(.disclosure__summary) {
  font-size: var(--ds-text-sm);
  color: var(--ds-color-text-secondary);
}

.detail-disclosures :deep(.disclosure__summary--rich) { gap: var(--ds-space-sm); }

.detail-disclosures :deep(.disclosure--open .disclosure__inner) {
  padding: 0 0 var(--ds-space-lg);
}

.sub-section {
  padding-top: var(--ds-space-md);
}

.sub-section:first-child {
  padding-top: var(--ds-space-xs);
}

.sub-section + .sub-section {
  margin-top: var(--ds-space-20);
  padding-top: var(--ds-space-xs);
}

.sub-section__label {
  display: flex;
  align-items: baseline;
  gap: var(--ds-space-sm);
  font-size: var(--ds-text-xs);
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
  color: var(--ds-color-text-secondary);
  margin-bottom: var(--ds-space-sm);
}

.sub-section__hint {
  font-size: var(--ds-text-2xs);
  font-weight: 500;
  letter-spacing: 0;
  text-transform: none;
  color: var(--ds-color-success, var(--ds-color-text-tertiary));
  margin-left: auto;
}

.sub-section__label--soft {
  font-size: var(--ds-text-2xs);
  letter-spacing: 0;
  font-weight: 500;
  color: var(--ds-color-text-tertiary);
  margin-bottom: var(--ds-space-sm);
}

/* ─── Målscorere ──────────────────────────────────────────────────────── */
.scorer-pills {
  margin-bottom: var(--ds-space-12);
}

.scorer-pill {
  position: relative;
  padding-left: var(--ds-space-20);
}

.scorer-pill__count {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  margin-left: var(--ds-space-xs);
}

/* Scorer-edit-sheet ─ vis spillerinfo + fjern-knapper */
.scorer-edit-summary {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--ds-space-12);
  padding: var(--ds-space-md) var(--ds-space-md);
  border: 1px solid var(--ds-color-border-light);
  border-radius: var(--ds-radius-md);
  background: var(--ds-color-bg-elevated);
}

.scorer-edit-summary__chip {
  display: inline-flex;
  align-items: center;
  padding: var(--ds-space-xs) var(--ds-space-12) var(--ds-space-xs) var(--ds-space-lg);
  border-radius: var(--ds-radius-full);
  background: var(--ds-color-bg);
  border: 1px solid var(--ds-color-border);
  font-size: var(--ds-text-xs);
  font-weight: 600;
  color: var(--ds-color-text-primary);
  position: relative;
}

.scorer-edit-summary__chip::before {
  content: '';
  position: absolute;
  left: 9px;
  top: 50%;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  transform: translateY(-50%);
  background: var(--ds-color-text-tertiary);
}

.scorer-edit-summary__chip.scorer-picker__chip--gronn::before { background: var(--ds-team-gronn); }
.scorer-edit-summary__chip.scorer-picker__chip--rod::before { background: var(--ds-team-rod); }
.scorer-edit-summary__chip.scorer-picker__chip--hvit::before {
  background: var(--ds-team-hvit-bg);
  border: 1px solid var(--ds-team-hvit-border);
}

.scorer-edit-summary__text {
  font-size: var(--ds-text-sm);
  color: var(--ds-color-text-secondary);
  line-height: 1.4;
}

.scorer-edit-summary__text strong {
  color: var(--ds-color-text-primary);
  font-weight: 700;
}

.scorer-pill::before {
  content: '';
  position: absolute;
  left: 6px;
  top: 50%;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  transform: translateY(-50%);
  background: var(--ds-color-text-tertiary);
}

.scorer-pill--gronn::before { background: var(--ds-team-gronn); }
.scorer-pill--rod::before { background: var(--ds-team-rod); }
.scorer-pill--hvit::before {
  background: var(--ds-team-hvit-bg);
  border: 1px solid var(--ds-team-hvit-border);
}

.scorers-label {
  margin-top: var(--ds-space-lg);
}

.scorers-block__hint {
  margin-top: var(--ds-space-12);
  font-size: var(--ds-text-2xs);
  color: var(--ds-color-warm-text, var(--ds-color-text-tertiary));
  font-style: italic;
}

/* Scorer-Sheet */
.scorer-form {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-md);
  margin-top: var(--ds-space-12);
}

.scorer-form__label {
  font-size: var(--ds-text-sm);
  font-weight: 600;
  letter-spacing: normal;
  color: var(--ds-color-text-tertiary);
}

.scorer-picker {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-12);
}

.scorer-picker__group-label {
  font-size: var(--ds-text-sm);
  font-weight: 600;
  letter-spacing: normal;
  color: var(--ds-color-text-tertiary);
  margin-bottom: var(--ds-space-sm);
}

.scorer-picker__row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ds-space-sm);
}

.scorer-picker__chip {
  padding: var(--ds-space-12) var(--ds-space-md) var(--ds-space-12) var(--ds-space-lg);
  min-height: 44px;
  border: 1.5px solid var(--ds-color-border);
  border-radius: var(--ds-radius-full);
  background: var(--ds-color-bg-elevated);
  font-family: var(--ds-font-body);
  font-size: var(--ds-text-sm);
  font-weight: 500;
  color: var(--ds-color-text-secondary);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, transform 160ms cubic-bezier(0.23, 1, 0.32, 1);
  -webkit-tap-highlight-color: transparent;
  position: relative;
}

.scorer-picker__chip--has-goals {
  border-color: var(--ds-color-accent);
  color: var(--ds-color-text-primary);
  font-weight: 600;
}

.scorer-picker__chip--active {
  background: var(--ds-color-accent);
  border-color: var(--ds-color-accent);
  color: var(--ds-color-accent-text);
}

.scorer-picker__chip--active::before {
  /* prikken er fortsatt fargestripe, sikre kontrast på mørk accent */
  outline: 2px solid var(--ds-color-accent-text);
  outline-offset: -1px;
}

.scorer-picker__chip-count {
  font-weight: 700;
  margin-left: var(--ds-space-xs);
  font-variant-numeric: tabular-nums;
}

.scorer-picker__chip:active {
  transform: scale(0.97);
}

.scorer-picker__chip::before {
  content: '';
  position: absolute;
  left: 8px;
  top: 50%;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  transform: translateY(-50%);
  background: var(--ds-color-text-tertiary);
}

.scorer-picker__chip--gronn::before { background: var(--ds-team-gronn); }
.scorer-picker__chip--rod::before { background: var(--ds-team-rod); }
.scorer-picker__chip--hvit::before {
  background: var(--ds-team-hvit-bg);
  border: 1px solid var(--ds-team-hvit-border);
}

.scorer-picker__chip--selected {
  border-color: var(--ds-color-accent);
  background: var(--ds-color-accent);
  color: var(--ds-color-accent-text);
}

.scorer-form__newplayer-btn {
  align-self: flex-start;
  color: var(--ds-color-accent);
  min-height: 44px;
  padding: var(--ds-space-12) var(--ds-space-md);
  font-size: var(--ds-text-sm);
}

.scorer-form__hint {
  margin: 0 0 var(--ds-space-xs);
  font-size: var(--ds-text-xs);
  color: var(--ds-color-text-tertiary);
  line-height: 1.4;
}

.scorer-form__bottom {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-12);
  margin-top: var(--ds-space-12);
  padding-top: var(--ds-space-md);
  border-top: 1px solid var(--ds-color-border-light);
}

.scorer-form__remove {
  min-height: 48px;
  font-size: var(--ds-text-sm);
  font-weight: 600;
  padding: var(--ds-space-12) var(--ds-space-20);
  border-radius: var(--ds-radius-md);
  width: 100%;
  color: var(--ds-color-error);
  border-color: var(--ds-color-error-light, var(--ds-color-border));
}

.scorer-form__done {
  min-height: 52px;
  font-size: var(--ds-text-base);
  font-weight: 600;
  padding: var(--ds-space-md) var(--ds-space-20);
  border-radius: var(--ds-radius-md);
  width: 100%;
}

.scorer-form__newplayer {
  display: flex;
  flex-direction: column;
  gap: var(--ds-space-sm);
  padding: var(--ds-space-12);
  border: 1px dashed var(--ds-color-border);
  border-radius: 10px;
  background: var(--ds-color-bg-elevated);
}

.scorer-form__team-row {
  display: flex;
  gap: var(--ds-space-sm);
}

.scorer-form__newplayer-actions {
  display: flex;
  gap: var(--ds-space-sm);
  justify-content: flex-end;
}

.scorer-form__actions {
  display: flex;
  align-items: center;
  gap: var(--ds-space-sm);
  margin-top: var(--ds-space-xs);
}

.scorer-form__spacer { flex: 1; }

.scorer-form__delete {
  color: var(--ds-color-error);
}

/* ─── Kampreferat ─────────────────────────────────────────────────────── */
.report-textarea {
  width: 100%;
  resize: vertical;
  min-height: 120px;
  line-height: 1.5;
  font-family: var(--ds-font-body);
}

.report-meta {
  display: flex;
  justify-content: space-between;
  margin-top: var(--ds-space-sm);
  font-size: var(--ds-text-2xs);
  color: var(--ds-color-text-tertiary);
  font-variant-numeric: tabular-nums;
}

.report-meta__saved {
  color: var(--ds-color-success, var(--ds-color-text-tertiary));
}

.report-save-btn {
  flex: 1;
  min-height: 48px;
  font-size: var(--ds-text-sm);
  font-weight: 600;
  padding: var(--ds-space-12) var(--ds-space-20);
  border-radius: var(--ds-radius-md);
}

.report-cancel-btn {
  min-height: 48px;
  font-size: var(--ds-text-sm);
  font-weight: 500;
  padding: var(--ds-space-12) var(--ds-space-20);
  border-radius: var(--ds-radius-md);
}

.report-edit-actions {
  display: flex;
  gap: var(--ds-space-12);
  margin-top: var(--ds-space-12);
}

.report-edit-link {
  margin-left: auto;
  background: transparent;
  border: none;
  padding: var(--ds-space-xs) var(--ds-space-sm);
  font-family: var(--ds-font-body);
  font-size: var(--ds-text-2xs);
  font-weight: 500;
  color: var(--ds-color-accent);
  cursor: pointer;
  letter-spacing: 0;
  text-transform: none;
  border-radius: 6px;
  -webkit-tap-highlight-color: transparent;
}

.report-edit-link:active {
  opacity: 0.6;
}

@media (hover: hover) and (pointer: fine) {
  .report-edit-link:hover {
    background: var(--ds-color-bg-elevated);
  }
}

.report-read {
  margin: 0;
  padding: var(--ds-space-md) var(--ds-space-md);
  border-radius: var(--ds-radius-md);
  background: var(--ds-color-bg, var(--ds-color-bg-elevated));
  border: 1px solid var(--ds-color-border-light);
  font-size: var(--ds-text-sm);
  line-height: 1.55;
  color: var(--ds-color-text-primary);
  white-space: pre-wrap;
  word-wrap: break-word;
}
</style>
