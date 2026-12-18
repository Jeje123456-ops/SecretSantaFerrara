import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown, ArrowRight, Check, ChevronDown, Clock3, Gift, Heart, LockKeyhole,
  Mail, Menu, Moon, ShieldCheck, Sparkles, Sun, X,
} from 'lucide-react'
import { getHashRoute, italianDeadline, registrationEnabled, supabase, supabaseReady } from './lib/supabase.js'
import { normalizePersonalEmail, normalizePhone } from './lib/registration.js'

const faqs = [
  ['Come mi iscrivo?', 'Inserisci nome, cognome, email personale e telefono. Ti invieremo un codice SMS da verificare; poi la richiesta sarà controllata dagli organizzatori.'],
  ['Quando saprò se sono stato ammesso?', 'Dopo la verifica del telefono, la richiesta resta in attesa. Riceverai un’email personale quando gli organizzatori avranno approvato l’iscrizione.'],
  ['Diurno e serale fanno estrazioni diverse?', 'Sì. Gli abbinamenti restano all’interno del turno indicato: chi frequenta il Diurno riceve un destinatario del Diurno e chi frequenta il Serale uno del Serale.'],
  ['Quanto dovrebbe costare il regalo?', 'Il budget indicativo è tra 5 e 10 euro. Conta soprattutto il pensiero, non il prezzo.'],
  ['Quando saprò a chi fare il regalo?', 'Dopo la chiusura delle iscrizioni riceverai un’email personale con un link sicuro per scoprire il destinatario.'],
]

const emailStatus = (status) => ({ sent: 'Inviata', sending: 'In corso', error: 'Errore', pending: 'In attesa' })[status] || 'In attesa'
const turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY || ''

function TurnstileWidget({ onToken, resetKey }) {
  const container = useRef(null)
  const widgetId = useRef(null)

  useEffect(() => {
    if (!turnstileSiteKey) return
    let active = true
    const render = () => {
      if (!active || !window.turnstile || !container.current || widgetId.current) return
      widgetId.current = window.turnstile.render(container.current, {
        sitekey: turnstileSiteKey,
        theme: 'light',
        callback: onToken,
        'expired-callback': () => onToken(''),
        'error-callback': () => onToken(''),
      })
    }
    let script = document.querySelector('#secret-santa-turnstile')
    if (!window.turnstile) {
      if (!script) {
        script = document.createElement('script')
        script.id = 'secret-santa-turnstile'
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
        script.async = true
        script.defer = true
        document.head.appendChild(script)
      }
      script.addEventListener('load', render)
    } else render()
    return () => {
      active = false
      script?.removeEventListener('load', render)
      if (widgetId.current) window.turnstile?.remove(widgetId.current)
      widgetId.current = null
    }
  }, [onToken, resetKey])

  return turnstileSiteKey ? <div className="turnstile-widget" ref={container} /> : null
}

function Countdown() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const remaining = Math.max(0, italianDeadline.getTime() - now)
  const days = Math.floor(remaining / 86_400_000)
  const hours = Math.floor((remaining / 3_600_000) % 24)
  const minutes = Math.floor((remaining / 60_000) % 60)
  const seconds = Math.floor((remaining / 1000) % 60)
  const ended = remaining === 0
  return <div className="countdown" aria-label={ended ? 'Iscrizioni concluse' : 'Tempo rimanente alle iscrizioni'}>
    {ended ? <div className="countdown-ended">Iscrizioni concluse</div> : <>
      {[[days, 'giorni'], [hours, 'ore'], [minutes, 'min'], [seconds, 'sec']].map(([value, label]) =>
        <div className="time-cell" key={label}><strong>{String(value).padStart(2, '0')}</strong><span>{label}</span></div>)}
    </>}
  </div>
}

function Snow() {
  return <div className="snow-layer" aria-hidden="true">{Array.from({ length: 22 }, (_, i) => <i key={i} style={{ '--i': i }} />)}</div>
}

function Header({ onJoin, route, onAdmin }) {
  const [open, setOpen] = useState(false)
  return <header className="site-header">
    <a className="brand" href="#/" aria-label="Secret Santa Ferrara, homepage" onClick={() => setOpen(false)}>
      <span className="brand-mark"><Gift size={20} strokeWidth={1.8} /></span>
      <span><b>SECRET SANTA</b><small>FERRARA · PALERMO</small></span>
    </a>
    <button className="mobile-menu" aria-label={open ? 'Chiudi menu' : 'Apri menu'} onClick={() => setOpen(!open)}>{open ? <X /> : <Menu />}</button>
    <nav className={open ? 'nav-links nav-open' : 'nav-links'}>
      <a href="#iniziativa" onClick={() => setOpen(false)}>L’iniziativa</a>
      <a href="#come-funziona" onClick={() => setOpen(false)}>Come funziona</a>
      <a href="#consegna" onClick={() => setOpen(false)}>Consegna</a>
      <button className="nav-join" onClick={() => { setOpen(false); onJoin() }}>Partecipa <ArrowRight size={15} /></button>
      <button className="admin-link" aria-label="Area organizzatori" onClick={() => { setOpen(false); onAdmin() }}><LockKeyhole size={15} /></button>
    </nav>
  </header>
}

function RegistrationDialog({ close }) {
  const [form, setForm] = useState({ first_name: '', last_name: '', email: '', phone: '', course: '' })
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [stage, setStage] = useState('details')
  const [otp, setOtp] = useState('')
  const [captchaToken, setCaptchaToken] = useState('')
  const [captchaResetKey, setCaptchaResetKey] = useState(0)
  const handleCaptchaToken = useCallback((token) => setCaptchaToken(token), [])
  const update = (key) => (event) => setForm((old) => ({ ...old, [key]: event.target.value }))

  useEffect(() => {
    const handleKey = (event) => { if (event.key === 'Escape') close() }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [close])

  async function requestCode(event) {
    event?.preventDefault()
    setMessage('')
    if (!supabaseReady) return setMessage('Le iscrizioni online non sono ancora configurate. Riprova più avanti.')
    if (!registrationEnabled) return setMessage('Le iscrizioni saranno attivate dopo le autorizzazioni necessarie.')
    setLoading(true)
    try {
      const cleanForm = {
        first_name: form.first_name.trim(),
        last_name: form.last_name.trim(),
        email: normalizePersonalEmail(form.email),
        phone: normalizePhone(form.phone),
        course: form.course,
      }
      if (!cleanForm.first_name || cleanForm.first_name.length > 70 || !cleanForm.last_name || cleanForm.last_name.length > 70) {
        throw new Error('Inserisci nome e cognome (massimo 70 caratteri ciascuno).')
      }
      if (turnstileSiteKey && !captchaToken) throw new Error('Completa il controllo anti-robot prima di richiedere l’SMS.')
      setForm(cleanForm)
      const { error } = await supabase.functions.invoke('register', { body: { ...cleanForm, captchaToken } })
      if (error) {
        const details = await error.context?.json?.().catch(() => null)
        throw new Error(details?.message || error.message)
      }
      setStage('otp')
    } catch (error) {
      setMessage(error?.message || 'Non è stato possibile completare l’iscrizione. Riprova tra poco.')
    } finally {
      setLoading(false)
      if (turnstileSiteKey) { setCaptchaToken(''); setCaptchaResetKey((value) => value + 1) }
    }
  }

  async function verifyCode(event) {
    event.preventDefault()
    setMessage('')
    setLoading(true)
    try {
      const { error: verifyError } = await supabase.auth.verifyOtp({ phone: form.phone, token: otp.trim(), type: 'sms' })
      if (verifyError) throw new Error('Codice non valido o scaduto. Controllalo e riprova.')
      const { data, error } = await supabase.functions.invoke('complete-verification', { body: {} })
      if (error) {
        const details = await error.context?.json?.().catch(() => null)
        throw new Error(details?.message || 'Non è stato possibile salvare la richiesta verificata.')
      }
      if (data?.status !== 'PENDING') throw new Error('La verifica è riuscita, ma la richiesta non risulta in attesa di approvazione.')
      setStage('done')
      await supabase.auth.signOut({ scope: 'local' })
    } catch (error) {
      setMessage(error?.message || 'Non è stato possibile verificare il numero. Riprova.')
    } finally { setLoading(false) }
  }

  return <div className="dialog-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && close()}>
    <section className="dialog-card" role="dialog" aria-modal="true" aria-labelledby="signup-title">
      <button className="dialog-close" onClick={close} aria-label="Chiudi"><X size={20} /></button>
      {!supabaseReady || !registrationEnabled ? <div className="success-state">
        <span className="success-icon"><ShieldCheck size={27} /></span><span className="eyebrow">CI VEDIAMO PRESTO</span>
        <h2>Stiamo preparando<br /><em>la sorpresa.</em></h2>
        <p>Le iscrizioni verranno aperte dopo l’approvazione dell’informativa privacy e l’attivazione dei servizi dell’iniziativa.</p>
        <button className="button button-outline" onClick={close}>Torna alla pagina</button>
      </div> : stage === 'details' ? <>
        <span className="eyebrow"><Sparkles size={14} /> IL TUO POSTO NELLA SORPRESA</span>
        <h2 id="signup-title">Partecipa al<br /><em>Secret Santa.</em></h2>
        <p className="dialog-intro">Inserisci i tuoi dati: verificheremo il numero con un codice SMS prima di inviare la richiesta agli organizzatori.</p>
        <form className="signup-form" onSubmit={requestCode}>
          <div className="form-row"><label>Nome<input autoComplete="given-name" required maxLength={70} value={form.first_name} onChange={update('first_name')} /></label><label>Cognome<input autoComplete="family-name" required maxLength={70} value={form.last_name} onChange={update('last_name')} /></label></div>
          <label>Email personale<input type="email" autoComplete="email" placeholder="nome@email.it" required maxLength={254} value={form.email} onChange={update('email')} /></label>
          <label>Numero di telefono<input type="tel" autoComplete="tel" inputMode="tel" placeholder="+39 333 1234567" required maxLength={24} value={form.phone} onChange={update('phone')} /></label>
          <label>Turno frequentato<select required value={form.course} onChange={update('course')}><option value="">Seleziona il turno</option><option value="DIURNO">Diurno</option><option value="SERALE">Serale</option></select></label>
          <TurnstileWidget onToken={handleCaptchaToken} resetKey={captchaResetKey} />
          <p className="privacy-note"><ShieldCheck size={15} /> Useremo questi dati solo per l’iniziativa. Consulta l’<a href={`${import.meta.env.BASE_URL}privacy.html`} target="_blank" rel="noreferrer">informativa privacy</a>.</p>
          {message && <p className="form-error" role="alert">{message}</p>}
          <button className="button button-red form-submit" type="submit" disabled={loading}>{loading ? 'Invio SMS in corso…' : <>Invia codice SMS <ArrowRight size={17} /></>}</button>
        </form>
      </> : stage === 'otp' ? <>
        <span className="eyebrow"><ShieldCheck size={14} /> VERIFICA DEL NUMERO</span>
        <h2>Controlla i tuoi<br /><em>messaggi.</em></h2>
        <p className="dialog-intro">Abbiamo inviato un codice SMS al numero <b>{form.phone}</b>. Inseriscilo per inviare la richiesta di iscrizione.</p>
        <form className="signup-form" onSubmit={verifyCode}>
          <label>Codice SMS<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,8}" minLength={6} maxLength={8} required value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, ''))} /></label>
          <TurnstileWidget onToken={handleCaptchaToken} resetKey={captchaResetKey} />
          {message && <p className="form-error" role="alert">{message}</p>}
          <button className="button button-red form-submit" type="submit" disabled={loading}>{loading ? 'Verifica in corso…' : <>Verifica e invia richiesta <ArrowRight size={17} /></>}</button>
          <button className="admin-resend" type="button" disabled={loading} onClick={requestCode}>Invia di nuovo il codice</button>
          <button className="admin-resend" type="button" disabled={loading} onClick={() => { setStage('details'); setMessage(''); setOtp('') }}>Modifica i dati</button>
        </form>
      </> : <div className="success-state">
        <span className="success-icon"><Mail size={27} /></span><span className="eyebrow">RICHIESTA INVIATA</span>
        <h2>Un ultimo<br /><em>controllo.</em></h2>
        <p>Il numero è stato verificato e la richiesta è in attesa di approvazione. Ti invieremo un’email personale appena gli organizzatori avranno deciso.</p>
        <button className="button button-outline" onClick={close}>Ho capito</button>
      </div>}
    </section>
  </div>
}

function Landing({ onJoin }) {
  const [activeFaq, setActiveFaq] = useState(0)
  return <>
    <section className="hero" id="top">
      <Snow />
      <div className="hero-glow" />
      <div className="hero-copy">
        <div className="hero-kicker"><span className="kicker-line" /> EDIZIONE 2026 <span className="kicker-dot">✦</span> IISS F. FERRARA</div>
        <h1>Un regalo.<br />Una sorpresa.<br /><em>Una scuola.</em></h1>
        <p className="hero-desc">Il Natale è più bello quando si condivide. Pesca un nome, scegli un pensiero e porta un po’ di magia nella nostra scuola.</p>
        <div className="hero-actions"><button className="button button-gold" onClick={onJoin}>Partecipa al Secret Santa <ArrowRight size={17} /></button><a className="text-link" href="#come-funziona">Scopri come funziona <ArrowDown size={15} /></a></div>
        <div className="hero-school"><span className="school-seal">F</span><span><b>IISS F. Ferrara</b><small>Palermo · Diurno e serale</small></span></div>
      </div>
      <div className="hero-art" aria-label="Illustrazione stilizzata di regali natalizi">
        <div className="art-orbit orbit-one" /><div className="art-orbit orbit-two" />
        <div className="art-star star-a">✦</div><div className="art-star star-b">✧</div><div className="art-star star-c">✧</div>
        <div className="tree tree-back"><span /><span /><span /><i /></div>
        <div className="tree tree-front"><span /><span /><span /><i /></div>
        <div className="present present-one"><i /><b /></div><div className="present present-two"><i /><b /></div><div className="present present-three"><i /><b /></div>
        <div className="art-caption"><span>IL REGALO PIÙ BELLO</span><b>è il pensiero.</b></div>
      </div>
      <div className="hero-bottom"><span>FATTO CON CURA, NELLA NOSTRA SCUOLA</span><span>SCORRI PER SCOPRIRE <ArrowDown size={13} /></span></div>
    </section>

    <section className="deadline-strip" aria-label="Scadenza iscrizioni">
      <div className="deadline-label"><Clock3 size={19} /><span><b>Il tempo per partecipare</b><small>ISCRIZIONI ENTRO IL 18 DICEMBRE</small></span></div>
      <Countdown />
      <span className="deadline-zone">ORA ITALIANA · EUROPE/ROME</span>
    </section>

    <section className="intro-section section-wrap" id="iniziativa">
      <div className="section-side"><span className="section-index">01 / L’INIZIATIVA</span><span className="side-line" /></div>
      <div className="intro-content"><p className="eyebrow">UN PICCOLO GESTO, UNA GRANDE FESTA</p><h2>La magia del Natale<br />si fa <em>insieme.</em></h2><p className="lead">Secret Santa Ferrara è il nostro modo di rendere speciale l’attesa delle feste: un gioco semplice, una sorpresa da preparare con cura e una comunità che si ritrova.</p>
        <div className="intro-note"><span className="note-star">✦</span><p>Il Secret Santa coinvolge <b>diurno e serale</b>, con abbinamenti separati per turno e le rispettive modalità di consegna.</p></div>
      </div>
      <div className="intro-stamp"><span>UN PENSIERO</span><b>✳</b><span>FATTO CON IL CUORE</span></div>
    </section>

    <section className="how-section" id="come-funziona"><div className="section-wrap how-wrap">
      <div className="section-head"><div><span className="eyebrow">POCHI PASSI, TANTA ATTESA</span><h2>Come funziona<br /><em>il gioco.</em></h2></div><p>Tu porta il pensiero.<br />Al resto pensiamo insieme.</p></div>
      <div className="steps-grid">
        {[
          ['01', 'Iscriviti', 'Inserisci i tuoi dati e verifica il numero di telefono con il codice ricevuto via SMS.'],
          ['02', 'Attendi conferma', 'Gli organizzatori controlleranno la richiesta e ti scriveranno all’email personale.'],
          ['03', 'Ricevi il tuo nome', 'Dopo la chiusura, riceverai un link personale per scoprire a chi fare il regalo.'],
          ['04', 'Condividi la magia', 'Prepara un pensiero da 5–10 euro e segui le indicazioni dei rappresentanti per la consegna.'],
        ].map(([n, title, copy]) => <article className="step-card" key={n}><div className="step-top"><span>{n}</span><span className="step-spark">✦</span></div><h3>{title}</h3><p>{copy}</p></article>)}
      </div>
      <div className="rules-note"><Sparkles size={18} /><p><b>Regolamento:</b> verifica il numero di telefono e attendi l’approvazione degli organizzatori; gli abbinamenti sono separati per turno e ognuno fa e riceve un solo regalo; il budget è indicativamente 5–10 euro. Mantieni segreta la tua identità e segui le indicazioni dei rappresentanti del tuo turno per la consegna.</p></div>
    </div></section>

    <section className="courses-section section-wrap"><div className="courses-heading"><span className="eyebrow">DUE TURNI, STESSA SORPRESA</span><h2>Diurno o serale.<br /><em>Il gioco è lo stesso.</em></h2><p>Gli abbinamenti si svolgono separatamente per turno: riceverai il nome di una persona del tuo stesso gruppo.</p></div>
      <div className="course-cards"><article className="course-card course-day"><div className="course-icon"><Sun size={21} /></div><span className="course-tag">IL MATTINO</span><h3>Diurno</h3><p>Regalo ai rappresentanti entro martedì mattina. Lo ricevi durante l’Assemblea d’Istituto, dopo la prima ora.</p><span className="course-scribble">☼</span></article><article className="course-card course-evening"><div className="course-icon"><Moon size={21} /></div><span className="course-tag">LA SERA</span><h3>Serale</h3><p>Consegna entro lunedì 21 dicembre: i rappresentanti passano durante le lezioni. Ricevi il tuo regalo entro martedì pomeriggio.</p><span className="course-scribble">☾</span></article></div>
    </section>

    <section className="delivery-section" id="consegna"><div className="delivery-inner"><div className="delivery-copy"><span className="eyebrow">IL MOMENTO PIÙ ATTESO</span><h2>Un pacchetto<br /><em>con il tuo nome.</em></h2><p>I Rappresentanti d’Istituto si occuperanno dello smistamento e della distribuzione dei regali dopo la prima ora dell’Assemblea.</p><div className="delivery-tip"><Gift size={20} /><span>Segui le istruzioni dei rappresentanti per scrivere il nome del destinatario su un’etichetta discreta. Il mittente resta un segreto.</span></div></div><div className="delivery-art" aria-hidden="true"><div className="gift-large"><i /><b /><span>PER TE</span></div><span className="delivery-spark spark-one">✦</span><span className="delivery-spark spark-two">✧</span><span className="delivery-bow">⌁</span></div></div></section>

    <section className="faq-section section-wrap"><div className="faq-heading"><span className="eyebrow">DUE COSE DA SAPERE</span><h2>Domande<br /><em>frequenti.</em></h2><p>Hai ancora qualche dubbio? Qui trovi le risposte più utili.</p></div><div className="faq-list">{faqs.map(([question, answer], i) => <article className={activeFaq === i ? 'faq-item faq-active' : 'faq-item'} key={question}><button onClick={() => setActiveFaq(activeFaq === i ? -1 : i)} aria-expanded={activeFaq === i}><span><i>0{i + 1}</i>{question}</span><ChevronDown size={18} /></button>{activeFaq === i && <p>{answer}</p>}</article>)}</div></section>

    <section className="closing-cta"><div className="closing-stars">✦　✧　✦</div><span className="eyebrow">LA SORPRESA COMINCIA DA TE</span><h2>Ci stai?</h2><p>Un pensiero può accendere un sorriso.<br />Fai spazio alla sorpresa.</p><button className="button button-gold" onClick={onJoin}>Partecipa al Secret Santa <ArrowRight size={17} /></button><span className="closing-foot">ISCRIZIONI ENTRO VENERDÌ 18 DICEMBRE 2026</span></section>
  </>
}

function DeliveryInstructions({ course }) {
  if (!course) return <div className="delivery-instructions"><span className="eyebrow">CONSEGNA</span><p>Segui le indicazioni dei rappresentanti per la consegna del regalo e per il ritiro durante la festa.</p></div>
  if (course === 'SERALE') return <div className="delivery-instructions"><span className="eyebrow">CONSEGNA · CORSO SERALE</span><p>Consegna il regalo entro lunedì 21 dicembre 2026. I rappresentanti passeranno durante le lezioni. Riceverai il tuo regalo entro martedì pomeriggio.</p></div>
  return <div className="delivery-instructions"><span className="eyebrow">CONSEGNA · CORSO DIURNO</span><p>Consegna il regalo ai rappresentanti entro martedì mattina. Lo riceverai durante l’Assemblea d’Istituto, dopo la prima ora.</p></div>
}

function RevealPage({ token }) {
  const [rolling, setRolling] = useState(false)
  const [recipient, setRecipient] = useState(null)
  const [error, setError] = useState('')
  const [dots, setDots] = useState('')

  async function roll() {
    if (rolling || recipient) return
    setRolling(true); setError(''); setRecipient(null)
    const request = supabaseReady ? supabase.functions.invoke('reveal', { body: { token } }) : Promise.reject(new Error('Il servizio di rivelazione non è configurato.'))
    let response
    await new Promise((resolve) => window.setTimeout(resolve, 1900))
    try {
      response = await request
      if (response.error) throw response.error
      setRecipient(response.data)
    } catch (e) { setError(e?.message || 'Questo link non è valido o non è più attivo.') }
    finally { setRolling(false) }
  }

  useEffect(() => {
    if (!rolling) return
    const timer = window.setInterval(() => setDots((value) => value.length > 2 ? '' : `${value}.`), 230)
    return () => window.clearInterval(timer)
  }, [rolling])

  return <main className="reveal-page"><div className="reveal-backdrop"><Snow /></div><a className="reveal-brand" href="#/">SECRET SANTA <span>FERRARA</span></a><section className="reveal-card">
    {!recipient ? <><div className={rolling ? 'dice dice-rolling' : 'dice'} aria-hidden="true"><span>✦</span><span>·</span><span>✧</span><span>·</span><span>✦</span></div><span className="eyebrow">IL TUO MOMENTO È ARRIVATO</span><h1>È arrivato<br />il <em>momento!</em></h1><p>Tira il dado per scoprire a chi dovrai fare il tuo regalo.</p><button className="button button-red reveal-button" onClick={roll} disabled={rolling || !token}>{rolling ? `La sorpresa arriva${dots}` : '🎲  Tira il dado'}</button>{!token && <p className="form-error">Il link non contiene un codice valido. Apri quello ricevuto via email.</p>}{error && <p className="form-error" role="alert">{error}</p>}</> : <><div className="revealed-icon"><Gift size={26} /></div><span className="eyebrow">IL TUO SECRET SANTA TI SVELA…</span><h1>Il tuo regalo<br />è per <em>{recipient.first_name}.</em></h1><div className="recipient-card"><span>IL TUO DESTINATARIO</span><strong>{recipient.first_name} {recipient.last_name}</strong>{recipient.wishlist && <p><b>Un piccolo indizio:</b><br />{recipient.wishlist}</p>}</div><p className="secret-note"><Heart size={16} /> Ora la missione è tua: scegli con cura e custodisci il segreto.</p><DeliveryInstructions course={recipient.giver_course} /></>}
  </section><footer className="reveal-footer">IISS F. FERRARA · PALERMO <span>✦</span> IL NATALE SI CONDIVIDE</footer></main>
}

function AdminPage() {
  const [session, setSession] = useState(null)
  const [email, setEmail] = useState('')
  const [notice, setNotice] = useState('')
  const [data, setData] = useState(null)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [courseFilter, setCourseFilter] = useState('ALL')
  const [busy, setBusy] = useState(false)
  const [loginSent, setLoginSent] = useState(false)
  const [otp, setOtp] = useState('')
  const [captchaToken, setCaptchaToken] = useState('')
  const [captchaResetKey, setCaptchaResetKey] = useState(0)
  const handleCaptchaToken = useCallback((token) => setCaptchaToken(token), [])

  useEffect(() => {
    if (!supabaseReady) return
    supabase.auth.getSession().then(({ data: value }) => setSession(value.session))
    const { data: listener } = supabase.auth.onAuthStateChange((_event, value) => { setSession(value); setData(null); setNotice('') })
    return () => listener.subscription.unsubscribe()
  }, [])

  const fetchAdmin = useCallback(async (action = 'overview', extra = {}) => {
    if (!supabaseReady) return
    setBusy(true); setNotice('')
    try {
      const { data: result, error } = await supabase.functions.invoke('admin', { body: { action, ...extra } })
      if (error) throw error
      if (action === 'overview' || action === 'search') setData(result)
      else {
        setNotice(result?.message || 'Operazione completata.')
        const { data: refreshed, error: refreshError } = await supabase.functions.invoke('admin', { body: { action: 'search', query, status: statusFilter, course: courseFilter } })
        if (refreshError) throw refreshError
        setData(refreshed)
      }
    } catch (e) { setNotice(e?.message || 'Accesso non autorizzato o servizio non disponibile.') }
    finally { setBusy(false) }
  }, [query, statusFilter, courseFilter])

  useEffect(() => { if (session) fetchAdmin('overview') }, [session])

  async function login(event) {
    event.preventDefault(); setBusy(true); setNotice('')
    if (turnstileSiteKey && !captchaToken) { setBusy(false); setNotice('Completa il controllo anti-robot prima di richiedere il codice.'); return }
    try {
      const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false, ...(captchaToken ? { captchaToken } : {}) } })
      if (error) setNotice('Non è stato possibile inviare il codice. Controlla l’indirizzo o riprova.')
      else setLoginSent(true)
    } finally {
      setBusy(false)
      if (turnstileSiteKey) { setCaptchaToken(''); setCaptchaResetKey((value) => value + 1) }
    }
  }

  async function verifyAdminCode(event) {
    event.preventDefault(); setBusy(true); setNotice('')
    const { error } = await supabase.auth.verifyOtp({ email, token: otp.trim(), type: 'email' })
    setBusy(false)
    if (error) setNotice('Codice non valido o scaduto. Controlla l’email o richiedine uno nuovo.')
  }

  async function resendAdminCode() {
    setBusy(true); setNotice('')
    if (turnstileSiteKey && !captchaToken) { setBusy(false); setNotice('Completa il controllo anti-robot prima di richiedere un nuovo codice.'); return }
    try {
      const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false, ...(captchaToken ? { captchaToken } : {}) } })
      if (error) setNotice('Non è stato possibile inviare un nuovo codice. Riprova tra poco.')
      else setNotice('Se l’indirizzo è autorizzato, è stato inviato un nuovo codice.')
    } finally {
      setBusy(false)
      if (turnstileSiteKey) { setCaptchaToken(''); setCaptchaResetKey((value) => value + 1) }
    }
  }

  const drawReady = Boolean(data && data.stats.approved_unassigned === 0 && [data.stats.approved_diurno, data.stats.approved_serale].every((count) => count === 0 || count >= 2))

  if (!supabaseReady) return <main className="admin-shell"><a href="#/" className="reveal-brand">SECRET SANTA <span>FERRARA</span></a><div className="admin-panel"><LockKeyhole /><h1>Area organizzatori</h1><p>Configura il collegamento a Supabase per accedere al pannello.</p><a className="text-link" href="#/">Torna alla homepage <ArrowRight size={15} /></a></div></main>

  return <main className="admin-shell"><a href="#/" className="reveal-brand">SECRET SANTA <span>FERRARA</span></a><div className="admin-panel">
    {!session ? <><span className="eyebrow">ACCESSO RISERVATO</span><h1>Area<br /><em>organizzatori.</em></h1><p>Il codice di accesso viene inviato solo agli account autorizzati.</p>{!loginSent ? <form className="admin-login" onSubmit={login}><label>Email autorizzata<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label><TurnstileWidget onToken={handleCaptchaToken} resetKey={captchaResetKey} /><button className="button button-red" disabled={busy}>{busy ? 'Invio…' : <>Invia codice di accesso <ArrowRight size={16} /></>}</button></form> : <><p className="success-message"><Check size={17} /> Se l’indirizzo è autorizzato, riceverai un codice email.</p><form className="admin-login" onSubmit={verifyAdminCode}><label>Codice ricevuto<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,8}" minLength={6} maxLength={8} required value={otp} onChange={(e) => setOtp(e.target.value)} /></label><TurnstileWidget onToken={handleCaptchaToken} resetKey={captchaResetKey} /><button className="button button-red" disabled={busy}>{busy ? 'Verifica…' : <>Verifica e accedi <ArrowRight size={16} /></>}</button><button className="admin-resend" type="button" disabled={busy} onClick={resendAdminCode}>Invia un nuovo codice</button></form></>}{notice && <p className="form-error">{notice}</p>}</> : <>
      <div className="admin-title-row"><div><span className="eyebrow">GESTIONE INIZIATIVA</span><h1>Area<br /><em>organizzatori.</em></h1></div><button className="button button-outline" onClick={() => supabase.auth.signOut()}>Esci</button></div>
      {notice && <p className="admin-notice">{notice}</p>}
      {!data ? <p>{busy ? 'Caricamento…' : 'Impossibile caricare i dati.'}</p> : <>
        <div className="admin-stats">{[['Richieste', data.stats.total], ['Approvati', data.stats.approved], ['In attesa', data.stats.pending], ['Rifiutati', data.stats.rejected], ['Approvati Diurno', data.stats.approved_diurno], ['Approvati Serale', data.stats.approved_serale], ...(data.stats.approved_unassigned ? [['Approvati senza turno', data.stats.approved_unassigned]] : [])].map(([label, value]) => <div key={label}><b>{value}</b><span>{label}</span></div>)}</div>
        <p className="campaign-state">Stato iniziativa: <b>{data.campaign.status === 'open' ? 'Iscrizioni aperte' : data.campaign.status === 'closed' ? 'Iscrizioni concluse' : 'Non ancora attivata'}</b><span> · Chiusura: {new Date(data.campaign.registration_closes_at).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}</span></p>
        <div className="admin-controls"><form onSubmit={(e) => { e.preventDefault(); fetchAdmin('search', { query, status: statusFilter, course: courseFilter }) }}><input aria-label="Cerca un partecipante" placeholder="Cerca per nome, email o telefono…" value={query} onChange={(e) => setQuery(e.target.value)} /><select aria-label="Filtra per stato" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}><option value="ALL">Tutti gli stati</option><option value="PENDING">In attesa</option><option value="APPROVED">Approvati</option><option value="REJECTED">Rifiutati</option></select><select aria-label="Filtra per turno" value={courseFilter} onChange={(e) => setCourseFilter(e.target.value)}><option value="ALL">Tutti i turni</option><option value="DIURNO">Diurno</option><option value="SERALE">Serale</option><option value="UNASSIGNED">Non specificato</option></select><button className="button button-outline">Filtra</button></form>{data.draw.status !== 'drawn' && <button className="button button-red" disabled={busy || !drawReady || Date.now() < italianDeadline.getTime()} onClick={() => { if (window.confirm('Avviare l’estrazione definitiva? Questa operazione non può essere annullata.')) fetchAdmin('draw') }}>{busy ? 'In corso…' : 'Avvia estrazione'}</button>}</div>
        {!drawReady && data.draw.status !== 'drawn' && <p className="draw-status">{data.stats.approved_unassigned > 0 ? 'Assegna Diurno o Serale a ogni partecipante approvato senza turno prima di avviare l’estrazione.' : 'Per estrarre servono almeno due iscritti approvati in ogni turno presente.'}</p>}
        {data.draw.status === 'drawn' && <p className="draw-status"><Check size={16} /> Estrazione completata · {new Date(data.draw.drawn_at).toLocaleString('it-IT')}</p>}
        {data.emailErrors?.length > 0 && <section className="email-errors"><h2>Invii da controllare <span>{data.emailErrors.length}</span></h2>{data.emailErrors.map((item) => <p key={`${item.participant_id}-${item.kind}`}><b>{item.kind === 'approval_request' ? 'Notifica agli organizzatori' : item.kind === 'confirmation' ? 'Email di approvazione' : item.kind === 'verification' ? 'Vecchia email di verifica' : 'Email di estrazione'}</b> · {item.last_error} <small>{item.attempts} tentativi</small></p>)}</section>}
        <div className="table-wrap"><table><thead><tr><th>Partecipante</th><th>Email personale</th><th>Turno frequentato</th><th>Telefono verificato</th><th>Stato</th><th>Registrazione</th><th>Notifica admin</th><th>Email approvazione</th><th>Email estrazione</th><th>Azioni</th></tr></thead><tbody>{data.participants.map((person) => <tr key={person.id}><td>{person.first_name} {person.last_name}</td><td>{person.email}</td><td>{person.course === 'DIURNO' ? 'Diurno' : person.course === 'SERALE' ? 'Serale' : 'Non specificato'}</td><td>{person.phone || '—'}{person.phone_verified_at && <small className="verified-label">Verificato</small>}</td><td><span className={`participant-status status-${person.status.toLowerCase()}`}>{person.status === 'PENDING' ? 'In attesa' : person.status === 'APPROVED' ? 'Approvato' : 'Rifiutato'}</span></td><td>{new Date(person.created_at).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}</td><td>{emailStatus(person.approval_request_email)}</td><td>{emailStatus(person.confirmation_email)}</td><td>{emailStatus(person.reveal_email)}</td><td className="participant-actions">{person.status === 'PENDING' && <><button className="approve-button" disabled={busy} onClick={() => fetchAdmin('review', { participant_id: person.id, status: 'APPROVED' })}>Approva</button><button className="reject-button" disabled={busy} onClick={() => fetchAdmin('review', { participant_id: person.id, status: 'REJECTED' })}>Rifiuta</button></>}{data.draw.status !== 'drawn' && <button className="remove-button" disabled={busy} onClick={() => { if (window.confirm(`Eliminare la richiesta di ${person.first_name} ${person.last_name}?`)) fetchAdmin('remove', { participant_id: person.id }) }}>Rimuovi</button>}</td></tr>)}</tbody></table>{data.participants.length === 0 && <p className="empty-list">Nessuna richiesta trovata.</p>}</div>
      </>}
    </>}
  </div><footer className="reveal-footer">ACCESSO PROTETTO · IISS F. FERRARA</footer></main>
}

export default function App() {
  const [route, setRoute] = useState(getHashRoute)
  const [dialog, setDialog] = useState(false)
  const onAdmin = () => { window.location.hash = '/admin' }
  const onJoin = () => {
    if (Date.now() > italianDeadline.getTime()) { window.location.hash = '/iscrizioni-concluse'; return }
    setDialog(true)
  }

  useEffect(() => {
    const update = () => setRoute(getHashRoute())
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])

  const routeContent = useMemo(() => {
    if (route.path === '/reveal') return <RevealPage token={route.params.get('token') || ''} />
    if (route.path === '/admin') return <AdminPage />
    if (route.path === '/iscrizioni-concluse') return <main className="closed-page"><a href="#/" className="reveal-brand">SECRET SANTA <span>FERRARA</span></a><span className="closed-icon"><Gift /></span><span className="eyebrow">GRAZIE PER L’ENTUSIASMO</span><h1>Le iscrizioni<br /><em>sono concluse.</em></h1><p>La lista dei partecipanti è chiusa. Chi si è iscritto riceverà aggiornamenti via email.</p><a href="#/" className="button button-outline">Torna alla homepage <ArrowRight size={16} /></a></main>
    return <><Header onJoin={onJoin} route={route} onAdmin={onAdmin} /><Landing onJoin={onJoin} /><footer className="site-footer"><a href="#/" className="brand footer-brand"><span className="brand-mark"><Gift size={18} /></span><span><b>SECRET SANTA</b><small>FERRARA · PALERMO</small></span></a><span>UNA PICCOLA SORPRESA, UNA GRANDE COMUNITÀ.</span><button onClick={onAdmin}>Area organizzatori <LockKeyhole size={13} /></button><small>© 2026 IISS F. Ferrara</small></footer></>
  }, [route, onJoin])

  return <>
    <div className="site-shell antialiased text-pine">{routeContent}</div>
    {dialog && <RegistrationDialog close={() => setDialog(false)} />}
  </>
}
