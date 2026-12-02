<script setup>
// LAGENE I KVELD — hvem som spiller hvilken kamp når flere lag møter samme
// klubb samme kveld (Alex, 2. des).
//
// Før ble dette gjort inne i kampoppsettet, én kamp om gangen: hente en
// spiller inn i A-kampen, bytte kamp, ta ham ut av B-kampen. Her står lagene
// side om side, og én flytting oppdaterer begge kampene. Ingen klokke: dette
// er kvelden, ikke en kamp.
//
// Ingen egen lagring. Troppen til en kamp er fortsatt laget minus de som står
// over (match_absences), pluss de som er hentet inn (match_players). Skjermen
// skriver de samme radene som kampoppsettet.
import Ikon from '../components/Ikon.vue'
import Sheet from '../components/Sheet.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { navHidden } from '../lib/shell'
import { useAuth } from '../stores/auth'
import { useMatches } from '../composables/useMatches'
import { usePlayers } from '../composables/usePlayers'
import { useMatchMode } from '../composables/useMatchMode'
import { useToast } from '../composables/useToast'
import { teamColorsForMatch, teamLabel, opponentOf } from '../lib/matchMeta'
import { clubNameFromTeam } from '../lib/klubblogo'
import { kampeneSammeKveld, lagIKamp, kveldLager } from '../lib/kveld'
import { harOppstilling } from '../lib/matchCta'
import { plasserLag } from '../lib/oppstilling'
import { formationFor, PLAYERS_ON_PITCH_OPTIONS } from '../lib/formations'
import { POSITIONS, playerPositions, playerPrimary } from '../lib/playerPositions'
import { supabase, isSupabaseConfigured } from '../supabase'
import { meldEvent } from '../lib/sporing'

const route = useRoute()
const router = useRouter()
const matchId = route.params.id
const { activeCohort } = useAuth()
const { players, fetchPlayers } = usePlayers()
const {
  matches: alleKamper, matchPlayers: alleInnlan, matchAbsences: altFravaer,
  ensureMatches, getMatch, fetchSeasonAbsences, fetchMatchPlayers, fetchMatchAbsences,
  setMatchPlayers, toggleAbsence
} = useMatches()
const { huskOppstilt } = useMatchMode()
const { show: showToast } = useToast()

const FORMATION = formationFor(activeCohort.value?.players_on_pitch)
const SPILLFORM = PLAYERS_ON_PITCH_OPTIONS.includes(activeCohort.value?.players_on_pitch) ? activeCohort.value.players_on_pitch : 7

const match = ref(alleKamper.value.find(m => m.id === matchId) || null)
const loading = ref(!match.value || !players.value.length)
const kveld = computed(() => kampeneSammeKveld(match.value, alleKamper.value))
const motstander = computed(() => match.value ? clubNameFromTeam(opponentOf(match.value)) : '')

// Sesjonene til kveldens kamper: lagrede oppstillinger skal følge med når en
// spiller flyttes, ellers står han igjen på banen i kampen han forlot.
const sesjoner = ref(new Map())
async function hentSesjoner() {
  const ider = kveld.value.map(m => m.id)
  if (!ider.length || !isSupabaseConfigured) return
  const { data, error } = await supabase.from('match_sessions').select('*').in('match_id', ider)
  if (error) return
  sesjoner.value = new Map(ider.map(id => [id, (data || []).find(x => x.match_id === id) || null]))
}

let alive = true
onMounted(async () => {
  navHidden.value = true
  const [, hentet] = await Promise.all([fetchPlayers(), match.value ? null : getMatch(matchId)])
  if (!alive) return
  if (hentet) match.value = hentet
  if (!match.value) { loading.value = false; return }
  const sesong = match.value.season_id
  await Promise.all([
    Promise.resolve(ensureMatches(sesong)).catch(() => {}),
    Promise.resolve(fetchSeasonAbsences(sesong)).then(() => kveldLager.fravaer.add(sesong)).catch(() => {})
  ])
  if (!alive) return
  // Bare én kamp denne kvelden: da er det ingenting å fordele.
  if (kveld.value.length < 2) { router.replace(`/kamp/${matchId}/live`); return }
  loading.value = false
  // Ferske rader for kveldens kamper, i tilfelle en annen trener har endret noe.
  kveld.value.forEach(m => { fetchMatchPlayers(m.id); fetchMatchAbsences(m.id) })
  hentSesjoner()
})
onUnmounted(() => { alive = false; navHidden.value = false })

// ── Hvem spiller hvor ───────────────────────────────────────────────────────
function erEget(m, p) {
  return !!p.primary_team && teamColorsForMatch(m).includes(p.primary_team)
}
function erMed(m, p) {
  if (alleInnlan.value.some(x => x.match_id === m.id && x.player_id === p.id)) return true
  return erEget(m, p) && !altFravaer.value.some(x => x.match_id === m.id && x.player_id === p.id)
}
function kampeneTil(p) {
  return kveld.value.filter(m => erMed(m, p))
}

// Keeper først, så bakfra og fram. Lik rekkefølge i alle kolonnene.
const REKKE = ['keeper', 'stopper', 'venstre_back', 'hoyre_back', 'sentral', 'venstre_ving', 'hoyre_ving', 'angrep']
function plassRang(p) {
  const pos = playerPrimary(p)[0] || playerPositions(p)[0]
  const i = REKKE.indexOf(pos)
  return i < 0 ? REKKE.length : i
}
function posKort(p) {
  const pos = playerPrimary(p)[0] || playerPositions(p)[0]
  return POSITIONS.find(x => x.value === pos)?.kort || ''
}
const sortert = liste => liste.slice().sort((a, b) => plassRang(a) - plassRang(b) || (a.name || '').localeCompare(b.name || '', 'no'))

const kolonner = computed(() => kveld.value.map(m => {
  const spillere = sortert(players.value.filter(p => erMed(m, p)))
  return {
    id: m.id,
    lag: lagIKamp(m) || '–',
    tid: (m.match_time || '').slice(0, 5),
    spillere: spillere.map(p => ({
      p,
      // Plassen, og det som skiller ham fra resten av kolonnen: at han spiller
      // to kamper, eller at han hører til et annet lag. Én ting, ellers
      // kuttes linja i en smal kolonne.
      info: [posKort(p), kampeneTil(p).length > 1 ? 'to kamper' : erEget(m, p) ? '' : `fra ${teamLabel(p.primary_team) || 'troppen'}`].filter(Boolean).join(' · ')
    }))
  }
}))
const ikkeMed = computed(() => sortert(players.value.filter(p => !kampeneTil(p).length)))

// Står noe annerledes enn A, B og C? Da finnes veien tilbake.
const endret = computed(() => {
  const ider = new Set(kveld.value.map(m => m.id))
  return alleInnlan.value.some(x => ider.has(x.match_id)) || altFravaer.value.some(x => ider.has(x.match_id))
})

// ── Flytting ────────────────────────────────────────────────────────────────
// Én spiller inn i eller ut av én kamp. Listene endres med en gang (useMatches).
async function settMed(m, p, med) {
  if (erMed(m, p) === med) return true
  const innlan = alleInnlan.value.filter(x => x.match_id === m.id).map(x => x.player_id)
  const ute = altFravaer.value.some(x => x.match_id === m.id && x.player_id === p.id)
  if (med) {
    if (erEget(m, p)) return ute ? (await toggleAbsence(m.id, p.id)).ok : true
    return setMatchPlayers(m.id, [...innlan, p.id])
  }
  let ok = true
  if (innlan.includes(p.id)) ok = await setMatchPlayers(m.id, innlan.filter(id => id !== p.id))
  if (ok && erEget(m, p) && !ute) ok = (await toggleAbsence(m.id, p.id)).ok
  return ok
}

// En lagret oppstilling følger troppen: den som gikk ut forsvinner fra banen,
// og tomme plasser fylles av dem som er med. Kamper uten lagret oppstilling
// trenger ingenting, der plasserer kampoppsettet laget selv.
async function fyllBanen(m) {
  const s = sesjoner.value.get(m.id)
  if (!s || s.status !== 'setup' || !harOppstilling(s.lineup)) return
  const tropp = players.value.filter(p => erMed(m, p))
  const med = new Set(tropp.map(p => p.id))
  const { plan = [], ...plasser } = s.lineup
  const ny = plasserLag(FORMATION, tropp, plasser, SPILLFORM).plasser
  const likt = FORMATION.every(slot => (plasser[slot.id] || null) === (ny[slot.id] || null))
  if (likt) return
  const pa = new Set(Object.values(ny))
  const lineup = {
    ...ny,
    plan: (Array.isArray(plan) ? plan : []).filter(x => Array.isArray(x) && med.has(x[0]) && !pa.has(x[0]) && pa.has(x[1]))
  }
  const neste = { ...s, lineup }
  sesjoner.value = new Map(sesjoner.value).set(m.id, neste)
  kveldLager.sesjoner.set(m.id, neste)
  huskOppstilt([[m.id, lineup]])
  if (!isSupabaseConfigured) return
  const { data, error } = await supabase.rpc('mm_lagre_oppsett', { p_match: m.id, p_lineup: lineup })
  // Kampen er startet i mellomtida: da gjelder det som står der.
  if (error || data?.ok === false) hentSesjoner()
}

// Sett hvilke av kveldens kamper spilleren er med i.
async function settKamper(p, malIder) {
  const berort = kveld.value.filter(m => erMed(m, p) !== malIder.has(m.id))
  if (!berort.length) return
  const svar = await Promise.all(berort.map(m => settMed(m, p, malIder.has(m.id))))
  if (svar.some(ok => !ok)) showToast('Fikk ikke lagret. Prøv igjen.', 'error')
  await Promise.all(berort.map(fyllBanen))
}

// ── Arket for én spiller ────────────────────────────────────────────────────
const valgt = ref(null)   // { p, fra } — fra: kampen han ble trykket på i, eller null
function apne(p, fra = null) { valgt.value = { p, fra } }
function lukk() { valgt.value = null }

const valg = computed(() => {
  if (!valgt.value) return []
  const { p, fra } = valgt.value
  const na = kampeneTil(p)
  const naIder = new Set(na.map(m => m.id))
  const andre = kveld.value.filter(m => !naIder.has(m.id))
  const navn = m => lagIKamp(m) || 'kampen'
  const ut = []
  if (!na.length) {
    andre.forEach(m => ut.push({ tekst: `Legg til på ${navn(m)}`, tid: (m.match_time || '').slice(0, 5), mal: [m.id] }))
    return ut
  }
  // Flytt: ut av kampen han ble trykket på i, inn i den nye. Spiller han
  // flere kamper, står de andre urørt.
  const beholdes = na.filter(m => m.id !== fra).map(m => m.id)
  andre.forEach(m => ut.push({ tekst: `Flytt til ${navn(m)}`, tid: (m.match_time || '').slice(0, 5), mal: [...(fra ? beholdes : []), m.id] }))
  andre.forEach(m => ut.push({ tekst: `Spill også på ${navn(m)}`, tid: (m.match_time || '').slice(0, 5), mal: [...naIder, m.id] }))
  if (na.length > 1) na.forEach(m => ut.push({ tekst: `Ta ut av ${navn(m)}`, mal: na.filter(x => x.id !== m.id).map(x => x.id) }))
  ut.push({ tekst: 'Ikke med', mal: [] })
  return ut
})

function velg(v) {
  const p = valgt.value?.p
  lukk()
  if (!p) return
  meldEvent('kveld_flytt', { til: v.mal.length })
  settKamper(p, new Set(v.mal))
}

// ── Tilbake til A, B og C ───────────────────────────────────────────────────
const nullstiller = ref(false)
async function tilbakeTilLagene() {
  if (nullstiller.value) return
  nullstiller.value = true
  meldEvent('kveld_nullstill')
  const ider = kveld.value.map(m => m.id)
  const for_ = altFravaer.value.slice()
  altFravaer.value = altFravaer.value.filter(x => !ider.includes(x.match_id))
  const svar = await Promise.all([
    ...kveld.value.map(m => setMatchPlayers(m.id, [])),
    isSupabaseConfigured
      ? supabase.from('match_absences').delete().in('match_id', ider).select('player_id').then(r => !r.error)
      : true
  ])
  if (svar.some(ok => !ok)) {
    altFravaer.value = for_
    kveld.value.forEach(m => fetchMatchAbsences(m.id))
    showToast('Fikk ikke lagret. Prøv igjen.', 'error')
  }
  await Promise.all(kveld.value.map(fyllBanen))
  nullstiller.value = false
}

function tilBanen(id) {
  router.push(`/kamp/${id}/live`)
}
function ferdig() {
  if (history.state?.back) router.back()
  else router.replace(`/kamp/${matchId}`)
}
</script>

<template>
  <div class="kl">
    <div class="kl__bar">
      <button class="ds-icon-btn" type="button" aria-label="Tilbake" @click="ferdig">
        <Ikon navn="pil-venstre" />
      </button>
      <span v-if="match" class="kl__tittel">Lagene mot {{ motstander }}</span>
    </div>

    <div v-if="loading" class="kl__laster">Laster …</div>

    <div v-else-if="!match" class="ds-empty">
      <div class="ds-empty__title">Fant ikke kampen</div>
      <button type="button" class="ds-btn ds-btn--primary ds-empty__action" @click="router.replace('/kamper')">Til kamper</button>
    </div>

    <template v-else>
      <div class="kl__innhold">
        <div class="kl__kolonner" :style="{ '--kl-antall': kolonner.length }">
          <section v-for="k in kolonner" :key="k.id" class="kl__kol" :aria-label="`Lag ${k.lag}`">
            <button type="button" class="kl__hode" :aria-label="`Banen for ${k.lag}`" @click="tilBanen(k.id)">
              <span class="kl__lag">{{ k.lag }}</span>
              <span class="kl__meta">{{ k.tid }} · {{ k.spillere.length }}</span>
            </button>
            <ul class="kl__liste">
              <li v-for="r in k.spillere" :key="r.p.id">
                <button type="button" class="kl__spiller" @click="apne(r.p, k.id)">
                  <span class="kl__navn">{{ r.p.name }}</span>
                  <span class="kl__info">{{ r.info }}</span>
                </button>
              </li>
            </ul>
          </section>
        </div>

        <section v-if="ikkeMed.length" class="kl__ute">
          <h2 class="kl__ute-tittel">Ikke med</h2>
          <div class="kl__ute-liste">
            <button v-for="p in ikkeMed" :key="p.id" type="button" class="kl__chip" @click="apne(p)">{{ p.name }}</button>
          </div>
        </section>

        <button v-if="endret" type="button" class="ds-link kl__nullstill" :disabled="nullstiller" @click="tilbakeTilLagene">
          Sett tilbake til {{ kolonner.map(k => k.lag).join(', ').replace(/, ([^,]*)$/, ' og $1') }}
        </button>
      </div>

      <div class="kl__bunn">
        <button type="button" class="kl__ferdig" @click="ferdig">Ferdig</button>
      </div>
    </template>

    <Sheet :show="!!valgt" :title="valgt?.p.name || ''" :stor="false" @close="lukk">
      <ul class="kl__valg">
        <li v-for="v in valg" :key="v.tekst">
          <button type="button" class="kl__valg-rad" @click="velg(v)">
            <span>{{ v.tekst }}</span>
            <span v-if="v.tid" class="kl__valg-tid">{{ v.tid }}</span>
          </button>
        </li>
      </ul>
    </Sheet>
  </div>
</template>

<style scoped>
.kl { min-height: 100dvh; display: flex; flex-direction: column; background: var(--ds-color-bg); }
.kl__bar {
  display: flex; align-items: center; gap: var(--ds-space-sm);
  padding: var(--ds-space-md) var(--ds-space-lg);
  position: sticky; top: 0; z-index: var(--ds-z-sticky);
  background: var(--ds-color-bg); border-bottom: 1px solid var(--ds-color-border-light);
}
.kl__tittel {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-weight: var(--ds-weight-semibold); font-size: var(--ds-text-md); color: var(--ds-color-text-primary);
}
@keyframes kl-sent { from { opacity: 0 } to { opacity: 1 } }
.kl__laster { animation: kl-sent .2s ease .4s both; color: var(--ds-color-text-tertiary); padding: var(--ds-space-xl) var(--ds-space-lg); text-align: center; }

.kl__innhold { flex: 1; padding: var(--ds-space-lg) var(--ds-space-md) var(--ds-space-xl); }
.kl__kolonner {
  display: grid; grid-template-columns: repeat(var(--kl-antall, 3), minmax(0, 1fr));
  gap: var(--ds-space-sm); align-items: start;
}
.kl__kol { min-width: 0; }
.kl__hode {
  width: 100%; padding: 0 var(--ds-space-xs) var(--ds-space-sm);
  display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
  border: 0; background: none; font: inherit; text-align: left; cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.kl__lag {
  font-family: var(--ds-font-heading); font-size: var(--ds-text-2xl); font-weight: var(--ds-weight-black);
  line-height: 1; color: var(--ds-color-text-primary);
}
.kl__meta { font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); }

.kl__liste { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--ds-space-xs); }
.kl__spiller {
  width: 100%; height: 56px; padding: 0 var(--ds-space-sm);
  display: flex; flex-direction: column; justify-content: center; gap: 1px;
  border: 1px solid var(--ds-color-border-light); border-radius: var(--ds-radius-md);
  background: var(--ds-color-bg-elevated); color: var(--ds-color-text-primary);
  font: inherit; text-align: left; cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.kl__spiller:active { background: var(--ds-color-bg-subtle); }
.kl__navn { font-weight: var(--ds-weight-semibold); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.kl__info { font-size: var(--ds-text-xs); color: var(--ds-color-text-tertiary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }

.kl__ute { margin-top: var(--ds-space-xl); padding: 0 var(--ds-space-xs); }
.kl__ute-tittel { margin: 0 0 var(--ds-space-sm); font-size: var(--ds-text-md); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-primary); }
.kl__ute-liste { display: flex; flex-wrap: wrap; gap: var(--ds-space-sm); }
.kl__chip {
  min-height: 44px; padding: 0 var(--ds-space-md);
  border: 1px dashed var(--ds-color-border); border-radius: var(--ds-radius-full);
  background: none; color: var(--ds-color-text-secondary); font: inherit; font-weight: var(--ds-weight-medium);
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.kl__nullstill { display: block; margin: var(--ds-space-xl) var(--ds-space-xs) 0; min-height: 44px; }
.kl__nullstill:disabled { opacity: .5; }

.kl__bunn {
  position: sticky; bottom: 0;
  padding: var(--ds-space-md) var(--ds-space-lg) calc(var(--ds-space-md) + env(safe-area-inset-bottom, 0px));
  background: var(--ds-color-bg); border-top: 1px solid var(--ds-color-border-light);
}
.kl__ferdig {
  display: block; width: 100%; padding: var(--ds-space-md);
  border: none; border-radius: var(--ds-radius-lg);
  background: var(--ds-color-accent); color: var(--ds-color-accent-text);
  font-family: var(--ds-font-body); font-size: var(--ds-text-lg); font-weight: var(--ds-weight-bold);
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}

.kl__valg { list-style: none; margin: 0; padding: 0; }
.kl__valg li + li { border-top: var(--ds-border-width) solid var(--ds-color-border-light); }
.kl__valg-rad {
  width: 100%; min-height: 60px; padding: var(--ds-space-sm) 0;
  display: flex; align-items: center; justify-content: space-between; gap: var(--ds-space-md);
  border: 0; background: none; font: inherit; font-weight: var(--ds-weight-semibold);
  color: var(--ds-color-text-primary); text-align: left; cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.kl__valg-tid { font-weight: var(--ds-weight-regular, 400); font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); }
</style>
