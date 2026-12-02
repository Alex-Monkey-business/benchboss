<script setup>
// TAVLA — treningskamper settes opp her, ikke i kampmodus (Alex, 2. des).
//
// En treningskamp har ingen klokke og ingen spilletid. Det som betyr noe er
// forberedelsen: hvem spiller for hvilket lag, og hvor på banen. Kvelden er
// enheten: møter A, B og C samme klubb samme kveld, står alle lagene her, og
// en spiller flyttes mellom dem med to trykk.
//
// Én regel for hele tavla: trykk på to, så bytter de. To på samme bane bytter
// plass. En innbytter går inn. To på hvert sitt lag bytter lag. En ledig
// plass tar imot den du trykket på først.
//
// Ingen egen lagring. Troppen til en kamp er fortsatt laget minus de som står
// over (match_absences), pluss de som er hentet inn (match_players), og
// plassene ligger i oppstillingen (match_sessions.lineup). Tavla skriver de
// samme radene, så trenerne ser det samme.
import LagBane from './LagBane.vue'
import Sheet from './Sheet.vue'
import { ref, computed, watch, onMounted } from 'vue'
import { useMatches } from '../composables/useMatches'
import { usePlayers } from '../composables/usePlayers'
import { useMatchMode } from '../composables/useMatchMode'
import { useOppstilling } from '../composables/useOppstilling'
import { useSeasonTeams } from '../composables/useSeasonTeams'
import { useToast } from '../composables/useToast'
import { teamColorsForMatch, teamLabel, teamSlugs } from '../lib/matchMeta'
import { kampeneSammeKveld, lagIKamp, flytt, taUt, leggTil, hvemStar } from '../lib/kveld'
import { harOppstilling } from '../lib/matchCta'
import { plasserLag } from '../lib/oppstilling'
import { formationFor } from '../lib/formations'
import { positionForSlot, positionLabel, fitsPosition } from '../lib/playerPositions'
import { supabase, isSupabaseConfigured } from '../supabase'
import { meldEvent } from '../lib/sporing'

const props = defineProps({
  kamp: { type: Object, required: true },
  spillform: { type: Number, default: 7 }
})
const emit = defineEmits(['endret'])

const { players } = usePlayers()
const {
  matches: alleKamper, matchPlayers: alleInnlan, matchAbsences: altFravaer,
  fetchSeasonAbsences, fravaerKjent, fetchMatchPlayers, fetchMatchAbsences,
  setMatchPlayers, toggleAbsence, settFravaer
} = useMatches()
const { oppstillingAv, oppstillingFor, lagreOppstilling, huskSesjoner } = useMatchMode()
const { laste: lagetsPlasser } = useOppstilling()
const { seasonTeam } = useSeasonTeams()
const { show: showToast } = useToast()

const formasjon = computed(() => formationFor(props.spillform))

// Kveldens kamper, denne kampen først. Alene er den hele kvelden.
const kveld = computed(() => {
  const alle = kampeneSammeKveld(props.kamp, alleKamper.value)
  const andre = alle.filter(m => m.id !== props.kamp.id)
  return [alle.find(m => m.id === props.kamp.id) || props.kamp, ...andre]
})
const kampFor = id => kveld.value.find(m => m.id === id)

// ── Henting ─────────────────────────────────────────────────────────────────
// Banen tegnes først når vi vet hvem som står over og hva som er lagret.
// Ellers ville hele laget stått der et øyeblikk før de som er tatt ut forsvant.
const hentet = ref(new Set())
const sesong = computed(() => props.kamp.season_id)
const klar = computed(() => (!isSupabaseConfigured || fravaerKjent(sesong.value)) &&
  kveld.value.every(m => !isSupabaseConfigured || hentet.value.has(m.id) || oppstillingFor(m.id, m.season_id) !== undefined))

async function hent() {
  if (!isSupabaseConfigured) return
  const ider = kveld.value.map(m => m.id)
  Promise.resolve(fetchSeasonAbsences(sesong.value)).catch(() => {})
  // Ferske rader, i tilfelle en annen trener har endret noe.
  ider.forEach(id => { fetchMatchPlayers(id); fetchMatchAbsences(id) })
  const { data, error } = await supabase.from('match_sessions').select('match_id, status, lineup').in('match_id', ider)
  if (error) return
  huskSesjoner(ider, data || [])
  hentet.value = new Set([...hentet.value, ...ider])
}
onMounted(hent)
watch(() => kveld.value.map(m => m.id).join(), (ny, gammel) => { if (ny !== gammel) hent() })

// ── Tilstanden: tropp og plasser per kamp ───────────────────────────────────
const spillerFor = computed(() => new Map(players.value.map(p => [p.id, p])))
function erEget(m, p) {
  return !!p.primary_team && teamColorsForMatch(m).includes(p.primary_team)
}
function erMed(m, p) {
  if (alleInnlan.value.some(x => x.match_id === m.id && x.player_id === p.id)) return true
  return erEget(m, p) && !altFravaer.value.some(x => x.match_id === m.id && x.player_id === p.id)
}

// Er ingenting lagret, står laget slik appen plasserer det: lagets faste
// plasser først, resten etter posisjonene. Første endring lagrer hele laget,
// så ingen flytter seg av at en annen kommer til.
const tilstand = computed(() => {
  const ut = {}
  for (const m of kveld.value) {
    const tropp = players.value.filter(p => erMed(m, p))
    const med = new Set(tropp.map(p => p.id))
    const lineup = oppstillingAv(m.id)
    let plasser = {}
    if (harOppstilling(lineup)) {
      const sett = new Set()
      for (const s of formasjon.value) {
        const id = lineup[s.id]
        if (id && med.has(id) && !sett.has(id)) { plasser[s.id] = id; sett.add(id) }
      }
    } else if (tropp.length) {
      const lag = seasonTeam(teamColorsForMatch(m)[0])
      plasser = plasserLag(formasjon.value, tropp, lag ? lagetsPlasser(lag.id, props.spillform) : {}, props.spillform).plasser
    }
    ut[m.id] = { plasser, tropp: tropp.map(p => p.id) }
  }
  return ut
})

const lagene = computed(() => kveld.value.map(m => {
  const k = tilstand.value[m.id]
  const pa = new Set(Object.values(k.plasser))
  const benk = k.tropp.filter(id => !pa.has(id))
    .sort((a, b) => (spillerFor.value.get(a)?.name || '').localeCompare(spillerFor.value.get(b)?.name || '', 'no'))
  return {
    id: m.id,
    farge: teamColorsForMatch(m)[0] || 'none',
    navn: lagIKamp(m) || 'Laget',
    tid: (m.match_time || '').slice(0, 5),
    antall: k.tropp.length,
    plasser: k.plasser,
    benk,
    spillere: k.tropp.map(id => spillerFor.value.get(id)).filter(Boolean)
  }
}))

// ── Lagring ─────────────────────────────────────────────────────────────────
const likt = (a, b) => a.length === b.length && a.every(x => b.includes(x))
const liktLag = (a, b) => formasjon.value.every(s => (a[s.id] || null) === (b[s.id] || null))

// Hvem som er med i en kamp, satt på én gang.
async function settTroppen(m, ider) {
  const vil = new Set(ider)
  const egne = players.value.filter(p => erEget(m, p))
  const uteNa = new Set(altFravaer.value.filter(x => x.match_id === m.id).map(x => x.player_id))
  const skalUt = egne.filter(p => !vil.has(p.id)).map(p => p.id)
  const tilbake = egne.filter(p => vil.has(p.id) && uteNa.has(p.id)).map(p => p.id)
  const inn = players.value.filter(p => vil.has(p.id) && !erEget(m, p)).map(p => p.id)
  const svar = await Promise.all([
    settFravaer(m.id, skalUt),
    ...tilbake.map(id => toggleAbsence(m.id, id).then(r => r.ok)),
    setMatchPlayers(m.id, inn)
  ])
  return svar.every(Boolean)
}

// Skriv det som er annerledes enn det som står. Bytteplanen hører kampmodus
// til og følger ikke med.
async function lagre(ny, { stille = false } = {}) {
  const for_ = tilstand.value
  const jobber = []
  for (const m of kveld.value) {
    const a = for_[m.id]
    const b = ny[m.id]
    if (!b) continue
    const troppEndret = !likt(a.tropp, b.tropp)
    const usatt = !harOppstilling(oppstillingAv(m.id))
    if (troppEndret) jobber.push(settTroppen(m, b.tropp))
    if (troppEndret || usatt || !liktLag(a.plasser, b.plasser)) jobber.push(lagreOppstilling(m.id, { ...b.plasser, plan: [] }))
  }
  if (!jobber.length) return true
  const svar = await Promise.all(jobber)
  emit('endret')
  const ok = svar.every(Boolean)
  if (!ok) {
    if (!stille) showToast('Fikk ikke lagret. Prøv igjen.', 'error')
    hent()
  }
  return ok
}

function medAngre(tekst, for_) {
  showToast(tekst, 'success', 5000, { action: { label: 'Angre', handler: () => lagre(for_) } })
}

// ── Trykk ───────────────────────────────────────────────────────────────────
const valgt = ref(null) // { kamp, slot } | { kamp, benk }
const valgtSpiller = computed(() => (valgt.value ? spillerFor.value.get(hvemStar(tilstand.value, valgt.value)) || null : null))
const fornavn = p => (p?.name || '').trim().split(/\s+/)[0] || ''
const samme = (a, b) => a.kamp === b.kamp && (a.slot ? a.slot === b.slot : !b.slot && a.benk === b.benk)

function trykk(kampId, x) {
  const sted = { kamp: kampId, ...x }
  if (!valgt.value) {
    valgt.value = sted
    // Ledig plass, og ingen på benken til det laget: da er velgeren neste trykk.
    const lag = lagene.value.find(l => l.id === kampId)
    if (sted.slot && !lag.plasser[sted.slot] && !lag.benk.length) apneVelger(kampId, sted.slot)
    return
  }
  if (samme(valgt.value, sted)) { valgt.value = null; return }
  const a = valgt.value
  const ny = flytt(tilstand.value, a, sted)
  // Ingenting å bytte (to ledige plasser, to innbyttere på samme lag): det
  // nye trykket blir valget.
  const likBenk = a.benk && sted.benk && a.kamp === sted.kamp
  if (ny === tilstand.value || likBenk) { valgt.value = sted; return }
  valgt.value = null
  meldEvent('tavle_flytt', { lag: a.kamp !== sted.kamp })
  lagre(ny)
}

function taUtValgt() {
  const p = valgtSpiller.value
  if (!p || !valgt.value) return
  const for_ = tilstand.value
  const ny = taUt(for_, valgt.value.kamp, p.id)
  const lag = lagene.value.find(l => l.id === valgt.value.kamp)
  valgt.value = null
  meldEvent('tavle_ut')
  lagre(ny).then(ok => { if (ok) medAngre(`${fornavn(p)} er tatt ut${kveld.value.length > 1 ? ` av ${lag.navn}` : ''}`, for_) })
}

function overskrift(lag) {
  if (!valgt.value) return kveld.value.length > 1 ? lag.navn : 'Laget'
  if (valgtSpiller.value) return `Bytt ${fornavn(valgtSpiller.value)} med …`
  return positionLabel(positionForSlot(valgt.value.slot, props.spillform))
}

// ── Velgeren: hele troppen, gruppert på lag og ingenting annet ───────────────
const velger = ref(null) // { kamp, slot }
const sok = ref('')
function apneVelger(kampId, slot = null) {
  velger.value = { kamp: kampId, slot }
  sok.value = ''
}
function lukkVelger() { velger.value = null; valgt.value = null }
const velgerLag = computed(() => lagene.value.find(l => l.id === velger.value?.kamp) || null)
const velgerTittel = computed(() => {
  if (!velger.value) return ''
  const lag = kveld.value.length > 1 ? ` på ${velgerLag.value?.navn}` : ''
  return velger.value.slot
    ? `${positionLabel(positionForSlot(velger.value.slot, props.spillform))}${lag}`
    : `Legg til${lag}`
})
const lagRekke = computed(() => teamSlugs(sesong.value))
const velgerGrupper = computed(() => {
  const lag = velgerLag.value
  if (!lag) return []
  const q = sok.value.trim().toLowerCase()
  const pa = new Set(Object.values(lag.plasser))
  const benk = new Set(lag.benk)
  // Til en plass kan også innbytterne velges. Ellers bare de som ikke er med.
  const rader = players.value
    .filter(p => !pa.has(p.id) && (velger.value.slot || !benk.has(p.id)))
    .filter(p => !q || (p.name || '').toLowerCase().includes(q))
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'no'))
    .map(p => ({
      p,
      pos: (p.positions || []).map(positionLabel).filter(Boolean).join(', '),
      // Opplysning, ikke sperre: spilleren kan velges uansett.
      hvor: benk.has(p.id)
        ? 'Innbytter'
        : lagene.value.filter(l => l.id !== lag.id && tilstand.value[l.id].tropp.includes(p.id)).map(l => `Spiller ${l.navn}`).join(', ')
    }))
  return [
    ...lagRekke.value.map(slug => ({ id: slug, tittel: teamLabel(slug), rader: rader.filter(r => r.p.primary_team === slug) })),
    { id: 'uten', tittel: 'Uten lag', rader: rader.filter(r => !lagRekke.value.includes(r.p.primary_team)) }
  ].filter(g => g.rader.length)
})

// Til en plass: arket lukkes. Uten plass står arket åpent, så flere kan
// legges til etter hverandre. Den nye tar en ledig plass hvis det er en.
function velgSpiller(p) {
  const { kamp, slot } = velger.value
  let mal = slot
  if (!mal) {
    const ledig = formasjon.value.filter(s => !tilstand.value[kamp].plasser[s.id])
    mal = (ledig.find(s => fitsPosition(p, positionForSlot(s.id, props.spillform))) || ledig[0])?.id || null
  } else {
    velger.value = null
    valgt.value = null
  }
  meldEvent('tavle_inn', { plass: !!slot })
  lagre(leggTil(tilstand.value, kamp, p.id, mal))
}

// Et ferdig lag: hele laget inn, plassert slik det pleier å stå. Et
// utgangspunkt, alt kan endres etterpå.
function settOppLag(slug) {
  const kamp = velger.value.kamp
  const tropp = players.value.filter(p => p.primary_team === slug)
  if (!tropp.length) return
  velger.value = null
  valgt.value = null
  const for_ = tilstand.value
  const lag = seasonTeam(slug)
  const plasser = plasserLag(formasjon.value, tropp, lag ? lagetsPlasser(lag.id, props.spillform) : {}, props.spillform).plasser
  meldEvent('tavle_ferdig_lag')
  lagre({ ...for_, [kamp]: { plasser, tropp: tropp.map(p => p.id) } })
    .then(ok => { if (ok) medAngre(`${teamLabel(slug)} er satt opp`, for_) })
}
</script>

<template>
  <div class="kt" :class="{ 'kt--flere': lagene.length > 1 }">
    <template v-if="klar">
      <section v-for="lag in lagene" :key="lag.id" class="kt__lag" :data-team="lag.farge" :aria-label="lag.navn">
        <div class="kt__topp">
          <div class="kt__hode">
            <h2 class="kt__tittel" :class="{ 'kt__tittel--valg': valgt }" aria-live="polite">{{ overskrift(lag) }}</h2>
            <span v-if="!valgt" class="kt__meta">{{ [lagene.length > 1 ? lag.tid : '', `${lag.antall} ${lag.antall === 1 ? 'spiller' : 'spillere'}`].filter(Boolean).join(' · ') }}</span>
          </div>
          <template v-if="valgt">
            <template v-if="valgt.kamp === lag.id">
              <button v-if="valgtSpiller" type="button" class="ds-link kt__knapp" @click="taUtValgt">Ta ut</button>
              <button v-else type="button" class="ds-link kt__knapp" @click="apneVelger(lag.id, valgt.slot)">Velg spiller</button>
            </template>
          </template>
          <button v-else type="button" class="ds-link kt__knapp" @click="apneVelger(lag.id)">Legg til</button>
        </div>
        <LagBane
          :spillere="lag.spillere"
          :spillform="spillform"
          :plasser="lag.plasser"
          :benk="lag.benk"
          kan-endre
          styrt
          :valgt-her="valgt?.kamp === lag.id ? valgt : null"
          :velger="!!valgt"
          @trykk="x => trykk(lag.id, x)"
        />
      </section>
    </template>

    <Sheet :show="!!velger" :title="velgerTittel" stor @close="lukkVelger">
      <div v-if="velger" class="kt-v">
        <div v-if="!velger.slot" class="kt-v__ferdig">
          <span class="kt-v__ferdig-tittel">Sett opp et ferdig lag</span>
          <div class="kt-v__ferdig-valg">
            <button v-for="slug in lagRekke" :key="slug" type="button" class="ds-btn ds-btn--secondary kt-v__ferdig-knapp" @click="settOppLag(slug)">{{ teamLabel(slug) }}</button>
          </div>
        </div>
        <input v-model="sok" class="ds-input kt-v__sok" type="search" autocomplete="off" enterkeyhint="search" placeholder="Søk i troppen" aria-label="Søk i troppen" />
        <template v-for="g in velgerGrupper" :key="g.id">
          <h3 class="kt-v__tittel">{{ g.tittel }}</h3>
          <ul class="kt-v__liste">
            <li v-for="r in g.rader" :key="r.p.id">
              <button type="button" class="kt-v__rad" @click="velgSpiller(r.p)">
                <span class="kt-v__hvem">
                  <span class="kt-v__navn">{{ r.p.name }}</span>
                  <span v-if="r.pos" class="kt-v__pos">{{ r.pos }}</span>
                </span>
                <span v-if="r.hvor" class="kt-v__hvor">{{ r.hvor }}</span>
              </button>
            </li>
          </ul>
        </template>
        <p v-if="!velgerGrupper.length" class="kt-v__tomt">{{ sok.trim() ? 'Ingen treff' : 'Alle er med' }}</p>
      </div>
    </Sheet>
  </div>
</template>

<style scoped>
.kt { display: flex; flex-direction: column; gap: var(--ds-space-2xl); }
/* Drakta får lagets farge. Hvit og lag uten egen farge får tekstfargen, så
   kanten syns på hvit drakt. */
.kt__lag { --accent-text: var(--ds-color-text-primary); }
.kt__lag[data-team="gronn"] { --accent-text: var(--ds-team-gronn); }
.kt__lag[data-team="rod"] { --accent-text: var(--ds-team-rod); }
.kt__lag :deep(.lb) { max-width: 380px; }

.kt__topp {
  display: flex; align-items: center; justify-content: space-between; gap: var(--ds-space-sm);
  min-height: 48px; margin-bottom: var(--ds-space-md);
}
.kt__hode { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.kt__tittel {
  margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold); letter-spacing: normal;
  color: var(--ds-color-text-secondary);
}
.kt--flere .kt__tittel:not(.kt__tittel--valg) {
  font-family: var(--ds-font-heading); font-size: var(--ds-text-2xl); font-weight: var(--ds-weight-black);
  line-height: 1.1; color: var(--ds-color-text-primary);
}
.kt__tittel--valg { font-size: var(--ds-text-md); color: var(--ds-color-text-primary); }
.kt__meta { font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); }
.kt__knapp { flex: none; }

.kt-v { display: flex; flex-direction: column; }
.kt-v__ferdig { display: flex; flex-direction: column; gap: var(--ds-space-sm); margin-bottom: var(--ds-space-lg); }
.kt-v__ferdig-tittel { font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold); color: var(--ds-color-text-tertiary); }
.kt-v__ferdig-valg { display: flex; gap: var(--ds-space-sm); }
.kt-v__ferdig-knapp { flex: 1; min-height: 52px; }
.kt-v__sok { min-height: 52px; border-radius: var(--ds-radius-full); padding-inline: var(--ds-space-20); }
.kt-v__tittel {
  margin: var(--ds-space-lg) 0 var(--ds-space-xs);
  font-size: var(--ds-text-sm); font-weight: var(--ds-weight-semibold); letter-spacing: normal;
  color: var(--ds-color-text-tertiary);
}
.kt-v__liste { list-style: none; margin: 0; padding: 0; }
.kt-v__liste li + li { border-top: var(--ds-border-width) solid var(--ds-color-border-light); }
.kt-v__rad {
  width: 100%; min-height: 60px; padding: var(--ds-space-sm) 0;
  display: flex; align-items: center; gap: var(--ds-space-12);
  border: 0; background: none; text-align: left; font: inherit; color: var(--ds-color-text-primary);
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.kt-v__hvem { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.kt-v__navn { font-weight: var(--ds-weight-semibold); }
.kt-v__pos { font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kt-v__hvor { flex: none; font-size: var(--ds-text-sm); color: var(--ds-color-text-tertiary); }
.kt-v__tomt { margin: var(--ds-space-lg) 0; color: var(--ds-color-text-tertiary); }
</style>
