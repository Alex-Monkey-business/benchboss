import { createRouter, createWebHistory } from 'vue-router'
import { useAuth, authReady } from './stores/auth'

// Rolle-metaen er FAIL-CLOSED.
//
// Før var en rute uten meta foreldre-tilgjengelig: glemte man `coachOnly`,
// lekket siden. Nå er defaulten trener-only, og de fem foreldre-rutene sier
// det eksplisitt. Glemmer man meta nå, blir feilen «trener ser den, forelder
// ikke» — synlig og ufarlig, i stedet for stille og motsatt.

const PARENT_AND_COACH = ['coach', 'parent']

const routes = [
  {
    path: '/login',
    name: 'login',
    component: () => import('./views/LoginView.vue'),
    meta: { public: true }
  },
  // Mellomsteget for lenka i e-posten. Offentlig, og logger IKKE inn av seg
  // selv — en lenkeskanner som henter sida forbruker ingenting.
  {
    path: '/auth/klar',
    name: 'auth-klar',
    component: () => import('./views/AuthKlarView.vue'),
    meta: { public: true }
  },
  {
    path: '/auth/callback',
    name: 'auth-callback',
    component: () => import('./views/AuthCallbackView.vue'),
    meta: { public: true }
  },
  // Offentlig, og må forbli det: Google leser den for å publisere
  // innloggingen, og en forelder skal kunne lese hva vi lagrer uten å logge
  // inn først.
  {
    path: '/personvern',
    name: 'personvern',
    component: () => import('./views/PersonvernView.vue'),
    meta: { public: true }
  },
  // Også offentlig: Google vil ha en side som forklarer appen for noen som
  // ikke er logget inn, og rot-domenet er appen selv.
  {
    path: '/om',
    name: 'om',
    component: () => import('./views/OmView.vue'),
    meta: { public: true }
  },
  {
    path: '/',
    name: 'hjem',
    component: () => import('./views/HjemView.vue')
  },
  {
    path: '/kom-i-gang',
    name: 'kom-i-gang',
    component: () => import('./views/KomIGangView.vue')
  },
  {
    path: '/kamper',
    name: 'kamper',
    component: () => import('./views/DashboardView.vue')
  },
  {
    path: '/kamp/:id',
    name: 'match',
    component: () => import('./views/MatchDetailView.vue')
  },
  {
    path: '/kamp/:id/live',
    name: 'match-mode',
    component: () => import('./views/MatchModeView.vue')
  },
  {
    // Lagene for kvelden står på kampsida nå. Gamle lenker følger med.
    path: '/kamp/:id/lagene',
    redirect: to => `/kamp/${to.params.id}`
  },
  {
    path: '/statistikk',
    name: 'statistikk',
    component: () => import('./views/StatistikkView.vue')
  },
  // ---- Seriekamper: read-only oversikt for foreldre (trenere bruker kamplisten på '/kamper') ----
  {
    path: '/serie',
    name: 'serie',
    component: () => import('./views/SerieKamperView.vue'),
    meta: { roles: PARENT_AND_COACH }
  },
  {
    path: '/serie/tropp',
    name: 'serie-tropp',
    component: () => import('./views/SerieTroppView.vue'),
    meta: { roles: PARENT_AND_COACH }
  },
  // Spillerprofil: posisjoner, kamper, mål og spilletid om ett navngitt barn.
  // Ingen meta = trener-only, med vilje. Foreldre ser troppen, men skal ikke
  // kunne åpne en spiller.
  {
    path: '/spiller/:id',
    name: 'spiller',
    component: () => import('./views/SpillerView.vue')
  },
  // Trenerprofil: lag for sesongen og ansvarsområder. Ingen meta = trener-only,
  // av samme grunn som spillerprofilen — foreldre ser troppen, ikke personene.
  {
    path: '/trener/:id',
    name: 'trener',
    component: () => import('./views/TrenerView.vue')
  },
  // ---- Cup-modul: kampoversikt (trenere + foreldre, read-only) ----
  {
    path: '/cup',
    name: 'cup',
    component: () => import('./views/CupKamperView.vue'),
    meta: { roles: PARENT_AND_COACH }
  },
  {
    path: '/cup/tropp',
    name: 'cup-tropp',
    component: () => import('./views/CupTroppView.vue'),
    meta: { roles: PARENT_AND_COACH }
  },
  {
    path: '/cup/kamp/:id',
    name: 'cup-match',
    component: () => import('./views/CupMatchDetailView.vue'),
    meta: { roles: PARENT_AND_COACH }
  },
  // Bakoverkompat for gamle stier
  { path: '/cup/ansvar', redirect: '/cup' },
  { path: '/cup/kamper', redirect: '/cup' },
  {
    path: '/admin',
    name: 'admin',
    component: () => import('./views/AdminView.vue')
  },
  {
    path: '/admin/dommerutlegg',
    name: 'admin-dommerutlegg',
    component: () => import('./views/SeasonView.vue')
  },
  {
    path: '/admin/sesong-kamper',
    name: 'admin-sesong-kamper',
    component: () => import('./views/AdminSesongKamperView.vue')
  },
  // Turneringer settes opp her, leses på /cup. For et kull uten serie er dette
  // den eneste veien inn til kamper i det hele tatt.
  {
    path: '/admin/turneringer',
    name: 'admin-turneringer',
    component: () => import('./views/AdminTurneringerView.vue')
  },
  {
    path: '/admin/dommere',
    name: 'admin-dommere',
    component: () => import('./views/AdminDommereView.vue'),
    // Dommerlista finnes ikke for et kull som ikke skaffer dommer selv.
    // Ruta blir stående (gamle lenker, bokmerker) men sender til Admin.
    beforeEnter: () => (useAuth().activeCohort.value?.uses_referees === false ? { name: 'admin' } : true)
  },
  // Møtereferater. Ingen meta = trener-only, med vilje — her står spillernavn
  // med vurderinger knyttet til seg, og det skal aldri nå en foreldreflate.
  {
    path: '/admin/referater',
    name: 'referater',
    component: () => import('./views/MoteReferaterView.vue')
  },
  {
    path: '/admin/referater/:slug',
    name: 'referat',
    component: () => import('./views/MoteReferatView.vue')
  },
  // Nivå A/B/C per spiller. Ingen meta = trener-only, med vilje — det er en
  // rangering av navngitte barn, og dataen ligger i en trener-only tabell.
  {
    path: '/admin/niva',
    name: 'admin-niva',
    component: () => import('./views/AdminNivaView.vue')
  },
  // Kull-nivå: hvem har tilgang. Rolle-sjekken bor i viewet, ikke i metaen —
  // en trener kan slippe inn hit når kullets allow_coach_invites er på, og det
  // er en DB-verdi routeren ikke kan kjenne.
  {
    path: '/admin/tilgang',
    name: 'admin-tilgang',
    component: () => import('./views/TilgangView.vue')
  },
  // Plattform-nivå: klubber og kull. Kun plattform-admin — sjekken bor i
  // viewet (is_platform_admin er et flagg på profilen, ikke en rolle).
  {
    path: '/admin/plattform',
    name: 'admin-plattform',
    component: () => import('./views/PlattformView.vue')
  },
  // Spilleradministrasjon er flyttet inn i Tropp (/serie/tropp).
  { path: '/admin/hospitanter', redirect: '/serie/tropp' },
  { path: '/admin/hospitanter/:id', redirect: '/serie/tropp' },
  // Skisser for auth-prosjektets skjermer. Ikke i navigasjonen — nås direkte.
  // Slettes når fase 4b er ute.
  {
    path: '/skisser',
    name: 'skisser',
    component: () => import('./views/SkisserView.vue')
  },
  // Trener-håndboka bor under Trening (filosofien bak planen), ikke admin.
  {
    path: '/trening/handbok',
    name: 'handbok',
    component: () => import('./views/TrainingHandbookView.vue')
  },
  {
    path: '/trening/handbok/:slug',
    name: 'handbok-principle',
    component: () => import('./views/TrainingPrincipleView.vue')
  },
  // Øvelsesbank — gjenbrukbare øvelser, plukkes inn i øktene.
  {
    path: '/trening/ovelser',
    name: 'ovelsesbank',
    component: () => import('./views/OvelsesbankView.vue')
  },
  // ---- Trening: uka er hele flaten ----
  //
  // Dagen hadde en egen side en stund. Den døde da uka begynte å vise dagen
  // fullt ut: to renderinger av samme øvelse, og bare Hjem visste om den ene.
  // Uka er oversikten; hver dag har sin egen side (/trening/dag/<id>). Et
  // trekkspill i uka dyttet resten ned og hoppet når det lukket seg.
  // ?dag=<id> var den gamle lenken til en dag — den sendes videre.
  {
    path: '/trening',
    name: 'trening',
    component: () => import('./views/TreningsukeView.vue'),
    beforeEnter: to => (to.query.dag ? { path: `/trening/okt/${to.query.dag}`, replace: true } : true)
  },
  {
    path: '/trening/dag/:dagId',
    name: 'trening-dag',
    component: () => import('./views/TreningsukeView.vue')
  },
  // Økta på feltet: hvem er her, og kjøreplanen. Trener-only; skjermen
  // sier selv fra til andre.
  {
    path: '/trening/okt/:id',
    name: 'okt',
    component: () => import('./views/OktView.vue')
  },
  // Endre lå her før inndelingen flyttet til Del inn. Gamle lenker går dit.
  { path: '/trening/okt/:id/endre/:rest(.*)*', redirect: '/del-inn' },
  { path: '/trening/okt/:id/del', redirect: '/del-inn' },
  // Del inn: grupper eller lag når som helst, fra Hjem. Trener-only.
  {
    path: '/del-inn',
    name: 'del-inn',
    component: () => import('./views/DelInnView.vue')
  },
  // Måneden var en id i URL-en: /trening/<periode>. Perioden finnes ikke lenger
  // (uka gjentar seg, den ligger ikke i en måned), så id-en peker på ingenting
  // og alle de gamle formene lander på uka. Dags-id-en er fortsatt gyldig og
  // har sin egen side.
  { path: '/trening/:id', redirect: '/trening' },
  { path: '/trening/:id/okt/:oktId', redirect: to => `/trening/dag/${to.params.oktId}` },
  // Bakoverkompat: treningsplan + håndbok lå tidligere under /admin
  { path: '/admin/treningsplan', redirect: '/trening' },
  { path: '/admin/treningsplan/:id', redirect: '/trening' },
  { path: '/admin/treningsplan/:id/okt/:oktId', redirect: to => `/trening/dag/${to.params.oktId}` },
  { path: '/admin/handbok', redirect: '/trening/handbok' },
  { path: '/admin/handbok/:slug', redirect: to => `/trening/handbok/${to.params.slug}` },
  // Backwards-compat redirects for old paths
  { path: '/sesong', redirect: '/admin/dommerutlegg' },
  { path: '/mer', redirect: '/admin' },
  // En adresse som ikke finnes (gammel lenke, skrivefeil): til Hjem, ikke en
  // blank side. Står sist, så alt over vinner.
  { path: '/:pathMatch(.*)*', redirect: '/' }
]

export const router = createRouter({
  history: createWebHistory(),
  // Uten denne beholder nettleseren scrollposisjonen fra forrige side når
  // ruta byttes: åpner du en kamp fra langt nede i lista, åpner kampsida
  // like langt nede. Tilbake-knappen skal derimot lande der du var.
  scrollBehavior(to, from, savedPosition) {
    // Samme adresse: tilbake som lukket et ark (se lib/tilbake.js). Siden
    // skal stå der den står.
    if (to.fullPath === from.fullPath) return false
    if (savedPosition) return savedPosition
    if (to.hash) return { el: to.hash }
    return { top: 0 }
  },
  routes
})

// Et kull uten årgang er et kull ingen har satt opp ennå. Årgangen ligger i
// medlemskapet som alt er lest, så sjekken koster ingen spørring — det er
// derfor den kan stå i en guard som kjører ved hver navigasjon.
function needsSetup(cohort) {
  if (!cohort || cohort.birth_year != null) return false
  try {
    return localStorage.getItem(`bb_komigang_hoppet_${cohort.id}`) !== '1'
  } catch {
    return true
  }
}

// Plattform-admin skal kunne opprette et kull og invitere den første treneren
// uten å bli sendt inn i trenerens veiviser på veien. `/admin` selv er med
// fordi kull-velgeren står der: uten den ville den som nettopp opprettet et
// tomt kull ikke komme seg tilbake til sitt eget.
const SETUP_EXEMPT = ['/admin/plattform', '/admin/tilgang']
const SETUP_EXEMPT_EXACT = ['/admin']

function allows(meta, role) {
  const allowed = meta?.roles || ['coach']
  // `admin` er en trener med mer. Ingen rute trenger å nevne den for å slippe
  // en admin inn på en trenerside.
  if (role === 'admin') return allowed.includes('coach') || allowed.includes('admin')
  return allowed.includes(role)
}

// Innfasingen er en velkomst, ikke en pris du betaler ved hvert trykk. Første
// gang en skjerm vises i økta glir kortene inn; kommer du tilbake, står de der.
// Settes før den nye skjermen tegnes, så CSS-en rekker å slå av animasjonen
// (se «data-sett» i app.css). Nøkkelen er ruta, ikke adressen: alle kamper
// deler én.
const sett = new Set()
router.beforeResolve((to) => {
  const noekkel = to.matched.at(-1)?.path || to.path
  document.documentElement.toggleAttribute('data-sett', sett.has(noekkel))
  sett.add(noekkel)
})

let forhentetHjem = false
router.beforeEach(async (to) => {
  // Uten denne rekker guarden å kjøre før sesjonen er lest, og sender en
  // innlogget bruker til /login på hver kalde start.
  await authReady()

  const { isLoggedIn, isParent, role, activeCohort } = useAuth()

  if (to.meta?.public) {
    if (to.name === 'login' && isLoggedIn.value) {
      return isParent.value ? { name: 'cup' } : { name: 'hjem' }
    }
    return true
  }

  if (!isLoggedIn.value) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }

  if (!allows(to.meta, role.value)) {
    return isParent.value ? { name: 'cup' } : { name: 'hjem' }
  }

  if (
    !isParent.value &&
    to.name !== 'kom-i-gang' &&
    !SETUP_EXEMPT_EXACT.includes(to.path) &&
    !SETUP_EXEMPT.some(p => to.path.startsWith(p)) &&
    needsSetup(activeCohort.value)
  ) {
    return { name: 'kom-i-gang' }
  }

  // Hjem ved kald start: dataene hentes nå, mens Hjem-skjermen lastes ned —
  // ikke etter. Før gikk det ~1 s fra skjermen var klar til første spørring.
  if (to.name === 'hjem' && !forhentetHjem) {
    forhentetHjem = true
    import('./composables/useToday').then(m => m.forhentHjem()).catch(() => {})
  }
})
