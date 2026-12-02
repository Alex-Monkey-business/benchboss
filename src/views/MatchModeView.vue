<script setup>
import Ikon from '../components/Ikon.vue'
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { navHidden } from '../lib/shell'
import { useRoute, useRouter } from 'vue-router'
import { useMatches } from '../composables/useMatches'
import { usePlayers } from '../composables/usePlayers'
import { useMatchMode } from '../composables/useMatchMode'
import { useMatchGoals } from '../composables/useMatchGoals'
import { useToast } from '../composables/useToast'
import { useAuth } from '../stores/auth'
import { teamColorsForMatch, isHomeMatch, teamLabel, teamSlugs } from '../lib/matchMeta'
import { kampeneSammeKveld, lagIKamp, kveldLager } from '../lib/kveld'
import { plasserLag } from '../lib/oppstilling'
import { useSeasonTeams } from '../composables/useSeasonTeams'
import { useOppstilling } from '../composables/useOppstilling'
import { formationFor, PLAYERS_ON_PITCH_OPTIONS } from '../lib/formations'
import { positionForSlot, positionLabel, slotLabel, splitByFit, fitsPosition } from '../lib/playerPositions'
import Sheet from '../components/Sheet.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { meldEvent } from '../lib/sporing'
import { supabase, isSupabaseConfigured } from '../supabase'
import { poster, paSvar, forkastFor } from '../lib/kampKo'

const route = useRoute()
const router = useRouter()
const {
  matches: alleKamper, matchPlayers: alleInnlan, matchAbsences: altFravaer,
  getMatch, updateMatch, fetchMatchPlayers, fetchMatchAbsences, ensureMatches, fetchSeasonAbsences, fravaerKjent,
  setMatchPlayers, toggleAbsence
} = useMatches()
const { seasonTeam } = useSeasonTeams()
const { hent: hentOppstilling, laste: lagetsPlasser } = useOppstilling()
const { goals: allGoals, fetchMatchGoals, addGoal, removeGoal } = useMatchGoals()
const { players, fetchPlayers } = usePlayers()
const {
  session, stints, currentClock, isRunning, now, serverOffset,
  startClockTick, stopClockTick,
  fetchSession, fetchStints,
  saveSetup, startMatch, pauseClock, resumeClock, endHalfAt, startNextHalf, startedEarlier, substitute, undoSubstitute, swapKeeper, swapFieldPositions, finishMatch, resetMatch,
  isOnField, roleOf, positionOf, playerAtPosition, playingTimeByPlayer,
  remote, syncState, changeScore, sesjonKjent, sesjonFraLager
} = useMatchMode()
const { show: showToast } = useToast()
const { setSessionHold, sessionLost, activeCohort } = useAuth()

// En sesjon som utløper her skal ikke gi en redirect. Storen holder tilbake
// opprydningen så lenge dette viewet lever; vi sier bare fra.
watch(sessionLost, lost => {
  if (lost) showToast('Du er logget ut. Fullfør kampen og logg inn igjen etterpå.', 'error', 0)
})

const matchId = route.params.id
const match = ref(null)
const matchPlayerIds = ref([])
const matchAbsenceIds = ref([])
const loading = ref(true)

// Formasjonen følger kullets spillform (5er/7er/9er/11er). y måles fra topp;
// vi angriper oppover (spiss øverst). Slot-IDene er de lagrede stints kjenner.
const FORMATION = formationFor(activeCohort.value?.players_on_pitch)
// Posisjonen bak en slot avhenger av spillformen (d1 = venstre back i 9er).
const SPILLFORM = PLAYERS_ON_PITCH_OPTIONS.includes(activeCohort.value?.players_on_pitch) ? activeCohort.value.players_on_pitch : 7

// Setup
const assignments = ref({})   // slotId -> playerId
// Plassen som er trykket på i oppsettet. Samme grep som i kampen: neste trykk
// på benken setter spilleren der, på en annen plass bytter de, samme avbryter.
const valgtPlass = ref(null)

// Live
const armedBenchId = ref(null)
// Spilleren på banen som er trykket på. Neste trykk avgjør: en på benken er
// et bytte, en annen på banen er et plassbytte, samme spiller avbryter.
const valgtPaBanen = ref(null)
// Siste bytte, med kvitteringen som trengs for å angre det. Står i linja over
// benken i fem sekunder, ikke som et varsel over banen.
const angre = ref(null)
const showFinish = ref(false)
const showReset = ref(false)
const showScorer = ref(false)

let wakeLock = null
// Usant etter unmount. Forlater treneren skjermen mens oppstarten venter på
// nettet, skal ikke resten kjøre: da ble intervallet, wake lock, lytterne og
// sesjonsholdet satt opp ETTER at onUnmounted hadde ryddet — og ble hengende.
let alive = true

onMounted(async () => {
  // Appen har som regel alt fra før: kampen og troppen fra lista, sesjonen
  // fra kampsida eller fra kampene samme kveld. Da tegnes banen nå, og fersk
  // tilstand hentes etterpå. Før sto skjermen og lastet hver gang.
  // Bare i oppsettet: en kamp i gang trenger klokka og periodene fra serveren.
  // Etter en omstart kommer oppstillingen og frafallet fra lageret: kamplista,
  // Hjem og kampsida husker dem. Før ventet banen på serveren hver gang appen
  // var åpnet på nytt, også når du kom rett fra Hjem-kortet.
  let rask = false
  const kjent = alleKamper.value.find(m => m.id === matchId)
  // En treningskamp uten oppstilling forhåndsplasseres med lagets faste
  // plasser, og de må hentes først: den går den vanlige veien.
  const fraLager = kjent?.kind === 'treningskamp' && !sesjonFraLager(matchId)?.lineup ? undefined : sesjonFraLager(matchId)
  const harSesjon = kveldLager.sesjoner.has(matchId) || sesjonKjent(matchId) || fraLager !== undefined
  const harFravaer = kjent && (kveldLager.fravaer.has(kjent.season_id) || fravaerKjent(kjent.season_id))
  // Treningskamper har ikke noe oppsett her (se under): ingen bane før vi vet
  // om kampen går.
  if (kjent && kjent.kind !== 'treningskamp' && players.value.length && harSesjon && harFravaer) {
    const lagret = kveldLager.sesjoner.has(matchId) ? kveldLager.sesjoner.get(matchId)
      : sesjonKjent(matchId) ? session.value : fraLager
    if (!lagret || lagret.status === 'setup') {
      match.value = kjent
      matchPlayerIds.value = alleInnlan.value.filter(x => x.match_id === matchId).map(x => x.player_id)
      matchAbsenceIds.value = altFravaer.value.filter(x => x.match_id === matchId).map(x => x.player_id)
      session.value = lagret
      hydrateLineup()
      if (kjent.kind === 'treningskamp' && !lagret?.lineup) forhandsplasser()
      loading.value = false
      rask = true
    }
  }

  // Ett kall gir sesjon, perioder, scorere, resultat og serverens klokke.
  // Alt hentes samtidig, ikke etter hverandre.
  const [, hentet, inn, ute, st] = await Promise.all([
    fetchPlayers(),
    getMatch(matchId),
    fetchMatchPlayers(matchId),
    fetchMatchAbsences(matchId),
    syncState(matchId, { tross: true }).catch(() => null)
  ])
  if (!alive) return
  // Feilet hentingen midt i et raskt bytte, står det vi viste.
  match.value = hentet || (rask ? match.value : null)
  if (match.value) {
    if (hentet) { matchPlayerIds.value = inn; matchAbsenceIds.value = ute }
    // Uten Supabase (demo) går det som før.
    if (!st) await Promise.all([fetchSession(matchId), fetchStints(matchId), fetchMatchGoals(matchId)])
    if (!alive) return
    // Kampen var allerede ferdig da du kom hit: send til kampsida. Match mode
    // er klokka og byttene — når kampen er historie er det feil modus, og
    // «Start på nytt» ligger ett feiltrykk unna en spilletid som er fasit.
    // Avslutter du kampen mens du STÅR her, blir du: sammendraget rett etter
    // sluttsignalet er hele poenget med ferdig-skjermen.
    if (session.value?.status === 'finished') {
      router.replace(`/kamp/${matchId}`)
      return
    }
    // Treningskamper har ingen klokke: de settes opp på kampsida. Bare en
    // kamp som alt går (startet før dette ble endret) får bli her.
    if (match.value.kind === 'treningskamp' && !['running', 'paused'].includes(session.value?.status)) {
      router.replace(`/kamp/${matchId}`)
      return
    }
    // I et raskt bytte står banen alt. Endret noen den i mellomtida, tar
    // vakta på sesjonen det — ikke en ny innlasting oppå det du nettopp gjorde.
    if (!rask) hydrateLineup()
    if (match.value.kind === 'treningskamp') {
      // Resten av kvelden trengs for kampvelgeren og «spiller en annen kamp».
      // Ikke ventet på: banen skal ikke stå og laste for det.
      const sesong = match.value.season_id
      Promise.resolve(ensureMatches(sesong)).catch(() => {})
      Promise.resolve(fetchSeasonAbsences(sesong)).then(() => kveldLager.fravaer.add(sesong)).catch(() => {})
      if (!rask && session.value?.status !== 'running' && session.value?.status !== 'paused' && !session.value?.lineup) {
        await hentOppstilling().catch(() => {})
        if (!alive) return
        forhandsplasser()
      }
    }
  }
  loading.value = false
  startClockTick()
  setSessionHold(true)
  requestWakeLock()
  document.addEventListener('visibilitychange', onVisibility)
  startSync()
  // Ikke-passiv så vi kan stoppe scroll KUN mens et dra er i gang (se drag-blokk).
  window.addEventListener('touchmove', preventScrollWhileDragging, { passive: false })
})
onUnmounted(() => {
  alive = false
  navHidden.value = false
  huskSesjon()
  flushLineupSave()
  clearTimeout(pressTimer)
  clearInterval(syncTimer)
  stopClockTick()
  // Slippes holdet mens sesjonen er tapt, rydder storen opp nå — etter kampen.
  setSessionHold(false)
  releaseWakeLock()
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('touchmove', preventScrollWhileDragging)
  avSvar()
})

// ── Uten nett ───────────────────────────────────────────────────────────────
// Mål, scorere og bytter går gjennom kampkøen og står på skjermen med en gang.
// Så lenge noe venter, står det én stille linje i toppen — ingen toast per
// trykk. Når køen er tom, hentes kampen på nytt.
const ikkeLagret = computed(() => poster(matchId).length > 0)
watch(ikkeLagret, (na, for_) => { if (for_ && !na) synk() })
const avSvar = paSvar((post, svar, feil) => {
  if (post.matchId !== matchId) return
  // Scorere har sin egen beskjed (useMatchGoals).
  if (feil) return post.type === 'scorer' || post.type === 'fjernScorer' ? undefined : reportError(feil)
  if (svar?.ok !== false) return
  // Et bytte som avvises fordi det allerede er gjort (et tidligere forsøk
  // nådde fram, eller en annen trener gjorde det samme), er ikke en feil.
  if (post.type === 'bytte') {
    const apen = id => (svar.stints || []).some(s => s.player_id === id && s.off_clock == null)
    if (apen(post.args.p_inn) && !apen(post.args.p_ut)) return
  }
  reportError({ konflikt: true })
})


// ── Lagret oppstilling (setup) ───────────────────────────────────────────────
// Hver endring autolagres (debounced) til sesjonsraden, så oppstillingen kan
// gjøres klar lenge før avspark. Spillere som har fått frafall siden sist
// filtreres bort ved innlasting.
let lineupTimer = null
let lineupDirty = false
// Sant når denne skjermen har lagret en oppstilling, også før sesjonen er hentet tilbake.
let harLagret = false
// Sant mens oppstillingen fylles fra serveren. Da er ingenting endret, og
// ingenting skal lagres: før skrev det å bare ÅPNE oppsettet raden på nytt,
// og en telefon med gammel kopi overskrev en kamp som var i gang.
let hydrating = false

// Stille kvittering etter autolagring — vises kort, ellers usynlig.
const lineupSaved = ref(false)
let savedTimer = null
function markSaved() {
  lineupSaved.value = true
  clearTimeout(savedTimer)
  savedTimer = setTimeout(() => { lineupSaved.value = false }, 2000)
}

// ── Første bytterunde ────────────────────────────────────────────────────────
//
// Dere avtaler i garderoben hvem som byttes først. Før gjettet appen: ved
// avspark har alle null, og da sorterte den på navn — «William inn for Isak»
// var alfabetet, ikke planen. Nå lagres avtalen som par [inn, ut] sammen med
// oppstillingen (nøkkelen `plan` i lineup-JSON-en, ingen ny kolonne), og
// forslagsknappen bruker den først. Bare første runde: resten styres av klokka.
const plan = ref([])          // [{ inn, ut }] — spiller-id-er
const planArm = ref(null)     // benkespiller som venter på en på banen
// Planen er et eget valg. Før tok den over benken så snart laget var fullt,
// og samme trykk betydde plutselig noe annet.
const planModus = ref(false)
// Benkespiller som venter på en plass (tapp spiller, så plass) — samme grep
// som et bytte i kampen.
const plasserArm = ref(null)

function setupPatch() {
  return { lineup: { ...assignments.value, plan: plan.value.map(p => [p.inn, p.ut]) } }
}

function hydrateLineup() {
  if (session.value?.status !== 'setup' || !session.value.lineup) return
  const valid = new Set(squad.value.map(p => p.id))
  hydrating = true
  const { plan: lagret, ...slots } = session.value.lineup
  assignments.value = Object.fromEntries(
    Object.entries(slots).filter(([, pid]) => valid.has(pid))
  )
  plan.value = lesPlan(lagret).filter(p => valid.has(p.inn) && valid.has(p.ut))
  // Etter at Vue har kjørt watcherne for endringene over, ikke før.
  nextTick(() => { hydrating = false })
}

function lesPlan(raw) {
  return Array.isArray(raw) ? raw.filter(x => Array.isArray(x) && x[0] && x[1]).map(([inn, ut]) => ({ inn, ut })) : []
}

// Et par gjelder bare så lenge inn står på benken og ut på banen. Flyttes noen
// i oppstillinga, faller paret stille bort — det er ikke en feil, planen bare
// stemmer ikke lenger.
watch(assignments, () => {
  if (hydrating) return
  const inne = new Set(Object.values(assignments.value))
  const before = plan.value.length
  plan.value = plan.value.filter(p => !inne.has(p.inn) && inne.has(p.ut))
  if (planArm.value && inne.has(planArm.value)) planArm.value = null
  if (plan.value.length !== before) scheduleSetupSave()
}, { deep: true })

watch(plan, () => {
  if (hydrating) return
  if (phase.value === 'setup' && session.value) scheduleSetupSave()
}, { deep: true })

const planKandidater = computed(() =>
  unassigned.value.filter(p => !plan.value.some(x => x.inn === p.id))
)

function armPlan(id) { planArm.value = planArm.value === id ? null : id }

function planlegg(utId) {
  const inn = planArm.value
  if (!inn || !utId) return
  planArm.value = null
  if (plan.value.some(p => p.ut === utId)) return
  plan.value = [...plan.value, { inn, ut: utId }]
}

function fjernPlan(i) {
  plan.value = plan.value.filter((_, idx) => idx !== i)
}

function flushLineupSave() {
  clearTimeout(lineupTimer)
  if (!lineupDirty) return
  lineupDirty = false
  harLagret = true
  saveSetup(matchId, setupPatch()).catch(() => { /* best effort */ })
}

function scheduleSetupSave() {
  lineupDirty = true
  clearTimeout(lineupTimer)
  lineupTimer = setTimeout(() => {
    lineupDirty = false
    harLagret = true
    saveSetup(matchId, setupPatch()).then(markSaved).catch(reportError)
  }, 600)
}

watch(assignments, () => {
  if (hydrating) return
  if (phase.value !== 'setup') return
  // Nullstilt og tom — ikke gjenopprett sesjonsraden bare for å lagre {}.
  if (!session.value && !Object.keys(assignments.value).length) return
  scheduleSetupSave()
}, { deep: true })


async function requestWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen') } catch { /* ok */ }
}
function releaseWakeLock() {
  try { wakeLock?.release?.() } catch { /* noop */ }
  wakeLock = null
}
function onVisibility() {
  if (document.visibilityState === 'visible' && !wakeLock) requestWakeLock()
  // Appen går i bakgrunnen — få ut en evt. ventende oppstillings-lagring nå.
  if (document.visibilityState === 'hidden') flushLineupSave()
  else synk()
}

// ── Flere trenere ───────────────────────────────────────────────────────────
// Skjermen henter kampen hvert tredje sekund mens den er synlig, og med én
// gang den kommer tilbake fra bakgrunnen. Ikke midt i et dra, og ikke mens en
// endring i oppstillingen venter på å bli lagret: da er det denne telefonen
// som vet best.
const SYNC_MS = 3000
let syncTimer = null
function startSync() {
  clearInterval(syncTimer)
  syncTimer = setInterval(synk, SYNC_MS)
}
async function synk() {
  if (document.visibilityState !== 'visible' || dragId.value || lineupDirty || !alive) return
  if (phase.value === 'done') return
  try { await syncState(matchId) } catch { /* neste runde prøver igjen */ }
}

// Resultat og scorere fra serveren — også de en annen trener førte.
watch(remote, r => {
  if (!r || r.matchId !== matchId || !match.value) return
  if (r.score) Object.assign(match.value, r.score)
  allGoals.value = allGoals.value.filter(g => g.match_id !== matchId).concat(r.goals)
})

// En annen trener endret oppstillingen: vis den, så lenge ingen endring her
// venter og velgeren ikke står åpen.
watch(() => JSON.stringify(session.value?.lineup || null), (ny, gammel) => {
  if (ny === gammel || phase.value !== 'setup' || lineupDirty || valgtPlass.value) return
  const her = JSON.stringify(setupPatch().lineup)
  if (ny !== her) hydrateLineup()
})

// Kampen ble startet, avsluttet eller nullstilt på en annen telefon mens
// denne sto i oppsett: gi slipp på lokale endringer.
watch(() => session.value?.status, (ny, gammel) => {
  if (gammel === 'setup' && ny && ny !== 'setup') {
    clearTimeout(lineupTimer)
    lineupDirty = false
    // Valg fra oppsettet skal ikke følge med inn i kampen: et halvt planlagt
    // bytte eller en valgt plass slår ellers av dra-for-å-bytte hele kampen.
    planModus.value = false; planArm.value = null
    valgtPlass.value = null; plasserArm.value = null
  }
})

// Feil mot databasen (typisk: migrasjon ikke kjørt) — én tydelig melding.
function reportError(e) {
  if (e?.usikkert) {
    showToast('Fikk ikke bekreftet målet. Sjekk resultatet.', 'error')
    return
  }
  if (e?.ikkeLagret) {
    showToast('Kampen er ikke avsluttet. Et bytte eller mål er ikke lagret ennå. Prøv igjen når du har nett.', 'error')
    return
  }
  if (e?.konflikt) {
    showToast('Kampen ble oppdatert fra en annen telefon.', 'success')
    return
  }
  const msg = (e?.message || '').toLowerCase()
  if (msg.includes('match_sessions') || msg.includes('match_stints') || msg.includes('does not exist') || msg.includes('schema cache')) {
    showToast('Fikk ikke lagret. Prøv igjen.', 'error')
  } else if (!navigator.onLine || /fetch|network/i.test(msg)) {
    showToast('Ingen nett. Endringen ble ikke lagret.', 'error')
  } else {
    showToast('Fikk ikke lagret. Prøv igjen.', 'error')
  }
}

// ── Pool ───────────────────────────────────────────────────────────────────────
const matchColors = computed(() => teamColorsForMatch(match.value))
// Poolen = (laget − frafall) + lånespillere. Spillere uten fast lag kommer
// KUN med hvis de er lagt til som lånespiller. Frafall ekskluderes helt.
const squad = computed(() => {
  const guest = new Set(matchPlayerIds.value)
  const out = new Set(matchAbsenceIds.value)
  return players.value
    .filter(p => guest.has(p.id) || (p.primary_team && matchColors.value.includes(p.primary_team)))
    .filter(p => !out.has(p.id))
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'no'))
})

const phase = computed(() => {
  const s = session.value?.status
  if (s === 'running' || s === 'paused') return 'live'
  if (s === 'finished') return 'done'
  return 'setup'
})
// Live tar hele skjermen: bunnmenyen vekk, banen får de 72 pikslene.
// Oppsettet også: banen skal ha plassen, og pila øverst tar deg tilbake.
watch([phase, loading, match], () => { navHidden.value = phase.value === 'live' || (phase.value === 'setup' && !loading.value && !!match.value) }, { immediate: true })

function fmt(sec) {
  const s = Math.max(0, Math.floor(sec || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
function timeFor(id) { return playingTimeByPlayer.value[id]?.totalSec || 0 }
function playerById(id) { return players.value.find(p => p.id === id) || null }
function firstName(name) { return (name || '').split(' ')[0] }
// To i troppen med samme fornavn får etternavnets forbokstav: «Adrian A» og
// «Adrian B». Ellers er det umulig å se hvem av dem som står på banen.
const likeFornavn = computed(() => {
  const n = {}
  for (const p of squad.value) { const f = firstName(p.name); n[f] = (n[f] || 0) + 1 }
  return n
})
function kort(name) {
  const f = firstName(name)
  if ((likeFornavn.value[f] || 0) < 2) return f
  const etter = (name || '').split(' ').slice(1).join(' ')
  return etter ? `${f} ${etter[0]}` : f
}
function initial(name) { return (firstName(name)[0] || '?').toUpperCase() }

// ── Setup (banen) ────────────────────────────────────────────────────────────
const assignedIds = computed(() => new Set(Object.values(assignments.value)))
const unassigned = computed(() => squad.value.filter(p => !assignedIds.value.has(p.id)))
function playerInSlot(slotId) { return playerById(assignments.value[slotId]) }
const lineupComplete = computed(() => FORMATION.every(s => assignments.value[s.id]))
watch(lineupComplete, v => { if (!v) { planModus.value = false; planArm.value = null } })
// Fravær i 9er: åtte spillere er en kamp, ikke en feil. Når hele troppen står
// på banen og det fortsatt er tomme plasser, kan dere starte likevel — med en
// beskjed om det, ikke en sperre.
const tommePlasser = computed(() => FORMATION.filter(s => !assignments.value[s.id]).length)
const kanStarte = computed(() =>
  lineupComplete.value || (!unassigned.value.length && tommePlasser.value < FORMATION.length))

// Benken slik den vises: med en plass valgt, de som passer der først.
const benkOppsett = computed(() => {
  if (planModus.value) return planKandidater.value
  if (!valgtPlass.value) return unassigned.value
  const { fit, rest } = splitByFit(unassigned.value, positionForSlot(valgtPlass.value, SPILLFORM))
  return [...fit, ...rest]
})
const anbefaltPlass = computed(() => {
  if (!valgtPlass.value) return null
  const forste = benkOppsett.value[0]
  return forste && fitsPosition(forste, positionForSlot(valgtPlass.value, SPILLFORM)) ? forste.id : null
})

function trykkPlass(slotId) {
  const valgt = valgtPlass.value
  if (!valgt) {
    valgtPlass.value = slotId
    if (erTreningskamp.value && !assignments.value[slotId] && !unassigned.value.length) apneLeggTil()
    return
  }
  valgtPlass.value = null
  if (valgt === slotId) return
  // Den valgte plassen er tom: hent spilleren derfra. Ellers bytt/flytt.
  if (assignments.value[valgt]) moveOrSwapSetup(valgt, slotId)
  else if (assignments.value[slotId]) moveOrSwapSetup(slotId, valgt)
}

function trykkBenkOppsett(id) {
  if (planModus.value) return armPlan(id)
  if (valgtPlass.value) {
    assignments.value[valgtPlass.value] = id
    valgtPlass.value = null
    return
  }
  armPlasser(id)
}

function tilBenken() {
  if (valgtPlass.value) delete assignments.value[valgtPlass.value]
  valgtPlass.value = null
}

// Det neste trykket gjør, i klartekst — står der overskriften «Benk» ellers står.
const benkBeskjed = computed(() => {
  if (dragId.value) return 'Slipp på en spiller for å bytte plass'
  if (plasserArm.value) return `Trykk på plassen til ${kort(playerById(plasserArm.value)?.name)}`
  if (valgtPlass.value) {
    const her = playerInSlot(valgtPlass.value)
    return her ? `Hvem tar plassen til ${kort(her.name)}?` : `Hvem skal spille ${slotLabel(valgtPlass.value, SPILLFORM).toLowerCase()}?`
  }
  if (planModus.value) return planArm.value
    ? `Hvem går ut for ${kort(playerById(planArm.value)?.name)}?`
    : 'Første bytte: hvem går inn?'
  return ''
})

function armPlasser(id) {
  plasserArm.value = plasserArm.value === id ? null : id
}

// Benkespilleren tar plassen. Står det noen der, går den til benken.
function plasser(slotId) {
  const id = plasserArm.value
  plasserArm.value = null
  if (!id) return
  assignments.value[slotId] = id
}

// Fyll de tomme plassene: keeper først, så dem som bare passer ett sted, så
// resten. Treneren flytter etterpå; det er raskere enn ti ark.
function fyllResten() {
  plasserArm.value = null
  const ledige = FORMATION.filter(sl => !assignments.value[sl.id])
    .sort((a, b) => (a.role === 'keeper' ? -1 : 0) - (b.role === 'keeper' ? -1 : 0))
  const igjen = unassigned.value.slice()
  const neste = {}
  for (const sl of ledige) {
    const pos = positionForSlot(sl.id, SPILLFORM)
    const passer = igjen.filter(pl => fitsPosition(pl, pos))
      .sort((a, b) => (a.positions?.length || 9) - (b.positions?.length || 9))
    const valgt = passer[0] || igjen.find(pl => sl.role === 'keeper' || !fitsPosition(pl, 'keeper')) || igjen[0]
    if (!valgt) break
    neste[sl.id] = valgt.id
    igjen.splice(igjen.indexOf(valgt), 1)
  }
  assignments.value = { ...assignments.value, ...neste }
}


// ── Treningskamper ───────────────────────────────────────────────────────────
// Tre lag møter samme klubb samme kveld, og hvem som spiller hvor følger ikke
// alltid A, B og C. Laget er utgangspunktet. Herfra hentes hvem som helst inn
// fra troppen, uten lånespillere, anbefalinger og lånegrense.
const erTreningskamp = computed(() => match.value?.kind === 'treningskamp')
const kveld = computed(() => kampeneSammeKveld(match.value, alleKamper.value))
const kveldPiller = computed(() => kveld.value.length < 2 ? [] : kveld.value.map((m, i) => ({
  id: m.id, navn: `Kamp ${i + 1}`, lag: lagIKamp(m), valgt: m.id === matchId
})))
// Oppstillingen slik den står når du går videre, så kampen åpner likt om du
// kommer tilbake. Bare i oppsettet: en kamp i gang hentes alltid ferskt.
function huskSesjon() {
  if (!match.value || match.value.kind !== 'treningskamp') return
  if (phase.value !== 'setup') { kveldLager.sesjoner.delete(matchId); return }
  const lagret = !!session.value?.lineup || harLagret || lineupDirty
  kveldLager.sesjoner.set(matchId, lagret
    ? { match_id: matchId, period: 1, ...(session.value || {}), status: 'setup', lineup: setupPatch().lineup }
    : (session.value || null))
}

// Oppstillingene til de andre kampene hentes mens du ser på denne.
watch(() => kveld.value.map(m => m.id).join(), async () => {
  const andre = kveld.value.map(m => m.id).filter(id => id !== matchId)
  if (!andre.length) return
  if (!isSupabaseConfigured) { andre.forEach(id => { if (!kveldLager.sesjoner.has(id)) kveldLager.sesjoner.set(id, null) }); return }
  const { data, error } = await supabase.from('match_sessions').select('*').in('match_id', andre)
  if (error) return
  andre.forEach(id => kveldLager.sesjoner.set(id, (data || []).find(x => x.match_id === id) || null))
}, { immediate: true })

// Hvem som spiller hvilken kamp fordeles for hele kvelden, ikke her.
function tilLagene() {
  huskSesjon()
  flushLineupSave()
  router.replace(`/kamp/${matchId}/lagene`)
}

function byttKamp(id) {
  if (id === matchId) return
  huskSesjon()
  flushLineupSave()
  router.replace(`/kamp/${id}/live`)
}

// Uten lagret oppstilling står laget ferdig plassert: lagets faste plasser
// først, resten etter posisjonene. Ikke lagret før noen endrer noe.
function forhandsplasser() {
  if (!squad.value.length) return
  const lag = seasonTeam(matchColors.value[0])
  const laste = lag ? lagetsPlasser(lag.id, SPILLFORM) : {}
  hydrating = true
  assignments.value = plasserLag(FORMATION, squad.value, laste, SPILLFORM).plasser
  nextTick(() => { hydrating = false })
}

function tomBanen() {
  const for_ = { ...assignments.value }
  const planFor = plan.value.slice()
  valgtPlass.value = null; plasserArm.value = null; planModus.value = false; planArm.value = null
  assignments.value = {}
  // Tom bane er et valg, ikke «ikke satt opp ennå»: lagres også når det
  // ikke fantes noe lagret fra før, ellers sto laget der igjen neste gang.
  scheduleSetupSave()
  showToast('Banen er tømt', 'success', 5000, {
    action: { label: 'Angre', handler: () => { assignments.value = for_; plan.value = planFor } }
  })
}

// Hvem som er med i en annen kamp samme kveld: laget minus frafall, pluss de
// som er hentet inn.
const iAnnenKamp = computed(() => {
  const ut = new Map()
  kveld.value.forEach((m, i) => {
    if (m.id === matchId) return
    const lag = teamColorsForMatch(m)
    const ute = new Set(altFravaer.value.filter(a => a.match_id === m.id).map(a => a.player_id))
    const inn = new Set(alleInnlan.value.filter(a => a.match_id === m.id).map(a => a.player_id))
    for (const p of players.value) {
      if (ut.has(p.id)) continue
      if (inn.has(p.id) || (p.primary_team && lag.includes(p.primary_team) && !ute.has(p.id))) ut.set(p.id, i + 1)
    }
  })
  return ut
})

const visLeggTil = ref(false)
const leggTilPlass = ref(null)
const sokTropp = ref('')
function apneLeggTil() {
  leggTilPlass.value = valgtPlass.value
  plasserArm.value = null
  sokTropp.value = ''
  visLeggTil.value = true
}
function lukkLeggTil() { visLeggTil.value = false }
const leggTilTittel = computed(() => leggTilPlass.value ? slotLabel(leggTilPlass.value, SPILLFORM) : 'Legg til i troppen')

// Rekkefølgen: de som passer plassen, så laget til kampen, så de andre lagene.
// De som alt spiller en annen kamp ligger nederst. De kan fortsatt velges.
const leggTilGrupper = computed(() => {
  const q = sokTropp.value.trim().toLowerCase()
  const iTroppen = new Set(squad.value.map(p => p.id))
  const rekke = teamSlugs(match.value?.season_id)
  const egne = matchColors.value
  const rang = p => egne.includes(p.primary_team) ? 0 : 1 + (rekke.indexOf(p.primary_team) < 0 ? rekke.length : rekke.indexOf(p.primary_team))
  const pos = leggTilPlass.value ? positionForSlot(leggTilPlass.value, SPILLFORM) : null
  const kand = [...(leggTilPlass.value ? unassigned.value : []), ...players.value.filter(p => !iTroppen.has(p.id))]
    .filter(p => !q || (p.name || '').toLowerCase().includes(q))
    .sort((a, b) => rang(a) - rang(b) || (a.name || '').localeCompare(b.name || '', 'no'))
    .map(p => {
      const annen = iTroppen.has(p.id) ? 0 : (iAnnenKamp.value.get(p.id) || 0)
      return {
        p, annen,
        lag: teamLabel(p.primary_team) || '–',
        pos: (p.positions || []).map(positionLabel).filter(Boolean).join(', '),
        hvor: iTroppen.has(p.id) ? 'På benken' : annen ? `Kamp ${annen}` : ''
      }
    })
  const ledige = kand.filter(r => !r.annen)
  const grupper = pos
    ? [{ tittel: 'Passer her', rader: ledige.filter(r => fitsPosition(r.p, pos)) }, { tittel: 'Resten av troppen', rader: ledige.filter(r => !fitsPosition(r.p, pos)) }]
    : [{ tittel: 'Ledige', rader: ledige }]
  grupper.push({ tittel: 'Spiller en annen kamp', rader: kand.filter(r => r.annen), svak: true })
  return grupper.filter(g => g.rader.length)
})

// Inn i troppen: en fra laget som var tatt ut, kommer tilbake. Andre hentes inn.
async function taMed(p) {
  if (matchAbsenceIds.value.includes(p.id)) {
    const r = await toggleAbsence(matchId, p.id)
    if (!r.ok) return false
    matchAbsenceIds.value = matchAbsenceIds.value.filter(id => id !== p.id)
  }
  const eget = p.primary_team && matchColors.value.includes(p.primary_team)
  if (!eget && !matchPlayerIds.value.includes(p.id)) {
    const ny = [...matchPlayerIds.value, p.id]
    if (!(await setMatchPlayers(matchId, ny))) return false
    matchPlayerIds.value = ny
  }
  return true
}

async function velgFraTropp(p) {
  const slot = leggTilPlass.value
  visLeggTil.value = false
  if (!squad.value.some(x => x.id === p.id) && !(await taMed(p))) {
    showToast('Fikk ikke lagt til. Prøv igjen.', 'error')
    return
  }
  if (slot) {
    assignments.value[slot] = p.id
    valgtPlass.value = null
  }
}

// Ut av kampen: en fra laget står over, en som var hentet inn går tilbake.
async function taUtAvKampen(id) {
  const p = playerById(id)
  plasserArm.value = null
  if (!p) return
  let ok = true
  if (matchPlayerIds.value.includes(id)) {
    const ny = matchPlayerIds.value.filter(x => x !== id)
    ok = await setMatchPlayers(matchId, ny)
    if (ok) matchPlayerIds.value = ny
  }
  if (ok && p.primary_team && matchColors.value.includes(p.primary_team) && !matchAbsenceIds.value.includes(id)) {
    const r = await toggleAbsence(matchId, id)
    ok = r.ok
    if (ok) matchAbsenceIds.value = [...matchAbsenceIds.value, id]
  }
  if (!ok) { showToast('Fikk ikke lagret. Prøv igjen.', 'error'); return }
  showToast(`${kort(p.name)} er tatt ut av kampen`, 'success', 5000, {
    action: { label: 'Angre', handler: () => taMed(p) }
  })
}

async function handleStart() {
  if (!kanStarte.value) return
  // Tomme plasser sendes ikke: en periode uten spiller ville ødelagt spilletida.
  const lineup = FORMATION.filter(s => assignments.value[s.id])
    .map(s => ({ playerId: assignments.value[s.id], role: s.role, position: s.id }))
  clearTimeout(lineupTimer)
  lineupDirty = false
  try {
    // Kamplengden er kullets spillform — skrives på sesjonen sammen med
    // avsparket, så en pågående kamp aldri endrer lengde om kullet justeres.
    // Oppstillinga og første bytterunde skrives sammen med avsparket, så en
    // avbrutt debounce aldri mister planen dere nettopp la.
    await startMatch(matchId, lineup, {
      period_count: activeCohort.value?.period_count || 2,
      period_minutes: activeCohort.value?.period_minutes || 30,
      ...setupPatch()
    })
  } catch (e) { reportError(e) }
}

// ── Live ─────────────────────────────────────────────────────────────────────
// Planen slik den ble lagret ved avspark — leses fra sesjonen, for i live-
// fasen er `plan`-refen tom (den hører oppsettet til).
const planen = computed(() => lesPlan(session.value?.lineup?.plan))
function planIdx(id) {
  const i = planen.value.findIndex(p => p.inn === id)
  return i < 0 ? 999 : i
}

const bench = computed(() =>
  squad.value
    .filter(p => !isOnField(p.id))
    .map(p => ({ ...p, sec: timeFor(p.id) }))
    .sort((a, b) => a.sec - b.sec || planIdx(a.id) - planIdx(b.id) || a.name.localeCompare(b.name, 'no'))
)
// Spillere på banen nå — scorer-velgeren prioriterer disse.
const onField = computed(() =>
  squad.value
    .filter(p => isOnField(p.id))
    .sort((a, b) => a.name.localeCompare(b.name, 'no'))
)

// Innbytte: benken delt på om spilleren passer i plassen som blir ledig.
// Rekkefølgen inne i gruppene er fortsatt minst spilletid først — posisjon
// bestemmer hvem som er relevant, spilletid hvem som fortjener det.
// Med en spiller valgt på banen sorteres benken om: de som passer i plassen,
// minst spilletid først. Da står de aktuelle til venstre, også med en lang benk.
const valgtPosisjon = computed(() =>
  valgtPaBanen.value ? positionForSlot(positionOf(valgtPaBanen.value), SPILLFORM) : null)
const benkVist = computed(() => {
  if (!valgtPaBanen.value) return bench.value
  const { fit, rest } = splitByFit(bench.value, valgtPosisjon.value)
  return [...fit, ...rest]
})
const anbefaltInn = computed(() => (valgtPaBanen.value ? benkVist.value[0]?.id : null) || null)
// Er den valgte ikke lenger på banen (byttet på en annen telefon), slippes valget.
watch(() => valgtPaBanen.value && isOnField(valgtPaBanen.value), paBanen => {
  if (valgtPaBanen.value && !paBanen) valgtPaBanen.value = null
})

function armBench(id) { armedBenchId.value = armedBenchId.value === id ? null : id }

// ── Tone: hvor lenge har hen stått, og hvor lenge har hen ventet ────────────
//
// På banen teller SAMMENHENGENDE tid siden siste innbytte, ikke totalen.
// Totalen gjør alle røde mot slutten av en 2×25 uansett hvor rettferdig man
// har byttet; strekket sier «ta hen av nå». Trappa er Alex' (7. sep): gul
// etter 7 min, oransje etter 15, rød etter 20. Tallet under drakta er
// fortsatt total tid — det er det forslaget og statistikken regner med.
//
// På benken teller avstanden under rettferdig andel (klokke × plasser /
// tropp): jo lenger under, jo grønnere. Fem minutter under er full grønn.
// Er troppen mindre enn formasjonen (fravær), er rettferdig andel hele kampen.
const fairShare = computed(() =>
  squad.value.length ? (currentClock.value * Math.min(FORMATION.length, squad.value.length)) / squad.value.length : 0)
const TRAPP = [[0, 0], [7 * 60, .5], [15 * 60, .75], [20 * 60, 1]]   // [sekunder i strekk, h]
function strekk(id) {
  const s = stints.value.find(x => x.match_id === session.value?.match_id && x.player_id === id && x.off_clock == null)
  return s ? Math.max(0, currentClock.value - s.on_clock) : 0
}
function varme(id) {
  const t = strekk(id)
  for (let i = 1; i < TRAPP.length; i++) {
    const [t0, h0] = TRAPP[i - 1], [t1, h1] = TRAPP[i]
    if (t <= t1) return h0 + (h1 - h0) * (t - t0) / (t1 - t0)
  }
  return 1
}
const TONE_SPAN = 300
function kulde(id) { return Math.min(1, Math.max(0, (fairShare.value - timeFor(id)) / TONE_SPAN)) }

// ── Liste: hvem står for tur ─────────────────────────────────────────────────
//
// Banen viser hvor de står. Lista viser hvem som står for tur: banen og benken
// side om side, sortert på det treneren velger. «Siden bytte»: lengst ute
// øverst på banen, lengst på benken øverst på benken. «Totalt»: mest spilt
// øverst på banen, minst spilt øverst på benken. Tallet det sorteres på er det
// store. Rekkefølgen flytter seg bare ved bytter — alle klokker går like fort.
// Begge valg huskes på telefonen.
const VISNING_KEY = 'bb_mm_visning'
const SORT_KEY = 'bb_mm_sort'
function lesValg(key, lovlige, standard) {
  try { const v = localStorage.getItem(key); return lovlige.includes(v) ? v : standard } catch { return standard }
}
const visning = ref(lesValg(VISNING_KEY, ['bane', 'liste'], 'bane'))
const sortering = ref(lesValg(SORT_KEY, ['naa', 'tot'], 'naa'))
watch(visning, v => {
  try { localStorage.setItem(VISNING_KEY, v) } catch { /* ok */ }
  valgtPaBanen.value = null; armedBenchId.value = null; resetDrag()
})
watch(sortering, v => { try { localStorage.setItem(SORT_KEY, v) } catch { /* ok */ } })

// Hvor lenge har hen sittet siden sist hen gikk av? Aldri vært inne: hele kampen.
function sittet(id) {
  let sist = 0
  for (const x of stints.value) {
    if (x.match_id === session.value?.match_id && x.player_id === id && x.off_clock != null && x.off_clock > sist) sist = x.off_clock
  }
  return Math.max(0, currentClock.value - sist)
}
function andel(id) { return currentClock.value ? Math.min(1, timeFor(id) / currentClock.value) : 0 }
const etterNavn = (a, b) => a.name.localeCompare(b.name, 'no')
const listeBanen = computed(() => {
  const rader = squad.value
    .filter(p => isOnField(p.id) && roleOf(p.id) !== 'keeper')
    .map(p => ({ ...p, naa: strekk(p.id), tot: timeFor(p.id) }))
  const k = sortering.value
  return rader.sort((a, b) => b[k] - a[k] || etterNavn(a, b))
})
const listeKeeper = computed(() =>
  squad.value.filter(p => isOnField(p.id) && roleOf(p.id) === 'keeper')
    .map(p => ({ ...p, naa: strekk(p.id), tot: timeFor(p.id) })))
const listeBenken = computed(() => {
  const rader = bench.value.map(p => ({ ...p, naa: sittet(p.id), tot: p.sec }))
  return sortering.value === 'naa'
    ? rader.sort((a, b) => b.naa - a.naa || etterNavn(a, b))
    : rader.sort((a, b) => a.tot - b.tot || etterNavn(a, b))
})

// I lista er ett trykk på banen et valg, ikke et plassbytte: plassene vises ikke.
function trykkListeBanen(id) {
  if (armedBenchId.value) {
    const inId = armedBenchId.value
    armedBenchId.value = null
    gjorBytte(id, inId)
    return
  }
  angre.value = null
  valgtPaBanen.value = valgtPaBanen.value === id ? null : id
}

// ── Forslaget ────────────────────────────────────────────────────────────────
//
// Appen vet hvem som har minst tid på benken og hvem som har mest på banen.
// Da kan den si det, i én knapp, i stedet for å la treneren regne det ut med
// blikket vekk fra kampen. Inn: den på benken med minst tid. Ut: den på banen
// med mest tid som spiller en plass innbytteren passer i — ellers den med mest
// tid uansett. Keeperen byttes aldri av forslaget. Vises først når gapet er
// tre minutter: er alt jevnt, er det ingenting å foreslå.
const FORSLAG_GAP = 180

const forslag = computed(() => {
  if (phase.value !== 'live') return null
  // Full tid: det er ingen flere bytter å foreslå.
  const s = session.value
  if (s?.status === 'paused' && (s.clock_base_seconds || 0) >= (s.period_count || 2) * (s.period_minutes || 30) * 60) return null
  // Planen først: første par der inn fortsatt står på benken og ut på banen.
  for (const p of planen.value) {
    const inn = bench.value.find(b => b.id === p.inn)
    if (!inn || !isOnField(p.ut) || roleOf(p.ut) === 'keeper') continue
    const ut = playerById(p.ut)
    if (ut) return { inn, ut: { ...ut, sec: timeFor(ut.id) }, planlagt: true }
  }
  const inn = bench.value[0]
  if (!inn) return null
  const kandidater = squad.value
    .filter(p => isOnField(p.id) && roleOf(p.id) !== 'keeper')
    .map(p => ({ ...p, sec: timeFor(p.id) }))
    .sort((a, b) => b.sec - a.sec || a.name.localeCompare(b.name, 'no'))
  if (!kandidater.length) return null
  const passer = kandidater.filter(k => fitsPosition(inn, positionForSlot(positionOf(k.id), SPILLFORM)))
  const ut = passer[0] || kandidater[0]
  if (ut.sec - inn.sec < FORSLAG_GAP) return null
  return { inn, ut, planlagt: false }
})

// ── Byttet ───────────────────────────────────────────────────────────────────
//
// Ett trykk, ingen bekreftelse, ingen varsling. Banen og benken viser
// resultatet i samme sekund — spilleren står der, spilletida teller. En toast
// over det er bare noe som må leses bort under en kamp der byttene kommer tett
// i tett, og Angre i den toasten dekket et bytte til før den rakk å bli lest.
// Skal et bytte bort, byttes det tilbake, like raskt som det ble gjort.

// Ett bytte om gangen. Forslaget regnes ut på nytt i samme trykk, så et
// dobbelttrykk på «Bytt» ville ellers gjort neste forslag også.
let bytterNa = false
async function gjorBytte(outId, inId) {
  const inn = playerById(inId)
  const ut = playerById(outId)
  if (!inn || !ut || bytterNa) return
  bytterNa = true
  const minstPaBenken = bench.value[0]?.id === inId
  if (navigator.vibrate) { try { navigator.vibrate(12) } catch { /* ok */ } }
  try {
    const kvittering = await substitute(matchId, { outPlayerId: outId, inPlayerId: inId })
    meldEvent('kampmodus_bytte', { minst_pa_benken: minstPaBenken })
    visAngre(`${kort(ut.name)} ut, ${kort(inn.name)} inn`, kvittering)
  } catch (e) { reportError(e) } finally { bytterNa = false }
}

let angreTimer = null
function visAngre(tekst, kvittering) {
  clearTimeout(angreTimer)
  angre.value = { tekst, kvittering }
  angreTimer = setTimeout(() => { angre.value = null }, 5000)
}
async function angreBytte() {
  const a = angre.value
  clearTimeout(angreTimer)
  angre.value = null
  if (!a) return
  try {
    const ok = await undoSubstitute(matchId, a.kvittering)
    if (!ok) showToast('Byttet kan ikke angres lenger', 'error')
    await syncState(matchId).catch(() => {})
  } catch (e) { reportError(e) }
}

function utforForslag() {
  const f = forslag.value
  if (!f) return
  armedBenchId.value = null
  gjorBytte(f.ut.id, f.inn.id)
}

// To trykk gjør alt: banen + benken er et bytte, banen + banen er et
// plassbytte (hanskene følger med om keeperen er en av dem).
async function tapPitchPlayer(playerId) {
  if (!playerId) return
  if (armedBenchId.value) {
    const inId = armedBenchId.value
    armedBenchId.value = null
    await gjorBytte(playerId, inId)
    return
  }
  const valgt = valgtPaBanen.value
  if (!valgt) {
    angre.value = null
    valgtPaBanen.value = playerId
    if (navigator.vibrate) { try { navigator.vibrate(8) } catch { /* ok */ } }
    return
  }
  valgtPaBanen.value = null
  if (valgt !== playerId) await byttPlass(valgt, playerId)
}

function trykkBenk(id) {
  if (valgtPaBanen.value) {
    const ut = valgtPaBanen.value
    valgtPaBanen.value = null
    gjorBytte(ut, id)
    return
  }
  angre.value = null
  armBench(id)
}

async function byttPlass(aId, bId) {
  try {
    if (roleOf(aId) === 'keeper' || roleOf(bId) === 'keeper') {
      // Keeperen er involvert → bytt hansker også. swapKeeper tar utespilleren.
      await swapKeeper(matchId, roleOf(aId) === 'keeper' ? bId : aId)
    } else {
      await swapFieldPositions(matchId, aId, bId)
    }
  } catch (e) { reportError(e) }
}

// ── Bytt plass med dra (long-press + dra) — både oppsett og live ──────────────
// Tapp = som før (oppsett: åpne velgeren · live: innbytte-arket). Hold inne og
// dra en spiller oppå en annen for å bytte plass. I oppsett bytter/flytter vi i
// `assignments`; live bytter formasjons-slot (og hansker om keeperen er med).
//
// Scroll: siden går helt normalt å scrolle. Vi blokkerer scroll KUN mens et dra
// faktisk pågår, via en ikke-passiv touchmove-lytter (ingen touch-action: none,
// så et fingertrykk på en spiller stjeler aldri scrollen før long-press slår inn).
function preventScrollWhileDragging(e) {
  if (dragId.value && e.cancelable) e.preventDefault()
}
const LONG_PRESS_MS = 280
const MOVE_CANCEL_PX = 12
const pitchEl = ref(null)
const dragId = ref(null)        // spiller som dras (null = ikke i dra-modus)
const dragFromSlot = ref(null)  // slot spilleren ble løftet fra
const hoverSlot = ref(null)     // slot fingeren er over nå
const dragPos = ref({ x: 0, y: 0 }) // ghost-posisjon i px relativt til banen
let pressTimer = null
let pressInfo = null            // { playerId, slot, slotId, pointerId, startX, startY, el }
let suppressClick = false       // sant rett etter et dra → svelg klikket som ellers følger

// Dra-hint vises bare til brukeren har skjønt gesten (ett fullført dra holder).
// Huskes på tvers av økter så det ikke blir gjentakende støy.
const DRAG_LEARNED_KEY = 'bb_mm_drag_learned'
const dragLearned = ref(false)
try { dragLearned.value = localStorage.getItem(DRAG_LEARNED_KEY) === '1' } catch { /* ok */ }
function markDragLearned() {
  if (dragLearned.value) return
  dragLearned.value = true
  try { localStorage.setItem(DRAG_LEARNED_KEY, '1') } catch { /* ok */ }
}

// Hvilken spiller står i en slot nå — kilde avhenger av fasen.
function slotPlayerId(slotId) {
  return phase.value === 'setup' ? (assignments.value[slotId] || null) : playerAtPosition(slotId)
}
// Skal ghost-drakta vises som keeper?
const dragIsKeeper = computed(() => {
  if (!dragId.value) return false
  return phase.value === 'setup' ? dragFromSlot.value === 'gk' : roleOf(dragId.value) === 'keeper'
})

function pitchXY(clientX, clientY) {
  const r = pitchEl.value?.getBoundingClientRect()
  if (!r) return { x: 0, y: 0, w: 0, h: 0 }
  return { x: clientX - r.left, y: clientY - r.top, w: r.width, h: r.height }
}
function nearestSlot(px, py, w, h) {
  let best = null, bestD = Infinity
  for (const s of FORMATION) {
    const dx = (s.x / 100) * w - px
    const dy = (s.y / 100) * h - py
    const d = dx * dx + dy * dy
    if (d < bestD) { bestD = d; best = s }
  }
  return best
}

function onMarkerDown(e, slot) {
  clearTimeout(pressTimer)
  suppressClick = false
  const playerId = slotPlayerId(slot.id)
  pressInfo = { playerId, slot, slotId: slot.id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, el: e.currentTarget }
  // Innbytte i gang (benk «armed») eller tom slot → ingen dra. Tappet (click)
  // håndterer resten: åpne velger (oppsett) / innbytte (live).
  if (armedBenchId.value || plasserArm.value || planModus.value || valgtPlass.value || !playerId) return
  pressTimer = setTimeout(startDrag, LONG_PRESS_MS)
}
function startDrag() {
  if (!pressInfo) return
  dragId.value = pressInfo.playerId
  dragFromSlot.value = pressInfo.slotId
  hoverSlot.value = pressInfo.slotId
  suppressClick = true   // dette blir et dra, ikke et tapp — svelg klikket etterpå
  const p = pitchXY(pressInfo.startX, pressInfo.startY)
  dragPos.value = { x: p.x, y: p.y }
  try { pressInfo.el.setPointerCapture(pressInfo.pointerId) } catch { /* ok */ }
  if (navigator.vibrate) { try { navigator.vibrate(15) } catch { /* ok */ } }
}
function onMarkerMove(e) {
  if (!pressInfo) return
  if (!dragId.value) {
    // Beveger før long-press rakk å slå inn → avbryt (verken dra eller tapp).
    const dx = e.clientX - pressInfo.startX
    const dy = e.clientY - pressInfo.startY
    if (dx * dx + dy * dy > MOVE_CANCEL_PX * MOVE_CANCEL_PX) {
      clearTimeout(pressTimer)
      pressInfo = null
    }
    return
  }
  e.preventDefault()
  const p = pitchXY(e.clientX, e.clientY)
  dragPos.value = { x: p.x, y: p.y }
  hoverSlot.value = nearestSlot(p.x, p.y, p.w, p.h)?.id || null
}
function onMarkerUp() {
  clearTimeout(pressTimer)
  if (dragId.value) finishDrag()
  pressInfo = null
}
// Tapp = vanlig click (umiddelbart og pålitelig). Et dra ender også med et
// click på kilde-markøren — det svelger vi.
function onMarkerClick(slot) {
  if (suppressClick) { suppressClick = false; return }
  if (phase.value === 'setup') {
    // Planmodus parer, en valgt benkespiller plasseres, ellers velges plassen.
    if (planModus.value) { if (planArm.value && assignments.value[slot.id]) planlegg(assignments.value[slot.id]) }
    else if (plasserArm.value) plasser(slot.id)
    else trykkPlass(slot.id)
  } else tapPitchPlayer(slotPlayerId(slot.id))
}
function onMarkerCancel() {
  clearTimeout(pressTimer)
  resetDrag()
}
function resetDrag() {
  try { pressInfo?.el.releasePointerCapture(pressInfo.pointerId) } catch { /* ok */ }
  dragId.value = null
  dragFromSlot.value = null
  hoverSlot.value = null
  pressInfo = null
}
// Oppsett: dra oppå en annen spiller = bytt plass; oppå en tom plass = flytt dit.
function moveOrSwapSetup(fromSlot, toSlot) {
  const a = assignments.value[fromSlot]
  if (!a) return
  const b = assignments.value[toSlot]
  if (b) {
    assignments.value[fromSlot] = b
    assignments.value[toSlot] = a
  } else {
    delete assignments.value[fromSlot]
    assignments.value[toSlot] = a
  }
}

async function finishDrag() {
  const from = dragFromSlot.value
  const to = hoverSlot.value
  resetDrag()
  if (!from || !to || to === from) return
  markDragLearned()   // et reelt dra → brukeren kan gesten, skjul hintene

  if (phase.value === 'setup') {
    moveOrSwapSetup(from, to)
    return
  }

  const aId = playerAtPosition(from)
  const bId = playerAtPosition(to)
  if (!aId || !bId) return
  await byttPlass(aId, bId)
}

// ── Omganger ───────────────────────────────────────────────────────────────
// Kamplengde leses fra sesjonen (skrevet ved avspark). Sesjoner fra før
// kolonnene fantes faller tilbake til kullets spillform.
const periodCount = computed(() => session.value?.period_count || activeCohort.value?.period_count || 2)
const halfSeconds = computed(() => (session.value?.period_minutes || activeCohort.value?.period_minutes || 30) * 60)
const period = computed(() => session.value?.period || 1)
// Pauset eksakt på omgangsgrensen, og det er flere omganger igjen → pause.
const atHalfBreak = computed(() =>
  session.value?.status === 'paused' &&
  session.value?.clock_base_seconds === period.value * halfSeconds.value &&
  period.value < periodCount.value
)
const phaseLabel = computed(() => {
  if (atHalfBreak.value) return periodCount.value === 2 ? 'Halvtid' : 'Pause'
  if (session.value?.status === 'paused') {
    return (session.value?.clock_base_seconds || 0) >= periodCount.value * halfSeconds.value ? 'Full tid' : 'Pauset'
  }
  return `${period.value}. omgang`
})
const clockBtnLabel = computed(() => {
  if (atHalfBreak.value) return `Start ${period.value + 1}. omgang`
  return isRunning.value ? 'Pause' : 'Fortsett'
})

// Klokka står, og kampen er ikke over. 14. okt sto den på halvtid i ti
// minutter etter at ballen rullet, fordi «står» og «går» så nesten like ut fra
// sidelinja. Mens klokka står, tar pausen derfor over toppen: navnet, hvor lenge
// den har stått, og én stor knapp.
const fullTid = computed(() => (session.value?.clock_base_seconds || 0) >= periodCount.value * halfSeconds.value)
const klokkaStar = computed(() => session.value?.status === 'paused' && !fullTid.value)
// Full tid får samme flate: neste handling er å avslutte, ikke «Fortsett».
const visPause = computed(() => session.value?.status === 'paused')
// Bare klokkehandlinger rører sesjonens updated_at, så den er pausens start.
const pauseSiden = computed(() => {
  const t = Date.parse(session.value?.updated_at || '')
  return klokkaStar.value && t ? Math.max(0, (now.value + serverOffset.value - t) / 1000) : 0
})

// «Startet dere før du trykket?» Kommer etter en lang pause, og flytter
// starten bakover — klokka, og alt som er ført siden trykket, følger med.
const SEN_START = 8 * 60       // en halvtid kan vare 8 min uten at vi spør
const VANLIG_PAUSE = 8 * 60    // gjetningen: alt over 8 min var spill
const senStart = ref(null)     // { maks: minutter, valgt: minutter, base }
const senStartKlokke = computed(() => currentClock.value + (senStart.value?.valgt || 0) * 60)
function senStartSteg(d) {
  const s = senStart.value
  if (s) s.valgt = Math.min(s.maks, Math.max(1, s.valgt + d))
}
async function flyttStarten() {
  const s = senStart.value
  const ny = fmt(senStartKlokke.value)
  senStart.value = null
  if (!s) return
  try {
    await startedEarlier(matchId, s.valgt * 60)
    showToast(`Klokka er satt til ${ny}`, 'success')
  } catch (e) { reportError(e) }
}
// Spørsmålet gjelder starten. Står klokka igjen, eller er omgangen et
// kvarter i gang, er det for sent å spørre.
watch([() => session.value?.status, currentClock], ([st, c]) => {
  if (senStart.value && (st !== 'running' || c - senStart.value.base > 15 * 60)) senStart.value = null
})

// En klokkehandling som feiler, skal ikke forsvinne med en toast mens
// telefonen ligger i lomma. Meldingen står til den er løst.
const klokkeFeil = ref(null)
watch(() => session.value?.status, () => { klokkeFeil.value = null })

async function clockAction() {
  const hva = atHalfBreak.value ? `${period.value + 1}. omgang startet ikke`
    : isRunning.value ? 'Klokka stoppet ikke' : 'Klokka startet ikke'
  const pause = pauseSiden.value
  const base = session.value?.clock_base_seconds || 0
  const nesteOmgang = atHalfBreak.value
  klokkeFeil.value = null
  try {
    if (nesteOmgang) await startNextHalf(matchId)
    else if (isRunning.value) await pauseClock(matchId)
    else await resumeClock(matchId)
    if (nesteOmgang && pause >= SEN_START) {
      // Aldri lenger tilbake enn klokka sto, og aldri forbi slutten av omgangen.
      const igjen = (period.value * halfSeconds.value - currentClock.value) / 60
      const maks = Math.max(1, Math.floor(Math.min((pause - 60) / 60, igjen - 1, 30)))
      senStart.value = { maks, valgt: Math.min(maks, Math.max(1, Math.round((pause - VANLIG_PAUSE) / 60))), base }
    }
  } catch (e) {
    if (e?.konflikt) return reportError(e)
    const nett = !navigator.onLine || /fetch|network/i.test(e?.message || '')
    klokkeFeil.value = `${hva}${nett ? ' — ingen nett' : ''}. Prøv igjen.`
  }
}

// Auto-pause når klokka når omgangsslutt. Guard mot dobbel-trigging.
let halfEnding = false
watch(currentClock, async (c) => {
  if (halfEnding || !isRunning.value) return
  if (c >= period.value * halfSeconds.value) {
    halfEnding = true
    // Begge telefonene når grensen samtidig. Den som kommer sist, taper
    // kappløpet om en pause som alt er tatt — det er ikke verdt en beskjed.
    try { await endHalfAt(matchId, period.value * halfSeconds.value) }
    catch (e) { if (!e?.konflikt) reportError(e) }
    finally { halfEnding = false }
  }
})
async function handleFinish() {
  showFinish.value = false
  try {
    await finishMatch(matchId)
    meldEvent('kampmodus_avsluttet')
  } catch (e) { reportError(e) }
}
async function handleReset() {
  showReset.value = false
  clearTimeout(lineupTimer)
  lineupDirty = false
  try {
    // Det som venter i køen for denne kampen, hører til kampen som slettes.
    forkastFor(matchId)
    await resetMatch(matchId)
    // Blanke ark: fjern også resultat + scorere logget i match mode.
    await updateMatch(matchId, { home_score: null, away_score: null })
    if (match.value) { match.value.home_score = null; match.value.away_score = null }
    for (const g of matchGoals.value.slice()) await removeGoal(g.id)
    assignments.value = {}
    armedBenchId.value = null
    valgtPaBanen.value = null
    showToast('Nullstilt — klar for ny oppstilling', 'success')
  } catch (e) { reportError(e) }
}

// ── Resultat & scorere (live) ──────────────────────────────────────────────
const isHome = computed(() => isHomeMatch(match.value))
const halsenScore = computed(() => (isHome.value ? match.value?.home_score : match.value?.away_score) || 0)
const oppScore = computed(() => (isHome.value ? match.value?.away_score : match.value?.home_score) || 0)
const halsenName = computed(() => isHome.value ? match.value?.home_team : match.value?.away_team)
const oppName = computed(() => isHome.value ? match.value?.away_team : match.value?.home_team)

const matchGoals = computed(() =>
  allGoals.value
    .filter(g => g.match_id === matchId)
    .slice()
    .sort((a, b) => (a.clock_seconds ?? a.position * 1e9) - (b.clock_seconds ?? b.position * 1e9))
)
function goalMinute(g) {
  return g.clock_seconds != null ? Math.floor(g.clock_seconds / 60) : null
}

// Nullstill skal være tilgjengelig så lenge det finnes noe å nullstille —
// også i oppsett-fasen hvis resultat/scorere henger igjen fra en tidligere økt.
const canReset = computed(() =>
  phase.value !== 'setup' || halsenScore.value > 0 || oppScore.value > 0 || matchGoals.value.length > 0
)

// Endring, ikke tall: to trenere som trykker + samtidig gir to mål. Tallet
// flyttes med én gang; svaret fra serveren er fasit.
async function endreResultat(vaare, deres) {
  const dHome = isHome.value ? vaare : deres
  const dAway = isHome.value ? deres : vaare
  if (match.value) {
    match.value.home_score = Math.max(0, (match.value.home_score || 0) + dHome)
    match.value.away_score = Math.max(0, (match.value.away_score || 0) + dAway)
  }
  // Uten Supabase (demo) finnes ikke funksjonen; skriv tallet direkte.
  if (!isSupabaseConfigured) {
    await updateMatch(matchId, { home_score: match.value.home_score, away_score: match.value.away_score })
    return
  }
  // Ellers aldri et absolutt tall som reserve: det ville skrevet over målet
  // den andre treneren nettopp la inn. Endringen går gjennom kampkøen og
  // kommer fram når nettet gjør det.
  changeScore(matchId, dHome, dAway)
}
async function halsenGoalPlus() {
  showScorer.value = true
  await endreResultat(1, 0)
}
async function halsenGoalMinus() {
  if (halsenScore.value <= 0) return
  await endreResultat(-1, 0)
  // Fjern sist LAGT TIL scorer (høyest position), kun hvis vi nå har flere
  // scorere enn mål — så et hoppet-over mål ikke feilaktig sletter en scorer.
  const mine = matchGoals.value
  if (mine.length > halsenScore.value) {
    const lastAdded = mine.reduce((a, b) => (b.position > a.position ? b : a))
    await removeGoal(lastAdded.id)
  }
}
async function oppGoalPlus() { await endreResultat(0, 1) }
async function oppGoalMinus() { if (oppScore.value > 0) await endreResultat(0, -1) }
// Hjemmelaget til venstre, som overalt ellers i appen.
const vare = computed(() => ({ tall: halsenScore.value, pluss: halsenGoalPlus, minus: halsenGoalMinus }))
const deres = computed(() => ({ tall: oppScore.value, pluss: oppGoalPlus, minus: oppGoalMinus }))
const hjemme = computed(() => isHome.value ? vare.value : deres.value)
const borte = computed(() => isHome.value ? deres.value : vare.value)

async function pickScorer(playerId) {
  showScorer.value = false
  try { await addGoal(matchId, { player_id: playerId, clock_seconds: currentClock.value }) }
  catch (e) { reportError(e) }
}

// Tilbake: dit du kom fra. Åpnet direkte (lenke, ny fane) finnes det ingen
// historikk å gå tilbake i, og da er kampsida stedet.
function tilbake() {
  if (history.state?.back) router.back()
  else router.push(`/kamp/${matchId}`)
}

// Sluttresultatet øverst på ferdig-skjermen, med scorerne samlet per spiller.
const sluttScorere = computed(() => {
  const m = new Map()
  for (const g of matchGoals.value) {
    const e = m.get(g.player_id) || { id: g.player_id, navn: kort(playerById(g.player_id)?.name) || 'Ukjent', min: [] }
    if (goalMinute(g) != null) e.min.push(`${goalMinute(g)}′`)
    m.set(g.player_id, e)
  }
  return [...m.values()]
})

// Done — sammendrag
const summary = computed(() =>
  squad.value
    .map(p => ({ ...p, ...playingTimeByPlayer.value[p.id] }))
    .filter(p => (p.totalSec || 0) > 0)
    .sort((a, b) => (b.totalSec || 0) - (a.totalSec || 0))
)

// ── Etterjustering ───────────────────────────────────────────────────────────
// Etterjusteringen av spilletid bodde her, bak et langtrykk på «Spilletid».
// Den flyttet til Spilletid-seksjonen på kampsida (MatchPlayingTime.vue) da
// ferdig-skjermen ble et gjennomgangsrom: den vises i sekundet etter
// sluttsignalet, og er utilgjengelig så snart kampen er historie.

</script>

<template>
  <div class="mm">
    <div v-if="phase !== 'live'" class="mm__bar">
      <button class="ds-icon-btn mm__back" @click="tilbake" aria-label="Tilbake">
        <Ikon navn="pil-venstre" />
      </button>
      <span class="mm__title" v-if="match">{{ match.home_team }} – {{ match.away_team }}</span>
      <button v-if="canReset" type="button" class="mm__reset" @click="showReset = true">Nullstill</button>
      <button v-else-if="!loading && erTreningskamp && assignedIds.size && !planModus" type="button" class="mm__reset mm__tom" @click="tomBanen">Tøm banen</button>
    </div>

    <!-- Korte ventetider vises ikke: teksten kommer først etter et øyeblikk. -->
    <div v-if="loading" class="mm__loading">Laster …</div>

    <div v-else-if="!match" class="ds-empty">
      <div class="ds-empty__title">Fant ikke kampen</div>
      <button type="button" class="ds-btn ds-btn--primary ds-empty__action" @click="router.replace('/kamper')">Til kamper</button>
    </div>

    <!-- ── SETUP ────────────────────────────────────────────── -->
    <div v-else-if="phase === 'setup'" class="mm__setup">
      <div class="mm__setup-head">
        <div v-if="kveldPiller.length" class="ds-pills ds-pills--bred mm__kveld" role="group" aria-label="Kampene denne kvelden">
          <button type="button" class="ds-pill mm__kveld-lagene" @click="tilLagene">Lagene</button>
          <button
            v-for="k in kveldPiller"
            :key="k.id"
            type="button"
            :class="['ds-pill', { 'ds-pill--active': k.valgt }]"
            :aria-pressed="k.valgt ? 'true' : 'false'"
            @click="byttKamp(k.id)"
          >{{ k.lag || k.navn }}</button>
        </div>
        <h1 v-else class="mm__h1">Sett opp laget</h1>
        <transition name="mm-saved">
          <span v-if="lineupSaved" class="mm__saved">
            <Ikon navn="hake" vekt="bold" />
            Lagret
          </span>
        </transition>
      </div>

      <div class="mm__setup-pitch">
      <div ref="pitchEl" class="pitch">
        <div class="pitch__turf" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span><span></span></div>
        <div class="pitch__lines" aria-hidden="true">
          <span class="pitch__circle"></span>
          <span class="pitch__halfway"></span>
          <span class="pitch__box pitch__box--top"></span>
          <span class="pitch__box pitch__box--bottom"></span>
        </div>
        <button
          v-for="slot in FORMATION"
          :key="slot.id"
          type="button"
          class="marker"
          :class="{
            'marker--gk': slot.role === 'keeper',
            'marker--empty': !playerInSlot(slot.id),
            'marker--target': (planModus && planArm && playerInSlot(slot.id) && slot.role !== 'keeper') || !!plasserArm || (valgtPlass && valgtPlass !== slot.id),
            'marker--valgt': valgtPlass === slot.id,
            'marker--lifted': dragId && dragFromSlot === slot.id,
            'marker--droppable': dragId && dragFromSlot !== slot.id && hoverSlot !== slot.id,
            'marker--drop': dragId && hoverSlot === slot.id && dragFromSlot !== slot.id
          }"
          :data-team="playerInSlot(slot.id)?.primary_team || 'none'"
          :style="{ left: slot.x + '%', top: slot.y + '%' }"
          @click="onMarkerClick(slot)"
          @pointerdown="onMarkerDown($event, slot)"
          @pointermove="onMarkerMove"
          @pointerup="onMarkerUp"
          @pointercancel="onMarkerCancel"
          @contextmenu.prevent
        >
          <span class="marker__circle">
            <span v-if="playerInSlot(slot.id)">{{ initial(playerInSlot(slot.id).name) }}</span>
            <span v-else class="marker__plus">+</span>
          </span>
          <span class="marker__label" :class="{ 'marker__label--muted': !playerInSlot(slot.id) }">
            {{ playerInSlot(slot.id) ? kort(playerInSlot(slot.id).name) : (slot.role === 'keeper' ? 'Keeper' : 'Velg') }}
          </span>
        </button>

        <!-- Ghost som følger fingeren under dra -->
        <div
          v-if="dragId"
          class="marker marker--ghost"
          :class="{ 'marker--gk': dragIsKeeper }"
          :data-team="playerById(dragId)?.primary_team || 'none'"
          :style="{ left: dragPos.x + 'px', top: dragPos.y + 'px' }"
        >
          <span class="marker__circle">{{ initial(playerById(dragId)?.name) }}</span>
        </div>
      </div>
      </div>

      <div class="mm__setup-bottom">
        <!-- Benken: de som ikke står på banen. Tapp en, så plassen. Overskriften
             er også beskjeden: den sier hva neste trykk gjør, på én fast linje,
             så banen ikke hopper. -->
        <div v-if="squad.length || erTreningskamp" class="mm__plan">
          <div class="mm__plan-hode">
            <span v-if="benkBeskjed" class="mm__benk-beskjed">{{ benkBeskjed }}</span>
            <span v-else class="mm__plan-tittel">Benk</span>
            <button v-if="valgtPlass && playerInSlot(valgtPlass)" type="button" class="ds-btn ds-btn--ghost ds-btn--sm mm__benk-valg" @click="tilBenken">Til benken</button>
            <button v-else-if="valgtPlass" type="button" class="ds-btn ds-btn--ghost ds-btn--sm mm__benk-valg" @click="valgtPlass = null">Avbryt</button>
            <button v-else-if="plasserArm && erTreningskamp && !planModus" type="button" class="ds-btn ds-btn--ghost ds-btn--sm mm__benk-valg" @click="taUtAvKampen(plasserArm)">Ta ut av kampen</button>
            <button v-else-if="lineupComplete && unassigned.length && !planModus && !plasserArm" type="button" class="ds-btn ds-btn--ghost ds-btn--sm mm__benk-valg" @click="planModus = true; plasserArm = null">Planlegg første bytte</button>
            <button v-else-if="planModus" type="button" class="ds-btn ds-btn--secondary ds-btn--sm mm__benk-valg" @click="planModus = false; planArm = null">Ferdig</button>
          </div>
          <div class="mm__bench mm__bench--bar">
            <button
              v-for="p in benkOppsett"
              :key="p.id"
              type="button"
              class="mm__bchip"
              :class="{ 'mm__bchip--armed': planModus ? planArm === p.id : plasserArm === p.id, 'mm__bchip--forslag': anbefaltPlass === p.id }"
              @click="trykkBenkOppsett(p.id)"
            ><span class="mm__bname">{{ kort(p.name) }}</span></button>
            <span v-if="!benkOppsett.length && !erTreningskamp" class="mm__benk-tom">Alle står på banen</span>
            <button v-if="erTreningskamp && !planModus" type="button" class="mm__bchip mm__bchip--legg" @click="apneLeggTil">
              <Ikon navn="pluss" vekt="bold" aria-hidden="true" /><span class="mm__bname">Legg til</span>
            </button>
          </div>
          <ul v-if="plan.length" class="mm__plan-liste">
            <li v-for="(p, i) in plan" :key="p.inn" class="mm__plan-par">
              <span class="mm__plan-nr">{{ i + 1 }}</span>
              <span class="mm__plan-tekst"><strong>{{ kort(playerById(p.inn)?.name) }}</strong> inn for {{ kort(playerById(p.ut)?.name) }}</span>
              <button type="button" class="ds-icon-btn mm__plan-fjern" :aria-label="`Fjern ${kort(playerById(p.inn)?.name)} fra planen`" @click="fjernPlan(i)">
                <Ikon navn="kryss" />
              </button>
            </li>
          </ul>
        </div>
        <div v-if="!squad.length && !erTreningskamp" class="mm__empty mm__empty--inline">Ingen spillere i troppen for dette laget.</div>

        <!-- Hovedknappen gjør alltid noe: fyller laget til det er fullt, så
             starter den kampen. Er troppen for liten, sier den hvor mange. -->
        <p v-if="kanStarte && tommePlasser" class="mm__start-note">{{ tommePlasser === 1 ? '1 plass står tom' : `${tommePlasser} plasser står tomme` }}. Dere kan starte likevel.</p>
        <button v-if="kanStarte" type="button" class="mm__start" @click="handleStart">Start kamp</button>
        <button v-else type="button" class="mm__start" :disabled="!unassigned.length" @click="fyllResten">
          {{ unassigned.length ? 'Fyll resten' : `Mangler ${tommePlasser} spillere` }}
        </button>
      </div>
    </div>

    <Sheet v-if="phase === 'setup'" :show="visLeggTil" :title="leggTilTittel" stor @close="lukkLeggTil">
      <div class="lt">
        <input v-model="sokTropp" class="ds-input lt__sok" type="search" autocomplete="off" enterkeyhint="search" placeholder="Søk i troppen" aria-label="Søk i troppen" />
        <template v-for="g in leggTilGrupper" :key="g.tittel">
          <h3 class="lt__tittel">{{ g.tittel }}</h3>
          <ul class="lt__liste">
            <li v-for="r in g.rader" :key="r.p.id">
              <button type="button" class="lt__rad" :class="{ 'lt__rad--svak': g.svak }" @click="velgFraTropp(r.p)">
                <span class="lt__lag">{{ r.lag }}</span>
                <span class="lt__hvem">
                  <span class="lt__navn">{{ r.p.name }}</span>
                  <span v-if="r.pos" class="lt__pos">{{ r.pos }}</span>
                </span>
                <span v-if="r.hvor" class="lt__hvor">{{ r.hvor }}</span>
              </button>
            </li>
          </ul>
        </template>
        <p v-if="!leggTilGrupper.length" class="lt__tomt">{{ sokTropp.trim() ? 'Ingen treff' : 'Alle er med i kampen' }}</p>
      </div>
    </Sheet>

    <!-- ── LIVE ─────────────────────────────────────────────── -->
    <div v-else-if="phase === 'live'" class="mm__live" :class="{ 'mm__live--sporsmal': senStart }">
      <div class="mm__cockpit-top">
      <div class="mm__clockrow">
        <button class="ds-icon-btn mm__back" @click="tilbake" aria-label="Tilbake">
          <Ikon navn="pil-venstre" />
        </button>
        <div class="mm__clockwrap">
          <div class="mm__clock" :class="{ 'mm__clock--paused': !isRunning }">{{ fmt(currentClock) }}</div>
          <div v-if="ikkeLagret" class="mm__phase mm__ventende" role="status">Ikke lagret</div>
          <div v-else-if="!visPause" class="mm__phase">{{ phaseLabel }}</div>
        </div>
        <div class="mm__controls">
          <button v-if="!visPause" type="button" class="mm__ctrl" @click="clockAction">{{ clockBtnLabel }}</button>
          <button type="button" class="mm__ctrl mm__ctrl--end" @click="showFinish = true">Avslutt</button>
        </div>
      </div>

      <div v-if="klokkeFeil" class="mm__klokkefeil" role="alert">
        <span>{{ klokkeFeil }}</span>
        <button type="button" class="mm__klokkefeil-knapp" @click="clockAction">Prøv igjen</button>
      </div>

      <div v-if="visPause" class="mm__pause" :class="{ 'mm__pause--slutt': fullTid }">
        <div class="mm__pause-topp">
          <span class="mm__pause-navn">{{ phaseLabel }}</span>
          <span v-if="klokkaStar" class="mm__pause-tid">Pause i {{ fmt(pauseSiden) }}</span>
        </div>
        <button v-if="fullTid" type="button" class="mm__pause-start" @click="showFinish = true">Avslutt kamp</button>
        <button v-else type="button" class="mm__pause-start" @click="clockAction">{{ clockBtnLabel }}</button>
      </div>

      <div v-if="senStart" class="mm__senstart">
        <div class="mm__senstart-sporsmal">Glemte du å starte klokka?</div>
        <div class="mm__senstart-rad">
          <button type="button" class="mm__senstart-steg" :disabled="senStart.valgt <= 1" aria-label="Ett minutt mindre" @click="senStartSteg(-1)">−</button>
          <div class="mm__senstart-verdi">
            <strong>For {{ senStart.valgt }} min siden</strong>
            <span>Klokka settes til {{ fmt(senStartKlokke) }}</span>
          </div>
          <button type="button" class="mm__senstart-steg" :disabled="senStart.valgt >= senStart.maks" aria-label="Ett minutt mer" @click="senStartSteg(1)">+</button>
        </div>
        <div class="mm__senstart-knapper">
          <button type="button" class="mm__senstart-nei" @click="senStart = null">Nei, nå</button>
          <button type="button" class="mm__senstart-ja" @click="flyttStarten">Sett klokka</button>
        </div>
      </div>

      <div class="mm__score">
        <div class="mm__score-caption">{{ match.home_team }} – {{ match.away_team }}</div>
        <div class="mm__score-row">
          <div class="mm__score-ctrl">
            <button type="button" class="mm__score-btn" :disabled="hjemme.tall === 0" :aria-label="`Ett mål mindre for ${match.home_team}`" @click="hjemme.minus">−</button>
            <span class="mm__score-num">{{ hjemme.tall }}</span>
            <button type="button" class="mm__score-btn mm__score-btn--plus" :aria-label="`Mål for ${match.home_team}`" @click="hjemme.pluss">+</button>
          </div>
          <span class="mm__score-dash">–</span>
          <div class="mm__score-ctrl">
            <button type="button" class="mm__score-btn" :disabled="borte.tall === 0" :aria-label="`Ett mål mindre for ${match.away_team}`" @click="borte.minus">−</button>
            <span class="mm__score-num">{{ borte.tall }}</span>
            <button type="button" class="mm__score-btn mm__score-btn--plus" :aria-label="`Mål for ${match.away_team}`" @click="borte.pluss">+</button>
          </div>
        </div>
      </div>
      <div v-if="matchGoals.length" class="mm__scorers">
        <span v-for="g in matchGoals" :key="g.id" class="mm__scorer">
          <span v-if="goalMinute(g) != null" class="mm__scorer-min">{{ goalMinute(g) }}′</span>
          {{ kort(playerById(g.player_id)?.name) || 'Ukjent' }}
        </span>
      </div>
      </div>

      <div class="mm__visning">
        <div class="ds-pills" role="group" aria-label="Visning">
          <button type="button" class="ds-pill" :class="{ 'ds-pill--active': visning === 'bane' }" :aria-pressed="visning === 'bane'" @click="visning = 'bane'">Bane</button>
          <button type="button" class="ds-pill" :class="{ 'ds-pill--active': visning === 'liste' }" :aria-pressed="visning === 'liste'" @click="visning = 'liste'">Liste</button>
        </div>
        <div v-if="visning === 'liste'" class="ds-pills" role="group" aria-label="Sortering">
          <button type="button" class="ds-pill" :class="{ 'ds-pill--active': sortering === 'naa' }" :aria-pressed="sortering === 'naa'" @click="sortering = 'naa'">Siden bytte</button>
          <button type="button" class="ds-pill" :class="{ 'ds-pill--active': sortering === 'tot' }" :aria-pressed="sortering === 'tot'" @click="sortering = 'tot'">Totalt</button>
        </div>
      </div>

      <div v-if="visning === 'liste'" class="mm__liste">
        <div class="mm__lkol">
          <div class="mm__lhode">På banen <span>{{ sortering === 'naa' ? 'lengst ute' : 'mest spilt' }}</span></div>
          <button
            v-for="(p, i) in listeBanen"
            :key="p.id"
            type="button"
            class="mm__lrad"
            :class="{
              'mm__lrad--valgt': valgtPaBanen === p.id,
              'mm__lrad--tur': i === 0 && !valgtPaBanen && !armedBenchId,
              'mm__lrad--varm': sortering === 'naa' && varme(p.id) > .12
            }"
            :style="{ '--h': varme(p.id) }"
            :aria-pressed="valgtPaBanen === p.id"
            @click="trykkListeBanen(p.id)"
          >
            <span class="mm__lnavn">{{ kort(p.name) }}</span>
            <span class="mm__lstor">{{ fmt(sortering === 'naa' ? p.naa : p.tot) }}</span>
            <span class="mm__lliten">{{ sortering === 'naa' ? `totalt ${fmt(p.tot)}` : `ute ${fmt(p.naa)}` }}</span>
            <span class="mm__lbar" aria-hidden="true"><i :style="{ width: andel(p.id) * 100 + '%' }"></i></span>
          </button>
          <template v-if="listeKeeper.length">
            <div class="mm__lskille">Keeper</div>
            <button
              v-for="p in listeKeeper"
              :key="p.id"
              type="button"
              class="mm__lrad mm__lrad--keeper"
              :class="{ 'mm__lrad--valgt': valgtPaBanen === p.id }"
              :aria-pressed="valgtPaBanen === p.id"
              @click="trykkListeBanen(p.id)"
            >
              <span class="mm__lnavn">{{ kort(p.name) }}</span>
              <span class="mm__lstor">{{ fmt(sortering === 'naa' ? p.naa : p.tot) }}</span>
              <span class="mm__lliten">{{ sortering === 'naa' ? `totalt ${fmt(p.tot)}` : `ute ${fmt(p.naa)}` }}</span>
              <span class="mm__lbar" aria-hidden="true"><i :style="{ width: andel(p.id) * 100 + '%' }"></i></span>
            </button>
          </template>
        </div>
        <div class="mm__lkol">
          <div class="mm__lhode">Benken <span>{{ sortering === 'naa' ? 'sittet lengst' : 'minst spilt' }}</span></div>
          <button
            v-for="(p, i) in listeBenken"
            :key="p.id"
            type="button"
            class="mm__lrad"
            :class="{ 'mm__lrad--valgt': armedBenchId === p.id, 'mm__lrad--tur': i === 0 && !armedBenchId }"
            :aria-pressed="armedBenchId === p.id"
            @click="trykkBenk(p.id)"
          >
            <span class="mm__lnavn">{{ kort(p.name) }}</span>
            <span class="mm__lstor">{{ fmt(sortering === 'naa' ? p.naa : p.tot) }}</span>
            <span class="mm__lliten">{{ sortering === 'naa' ? `totalt ${fmt(p.tot)}` : `sittet ${fmt(p.naa)}` }}</span>
            <span class="mm__lbar" aria-hidden="true"><i :style="{ width: andel(p.id) * 100 + '%' }"></i></span>
          </button>
          <div v-if="!listeBenken.length" class="mm__empty mm__empty--inline">Ingen på benken</div>
        </div>
      </div>

      <div v-else class="mm__pitch-area">
      <div ref="pitchEl" class="pitch pitch--live">
        <div class="pitch__turf" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span><span></span></div>
        <div class="pitch__lines" aria-hidden="true">
          <span class="pitch__circle"></span>
          <span class="pitch__halfway"></span>
          <span class="pitch__box pitch__box--top"></span>
          <span class="pitch__box pitch__box--bottom"></span>
        </div>
        <button
          v-for="slot in FORMATION"
          :key="slot.id"
          type="button"
          class="marker marker--live"
          :class="{
            'marker--gk': playerAtPosition(slot.id) && roleOf(playerAtPosition(slot.id)) === 'keeper',
            'marker--target': (armedBenchId || (valgtPaBanen && valgtPaBanen !== playerAtPosition(slot.id))) && playerAtPosition(slot.id),
            'marker--valgt': valgtPaBanen && valgtPaBanen === playerAtPosition(slot.id),
            'marker--empty': !playerAtPosition(slot.id),
            'marker--lifted': dragId && dragFromSlot === slot.id,
            'marker--droppable': dragId && playerAtPosition(slot.id) && dragFromSlot !== slot.id && hoverSlot !== slot.id,
            'marker--drop': dragId && hoverSlot === slot.id && playerAtPosition(slot.id) && dragFromSlot !== slot.id,
            'marker--varm': playerAtPosition(slot.id) && roleOf(playerAtPosition(slot.id)) !== 'keeper' && varme(playerAtPosition(slot.id)) > .12
          }"
          :data-team="playerById(playerAtPosition(slot.id))?.primary_team || 'none'"
          :style="{ left: slot.x + '%', top: slot.y + '%', '--h': playerAtPosition(slot.id) && roleOf(playerAtPosition(slot.id)) !== 'keeper' ? varme(playerAtPosition(slot.id)) : 0 }"
          @click="onMarkerClick(slot)"
          @pointerdown="onMarkerDown($event, slot)"
          @pointermove="onMarkerMove"
          @pointerup="onMarkerUp"
          @pointercancel="onMarkerCancel"
          @contextmenu.prevent
        >
          <span class="marker__circle">
            <span v-if="playerAtPosition(slot.id)">{{ initial(playerById(playerAtPosition(slot.id))?.name) }}</span>
            <span v-else class="marker__plus">·</span>
          </span>
          <span v-if="playerAtPosition(slot.id)" class="marker__label">
            {{ kort(playerById(playerAtPosition(slot.id))?.name) }}
            <span class="marker__time">{{ fmt(timeFor(playerAtPosition(slot.id))) }}</span>
          </span>
        </button>

        <!-- Ghost som følger fingeren under dra -->
        <div
          v-if="dragId"
          class="marker marker--ghost"
          :class="{ 'marker--gk': dragIsKeeper }"
          :data-team="playerById(dragId)?.primary_team || 'none'"
          :style="{ left: dragPos.x + 'px', top: dragPos.y + 'px' }"
        >
          <span class="marker__circle">{{ initial(playerById(dragId)?.name) }}</span>
        </div>
      </div>
      </div>

      <div class="mm__cockpit-bottom">
        <!-- Fast høyde: banen skal ikke flytte seg mellom første og andre trykk. -->
        <div class="mm__topslot">
        <div v-if="armedBenchId" class="mm__sub-rad">
          <span class="mm__sub-hint">{{ kort(playerById(armedBenchId)?.name) }} inn for …</span>
          <button type="button" class="ds-btn ds-btn--ghost ds-btn--sm" @click="armedBenchId = null">Avbryt</button>
        </div>
        <div v-else-if="valgtPaBanen" class="mm__sub-rad">
          <span class="mm__sub-hint">Hvem går inn for {{ kort(playerById(valgtPaBanen)?.name) }}?</span>
          <button type="button" class="ds-btn ds-btn--ghost ds-btn--sm" @click="valgtPaBanen = null">Avbryt</button>
        </div>
        <div v-else-if="angre" class="mm__sub-rad">
          <span class="mm__sub-hint mm__sub-hint--dempet">{{ angre.tekst }}</span>
          <button type="button" class="ds-btn ds-btn--secondary ds-btn--sm" @click="angreBytte">Angre</button>
        </div>
        <!-- Forslaget: ett trykk gjør byttet appen ville gjort. Skjules mens et
             manuelt bytte er i gang, så det ikke konkurrerer om oppmerksomheten. -->
        <button
          v-else-if="forslag && visning === 'bane'"
          type="button"
          class="mm__forslag"
          @click="utforForslag"
        >
          <span class="mm__forslag-merke">{{ forslag.planlagt ? 'Planlagt' : 'Neste bytte' }}</span>
          <span v-if="!forslag.planlagt" class="mm__forslag-tid">{{ fmt(forslag.inn.sec) }} mot {{ fmt(forslag.ut.sec) }}</span>
          <span class="mm__forslag-tekst">{{ kort(forslag.inn.name) }} inn for {{ kort(forslag.ut.name) }}</span>
        </button>
        </div>
        <div v-if="visning === 'bane'" class="mm__bench mm__bench--bar">
        <button
          v-for="p in benkVist"
          :key="p.id"
          type="button"
          class="mm__bchip"
          :class="{ 'mm__bchip--armed': armedBenchId === p.id, 'mm__bchip--forslag': anbefaltInn === p.id, 'mm__bchip--klar': armedBenchId !== p.id && anbefaltInn !== p.id && kulde(p.id) > .05 }"
          :style="{ '--k': kulde(p.id) }"
          @click="trykkBenk(p.id)"
        >
          <span class="mm__bname">{{ kort(p.name) }}</span>
          <span class="mm__btime">{{ fmt(p.sec) }}</span>
        </button>
        <div v-if="!bench.length" class="mm__empty mm__empty--inline">Ingen på benken</div>
        </div>
      </div>
    </div>

    <!-- ── DONE ─────────────────────────────────────────────── -->
    <div v-else class="mm__wrap">
      <div class="mm__slutt">
        <div class="mm__slutt-lag">
          <span>{{ match.home_team }}</span>
          <span>{{ match.away_team }}</span>
        </div>
        <div class="mm__slutt-tall">{{ match.home_score ?? 0 }} – {{ match.away_score ?? 0 }}</div>
        <ul v-if="sluttScorere.length" class="mm__slutt-scorere">
          <li v-for="sc in sluttScorere" :key="sc.id">{{ sc.navn }}<span v-if="sc.min.length" class="mm__slutt-min"> {{ sc.min.join(', ') }}</span></li>
        </ul>
      </div>

      <div class="mm__donehead">
        <h1 class="mm__h1">Spilletid</h1>
        <div class="mm__totalpill">{{ fmt(currentClock) }} totalt</div>
      </div>

      <div class="summary">
        <router-link
          v-for="p in summary"
          :key="p.id"
          :to="`/spiller/${p.id}`"
          class="srow"
          :data-team="p.primary_team || 'none'"
        >
          <span class="srow__avatar">{{ initial(p.name) }}</span>
          <div class="srow__main">
            <div class="srow__top">
              <span class="srow__name">{{ kort(p.name) }}</span>
              <span class="srow__time">
                {{ fmt(p.totalSec) }}
                <span v-if="p.keeperSec" class="srow__keep">K</span>
              </span>
            </div>
            <span class="srow__track">
              <span class="srow__bar" :style="{ width: (currentClock ? Math.round((p.totalSec / currentClock) * 100) : 0) + '%' }"></span>
            </span>
          </div>
        </router-link>
      </div>

      <div class="mm__doneactions">
        <button type="button" class="mm__btn mm__btn--primary" @click="router.replace(`/kamp/${matchId}`)">Til kampen</button>
      </div>
    </div>

    <!-- Live: hvem scoret -->
    <Sheet :show="showScorer" title="Hvem scoret?" @close="showScorer = false">
      <div class="mm__sheet">
        <div v-if="onField.length" class="mm__scorer-group">
          <div class="mm__sheet-label">På banen</div>
          <div class="mm__bench">
            <button v-for="p in onField" :key="p.id" type="button" class="mm__bchip" @click="pickScorer(p.id)">
              <span class="mm__bname">{{ kort(p.name) }}</span>
            </button>
          </div>
        </div>
        <div v-if="bench.length" class="mm__scorer-group">
          <div class="mm__sheet-label">Benk</div>
          <div class="mm__bench">
            <button v-for="p in bench" :key="p.id" type="button" class="mm__bchip" @click="pickScorer(p.id)">
              <span class="mm__bname">{{ kort(p.name) }}</span>
            </button>
          </div>
        </div>
      </div>
    </Sheet>

    <ConfirmDialog
      :show="showFinish"
      title="Avslutte kampen?"
      message="Klokka stopper og spilletiden låses. Du kan fortsatt se sammendraget."
      confirm-label="Avslutt"
      variant="warning"
      @confirm="handleFinish"
      @cancel="showFinish = false"
    />

    <ConfirmDialog
      :show="showReset"
      title="Nullstille kampen?"
      message="Klokke, oppstilling, resultat og spilletid for denne kampen slettes. Du starter med blanke ark."
      confirm-label="Nullstill"
      variant="warning"
      @confirm="handleReset"
      @cancel="showReset = false"
    />
  </div>
</template>

<style scoped>
.mm { min-height: 100vh; background: var(--ds-color-bg); padding-bottom: var(--ds-space-2xl); }
.mm__wrap { padding: var(--ds-space-lg); max-width: 560px; margin: 0 auto; }

/* ── Oppsett: låst til viewport som live — banen flekser i midten, «Start kamp»
   pinnes nederst så den alltid er synlig uten scroll (klarerer bunnmenyen). ── */
.mm:has(.mm__setup) {
  height: 100dvh;
  min-height: 0;
  padding-bottom: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.mm__setup {
  flex: 1;
  min-height: 0;
  width: 100%;
  max-width: 560px;
  align-self: center;
  display: flex;
  flex-direction: column;
  padding: var(--ds-space-md) var(--ds-space-lg) 0;
  box-sizing: border-box;
}
.mm__setup .mm__setup-head { flex: none; margin-bottom: var(--ds-space-xs); }
.mm__setup .mm__h1 { font-size: var(--ds-text-xl); }
.mm__setup-pitch {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--ds-space-sm) 0;
}
/* Banen tar plassen som er: full bredde og all høyden mellom toppen og
   benken. Plassene står i prosent, så den strekker seg uten å flytte noen. */
.mm__setup-pitch .pitch {
  height: 100%;
  width: 100%;
  aspect-ratio: auto;
  margin: 0;
}
.mm__setup-pitch .marker__circle { width: clamp(34px, 11.5cqh, 56px); height: clamp(34px, 11.5cqh, 56px); font-size: clamp(14px, 3.8cqh, 18px); }
.mm__setup-pitch .marker__label { font-size: clamp(11px, 3cqh, 14px); }
.mm__kveld { flex: 1; min-width: 0; }
.mm__kveld .ds-pill { gap: var(--ds-space-xs); white-space: nowrap; }
.mm__kveld-lag { font-size: var(--ds-text-xs); opacity: .75; }
.mm__tom { flex: none; min-height: 44px; white-space: nowrap; }
.mm__bar .mm__title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mm__bchip--legg { border-style: dashed; color: var(--ds-color-text-secondary); }
.mm__bchip--legg svg { width: 16px; height: 16px; }

.lt { display: flex; flex-direction: column; }
.lt__sok { min-height: 52px; border-radius: var(--ds-radius-full); padding-inline: var(--ds-space-20); }
.lt__tittel {
  margin: var(--ds-space-lg) 0 var(--ds-space-xs);
  font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold);
  letter-spacing: normal;
  color: var(--ds-color-text-tertiary);
}
.lt__liste { list-style: none; margin: 0; padding: 0; }
.lt__liste li + li { border-top: var(--ds-border-width) solid var(--ds-color-border-light); }
.lt__rad {
  width: 100%; min-height: 60px; padding: var(--ds-space-sm) 0;
  display: flex; align-items: center; gap: var(--ds-space-12);
  border: 0; background: none; text-align: left; font: inherit; color: var(--ds-color-text-primary);
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.lt__rad--svak { opacity: .6; }
.lt__lag {
  flex: none; min-width: 32px; height: 28px; padding: 0 var(--ds-space-sm);
  display: inline-grid; place-items: center;
  border-radius: var(--ds-radius-full); background: var(--ds-color-bg-subtle);
  font-size: var(--ds-text-xs); font-weight: var(--ds-weight-bold); color: var(--ds-color-text-secondary);
}
.lt__hvem { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.lt__navn { font-weight: var(--ds-weight-semibold); }
.lt__pos { font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lt__hvor { flex: none; font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); }
.lt__tomt { margin: var(--ds-space-lg) 0; color: var(--ds-color-text-tertiary); }
.mm__setup-bottom {
  flex: none;
  padding-bottom: calc(var(--ds-space-md) + env(safe-area-inset-bottom, 0px));
}
.mm__setup-bottom .mm__start { margin-top: var(--ds-space-md); }

/* ── Live cockpit: låst til viewport, null scroll for treneren på sidelinja.
   Kompakt topp (klokke+kontroller+score) → banen flekser inn i midten →
   benken som bunn-bar. ── */
.mm:has(.mm__live) {
  height: 100dvh;
  min-height: 0;
  padding-bottom: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.mm__live {
  flex: 1;
  min-height: 0;
  width: 100%;
  max-width: 560px;
  align-self: center;
  display: flex;
  flex-direction: column;
  padding: var(--ds-space-md) var(--ds-space-lg) 0;
  box-sizing: border-box;
}
.mm__cockpit-top { flex: none; }

/* Bane eller liste. Lav rad: hver pixel her er banehøyde. */
.mm__visning {
  flex: none;
  display: flex; align-items: center; justify-content: space-between; gap: var(--ds-space-sm);
  margin-top: var(--ds-space-sm);
}
.mm__visning .ds-pill { padding: var(--ds-space-xs) var(--ds-space-12); }

/* Lista: banen og benken side om side. Raden er ett trykk, som drakta. */
.mm__liste {
  flex: 1 1 auto; min-height: 0;
  overflow-y: auto; overscroll-behavior: contain;
  display: grid; grid-template-columns: 1fr 1fr; gap: var(--ds-space-12); align-content: start;
  padding: var(--ds-space-sm) 0;
}
.mm__lkol { min-width: 0; display: flex; flex-direction: column; gap: var(--ds-space-sm); }
.mm__lhode {
  display: flex; justify-content: space-between; gap: var(--ds-space-sm);
  padding: 0 var(--ds-space-xs) var(--ds-space-2xs);
  font-size: var(--ds-text-xs, 12px); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-secondary);
  white-space: nowrap;
}
.mm__lhode span { font-weight: var(--ds-weight-regular, 400); color: var(--ds-color-text-tertiary); overflow: hidden; text-overflow: ellipsis; }
.mm__lrad {
  display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; column-gap: var(--ds-space-sm);
  min-height: 52px; padding: var(--ds-space-sm) var(--ds-space-12) 0;
  border: 1.5px solid var(--ds-color-border); border-radius: var(--ds-radius-lg);
  background: var(--ds-color-bg-elevated); color: var(--ds-color-text-primary);
  text-align: left; cursor: pointer; overflow: hidden;
  -webkit-tap-highlight-color: transparent;
  transition: background .15s ease, border-color .15s ease, transform .1s ease;
}
.mm__lrad:active { transform: scale(0.98); }
.mm__lnavn { grid-column: 1; font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mm__lliten { grid-column: 1; grid-row: 2; font-size: var(--ds-text-xs, 12px); color: var(--ds-color-text-secondary); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mm__lstor { grid-column: 2; grid-row: 1 / 3; font-family: var(--ds-font-numeric); font-size: var(--ds-text-lg); font-weight: var(--ds-weight-bold); font-variant-numeric: tabular-nums; }
.mm__lbar { grid-column: 1 / 3; height: 3px; margin: var(--ds-space-sm) calc(var(--ds-space-12) * -1) 0; background: var(--ds-color-border-light, var(--ds-color-border)); }
.mm__lbar i { display: block; height: 100%; background: var(--ds-color-accent); opacity: .45; }
/* Den som står for tur: ring, ikke fylt flate — valget er fortsatt ditt. */
.mm__lrad--tur { border-color: var(--ds-color-accent); box-shadow: inset 0 0 0 1px var(--ds-color-accent); }
.mm__lrad--valgt { border-color: var(--ds-color-accent); background: var(--ds-color-accent); color: var(--ds-color-accent-text); }
.mm__lrad--valgt .mm__lliten { color: inherit; opacity: .8; }
.mm__lrad--valgt .mm__lbar { background: rgba(255,255,255,.25); }
.mm__lrad--valgt .mm__lbar i { background: currentColor; opacity: .8; }
/* Lenge uten pause: samme trapp som pillen under drakta, gul → rød. */
.mm__lrad--varm:not(.mm__lrad--valgt) .mm__lstor {
  color: color-mix(in srgb, #E5484D calc(max(0, (var(--h, 0) - .5) * 2) * 100%), #B26A00);
}
.mm__lrad--keeper { border-style: dashed; background: transparent; }
/* Smal kolonne (320-telefoner): navnet får hele linja, tallene deler den under.
   Navnet er det du leser; det skal aldri klippes for at tallet skal få plass. */
.mm__lkol { container-type: inline-size; }
@container (max-width: 150px) {
  .mm__lrad { grid-template-columns: minmax(0, 1fr) auto; align-items: baseline; }
  .mm__lnavn { grid-column: 1 / 3; }
  .mm__lstor { grid-column: 2; grid-row: 2; font-size: var(--ds-text-md); }
  .mm__lhode span { display: none; }
}
.mm__lskille { padding: var(--ds-space-sm) var(--ds-space-xs) 0; font-size: var(--ds-text-xs, 12px); color: var(--ds-color-text-tertiary); }
.mm__pitch-area {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--ds-space-sm) 0;
}
.pitch--live {
  height: 100%;
  width: auto;
  max-width: 100%;
  margin: 0;
}
.mm__cockpit-bottom {
  flex: none;
  border-top: 1px solid var(--ds-color-border-light);
  margin: 0 calc(-1 * var(--ds-space-lg));
  padding: var(--ds-space-sm) var(--ds-space-lg) max(var(--ds-space-sm), env(safe-area-inset-bottom));
}

/* Kompakt topp i cockpit. Hver pixel her er banehøyde — og banehøyden er
   det som avgjør om tida under én drakt havner bak drakta under.
   – Topplinja er borte i live: tilbakepila står i klokkeraden, lagnavnene
     står i resultatraden, og Nullstill finnes etter Avslutt.
   – Resultatet: lagnavnene som én tynn linje over, tallene under. Navn ved
     siden av tallene ble «Hals…» og «Tøn…» — verdiløst. */
.mm__live .mm__clockrow { gap: var(--ds-space-sm); }
.mm__live .mm__clockrow .mm__back { flex: none; margin-left: calc(var(--ds-space-sm) * -1); }
.mm__live .mm__clockwrap { flex: 1; min-width: 0; }
.mm__live .mm__ctrl { padding: var(--ds-space-12) var(--ds-space-md); }
.mm__live .mm__phase { margin-top: 0; }
.mm__live .mm__controls { flex: none; }
.mm__live .mm__phase { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@media (max-width: 400px) {
  .mm__live .mm__clock { font-size: 2.5rem; }
  .mm__live .mm__ctrl { padding: var(--ds-space-12) var(--ds-space-12); font-size: var(--ds-text-sm); min-height: 44px; }
  .mm__live .mm__controls { gap: var(--ds-space-sm); }
  .mm__live .mm__phase { font-size: var(--ds-text-xs); }
}
@media (max-width: 340px) {
  .mm__live .mm__clock { font-size: 2.25rem; }
  .mm__live .mm__ctrl { padding: var(--ds-space-12); }
}
.mm__ventende { display: flex; align-items: center; gap: var(--ds-space-sm); color: var(--ds-color-text-secondary); }
.mm__ventende::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--ds-color-warning, #d97706); flex: none; }
.mm__live .mm__score { flex-direction: column; align-items: stretch; padding: var(--ds-space-sm) var(--ds-space-md) var(--ds-space-sm); gap: var(--ds-space-2xs); }
.mm__score-caption {
  font-size: var(--ds-text-xs); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-tertiary);
  text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.2;
}
.mm__score-row { display: flex; align-items: center; justify-content: center; gap: var(--ds-space-lg); }
.mm__live .mm__score-ctrl { gap: var(--ds-space-sm); }
.mm__live .mm__score-num { font-size: var(--ds-text-xl); min-width: 20px; line-height: 1; }
.mm__live .mm__score-btn { width: 30px; height: 30px; font-size: var(--ds-text-md); position: relative; }
/* Treffflaten er 44 px selv om knappen ser liten ut. */
.mm__live .mm__score-btn::after { content: ''; position: absolute; inset: -7px; }
.mm__live .mm__score-dash { padding-top: 0; align-self: center; }

/* Draktene skalerer med banehøyden (cqh), så radene ikke kolliderer når
   telefonen er lav. 48 px ved ≥ 420 px bane, 38 px ved ~330. */
.pitch--live, .mm__setup-pitch .pitch { container-type: size; }
.pitch--live .marker, .mm__setup-pitch .marker { gap: clamp(2px, 1.2cqh, 5px); width: min(80px, 27cqw); }
.pitch--live .marker__circle, .mm__setup-pitch .marker__circle { width: clamp(34px, 11.5cqh, 48px); height: clamp(34px, 11.5cqh, 48px); font-size: clamp(14px, 3.8cqh, 16px); }
.pitch--live .marker__label, .mm__setup-pitch .marker__label { font-size: clamp(11px, 3cqh, 12.5px); max-width: 100%; }
.pitch--live .marker__time { font-size: clamp(10px, 2.6cqh, 11px); }
/* Lav oppsettbane (liten telefon): draktene krymper mer, så navnet under
   ikke havner oppå drakta i raden under. */
.mm__setup-pitch .marker__circle { width: clamp(28px, 11.5cqh, 48px); height: clamp(28px, 11.5cqh, 48px); font-size: clamp(12px, 3.8cqh, 16px); border-width: 2px; }
.mm__setup-pitch .marker__label { font-size: clamp(10px, 3cqh, 12.5px); }
.mm__setup-pitch .marker { gap: clamp(1px, 1cqh, 5px); }
/* Keeperen står nederst: navnet skal ikke klippes av banekanten. */
.pitch--live .marker--gk:not(.marker--ghost), .mm__setup-pitch .marker--gk:not(.marker--ghost) { transform: translate(-50%, -62%); }

/* Kompaktere topp i cockpit — klokkerad mister sticky + breakout */
.mm__live .mm__clockrow {
  position: static;
  margin: 0;
  padding: 0;
  border-bottom: none;
  top: auto;
  background: transparent;
}
.mm__live .mm__clock { font-size: 2.25rem; }
.mm__live .mm__score {
  margin-top: var(--ds-space-sm);
  padding: var(--ds-space-sm) var(--ds-space-md);
}

/* Scorere på én linje (horisontal scroll, ingen scrollbar) */
.mm__live .mm__scorers {
  flex-wrap: nowrap;
  overflow-x: auto;
  margin-top: var(--ds-space-sm);
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}
.mm__live .mm__scorers::-webkit-scrollbar { display: none; }
.mm__live .mm__scorer { white-space: nowrap; }

/* Benk som bunn-bar */
.mm__bench.mm__bench--bar {
  flex-wrap: nowrap;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  padding-bottom: var(--ds-space-2xs);
}
.mm__bench--bar::-webkit-scrollbar { display: none; }
.mm__bench--bar .mm__bchip { flex: none; }

.mm__sub-hint {
  font-size: var(--ds-text-sm);
  font-weight: var(--ds-weight-medium);
  color: var(--ds-color-accent);
  margin-bottom: var(--ds-space-sm);
}

/* Forslaget: én bred knapp over benken. Svart flate, så den skiller seg fra
   chipsene og leses som «gjør dette». */
/* To rader: merke og tider øverst, navnene i full bredde under. Navnene er det
   du leser; de skal aldri klippes for at tallene skal få plass. */
.mm__forslag {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: baseline;
  column-gap: var(--ds-space-12);
  row-gap: var(--ds-space-2xs);
  width: 100%;
  box-sizing: border-box;
  height: 58px;
  overflow: hidden;
  margin-bottom: var(--ds-space-sm);
  padding: var(--ds-space-12) var(--ds-space-md) var(--ds-space-12);
  border: none;
  border-radius: var(--ds-radius-md);
  background: var(--ds-color-accent);
  color: var(--ds-color-accent-text);
  font-family: var(--ds-font-body);
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.mm__forslag:active { transform: scale(0.99); }

.mm__forslag-merke {
  font-size: var(--ds-text-xs);
  font-weight: var(--ds-weight-semibold);
  letter-spacing: var(--ds-tracking-wider);
  text-transform: uppercase;
  opacity: 0.7;
}

.mm__forslag-tekst {
  grid-column: 1 / -1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--ds-text-md);
  font-weight: var(--ds-weight-semibold);
  letter-spacing: -0.01em;
}

.mm__forslag-tid {
  font-size: var(--ds-text-sm);
  font-variant-numeric: tabular-nums;
  opacity: 0.7;
  white-space: nowrap;
}

.mm__bar {
  display: flex; align-items: center; gap: var(--ds-space-sm);
  padding: var(--ds-space-md) var(--ds-space-lg);
  position: sticky; top: 0; z-index: var(--ds-z-sticky);
  background: var(--ds-color-bg); border-bottom: 1px solid var(--ds-color-border-light);
}
.mm__title { font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-primary); font-size: var(--ds-text-md); }
.mm__reset { margin-left: auto; border: none; background: transparent; color: var(--ds-color-text-tertiary); font-family: var(--ds-font-body); font-size: var(--ds-text-sm); font-weight: var(--ds-weight-medium); cursor: pointer; padding: var(--ds-space-sm) var(--ds-space-sm); border-radius: var(--ds-radius-sm); }
.mm__reset:hover { color: var(--ds-color-error); background: var(--ds-color-bg-elevated); }

@keyframes mm-sent { from { opacity: 0 } to { opacity: 1 } }
.mm__loading { animation: mm-sent .2s ease .4s both; }
.mm__loading, .mm__empty { color: var(--ds-color-text-tertiary); padding: var(--ds-space-xl) var(--ds-space-lg); text-align: center; }
.mm__empty--inline { padding: var(--ds-space-md); }

.mm__h1 { font-family: var(--ds-font-heading); font-size: var(--ds-text-2xl); font-weight: var(--ds-weight-black); letter-spacing: var(--ds-tracking-tight); color: var(--ds-color-text-primary); margin: 0; }
.mm__sub { color: var(--ds-color-text-tertiary); font-size: var(--ds-text-sm); margin: var(--ds-space-xs) 0 0; }
.mm__setup-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: var(--ds-space-md); }
.mm__saved {
  display: inline-flex; align-items: center; gap: var(--ds-space-xs);
  font-size: var(--ds-text-sm); font-weight: var(--ds-weight-medium);
  color: var(--ds-color-text-tertiary);
}
.mm__saved svg { width: 14px; height: 14px; }
.mm-saved-enter-active, .mm-saved-leave-active { transition: opacity .25s ease; }
.mm-saved-enter-from, .mm-saved-leave-to { opacity: 0; }

/* ── Banen ── */
.pitch {
  position: relative;
  width: 100%;
  aspect-ratio: 3 / 4;
  margin: var(--ds-space-md) 0;
  border-radius: var(--ds-radius-lg);
  background: #2e8b54;
  border: 1px solid rgba(0,0,0,.2);
  box-shadow: var(--ds-shadow-md), inset 0 0 60px rgba(0,0,0,.18);
  overflow: hidden;
}
:global([data-theme="dark"] .pitch) { background: #23613d; }

/* Klippestriper — solide bånd, ingen gradient */
.pitch__turf { position: absolute; inset: 0; display: flex; flex-direction: column; }
.pitch__turf span { flex: 1; }
.pitch__turf span:nth-child(even) { background: rgba(255,255,255,.05); }
.pitch__turf span:nth-child(odd)  { background: rgba(0,0,0,.05); }

.pitch__lines { position: absolute; inset: 0; }
.pitch__lines span { position: absolute; border: 2px solid rgba(255,255,255,.4); }
.pitch__halfway { left: 5%; right: 5%; top: 50%; height: 0; border-width: 0; border-top: 2px solid rgba(255,255,255,.4) !important; }
.pitch__circle { left: 50%; top: 50%; width: 28%; aspect-ratio: 1; border-radius: 50%; transform: translate(-50%, -50%); }
.pitch__box { left: 22%; right: 22%; height: 13%; }
.pitch__box--top { top: 0; border-top: none; }
.pitch__box--bottom { bottom: 0; border-bottom: none; }

/* Spiller-markører (drakt + navn under) — delt mellom setup og live */
.marker {
  position: absolute; transform: translate(-50%, -50%);
  display: flex; flex-direction: column; align-items: center; gap: var(--ds-space-xs);
  width: 80px; padding: 0; border: none; background: transparent;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
  user-select: none; -webkit-user-select: none;
  --jersey-bg: var(--ds-color-accent); --jersey-fg: #fff;
}
.marker__circle {
  width: 48px; height: 48px; display: grid; place-items: center;
  border-radius: 50%; font-size: var(--ds-text-md); font-weight: var(--ds-weight-bold);
  background: var(--jersey-bg); color: var(--jersey-fg);
  border: 2.5px solid rgba(255,255,255,.9);
  box-shadow: 0 3px 8px rgba(0,0,0,.3);
  transition: transform .12s ease;
}
.marker:active .marker__circle { transform: scale(.9); }
.marker__plus { font-size: var(--ds-text-xl); font-weight: 300; line-height: 1; }
.marker__label {
  display: flex; flex-direction: column; align-items: center; line-height: 1.1;
  font-size: 12.5px; font-weight: var(--ds-weight-bold); color: #fff;
  text-shadow: 0 1px 3px rgba(0,0,0,.55); max-width: 80px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.marker__label--muted { font-weight: var(--ds-weight-medium); color: rgba(255,255,255,.85); }
.marker__time {
  font-size: var(--ds-text-2xs); font-weight: var(--ds-weight-semibold); font-variant-numeric: tabular-nums;
  color: rgba(255,255,255,.95); text-shadow: 0 1px 3px rgba(0,0,0,.55);
}
.marker--empty .marker__circle {
  background: rgba(255,255,255,.16); border: 2px dashed rgba(255,255,255,.75);
  color: #fff; box-shadow: none;
}
.marker--gk .marker__circle { background: var(--ds-color-warning); color: #fff; }

/* Varme: tida under drakta blir en pille som går hvit → gul → rød med --h
   (0–1, avstand over rettferdig andel). Drakta selv beholder lagfargen —
   signalrødt (#E5484D) er tydelig noe annet enn Halsen Rød. Ringen rundt
   drakta tar samme tone, så det leses også på avstand. */
.marker--live {
  --varm: color-mix(in srgb,
    color-mix(in srgb, #F6B73C calc(min(1, var(--h, 0) * 2) * 100%), #FFFFFF)
    calc((1 - max(0, (var(--h, 0) - .5) * 2)) * 100%), #E5484D);
}
.marker--live .marker__circle {
  border-color: color-mix(in srgb, var(--varm) calc(var(--h, 0) * 100%), rgba(255,255,255,.9));
}
.marker--varm .marker__time {
  padding: 1px var(--ds-space-sm);
  border-radius: var(--ds-radius-full);
  background: color-mix(in srgb, var(--varm) calc(min(1, .6 + var(--h, 0)) * 100%), transparent);
  /* Skarpt bytte svart → hvit rett etter gul (h ≈ .6). En myk overgang ga
     grå tekst på oransjerødt i et helt minutt. */
  color: color-mix(in srgb, #fff calc(clamp(0, (var(--h, 0) - .6) * 50, 1) * 100%), #0A0A0A);
  text-shadow: none;
}

/* Spilleren som løftes ut av banen mens den dras */
.marker--lifted { opacity: .25; }
.marker--lifted .marker__circle { transform: none; }

/* Andre spillere er gyldige slippmål under dra — stiplet ring som invitasjon */
.marker--droppable .marker__circle {
  outline: 2px dashed rgba(255,255,255,.7);
  outline-offset: 2px;
}

/* Slot fingeren er over akkurat nå — sterkere, heldekkende ring */
.marker--drop .marker__circle {
  outline: 3px solid #fff; outline-offset: 2px;
  transform: scale(1.12);
}

/* Ghost-drakta som følger fingeren — «løftet» med pop, ring og skygge */
.marker--ghost { z-index: 5; pointer-events: none; transition: none; }
.marker--ghost .marker__circle {
  transform: scale(1.18);
  box-shadow: 0 10px 22px rgba(0,0,0,.45);
  outline: 3px solid rgba(255,255,255,.95);
  outline-offset: 1px;
  animation: mm-pickup .18s var(--ds-ease-out, ease);
}
@keyframes mm-pickup {
  from { transform: scale(.95); }
  55%  { transform: scale(1.3); }
  to   { transform: scale(1.18); }
}
@media (prefers-reduced-motion: reduce) {
  .marker--ghost .marker__circle { animation: none; }
}

/* Hint om dra-gesten i oppsett */
.marker--target .marker__circle { border-color: var(--ds-color-accent); border-style: dashed; }
/* Valgt på banen: løftet og ringet inn, så det er ingen tvil om hvem som går ut. */
.marker--valgt .marker__circle {
  box-shadow: 0 0 0 2px var(--ds-color-bg-elevated), 0 0 0 4px var(--ds-color-accent);
}
.marker--valgt .marker__label { position: relative; z-index: 1; }

/* Lagfarge på draktene */
.marker[data-team="gronn"] { --jersey-bg: var(--ds-team-gronn); --jersey-fg: #fff; }
.marker[data-team="rod"]   { --jersey-bg: var(--ds-team-rod);   --jersey-fg: #fff; }
.marker[data-team="hvit"]  { --jersey-bg: #fff; --jersey-fg: #1a1a1a; }
.marker--gk[data-team="gronn"] .marker__circle,
.marker--gk[data-team="rod"] .marker__circle,
.marker--gk[data-team="hvit"] .marker__circle { background: var(--ds-color-warning); color: #fff; }

.mm__poolnote { font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); margin-top: var(--ds-space-xs); }

/* Første bytterunde */
.mm__plan { display: flex; flex-direction: column; gap: var(--ds-space-sm); margin-top: var(--ds-space-sm); }
.mm__plan-hode { display: flex; align-items: center; justify-content: space-between; gap: var(--ds-space-sm); min-height: 36px; }
.mm__benk-beskjed {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--ds-text-sm);
  font-weight: var(--ds-weight-semibold);
  color: var(--ds-color-accent);
}
.mm__benk-valg { flex: none; }
.mm__benk-tom { font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); padding: var(--ds-space-12) 0; }
.mm__plan-tittel { font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold); letter-spacing: normal; color: var(--ds-color-text-tertiary); }
.mm__plan-hint { font-size: var(--ds-text-sm); color: var(--ds-color-text-secondary); }
.mm__plan-liste { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.mm__plan-par {
  display: grid; grid-template-columns: 24px minmax(0, 1fr) 44px; align-items: center; gap: var(--ds-space-sm);
  min-height: 44px; border-top: 1px solid var(--ds-color-border-light);
}
.mm__plan-nr { width: 24px; height: 24px; display: grid; place-items: center; border-radius: 50%; background: var(--ds-color-bg-subtle); font-size: var(--ds-text-xs); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-secondary); font-variant-numeric: tabular-nums; }
.mm__plan-tekst { font-size: var(--ds-text-sm); color: var(--ds-color-text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mm__plan-tekst strong { color: var(--ds-color-text-primary); font-weight: var(--ds-weight-semibold); }
.mm__poolnames { color: var(--ds-color-text-secondary); }

/* ── Start-knapp ── */
.mm__start {
  display: block; width: 100%; margin-top: var(--ds-space-lg);
  padding: var(--ds-space-md); border: none; border-radius: var(--ds-radius-lg);
  background: var(--ds-color-accent); color: var(--ds-color-accent-text);
  font-family: var(--ds-font-body); font-size: var(--ds-text-lg); font-weight: var(--ds-weight-bold);
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.mm__start:disabled { opacity: .45; cursor: default; }
.mm__start-note { margin: var(--ds-space-md) 0 0; text-align: center; font-size: var(--ds-text-sm); color: var(--ds-color-text-secondary); }
.mm__start-note + .mm__start { margin-top: var(--ds-space-sm); }

/* ── Klokke / kontroller ── */
/* Fastlåst under topplinja (34px knapp + 2×md padding + 1px border) så
   klokke, Pause og Avslutt alltid er synlige — også nede ved benken. */
.mm__clockrow {
  display: flex; align-items: center; justify-content: space-between; gap: var(--ds-space-md);
  position: sticky;
  top: calc(34px + 2 * var(--ds-space-md) + 1px);
  z-index: calc(var(--ds-z-sticky) - 1);
  background: var(--ds-color-bg);
  margin: calc(-1 * var(--ds-space-lg)) calc(-1 * var(--ds-space-lg)) 0;
  padding: var(--ds-space-sm) var(--ds-space-lg);
  border-bottom: 1px solid var(--ds-color-border-light);
}
.mm__clockwrap { display: flex; flex-direction: column; }
.mm__phase { font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-tertiary); margin-top: var(--ds-space-2xs); }

/* Klokka står: pausen tar over toppen. Varselfarge på flaten, så den ikke
   kan forveksles med en kamp som går. */
.mm__pause {
  margin-top: var(--ds-space-sm);
  padding: var(--ds-space-md);
  border: 1.5px solid var(--ds-color-warning-border, var(--ds-color-warning));
  border-radius: var(--ds-radius-lg);
  background: var(--ds-color-warning-light);
}
.mm__pause-topp { display: flex; align-items: baseline; justify-content: space-between; gap: var(--ds-space-sm); margin-bottom: var(--ds-space-sm); }
.mm__pause-navn { font-family: var(--ds-font-heading); font-size: var(--ds-text-xl, 1.25rem); font-weight: var(--ds-weight-bold); color: var(--ds-color-warning-text); }
.mm__pause-tid { font-size: var(--ds-text-sm); font-weight: var(--ds-weight-medium); color: var(--ds-color-warning-text); font-variant-numeric: tabular-nums; }
.mm__pause-start {
  display: block; width: 100%; padding: var(--ds-space-md);
  border: none; border-radius: var(--ds-radius-md);
  background: var(--ds-color-accent); color: var(--ds-color-accent-text);
  font-family: var(--ds-font-body); font-size: var(--ds-text-lg); font-weight: var(--ds-weight-bold);
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.mm__pause-start:active { transform: scale(0.99); }
.mm__pause--slutt { border-color: var(--ds-color-border); background: var(--ds-color-bg-elevated); }
.mm__pause--slutt .mm__pause-navn { color: var(--ds-color-text-primary); }
/* Lav skjerm: banen trenger høyden mer enn flatene trenger luft. */
@media (max-height: 680px) {
  .mm__pause, .mm__senstart { padding: var(--ds-space-sm) var(--ds-space-md); }
  .mm__senstart-sporsmal { font-size: var(--ds-text-sm); }
}
/* Minste skjermer: mens kortet står (sekunder), låner det resultatets plass. */
@media (max-height: 600px) {
  .mm__live--sporsmal .mm__score, .mm__live--sporsmal .mm__scorers { display: none; }
  .mm__pause-topp { margin-bottom: var(--ds-space-sm); }
  .mm__pause-start { padding: var(--ds-space-12); }
  .mm__senstart-rad { margin: var(--ds-space-sm) 0; }
  .mm__senstart-steg { width: 40px; height: 40px; }
  .mm__senstart-knapper button { padding: var(--ds-space-12); }
}

.mm__klokkefeil {
  display: flex; align-items: center; justify-content: space-between; gap: var(--ds-space-sm);
  margin-top: var(--ds-space-sm);
  padding: var(--ds-space-12) var(--ds-space-12) var(--ds-space-12) var(--ds-space-md);
  border: 1.5px solid var(--ds-color-error);
  border-radius: var(--ds-radius-md);
  background: var(--ds-color-error-light);
  color: var(--ds-color-error-text);
  font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold);
}
.mm__klokkefeil-knapp {
  flex: none; padding: var(--ds-space-sm) var(--ds-space-12);
  border: none; border-radius: var(--ds-radius-sm, 8px);
  background: var(--ds-color-error); color: #fff;
  font-family: var(--ds-font-body); font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold);
  cursor: pointer;
}

.mm__senstart {
  margin-top: var(--ds-space-sm);
  padding: var(--ds-space-md);
  border: 1.5px solid var(--ds-color-border);
  border-radius: var(--ds-radius-lg);
  background: var(--ds-color-bg-elevated);
}
.mm__senstart-sporsmal { font-size: var(--ds-text-md); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-primary); }
.mm__senstart-rad { display: flex; align-items: center; gap: var(--ds-space-sm); margin: var(--ds-space-sm) 0; }
.mm__senstart-steg {
  flex: none; width: 44px; height: 44px;
  border: 1.5px solid var(--ds-color-border); border-radius: var(--ds-radius-full);
  background: var(--ds-color-bg); color: var(--ds-color-text-primary);
  font-size: var(--ds-text-lg); line-height: 1; cursor: pointer;
}
.mm__senstart-steg:disabled { opacity: .35; cursor: default; }
.mm__senstart-verdi { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: center; }
.mm__senstart-verdi strong { white-space: nowrap; font-family: var(--ds-font-heading); font-size: var(--ds-text-lg); font-variant-numeric: tabular-nums; color: var(--ds-color-text-primary); }
.mm__senstart-verdi span { font-size: var(--ds-text-xs); color: var(--ds-color-text-secondary); font-variant-numeric: tabular-nums; }
.mm__senstart-knapper { display: flex; gap: var(--ds-space-sm); }
.mm__senstart-knapper button {
  flex: 1; padding: var(--ds-space-12);
  border-radius: var(--ds-radius-md);
  font-family: var(--ds-font-body); font-size: var(--ds-text-md); font-weight: var(--ds-weight-semibold);
  cursor: pointer;
}
.mm__senstart-nei { border: 1.5px solid var(--ds-color-border); background: var(--ds-color-bg); color: var(--ds-color-text-primary); }
.mm__senstart-ja { border: none; background: var(--ds-color-accent); color: var(--ds-color-accent-text); }
.mm__clock { font-family: var(--ds-font-heading); font-variant-numeric: tabular-nums; font-size: 3.25rem; font-weight: var(--ds-weight-bold); line-height: 1; color: var(--ds-color-text-primary); letter-spacing: -0.02em; }
.mm__clock--paused { color: var(--ds-color-text-tertiary); }
.mm__controls { display: flex; gap: var(--ds-space-sm); }
.mm__ctrl { padding: var(--ds-space-12) var(--ds-space-md); border: 1.5px solid var(--ds-color-border); border-radius: var(--ds-radius-md); background: var(--ds-color-bg-elevated); font-family: var(--ds-font-body); font-size: var(--ds-text-md); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-primary); cursor: pointer; -webkit-tap-highlight-color: transparent; }
.mm__ctrl--end { border-color: var(--ds-color-error); color: var(--ds-color-error); }
.mm__paused-hint { color: var(--ds-color-warning); font-size: var(--ds-text-sm); font-weight: var(--ds-weight-medium); margin-top: var(--ds-space-sm); }

/* Mål-stripe */
.mm__score {
  display: flex; align-items: flex-start; justify-content: center; gap: var(--ds-space-lg);
  margin-top: var(--ds-space-md);
  padding: var(--ds-space-md);
  background: var(--ds-color-bg-elevated);
  border: 1px solid var(--ds-color-border-light);
  border-radius: var(--ds-radius-lg);
}
.mm__score-ctrl { display: flex; align-items: center; gap: var(--ds-space-12); }
.mm__score-num { font-family: var(--ds-font-heading); font-size: var(--ds-text-2xl); font-weight: var(--ds-weight-bold); font-variant-numeric: tabular-nums; color: var(--ds-color-text-primary); min-width: 24px; text-align: center; }
.mm__score-dash { align-self: center; padding-top: var(--ds-space-lg); color: var(--ds-color-text-tertiary); font-size: var(--ds-text-lg); }
.mm__score-btn {
  display: grid; place-items: center; width: 34px; height: 34px; padding: 0;
  border: 1.5px solid var(--ds-color-border); border-radius: 50%;
  background: var(--ds-color-bg); color: var(--ds-color-text-secondary);
  font-size: var(--ds-text-lg); line-height: 1; cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.mm__score-btn:disabled { opacity: .35; cursor: default; }
.mm__score-btn--plus { border-color: var(--ds-color-accent); background: var(--ds-color-accent); color: var(--ds-color-accent-text); }

.mm__scorers { display: flex; flex-wrap: wrap; gap: var(--ds-space-sm); margin-top: var(--ds-space-sm); }
.mm__scorer { font-size: var(--ds-text-sm); color: var(--ds-color-text-secondary); }
.mm__scorer-min { font-variant-numeric: tabular-nums; font-weight: var(--ds-weight-bold); color: var(--ds-color-text-tertiary); margin-right: var(--ds-space-2xs); }
.mm__scorer-group + .mm__scorer-group { margin-top: var(--ds-space-md); }

.mm__section-label { margin: var(--ds-space-md) 0 var(--ds-space-sm); font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-tertiary); letter-spacing: normal; }
.mm__armed-hint { text-transform: none; letter-spacing: 0; color: var(--ds-color-accent); font-weight: var(--ds-weight-medium); }

.mm__bench { display: flex; flex-wrap: wrap; gap: var(--ds-space-sm); }
.mm__bchip { display: inline-flex; align-items: center; gap: var(--ds-space-sm); padding: var(--ds-space-12) var(--ds-space-md); border: 1.5px solid var(--ds-color-border); border-radius: var(--ds-radius-full); background: var(--ds-color-bg-elevated); cursor: pointer; transition: all .15s ease; -webkit-tap-highlight-color: transparent; }
.mm__bchip--armed { border-color: var(--ds-color-accent); background: var(--ds-color-accent); color: var(--ds-color-accent-text); }
/* Den appen ville satt inn: fylt ring, ikke fylt flate — valget er fortsatt ditt. */
.mm__bchip--forslag { border-color: var(--ds-color-accent); box-shadow: inset 0 0 0 1px var(--ds-color-accent); background: var(--ds-color-bg-elevated); }
.mm__topslot { min-height: calc(58px + var(--ds-space-sm)); display: flex; flex-direction: column; justify-content: flex-end; }
.mm__topslot > * { margin-bottom: var(--ds-space-sm); }
.mm__sub-rad { display: flex; align-items: center; justify-content: space-between; gap: var(--ds-space-sm); margin-bottom: var(--ds-space-sm); min-height: 36px; }
.mm__sub-rad .mm__sub-hint { margin-bottom: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mm__sub-hint--dempet { color: var(--ds-color-text-secondary); }
/* Klar: chipen blir grønnere med --k (0–1, avstand under rettferdig andel).
   Benken ligger på lys flate, så grønt fungerer her — ikke på gresset.
   Armert vinner. */
.mm__bchip--klar {
  border-color: color-mix(in srgb, var(--ds-color-success) calc(var(--k, 0) * 100%), var(--ds-color-border));
  background: color-mix(in srgb, var(--ds-color-success-light) calc(var(--k, 0) * 100%), var(--ds-color-bg-elevated));
}
.mm__bchip--klar .mm__btime {
  opacity: 1; font-weight: var(--ds-weight-semibold);
  padding: 1px var(--ds-space-sm); margin-right: calc(var(--ds-space-xs) * -1); border-radius: var(--ds-radius-full);
  /* Pille og tekst bytter SAMTIDIG og skarpt ved k = .5 — mørkegrønn tekst på
     lys chip under, hvit på grønn pille over. En myk overgang ga grå på grønt. */
  background: color-mix(in srgb, var(--ds-color-success) calc(clamp(0, (var(--k, 0) - .5) * 50, 1) * 100%), transparent);
  color: color-mix(in srgb, #fff calc(clamp(0, (var(--k, 0) - .5) * 50, 1) * 100%), var(--ds-color-success-text));
}
.mm__bname { font-size: var(--ds-text-md); font-weight: var(--ds-weight-medium); }
.mm__btime { font-variant-numeric: tabular-nums; font-size: var(--ds-text-sm); opacity: .65; }
.mm__btag { font-size: var(--ds-text-xs); opacity: .6; }

/* ── Done ── */
.mm__slutt { text-align: center; padding: var(--ds-space-md) 0 var(--ds-space-xl); }
.mm__slutt-lag { display: flex; justify-content: center; gap: var(--ds-space-lg); font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-secondary); }
.mm__slutt-lag span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mm__slutt-lag span:first-child { text-align: right; }
.mm__slutt-lag span:last-child { text-align: left; }
.mm__slutt-tall { font-family: var(--ds-font-heading); font-size: 3rem; font-weight: var(--ds-weight-bold); line-height: 1.1; letter-spacing: -0.02em; color: var(--ds-color-text-primary); font-variant-numeric: tabular-nums; margin-top: var(--ds-space-xs); }
.mm__slutt-scorere { list-style: none; margin: var(--ds-space-sm) 0 0; padding: 0; display: flex; flex-wrap: wrap; justify-content: center; gap: var(--ds-space-xs) var(--ds-space-md); font-size: var(--ds-text-sm); color: var(--ds-color-text-secondary); }
.mm__slutt-min { color: var(--ds-color-text-tertiary); font-variant-numeric: tabular-nums; }
.mm__donehead { display: flex; align-items: center; justify-content: space-between; gap: var(--ds-space-md); }
.mm__totalpill { font-variant-numeric: tabular-nums; font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-secondary); background: var(--ds-color-bg-subtle); padding: var(--ds-space-sm) var(--ds-space-12); border-radius: var(--ds-radius-full); }

.summary {
  margin-top: var(--ds-space-lg);
  background: var(--ds-color-bg-elevated);
  border: 1px solid var(--ds-color-border-light);
  border-radius: var(--ds-radius-lg);
  box-shadow: var(--ds-shadow-xs);
  overflow: hidden;
}
.srow { display: flex; align-items: center; gap: var(--ds-space-md); padding: var(--ds-space-12) var(--ds-space-lg); }
.srow + .srow { border-top: 1px solid var(--ds-color-border-light); }
.srow { color: inherit; text-decoration: none; }
.srow__avatar {
  flex: none; width: 36px; height: 36px; display: grid; place-items: center;
  border-radius: 50%; font-size: var(--ds-text-sm); font-weight: var(--ds-weight-bold);
  background: var(--team-bg); color: var(--team-fg); border: 1px solid transparent;
}
.srow__main { flex: 1; min-width: 0; }
.srow__top { display: flex; align-items: baseline; justify-content: space-between; gap: var(--ds-space-sm); margin-bottom: var(--ds-space-sm); }
.srow__name { font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-primary); }
.srow__time { font-variant-numeric: tabular-nums; font-weight: var(--ds-weight-bold); color: var(--ds-color-text-primary); display: inline-flex; align-items: center; gap: var(--ds-space-sm); }
.srow__keep { font-size: var(--ds-text-2xs); font-weight: var(--ds-weight-bold); color: #fff; background: var(--ds-color-warning); padding: 1px var(--ds-space-sm); border-radius: var(--ds-radius-full); }
.srow__track { display: block; height: 7px; background: var(--ds-color-bg-subtle); border-radius: var(--ds-radius-full); overflow: hidden; }
.srow__bar { display: block; height: 100%; background: var(--team-fg); border-radius: var(--ds-radius-full); transition: width .4s var(--ds-ease-out, ease); }

/* Lagfarger på avatar + bar */
.srow { --team-bg: var(--ds-color-bg-subtle); --team-fg: var(--ds-color-accent); }
.srow[data-team="gronn"] { --team-bg: var(--ds-team-gronn-bg); --team-fg: var(--ds-team-gronn); }
.srow[data-team="rod"]   { --team-bg: var(--ds-team-rod-bg);   --team-fg: var(--ds-team-rod); }
.srow[data-team="hvit"]  { --team-bg: var(--ds-team-hvit-bg);  --team-fg: var(--ds-color-text-secondary); }
.srow[data-team="hvit"] .srow { color: inherit; text-decoration: none; }
.srow__avatar { border-color: var(--ds-team-hvit-border, var(--ds-color-border)); }

/* Radene i sammendraget. Justeringen som lå her flyttet til
   MatchPlayingTime.vue på kampsida — se kommentaren i script. */
.srow { border: none; background: none; width: 100%; text-align: left; font: inherit; -webkit-tap-highlight-color: transparent; }

.mm__doneactions { display: flex; gap: var(--ds-space-sm); margin-top: var(--ds-space-lg); }
.mm__btn { flex: 1; padding: var(--ds-space-md); border-radius: var(--ds-radius-lg); font-family: var(--ds-font-body); font-size: var(--ds-text-md); font-weight: var(--ds-weight-bold); cursor: pointer; -webkit-tap-highlight-color: transparent; }
.mm__btn--primary { border: none; background: var(--ds-color-accent); color: var(--ds-color-accent-text); }
.mm__btn--ghost { border: 1.5px solid var(--ds-color-border); background: var(--ds-color-bg-elevated); color: var(--ds-color-text-secondary); }

/* ── Sheet ── */
.mm__sheet { padding-top: var(--ds-space-sm); }
.mm__sheet-label { font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); margin-bottom: var(--ds-space-sm); }
.mm__remove-btn {
  display: flex; align-items: center; justify-content: center; gap: var(--ds-space-sm);
  width: 100%; padding: var(--ds-space-12); margin-bottom: var(--ds-space-md);
  border: 1.5px solid var(--ds-color-error); border-radius: var(--ds-radius-md);
  background: transparent; color: var(--ds-color-error);
  font-family: var(--ds-font-body); font-size: var(--ds-text-md); font-weight: var(--ds-weight-semibold);
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.mm__remove-btn svg { width: 16px; height: 16px; }
.mm__remove-btn:active { background: var(--ds-color-error-light, rgba(220,38,38,.08)); }
</style>
