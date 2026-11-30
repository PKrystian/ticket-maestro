import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, updateProfile } from 'firebase/auth';
import { MAX_SEATED_CAPACITY, MAX_TICKETS_PER_RESERVATION, RESERVATION_HOLD_MS, formatPrice, minPrice, parseSeatId, pluralPl, seatCountLabel, seatLabel, seatMapCapacity, seatPrice, sortSeatIds, ticketCountLabel, type EventInput, type EventStats, type SeatMap, type SeatSection, type EventRecord, type Page, type ReservationRecord, type Role, type SeatAvailability, type TicketRecord } from '@ticket-maestro/shared';
import { api, ApiClientError } from './api';
import { SeatPicker, bestAvailable, priceTiers, seatsTotal } from './seat-map';
import { EventPoster } from './poster';
import QRCode from 'qrcode';
import { auth } from './firebase';
import { useSession, useToast } from './context';

const money = new Intl.NumberFormat('pl-PL');
const dateFormat = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'long', timeStyle: 'short' });
const queryString = (data: Record<string, string>) => new URLSearchParams(Object.entries(data).filter(([, value]) => Boolean(value))).toString();

function Header() {
  const { user, logout } = useSession();
  const navigate = useNavigate();
  const onLogout = async () => { await logout(); navigate('/'); };
  return <header className="site-header"><Link className="brand" to="/"><span className="brand-mark">T</span><span>ticket<span className="brand-accent">maestro</span></span></Link><nav className="main-nav"><Link to="/wydarzenia">Wydarzenia</Link>{user && <Link to="/moje-rezerwacje">Moje bilety</Link>}{user && ['MANAGER', 'ADMIN'].includes(user.role) && <Link to="/organizator">Panel organizatora</Link>}{user?.role === 'ADMIN' && <Link to="/admin">Admin</Link>}</nav><div className="header-actions">{user ? <><span className="user-pill"><span className="user-dot" />{user.email.split('@')[0]}</span><button className="button button-quiet button-small" onClick={onLogout}>Wyloguj</button></> : <><Link className="header-login" to="/login">Zaloguj się</Link><Link className="button button-primary button-small" to="/rejestracja">Załóż konto <span aria-hidden="true">↗</span></Link></>}</div></header>;
}

/** Ticket counts change on every booking, cancellation, failed checkout or expiry: drop every cached copy. */
function refreshInventory(qc: QueryClient, eventId?: string) {
  void qc.invalidateQueries({ queryKey: ['events'] });
  void qc.invalidateQueries({ queryKey: ['manager-events'] });
  void qc.invalidateQueries({ queryKey: ['reservations'] });
  if (eventId) for (const key of ['event', 'availability', 'seats']) void qc.invalidateQueries({ queryKey: [key, eventId] });
  else for (const key of ['event', 'availability', 'seats']) void qc.invalidateQueries({ queryKey: [key] });
}

function Guard({ children, roles }: { children: ReactNode; roles?: Role[] }) {
  const { user, loading } = useSession();
  const location = useLocation();
  if (loading) return <main className="page-shell"><div className="skeleton skeleton-block" /></main>;
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to="/brak-dostepu" replace />;
  return children;
}

function EventVisual({ event, large = false }: { event: EventRecord; large?: boolean }) {
  return <div className={`event-visual ${large ? 'event-visual-large' : ''} cat-${event.category.toLowerCase().replaceAll(' ', '-')}`}>
    {event.imageUrl ? <img src={event.imageUrl} alt="" loading="lazy" /> : <EventPoster event={event} large={large}/>}
    {event.available === 0 ? <span className="scarcity-tag sold-out-tag">Wyprzedane</span> : event.available <= 10 && <span className="scarcity-tag">Ostatnie bilety</span>}
  </div>;
}

function EventCard({ event }: { event: EventRecord }) {
  return <Link to={`/wydarzenia/${event.id}`} className="event-card"><EventVisual event={event}/><div className="event-card-content"><div className="event-meta"><span className="category-label">{event.category}</span><span>{new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'short' }).format(new Date(event.date))}</span></div><h3>{event.title}</h3><p className="event-location">⌖ {event.location}</p><div className="card-footer"><span className="availability"><i className={event.available === 0 ? 'dot dot-sold' : event.available <= 10 ? 'dot dot-warm' : 'dot'}/>{event.available === 0 ? 'Wyprzedane' : `Dostępne: ${money.format(event.available)}`}</span><span className="card-price">{minPrice(event) ? `od ${formatPrice(minPrice(event))}` : 'Bezpłatne'}</span><span className="arrow-circle" aria-hidden="true">↗</span></div></div></Link>;
}

function Landing() {
  const { data, isLoading } = useQuery({ queryKey: ['events', 'landing'], queryFn: () => api<Page<EventRecord>>('/events?pageSize=3') });
  return <><section className="hero"><div className="hero-copy"><div className="eyebrow"><span className="eyebrow-dot"/> POZNAJ. ZAREZERWUJ. PRZEŻYJ.</div><h1>Wydarzenia,<br/>które zostają <em>z Tobą.</em></h1><p>Najciekawsze koncerty, spotkania i doświadczenia w jednym miejscu. Znajdź swój następny powód do wyjścia.</p><div className="hero-actions"><Link className="button button-primary" to="/wydarzenia">Odkryj wydarzenia <span>↗</span></Link><span className="hero-note"><span className="avatar-stack"><i>✦</i><i>♪</i><i>✳</i></span> Dołącz do społeczności wydarzeń</span></div></div><div className="hero-art" aria-label="Ilustracja plakatu wydarzenia"><div className="hero-ticket"><div className="ticket-top"><span>TM / 2026</span><span>LIVE SERIES</span></div><div className="hero-spark">✳</div><div className="hero-ticket-title">NOC<br/><em>ŚWIATEŁ</em></div><div className="hero-ticket-bottom"><span>POZNAŃ · STADION</span><span>30.11.2026</span></div><div className="ticket-stub"><span>ADMIT ONE</span><i>••••••••</i><b>TM 026</b></div></div><div className="floating-note note-top">✦&nbsp; 120+ wydarzeń</div><div className="floating-note note-bottom">twoje miasto. twoje tempo.</div><div className="hero-disc"/></div><div className="hero-stats"><div><b>10k<span>+</span></b><small>wydarzeń na mapie</small></div><div><b>4.9<span>/5</span></b><small>średnia ocena uczestników</small></div><div><b>100<span>%</span></b><small>bezpieczna rezerwacja</small></div><div className="hero-scroll">SCROLL TO EXPLORE <span>↓</span></div></div></section><section className="section-wrap featured-section"><div className="section-heading"><div><div className="eyebrow">WYBIERZ COŚ DLA SIEBIE</div><h2>Na co masz dziś <em>ochotę?</em></h2></div><Link className="text-link" to="/wydarzenia">Zobacz wszystkie <span>↗</span></Link></div><div className="event-grid">{isLoading ? Array.from({ length: 3 }, (_, i) => <div className="skeleton event-skeleton" key={i}/>) : data?.items.slice(0, 3).map(event => <EventCard event={event} key={event.id}/>)}</div></section><section className="feature-strip"><div><span className="feature-icon">✦</span><b>Bezpieczna rezerwacja</b><small>Twoje miejsce jest zarezerwowane od razu.</small></div><div><span className="feature-icon">♧</span><b>Wszystko w jednym miejscu</b><small>Bilety i potwierdzenia zawsze pod ręką.</small></div><div><span className="feature-icon">↗</span><b>Doświadczenia blisko Ciebie</b><small>Odkrywaj to, co dzieje się w okolicy.</small></div></section></>;
}

function Catalog() {
  const [search, setSearch] = useState(''); const [category, setCategory] = useState(''); const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [page, setPage] = useState(1); const [sort, setSort] = useState('date-asc'); const [cursorByPage, setCursorByPage] = useState<Record<number, string>>({});
  const resetPage = () => { setPage(1); setCursorByPage({}); };
  const params = queryString({ search, category, from, to, sort, page: String(page), pageSize: '9', cursor: cursorByPage[page] ?? '' });
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ['events', params], queryFn: () => api<Page<EventRecord>>(`/events?${params}`) });
  return <main className="page-shell catalog-shell"><div className="page-title-row"><div><div className="eyebrow">KALENDARZ WRAŻEŃ</div><h1>Odkryj <em>wydarzenia.</em></h1><p>Wybierz coś nowego. Najlepsze rzeczy dzieją się poza ekranem.</p></div><div className="catalog-count"><b>{data?.total ?? '—'}</b><span>wydarzeń<br/>do odkrycia</span></div></div><div className="filter-panel"><label className="search-field"><span>⌕</span><input aria-label="Szukaj wydarzeń" placeholder="Szukaj wydarzenia…" value={search} onChange={e => { setSearch(e.target.value); resetPage(); }}/></label><label><span className="filter-label">Kategoria</span><select value={category} onChange={e => { setCategory(e.target.value); resetPage(); }}><option value="">Wszystkie</option>{['Muzyka', 'Technologia', 'Kultura', 'Sport', 'Biznes', 'Warsztaty', 'Festiwal'].map(item => <option key={item}>{item}</option>)}</select></label><label><span className="filter-label">Od daty</span><input aria-label="Od daty" type="date" value={from} onChange={e => { setFrom(e.target.value); resetPage(); }}/></label><label><span className="filter-label">Do daty</span><input aria-label="Do daty" type="date" value={to} onChange={e => { setTo(e.target.value); resetPage(); }}/></label><label><span className="filter-label">Sortuj</span><select value={sort} onChange={e => { setSort(e.target.value); resetPage(); }}><option value="date-asc">Najbliższe</option><option value="date-desc">Najdalsze</option><option value="title">Nazwa A–Z</option></select></label></div>{isLoading ? <div className="event-grid">{Array.from({ length: 6 }, (_, i) => <div className="skeleton event-skeleton" key={i}/>)}</div> : isError ? <div className="empty-state"><div className="empty-symbol">↻</div><h3>Nie udało się pobrać wydarzeń</h3><button className="button button-outline" onClick={() => void refetch()}>Spróbuj ponownie</button></div> : data?.items.length ? <><div className="event-grid">{data.items.map(event => <EventCard event={event} key={event.id}/>)}</div><div className="pagination"><span>Strona {data.page} z {Math.max(1, Math.ceil(data.total / data.pageSize))}</span><div><button disabled={page <= 1} onClick={() => setPage(n => n - 1)} aria-label="Poprzednia strona">←</button><button disabled={!data.hasMore} onClick={() => { if (data.nextCursor) setCursorByPage(current => ({ ...current, [page + 1]: data.nextCursor! })); setPage(n => n + 1); }} aria-label="Następna strona">→</button></div></div></> : <div className="empty-state"><div className="empty-symbol">✦</div><h3>Tu jeszcze nic nie gra</h3><p>Zmień filtry i spróbuj znaleźć coś dla siebie.</p><button className="button button-outline" onClick={() => { setSearch(''); setCategory(''); setFrom(''); setTo(''); resetPage(); }}>Wyczyść filtry</button></div>}</main>;
}

function EventDetail() {
  const { id = '' } = useParams(); const { user } = useSession(); const { showToast } = useToast(); const navigate = useNavigate(); const qc = useQueryClient(); const [quantity, setQuantity] = useState(1);
  const { data: event, isLoading, error } = useQuery({ queryKey: ['event', id], queryFn: () => api<EventRecord>(`/events/${id}`) });
  const seated = Boolean(event?.seatMap);
  const { data: availability } = useQuery({ queryKey: ['availability', id], queryFn: () => api<{ available: number }>(`/events/${id}/availability`), refetchInterval: 5000, staleTime: 0, refetchOnMount: 'always', enabled: Boolean(event) && !seated });
  const liveAvailable = availability?.available ?? event?.available ?? 0;
  // Never offer more tickets than are left in the pool.
  useEffect(() => { setQuantity(current => Math.max(1, Math.min(current, liveAvailable, MAX_TICKETS_PER_RESERVATION))); }, [liveAvailable]);
  const reserveMutation = useMutation({ mutationFn: () => api<{ reservation: ReservationRecord }>(`/events/${id}/reservations`, { method: 'POST', headers: { 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ quantity }) }), onSuccess: result => { refreshInventory(qc, id); showToast('Miejsce zarezerwowane — dokończ zakup.'); navigate(`/rezerwacja/${result.reservation.id}`); }, onError: error => { refreshInventory(qc, id); showToast(error instanceof Error ? error.message : 'Nie udało się utworzyć rezerwacji.', 'error'); } });
  if (isLoading) return <main className="page-shell"><div className="skeleton skeleton-block"/></main>;
  if (!event || error) return <main className="page-shell empty-state"><div className="empty-symbol">?</div><h2>Nie znaleźliśmy tego wydarzenia</h2><Link className="button button-outline" to="/wydarzenia">Wróć do wydarzeń</Link></main>;
  const description = <div className="detail-description"><div className="eyebrow">O WYDARZENIU</div><h2>Więcej niż <em>plan na wieczór.</em></h2><p>{event.description}</p><div className="detail-facts"><div><span>⌖</span><div><small>MIEJSCE</small><b>{event.location}</b></div></div><div><span>◷</span><div><small>DATA I GODZINA</small><b>{dateFormat.format(new Date(event.date))}</b></div></div><div><span>✦</span><div><small>KATEGORIA</small><b>{event.category}</b></div></div></div></div>;
  if (seated) return <SeatedEventDetail event={event} description={description}/>;
  const available = liveAvailable;
  return <main className="page-shell detail-shell"><Link className="back-link" to="/wydarzenia">← Wróć do wydarzeń</Link><div className="detail-layout"><div><EventVisual event={event} large/>{description}</div><aside className="booking-card"><BookingHeader event={event}/><InventoryMeter available={available} capacity={event.capacity}/><div className="price-line"><span>Cena biletu</span><b>{formatPrice(event.price ?? 0)}</b></div>{available > 0 && <label className="quantity-label">Liczba biletów <select value={quantity} onChange={e => setQuantity(Number(e.target.value))}>{Array.from({ length: Math.min(MAX_TICKETS_PER_RESERVATION, available) }, (_, i) => <option key={i + 1} value={i + 1}>{ticketCountLabel(i + 1)}</option>)}</select></label>}{available > 0 && (event.price ?? 0) > 0 && <div className="price-line price-total"><span>Razem</span><b>{formatPrice((event.price ?? 0) * quantity)}</b></div>}<button className="button button-primary button-wide" disabled={!available || reserveMutation.isPending} onClick={() => user ? reserveMutation.mutate() : navigate('/login', { state: { from: `/wydarzenia/${id}` } })}>{reserveMutation.isPending ? 'Rezerwujemy…' : available ? 'Zarezerwuj bilety' : 'Wyprzedane'} <span>↗</span></button><p className="booking-hint">Wstęp wolny — bez miejsc numerowanych. Płatność w tej wersji jest symulowana.</p><div className="booking-trust">✓ &nbsp;Bilety i potwierdzenie w jednym miejscu</div></aside></div></main>;
}

function BookingHeader({ event }: { event: EventRecord }) {
  return <><div className="booking-topline"><span className="category-label">{event.category}</span><span className="live-dot">AKTUALNA DOSTĘPNOŚĆ</span></div><h1>{event.title}</h1><p className="booking-date">◷ &nbsp;{dateFormat.format(new Date(event.date))}</p><p className="booking-place">⌖ &nbsp;{event.location}</p></>;
}
function InventoryMeter({ available, capacity }: { available: number; capacity: number }) {
  return <div className="inventory-meter"><div><span>Wolne miejsca</span><b>{money.format(available)}</b></div><div className="meter-track"><i style={{ width: `${Math.max(4, Math.min(100, available / capacity * 100))}%` }}/></div><small>z {money.format(capacity)} wszystkich miejsc</small></div>;
}

function SeatedEventDetail({ event, description }: { event: EventRecord; description: ReactNode }) {
  const { user } = useSession(); const { showToast } = useToast(); const navigate = useNavigate(); const qc = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const [conflicted, setConflicted] = useState<string[]>([]);
  const seatMap = event.seatMap!;
  const { data: seats, isError, refetch } = useQuery({ queryKey: ['seats', event.id], queryFn: () => api<SeatAvailability>(`/events/${event.id}/seats`), refetchInterval: 5000, staleTime: 0, refetchOnMount: 'always' });
  const taken = useMemo(() => new Set(seats?.taken ?? []), [seats]);

  // Someone else may grab a seat while it sits in the selection: drop it and say so.
  useEffect(() => {
    const lost = selected.filter(seat => taken.has(seat));
    if (!lost.length) return;
    setSelected(current => current.filter(seat => !taken.has(seat)));
    setConflicted(lost);
    showToast(lost.length === 1 ? `Ktoś właśnie zajął miejsce: ${seatLabel(seatMap, lost[0]!)}.` : `Inne osoby zajęły właśnie ${seatCountLabel(lost.length)} z Twojego wyboru.`, 'info');
  }, [taken]);
  useEffect(() => { if (!conflicted.length) return; const timer = window.setTimeout(() => setConflicted([]), 2400); return () => window.clearTimeout(timer); }, [conflicted]);

  const toggle = (seat: string) => {
    setSelected(current => {
      if (current.includes(seat)) return current.filter(item => item !== seat);
      if (current.length >= MAX_TICKETS_PER_RESERVATION) { showToast(`Możesz wybrać maksymalnie ${MAX_TICKETS_PER_RESERVATION} miejsc w jednej rezerwacji.`, 'info'); return current; }
      return [...current, seat];
    });
  };
  const ordered = sortSeatIds(seatMap, selected);
  const reserve = useMutation({
    mutationFn: () => api<{ reservation: ReservationRecord }>(`/events/${event.id}/reservations`, { method: 'POST', headers: { 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ seats: ordered }) }),
    onSuccess: result => { refreshInventory(qc, event.id); showToast(`Zarezerwowano ${seatCountLabel(result.reservation.quantity)} — dokończ zakup.`); navigate(`/rezerwacja/${result.reservation.id}`); },
    onError: error => {
      if (error instanceof ApiClientError && error.code === 'SEATS_TAKEN') {
        const lost = error.details?.seats ?? [];
        setSelected(current => current.filter(seat => !lost.includes(seat)));
        setConflicted(lost);
        refreshInventory(qc, event.id);
        showToast(`${error.message} Plan sali został odświeżony.`, 'error');
        return;
      }
      showToast(error instanceof Error ? error.message : 'Nie udało się utworzyć rezerwacji.', 'error');
    }
  });
  const available = seats?.available ?? event.available;
  const eventPrice = event.price ?? 0;
  const total = seatsTotal(seatMap, ordered, eventPrice);
  const prices = priceTiers(seatMap, eventPrice);
  const [bestCount, setBestCount] = useState(2);
  const [bestPrice, setBestPrice] = useState<'any' | number>('any');
  const pickBest = () => {
    const found = bestAvailable(seatMap, taken, bestCount, bestPrice === 'any' ? undefined : bestPrice, eventPrice);
    if (!found) { showToast(`Nie znaleźliśmy ${bestCount === 1 ? 'wolnego miejsca' : `${bestCount} wolnych miejsc obok siebie`}${bestPrice === 'any' ? '' : ' w tej cenie'}. Zmień liczbę osób lub wybierz miejsca ręcznie.`, 'info'); return; }
    setSelected(found);
    const first = parseSeatId(found[0]!)!;
    const section = seatMap.sections.find(item => item.id === first.sectionId)!;
    showToast(`Wybraliśmy: ${section.name}, rząd ${first.row}, ${found.length === 1 ? 'miejsce' : 'miejsca'} ${found.map(id => parseSeatId(id)!.seat).join(', ')}.`, 'info');
  };
  const reserveAction = () => user ? reserve.mutate() : navigate('/login', { state: { from: `/wydarzenia/${event.id}` } });

  return <main className="page-shell detail-shell seated-shell"><Link className="back-link" to="/wydarzenia">← Wróć do wydarzeń</Link><div className="detail-layout seated-layout"><div>
    {seats ? <SeatPicker seatMap={seats.seatMap} eventPrice={eventPrice} taken={seats.taken} selected={selected} conflicted={conflicted} onToggle={toggle}/> : isError ? <div className="empty-state"><h3>Nie udało się pobrać planu sali</h3><button className="button button-outline" onClick={() => void refetch()}>Spróbuj ponownie</button></div> : <div className="skeleton seat-skeleton"/>}
    {description}
  </div><aside className="booking-card booking-sticky"><BookingHeader event={event}/><InventoryMeter available={available} capacity={event.capacity}/>
    {available > 0 && <div className="best-seats"><span className="best-seats-title">Najlepsze miejsca</span><div className="best-seats-row">
      <select aria-label="Liczba osób" value={bestCount} onChange={e => setBestCount(Number(e.target.value))}>{Array.from({ length: MAX_TICKETS_PER_RESERVATION }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1} {pluralPl(i + 1, ['osoba', 'osoby', 'osób'])}</option>)}</select>
      {prices.length > 1 && <select aria-label="Cena" value={bestPrice} onChange={e => setBestPrice(e.target.value === 'any' ? 'any' : Number(e.target.value))}><option value="any">dowolna cena</option>{prices.map(price => <option key={price} value={price}>{formatPrice(price)}</option>)}</select>}
      <button type="button" className="button button-outline button-small" onClick={pickBest}>Wybierz za mnie</button>
    </div></div>}
    <div className="selection-summary"><div className="selection-head"><span>Twoje miejsca</span><b>{selected.length} / {MAX_TICKETS_PER_RESERVATION}</b></div>
      {ordered.length ? <ul className="selection-list">{ordered.map(seat => <li key={seat}><span>{seatLabel(seatMap, seat)}<small>{formatPrice(seatPrice(seatMap, seat, eventPrice))}</small></span><button type="button" aria-label={`Usuń z wyboru: ${seatLabel(seatMap, seat)}`} onClick={() => toggle(seat)}>×</button></li>)}</ul> : <p className="selection-empty">{available ? 'Kliknij wolne miejsce na planie sali, aby je wybrać.' : 'Wszystkie miejsca są wyprzedane.'}</p>}
      {ordered.length > 0 && <div className="price-line price-total"><span>Razem</span><b>{formatPrice(total)}</b></div>}
      {ordered.length > 0 && <button type="button" className="text-link selection-clear" onClick={() => setSelected([])}>Wyczyść wybór</button>}
    </div>
    <button className="button button-primary button-wide" disabled={!ordered.length || reserve.isPending} onClick={reserveAction}>{reserve.isPending ? 'Rezerwujemy…' : ordered.length ? `Zarezerwuj ${seatCountLabel(ordered.length)}` : 'Wybierz miejsca'} <span>↗</span></button>
    <p className="booking-hint">Wybrane miejsca trzymamy dla Ciebie przez {Math.round(RESERVATION_HOLD_MS / 60000)} minut. Płatność w tej wersji jest symulowana.</p><div className="booking-trust">✓ &nbsp;Każde miejsce może kupić tylko jedna osoba</div>
  </aside></div>
  {ordered.length > 0 && <div className="seat-mobile-bar" role="region" aria-label="Twój wybór"><div><b>{seatCountLabel(ordered.length)}</b><span>{formatPrice(total)}</span></div><button className="button button-primary" disabled={reserve.isPending} onClick={reserveAction}>{reserve.isPending ? 'Rezerwujemy…' : 'Zarezerwuj'} <span>↗</span></button></div>}
  </main>;
}

/** Seeded local demo accounts (emulator only; created by `pnpm seed`). */
const DEMO_PASSWORD = 'TicketMaestro123!';
const DEMO_ACCOUNTS = [
  { label: 'Użyj konta użytkownika', email: 'user@ticketmaestro.local', hint: 'kupowanie biletów' },
  { label: 'Użyj konta organizatora', email: 'manager@ticketmaestro.local', hint: 'tworzenie wydarzeń, statystyki' },
  { label: 'Użyj konta admina', email: 'admin@ticketmaestro.local', hint: 'panel admina i wszystkie wydarzenia' }
];

function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const navigate = useNavigate(); const location = useLocation(); const { showToast } = useToast(); const { refresh } = useSession(); const isRegister = mode === 'register'; const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [name, setName] = useState(''); const [submitting, setSubmitting] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setSubmitting(true);
    try {
      if (isRegister) { const credential = await createUserWithEmailAndPassword(auth, email, password); await updateProfile(credential.user, { displayName: name }); await credential.user.getIdToken(true); await api('/auth/profile', { method: 'POST' }); }
      else await signInWithEmailAndPassword(auth, email, password);
      await refresh();
      showToast(isRegister ? 'Konto gotowe. Miło Cię widzieć!' : 'Zalogowano pomyślnie.');
      const requestedFrom = (location.state as { from?: string } | null)?.from;
      const from = requestedFrom?.startsWith('/') && !['/login', '/rejestracja'].includes(requestedFrom) ? requestedFrom : '/moje-rezerwacje';
      navigate(from, { replace: true });
    } catch (error) { showToast(error instanceof Error ? error.message : 'Nie udało się zalogować.', 'error'); }
    finally { setSubmitting(false); }
  };
  return <main className="auth-page"><section className="auth-card"><Link className="brand auth-brand" to="/"><span className="brand-mark">T</span><span>ticket<span className="brand-accent">maestro</span></span></Link><div className="eyebrow">{isRegister ? 'DOŁĄCZ DO NAS' : 'WITAJ PONOWNIE'}</div><h1>{isRegister ? <>Zacznij kolekcjonować<br/><em>wspomnienia.</em></> : <>Dobrze Cię <em>widzieć.</em></>}</h1><p>{isRegister ? 'Jedno konto. Wszystkie wydarzenia, które chcesz przeżyć.' : 'Zaloguj się, aby wrócić do swoich wydarzeń.'}</p><form className="form-stack" onSubmit={submit}>{isRegister && <label>Imię<input required value={name} onChange={e => setName(e.target.value)} placeholder="Jak mamy Cię nazywać?" autoComplete="given-name"/></label>}<label>Adres e-mail<input required type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="ty@przyklad.pl" autoComplete="email"/></label><label>Hasło<input required minLength={6} type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Co najmniej 6 znaków" autoComplete={isRegister ? 'new-password' : 'current-password'}/></label><button className="button button-primary button-wide" disabled={submitting}>{submitting ? 'Chwileczkę…' : isRegister ? 'Utwórz konto' : 'Zaloguj się'} <span>↗</span></button></form><div className="auth-switch">{isRegister ? 'Masz już konto?' : 'Nie masz jeszcze konta?'} <Link to={isRegister ? '/login' : '/rejestracja'}>{isRegister ? 'Zaloguj się' : 'Utwórz konto'}</Link></div><div className="demo-login"><b>Konta demonstracyjne</b><small>Lokalne konta z seeda (emulator). Hasło do wszystkich: TicketMaestro123!</small><div className="demo-accounts">{DEMO_ACCOUNTS.map(account => <button type="button" key={account.email} className="demo-account" onClick={() => { setEmail(account.email); setPassword(DEMO_PASSWORD); }}><span><b>{account.label}</b><small>{account.email} · {account.hint}</small></span><i aria-hidden="true">→</i></button>)}</div></div></section><aside className="auth-aside"><div className="auth-aside-copy"><div className="eyebrow">MOMENTY SĄ LEPSZE NA ŻYWO</div><h2>Masz już plan<br/>na <em>później?</em></h2><p>Odkrywaj wydarzenia, które sprawiają, że zwykły dzień staje się czymś więcej.</p></div><div className="auth-aside-bottom">TICKETMAESTRO&nbsp; / &nbsp;POZNAŃ, PL <span>EST. 2026</span></div><div className="auth-aside-symbol">✳</div></aside></main>;
}

function Reservations() {
  const { data, isLoading, isError } = useQuery({ queryKey: ['reservations'], queryFn: () => api<ReservationRecord[]>('/reservations') }); const { showToast } = useToast(); const qc = useQueryClient();
  const cancel = useMutation({ mutationFn: (id: string) => api<ReservationRecord>(`/reservations/${id}/cancel`, { method: 'POST' }), onSuccess: item => { showToast('Rezerwacja została anulowana.'); refreshInventory(qc, item.eventId); }, onError: error => showToast(error instanceof Error ? error.message : 'Nie udało się anulować.', 'error') });
  return <main className="page-shell reservations-shell"><div className="eyebrow">TWOJE WYDARZENIA</div><div className="page-title-row"><div><h1>Moje <em>bilety.</em></h1><p>Wszystkie plany, które warto zapamiętać.</p></div><Link className="button button-outline" to="/wydarzenia">+ Znajdź wydarzenie</Link></div>{isLoading ? <div className="skeleton skeleton-block"/> : isError ? <div className="empty-state"><h3>Nie udało się pobrać rezerwacji.</h3></div> : data?.length ? <div className="reservation-list">{data.map(item => <article className="reservation-row" key={item.id}><div className="reservation-date"><b>{new Date(item.eventDate).toLocaleDateString('pl-PL', { day: '2-digit' })}</b><span>{new Date(item.eventDate).toLocaleDateString('pl-PL', { month: 'short' })}</span></div><div className="reservation-info"><h3>{item.eventTitle}</h3><p>{dateFormat.format(new Date(item.eventDate))} · {item.seats?.length ? seatCountLabel(item.quantity) : ticketCountLabel(item.quantity)}{item.totalPrice ? ` · ${formatPrice(item.totalPrice)}` : ''}</p>{item.seatLabels?.length ? <p className="reservation-seats">{item.seatLabels.join(' · ')}</p> : null}<div className="reservation-status"><span className={`status-pill status-${item.status.toLowerCase()}`}>{statusLabel(item.status)}</span>{item.status === 'PENDING_PAYMENT' && item.expiresAt ? <HoldTimer compact expiresAt={item.expiresAt} onExpire={() => refreshInventory(qc, item.eventId)}/> : <span className="email-label">Potwierdzenie e-mail: {emailLabel(item.emailStatus)}</span>}</div></div><div className="reservation-actions">{item.status === 'PENDING_PAYMENT' && <Link className="button button-primary button-small" to={`/rezerwacja/${item.id}`}>Dokończ zakup</Link>}{item.status === 'EXPIRED' && <Link className="button button-outline button-small" to={`/wydarzenia/${item.eventId}`}>Wybierz ponownie</Link>}{item.status === 'CONFIRMED' && <Link className="button button-outline button-small" to={`/potwierdzenie/${item.id}`}>Pokaż bilety</Link>}{['PENDING_PAYMENT', 'CONFIRMED'].includes(item.status) && new Date(item.eventDate).getTime() > Date.now() && <button className="button button-quiet button-small" disabled={cancel.isPending} onClick={() => { if (window.confirm('Na pewno anulować tę rezerwację?')) cancel.mutate(item.id); }}>Anuluj</button>}</div></article>)}</div> : <div className="empty-state"><div className="empty-symbol">✦</div><h3>Twoje kolejne wspomnienie czeka</h3><p>Nie masz jeszcze żadnej rezerwacji. Czas znaleźć coś dobrego.</p><Link className="button button-primary" to="/wydarzenia">Odkryj wydarzenia <span>↗</span></Link></div>}</main>;
}

function statusLabel(status: string) { return ({ PENDING_PAYMENT: 'Oczekuje na zakup', CONFIRMED: 'Potwierdzona', CANCELLED: 'Anulowana', PAYMENT_FAILED: 'Zakup nieudany', EXPIRED: 'Wygasła' } as Record<string, string>)[status] ?? status; }
function emailLabel(status: string) { return ({ NOT_REQUESTED: 'nie wysłano', QUEUED: 'w kolejce', SIMULATED: 'symulacja', SENT: 'wysłano', FAILED: 'błąd · ponów' } as Record<string, string>)[status] ?? status; }

function Checkout() {
  const { id = '' } = useParams(); const navigate = useNavigate(); const qc = useQueryClient(); const { showToast } = useToast();
  const { data: reservations } = useQuery({ queryKey: ['reservations'], queryFn: () => api<ReservationRecord[]>('/reservations') });
  const reservation = reservations?.find(item => item.id === id);
  const [expired, setExpired] = useState(false);
  const checkout = useMutation({ mutationFn: () => api<{ reservation: ReservationRecord; failed: boolean }>(`/reservations/${id}/checkout`, { method: 'POST', body: JSON.stringify({}) }), onSuccess: result => { refreshInventory(qc, result.reservation.eventId); if (result.failed) showToast('Symulacja zakupu nie powiodła się. Bilety wróciły do puli.', 'error'); else { showToast('Zakup potwierdzony. Bilety są gotowe!'); navigate(`/potwierdzenie/${id}`); } }, onError: error => { if (error instanceof ApiClientError && error.code === 'RESERVATION_EXPIRED') { setExpired(true); refreshInventory(qc, reservation?.eventId); } showToast(error instanceof Error ? error.message : 'Nie udało się potwierdzić zakupu.', 'error'); } });
  if (!reservation && !reservations) return <main className="page-shell"><div className="skeleton skeleton-block"/></main>;
  if (!reservation) return <main className="page-shell empty-state"><h2>Nie znaleźliśmy tej rezerwacji.</h2><Link className="button button-outline" to="/moje-rezerwacje">Moje rezerwacje</Link></main>;
  if (reservation.status === 'CONFIRMED') return <Navigate to={`/potwierdzenie/${id}`} replace/>;
  if (expired || reservation.status === 'EXPIRED') return <main className="page-shell checkout-shell"><Link className="back-link" to="/moje-rezerwacje">← Moje rezerwacje</Link><section className="checkout-card"><div className="checkout-icon checkout-icon-warn">◷</div><div className="eyebrow">CZAS MINĄŁ</div><h1>Rezerwacja<br/><em>wygasła.</em></h1><p>Nie dokończono zakupu w ciągu {Math.round(RESERVATION_HOLD_MS / 60000)} minut, więc {reservation.seats?.length ? 'miejsca wróciły' : 'bilety wróciły'} do puli. Jeśli są nadal wolne, możesz je wybrać ponownie.</p><Link className="button button-primary button-wide" to={`/wydarzenia/${reservation.eventId}`}>Wróć do wydarzenia <span>↗</span></Link></section></main>;
  return <main className="page-shell checkout-shell"><Link className="back-link" to="/moje-rezerwacje">← Moje rezerwacje</Link><section className="checkout-card"><div className="checkout-icon">✓</div><div className="eyebrow">PRAWIE GOTOWE</div><h1>Potwierdź swój<br/><em>plan.</em></h1><p>Rezerwacja czeka. W tej wersji projektu zakup jest symulowany — nie pobieramy płatności ani danych karty.</p>{reservation.expiresAt && <HoldTimer expiresAt={reservation.expiresAt} onExpire={() => { setExpired(true); refreshInventory(qc, reservation.eventId); }}/>}<div className="checkout-summary"><div><span>Wydarzenie</span><b>{reservation.eventTitle}</b></div><div><span>Termin</span><b>{dateFormat.format(new Date(reservation.eventDate))}</b></div>{reservation.seatLabels?.length ? <div><span>Miejsca</span><b className="checkout-seats">{reservation.seatLabels.map((label, index) => <span key={label}>{label}{reservation.unitPrices?.[index] !== undefined ? ` · ${formatPrice(reservation.unitPrices[index])}` : ''}</span>)}</b></div> : <div><span>Bilety</span><b>{reservation.quantity}</b></div>}<div><span>Do zapłaty</span><b>{formatPrice(reservation.totalPrice ?? 0)} · symulacja</b></div></div><button className="button button-primary button-wide" disabled={checkout.isPending} onClick={() => checkout.mutate()}>{checkout.isPending ? 'Weryfikujemy…' : 'Potwierdź zakup testowy'} <span>↗</span></button><small className="checkout-safe">🔒 Bez płatności, bez danych karty.</small></section></main>;
}

/** QR code generated locally from the ticket code (nothing is sent to a third party). */
function TicketQr({ code }: { code: string }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    let active = true;
    QRCode.toString(`TICKETMAESTRO:${code}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#24352f', light: '#00000000' } }).then(markup => { if (active) setSvg(markup); }).catch(() => setSvg(''));
    return () => { active = false; };
  }, [code]);
  return <div className="ticket-qr" role="img" aria-label={`Kod QR biletu ${code}`} dangerouslySetInnerHTML={{ __html: svg }}/>;
}

function HoldTimer({ expiresAt, onExpire, compact = false }: { expiresAt: string; onExpire: () => void; compact?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  const remaining = Math.max(0, new Date(expiresAt).getTime() - now);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  useEffect(() => { if (remaining === 0) onExpire(); }, [remaining === 0]);
  const minutes = Math.floor(remaining / 60000); const seconds = Math.floor(remaining / 1000) % 60;
  const time = `${minutes}:${String(seconds).padStart(2, '0')}`;
  if (compact) return <span className={`hold-chip ${remaining < 60_000 ? 'hold-timer-urgent' : ''}`} role="timer">◷ wygasa za <b>{time}</b></span>;
  return <div className={`hold-timer ${remaining < 60_000 ? 'hold-timer-urgent' : ''}`} role="timer" aria-live="off">Rezerwacja wygaśnie za <b>{time}</b></div>;
}

function Confirmation() {
  const { id = '' } = useParams(); const { data: tickets, isLoading, error } = useQuery({ queryKey: ['tickets', id], queryFn: () => api<TicketRecord[]>(`/reservations/${id}/tickets`) }); const { data: reservations } = useQuery({ queryKey: ['reservations'], queryFn: () => api<ReservationRecord[]>('/reservations') }); const { showToast } = useToast(); const qc = useQueryClient();
  const retryEmail = useMutation({ mutationFn: () => api<ReservationRecord>(`/reservations/${id}/email/retry`, { method: 'POST' }), onSuccess: item => { showToast(item.emailStatus === 'SENT' ? 'E-mail wysłany.' : item.emailStatus === 'SIMULATED' ? 'E-mail zasymulowany. Nie wysłano go poza aplikację.' : 'Nie udało się wysłać e-maila.', item.emailStatus === 'FAILED' ? 'error' : 'info'); void qc.invalidateQueries({ queryKey: ['reservations'] }); } });
  const reservation = reservations?.find(item => item.id === id);
  if (isLoading) return <main className="page-shell"><div className="skeleton skeleton-block"/></main>;
  if (error || !tickets) return <main className="page-shell empty-state"><h2>Bilety będą dostępne po potwierdzeniu zakupu.</h2><Link className="button button-outline" to="/moje-rezerwacje">Moje rezerwacje</Link></main>;
  return <main className="page-shell confirmation-shell"><div className="confirmation-check">✓</div><div className="eyebrow">ZAKUP POTWIERDZONY</div><h1>Do zobaczenia <em>na miejscu.</em></h1><p className="confirmation-intro">Twoje bilety są gotowe. Zapisz je lub pokaż przy wejściu.</p><section className="ticket-document"><div className="ticket-doc-head"><div><span className="brand-mark">T</span> TICKETMAESTRO</div><span>#{id.slice(0, 8).toUpperCase()}</span></div><div className="ticket-doc-event"><span className="category-label">BILET WSTĘPU</span><h2>{reservation?.eventTitle ?? 'Wydarzenie TicketMaestro'}</h2><p>{reservation ? dateFormat.format(new Date(reservation.eventDate)) : ''}</p></div>{[...tickets].sort((a, b) => (a.seat ?? a.code).localeCompare(b.seat ?? b.code, 'pl', { numeric: true })).map((ticket, index) => <div className="ticket-code" key={ticket.id}><div><small>BILET {String(index + 1).padStart(2, '0')}</small><b>{ticket.code}</b>{ticket.seatLabel && <em className="ticket-seat">{ticket.seatLabel}</em>}{ticket.price ? <em className="ticket-price">{formatPrice(ticket.price)}</em> : null}<span>{ticket.status === 'CANCELLED' ? 'ANULOWANY' : 'WAŻNY'}</span></div><TicketQr code={ticket.code}/></div>)}<div className="ticket-doc-foot"><span>TicketMaestro · Poznań</span><span>Wygenerowano {new Date().toLocaleDateString('pl-PL')}</span></div></section><div className="confirmation-actions"><button className="button button-primary" onClick={() => window.print()}>Drukuj / zapisz PDF <span>↗</span></button><button className="button button-outline" disabled={retryEmail.isPending} onClick={() => retryEmail.mutate()}>Wyślij potwierdzenie ponownie</button><Link className="text-link" to="/moje-rezerwacje">Wróć do swoich biletów →</Link></div><p className="email-note">Status e-maila: <b>{emailLabel(reservation?.emailStatus ?? 'NOT_REQUESTED')}</b>. Tryb lokalny symuluje dostawę, chyba że skonfigurowano SMTP.</p></main>;
}

interface EventFormProps { initial?: EventRecord; onSave: (input: EventInput) => Promise<void>; onCancel?: () => void; busy: boolean }
function EventForm({ initial, onSave, onCancel, busy }: EventFormProps) {
  const toLocalDate = (value?: string) => { if (!value) return ''; const date = new Date(value); date.setMinutes(date.getMinutes() - date.getTimezoneOffset()); return date.toISOString().slice(0, 16); };
  const [title, setTitle] = useState(initial?.title ?? ''); const [description, setDescription] = useState(initial?.description ?? ''); const [category, setCategory] = useState(initial?.category ?? 'Muzyka'); const [date, setDate] = useState(toLocalDate(initial?.date)); const [location, setLocation] = useState(initial?.location ?? ''); const [imageUrl, setImageUrl] = useState(initial?.imageUrl ?? ''); const [capacity, setCapacity] = useState(initial?.capacity ?? 100); const [status, setStatus] = useState<EventInput['status']>(initial?.status ?? 'PUBLISHED');
  const [seatMap, setSeatMap] = useState<SeatMap | undefined>(initial?.seatMap);
  const [priceZl, setPriceZl] = useState(initial?.price !== undefined ? String(initial.price / 100) : '0');
  const price = Math.max(0, Math.round(Number(priceZl.replace(',', '.')) * 100) || 0);
  const seatCapacity = seatMap ? seatMapCapacity(seatMap) : null;
  return <form className="manager-form" onSubmit={event => { event.preventDefault(); void onSave({ title, description, category, date: new Date(date).toISOString(), location, imageUrl, capacity: seatCapacity ?? Number(capacity), status, price, ...(seatMap ? { seatMap } : {}) }); }}><div className="form-heading"><div><div className="eyebrow">{initial ? 'AKTUALIZUJ WYDARZENIE' : 'NOWE WYDARZENIE'}</div><h2>{initial ? 'Edytuj szczegóły' : 'Stwórz wydarzenie'}</h2></div>{onCancel && <button className="icon-button" type="button" aria-label="Zamknij formularz" onClick={onCancel}>×</button>}</div><div className="form-grid"><label>Tytuł wydarzenia<input required minLength={3} maxLength={120} value={title} onChange={e => setTitle(e.target.value)}/></label><label>Kategoria<select value={category} onChange={e => setCategory(e.target.value)}>{['Muzyka', 'Technologia', 'Kultura', 'Sport', 'Biznes', 'Warsztaty', 'Festiwal'].map(item => <option key={item}>{item}</option>)}</select></label><label>Data i godzina<input required type="datetime-local" value={date} onChange={e => setDate(e.target.value)}/></label><label>Miejsce<input required value={location} onChange={e => setLocation(e.target.value)}/></label><label>{seatCapacity === null ? 'Pojemność (10–20 000)' : 'Pojemność (z planu sali)'}<input required type="number" min={10} max={20000} value={seatCapacity ?? capacity} readOnly={seatCapacity !== null} onChange={e => setCapacity(Number(e.target.value))}/></label><label>{seatMap ? 'Cena domyślna miejsca (zł)' : 'Cena biletu (zł)'}<input inputMode="decimal" required pattern="\d+([.,]\d{1,2})?" value={priceZl} onChange={e => setPriceZl(e.target.value)} placeholder="np. 89 albo 49,99"/></label><label>Status<select value={status} onChange={e => setStatus(e.target.value as EventInput['status'])}><option value="PUBLISHED">Opublikowane</option><option value="DRAFT">Szkic</option><option value="CANCELLED">Odwołane</option><option value="COMPLETED">Zakończone</option></select></label><label className="form-full">Adres grafiki (opcjonalnie)<input type="url" value={imageUrl} onChange={e => setImageUrl(e.target.value)} placeholder="https://…"/></label><label className="form-full">Opis<textarea required minLength={10} rows={4} value={description} onChange={e => setDescription(e.target.value)}/></label><SeatMapEditor value={seatMap} eventPrice={price} locked={Boolean(initial?.seatMap) && Number(initial?.reserved ?? 0) > 0} permanent={Boolean(initial?.seatMap)} onChange={setSeatMap}/></div><div className="form-actions">{onCancel && <button type="button" className="button button-outline" onClick={onCancel}>Anuluj</button>}<button className="button button-primary" disabled={busy}>{busy ? 'Zapisujemy…' : initial ? 'Zapisz zmiany' : 'Opublikuj wydarzenie'} <span>↗</span></button></div></form>;
}

const SECTION_IDS = 'ABCDEFGHIJKL';
function SeatMapEditor({ value, eventPrice, locked, permanent, onChange }: { value: SeatMap | undefined; eventPrice: number; locked: boolean; permanent: boolean; onChange: (map: SeatMap | undefined) => void }) {
  const update = (index: number, patch: Partial<SeatSection>) => value && onChange({ ...value, sections: value.sections.map((section, i) => i === index ? { ...section, ...patch } : section) });
  const addSection = () => value && value.sections.length < 12 && onChange({ ...value, sections: [...value.sections, { id: SECTION_IDS.split('').find(id => !value.sections.some(section => section.id === id))!, name: `Sektor ${value.sections.length + 1}`, rows: 5, seatsPerRow: 10, tier: 0 }] });
  const total = value ? seatMapCapacity(value) : 0;
  return <fieldset className="form-full seat-editor" disabled={locked}>
    <label className="seat-editor-toggle"><input type="checkbox" checked={Boolean(value)} disabled={permanent} onChange={e => onChange(e.target.checked ? { stageLabel: 'SCENA', sections: [{ id: 'A', name: 'Parter', rows: 10, seatsPerRow: 20, tier: 0 }] } : undefined)}/> Miejsca numerowane (plan sali)</label>
    {locked ? <small className="seat-editor-note">Plan sali jest zablokowany, ponieważ wydarzenie ma rezerwacje.</small> : permanent ? <small className="seat-editor-note">Wydarzenia z planem sali nie można zamienić na wstęp wolny — możesz zmieniać sektory.</small> : null}
    {value && <>
      <div className="seat-editor-grid seat-editor-headings" aria-hidden="true"><span>Sektor</span><span>Rzędy</span><span>Miejsc w rzędzie</span><span>Położenie</span><span>Cena (zł)</span><span/></div>
      {value.sections.map((section, index) => <div className="seat-editor-grid" key={section.id}>
        <input aria-label={`Nazwa sektora ${section.id}`} required maxLength={40} value={section.name} onChange={e => update(index, { name: e.target.value })}/>
        <input aria-label={`Rzędy w sektorze ${section.name}`} type="number" min={1} max={60} value={section.rows} onChange={e => update(index, { rows: Math.max(1, Math.min(60, Number(e.target.value))) })}/>
        <input aria-label={`Miejsc w rzędzie w sektorze ${section.name}`} type="number" min={1} max={60} value={section.seatsPerRow} onChange={e => update(index, { seatsPerRow: Math.max(1, Math.min(60, Number(e.target.value))) })}/>
        <select aria-label={`Położenie sektora ${section.name}`} value={section.tier} onChange={e => update(index, { tier: Number(e.target.value) })}><option value={0}>Parter</option><option value={1}>Za parterem / balkon</option><option value={2}>Galeria</option></select>
        <input aria-label={`Cena w sektorze ${section.name} (zł)`} inputMode="decimal" pattern="\d+([.,]\d{1,2})?" placeholder="domyślna" value={section.price !== undefined ? String(section.price / 100) : ''} onChange={e => { const text = e.target.value.trim(); const grosze = Math.round(Number(text.replace(',', '.')) * 100); if (!text) { const { price: _omit, ...rest } = section; onChange({ ...value, sections: value.sections.map((item, i) => i === index ? rest : item) }); } else if (Number.isFinite(grosze) && grosze >= 0) update(index, { price: grosze }); }}/>
        <button type="button" className="icon-button" aria-label={`Usuń sektor ${section.name}`} disabled={value.sections.length === 1} onClick={() => onChange({ ...value, sections: value.sections.filter((_, i) => i !== index) })}>×</button>
      </div>)}
      <div className="seat-editor-foot"><button type="button" className="button button-outline button-small" disabled={value.sections.length >= 12} onClick={addSection}>+ Dodaj sektor</button><span className={total > MAX_SEATED_CAPACITY || total < 10 ? 'seat-editor-error' : ''}>Razem: <b>{money.format(total)}</b> miejsc {total > MAX_SEATED_CAPACITY ? `(maks. ${money.format(MAX_SEATED_CAPACITY)})` : total < 10 ? '(min. 10)' : ''}</span></div>
      {total >= 1 && total <= MAX_SEATED_CAPACITY && <SeatPicker mode="preview" seatMap={value} eventPrice={eventPrice} heading={<div><div className="eyebrow">PODGLĄD</div><h3 className="seat-preview-title">Tak zobaczą salę uczestnicy</h3></div>}/>}
    </>}
  </fieldset>;
}

const plnAmount = (grosze: number) => new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(grosze / 100);
const STATUS_ROWS: Array<[keyof EventStats['byStatus'], string]> = [['CONFIRMED', 'Sprzedane'], ['PENDING_PAYMENT', 'Czeka na zakup'], ['EXPIRED', 'Wygasłe'], ['CANCELLED', 'Anulowane'], ['PAYMENT_FAILED', 'Nieudany zakup']];
function EventStatsPanel({ eventId }: { eventId: string }) {
  const { data, isLoading, isError } = useQuery({ queryKey: ['event-stats', eventId], queryFn: () => api<EventStats>(`/manager/events/${eventId}/stats`), refetchInterval: 10_000, staleTime: 0 });
  if (isLoading) return <div className="skeleton stats-skeleton"/>;
  if (isError || !data) return <p className="seat-editor-note">Nie udało się pobrać statystyk.</p>;
  const sold = data.byStatus.CONFIRMED;
  return <section className="event-stats" aria-label="Statystyki sprzedaży">
    <div className="stats-tiles">
      <div><small>SPRZEDANE BILETY</small><b>{money.format(sold.tickets)}</b><span>z {money.format(data.capacity)} ({Math.round(sold.tickets / Math.max(1, data.capacity) * 100)}%)</span></div>
      <div><small>PRZYCHÓD (SYMULACJA)</small><b>{plnAmount(sold.revenue)}</b><span>{sold.reservations} {pluralPl(sold.reservations, ['zamówienie', 'zamówienia', 'zamówień'])}</span></div>
      <div><small>CZEKA NA ZAKUP</small><b>{money.format(data.byStatus.PENDING_PAYMENT.tickets)}</b><span>blokady do 10 min</span></div>
      <div><small>WOLNE</small><b>{money.format(data.available)}</b><span>licznik wydarzenia</span></div>
    </div>
    <table className="stats-table"><thead><tr><th>Status</th><th>Zamówienia</th><th>Bilety</th><th>Kwota</th></tr></thead><tbody>{STATUS_ROWS.map(([status, label]) => <tr key={status}><td>{label}</td><td>{data.byStatus[status].reservations}</td><td>{data.byStatus[status].tickets}</td><td>{plnAmount(data.byStatus[status].revenue)}</td></tr>)}</tbody></table>
    {data.seats && <SeatPicker mode="occupancy" seatMap={data.seats.seatMap} sold={data.seats.sold} held={data.seats.held} heading={<div><div className="eyebrow">ZAJĘTOŚĆ SALI</div><h3 className="seat-preview-title">{data.seats.sold.length} sprzedanych · {data.seats.held.length} czeka na zakup</h3></div>}/>}
  </section>;
}

function Manager() {
  const qc = useQueryClient(); const { showToast } = useToast(); const [editing, setEditing] = useState<EventRecord | null>(null); const [creating, setCreating] = useState(false); const [statsFor, setStatsFor] = useState<string | null>(null); const [page, setPage] = useState(1); const [cursorByPage, setCursorByPage] = useState<Record<number, string>>({});
  const managerParams = queryString({ page: String(page), pageSize: '24', cursor: cursorByPage[page] ?? '' });
  const { data, isLoading } = useQuery({ queryKey: ['manager-events', page], queryFn: () => api<Page<EventRecord>>(`/manager/events?${managerParams}`) });
  const save = useMutation({ mutationFn: ({ input, id }: { input: EventInput; id?: string }) => api<EventRecord>(id ? `/events/${id}` : '/events', { method: id ? 'PUT' : 'POST', body: JSON.stringify(input) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['manager-events'] }); void qc.invalidateQueries({ queryKey: ['events'] }); setEditing(null); setCreating(false); showToast('Wydarzenie zapisane.'); }, onError: error => showToast(error instanceof Error ? error.message : 'Nie udało się zapisać wydarzenia.', 'error') });
  const remove = useMutation({ mutationFn: (id: string) => api<void>(`/events/${id}`, { method: 'DELETE' }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['manager-events'] }); showToast('Wydarzenie usunięte.'); }, onError: error => showToast(error instanceof Error ? error.message : 'Nie udało się usunąć wydarzenia.', 'error') });
  return <main className="page-shell manager-shell"><div className="eyebrow">STREFA ORGANIZATORA</div><div className="page-title-row"><div><h1>Twoje <em>wydarzenia.</em></h1><p>Zarządzaj publikacją i dostępnością swoich wydarzeń.</p></div><button className="button button-primary" onClick={() => { setEditing(null); setCreating(true); }}>+ Dodaj wydarzenie</button></div>{creating && <EventForm busy={save.isPending} onCancel={() => setCreating(false)} onSave={async input => { await save.mutateAsync({ input }); }}/>}<div className="manager-list">{isLoading ? <div className="skeleton skeleton-block"/> : data?.items.map(event => <article className="manager-row" key={event.id}><div className="manager-row-main"><span className="manager-category">{event.category}</span><h3>{event.title}</h3><p>{dateFormat.format(new Date(event.date))} · {event.location}{event.seatMap ? ` · plan sali: ${event.seatMap.sections.length} ${event.seatMap.sections.length === 1 ? 'sektor' : 'sektory'}` : ''}</p></div><div className="manager-inventory"><b>{event.available}</b><span>z {event.capacity} dostępnych</span><span>{event.reserved} zarezerwowanych</span></div><span className={`status-pill status-${event.status.toLowerCase()}`}>{event.status === 'PUBLISHED' ? 'Opublikowane' : event.status}</span><div className="manager-row-actions"><button className="button button-outline button-small" aria-expanded={statsFor === event.id} onClick={() => setStatsFor(current => current === event.id ? null : event.id)}>Statystyki</button><button className="button button-outline button-small" onClick={() => { setCreating(false); setEditing(event); }}>Edytuj</button><button className="button button-quiet button-small" onClick={() => { if (window.confirm('Usunąć to wydarzenie? Aktywnych rezerwacji nie można usunąć.')) remove.mutate(event.id); }}>Usuń</button></div>{statsFor === event.id && <div className="edit-form-wrap"><EventStatsPanel eventId={event.id}/></div>}{editing?.id === event.id && <div className="edit-form-wrap"><EventForm initial={editing} busy={save.isPending} onCancel={() => setEditing(null)} onSave={async input => { await save.mutateAsync({ input, id: event.id }); }}/></div>}</article>)}</div>{!isLoading && !data?.items.length && !creating && <div className="empty-state"><h3>Jeszcze nie masz wydarzeń.</h3><p>Dodaj pierwsze i pokaż je uczestnikom.</p></div>}{data && data.total > data.pageSize && <div className="pagination"><span>Strona {page} z {Math.ceil(data.total / data.pageSize)}</span><div><button disabled={page <= 1} onClick={() => setPage(n => n - 1)} aria-label="Poprzednia strona">←</button><button disabled={!data.hasMore} onClick={() => { if (data.nextCursor) setCursorByPage(current => ({ ...current, [page + 1]: data.nextCursor! })); setPage(n => n + 1); }} aria-label="Następna strona">→</button></div></div>}</main>;
}

interface AdminStats { totalUsers: number; totalEvents: number; totalReservations: number; confirmedReservations: number; cancelledReservations: number; ticketsReserved: number; totalCapacity: number; occupancy: number; popularEvents: Array<{ id: string; title: string; reserved: number; available: number; capacity: number }>; eventStats: Array<{ id: string; title: string; reserved: number; capacity: number; available: number }> }
function Admin() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-stats'], queryFn: () => api<AdminStats>('/admin/stats') });
  if (isLoading) return <main className="page-shell"><div className="skeleton skeleton-block"/></main>;
  if (error || !data) return <main className="page-shell empty-state"><h2>Nie udało się pobrać statystyk.</h2><button className="button button-outline" onClick={() => void refetch()}>Spróbuj ponownie</button></main>;
  const cards = [{ label: 'ZAREJESTROWANI', value: data.totalUsers, icon: '♙', note: 'konta użytkowników' }, { label: 'WYDARZENIA', value: data.totalEvents, icon: '✦', note: 'w katalogu' }, { label: 'REZERWACJE', value: data.totalReservations, icon: '▤', note: 'łącznie' }, { label: 'ZAJĘTOŚĆ', value: `${(data.occupancy * 100).toFixed(1)}%`, icon: '↗', note: `${money.format(data.ticketsReserved)} / ${money.format(data.totalCapacity)} miejsc` }];
  return <main className="page-shell admin-shell"><div className="eyebrow">CENTRUM DANYCH</div><div className="page-title-row"><div><h1>Przegląd <em>platformy.</em></h1><p>Aktualne dane z wydarzeń i rezerwacji TicketMaestro.</p></div><span className="admin-live"><i className="dot"/> DANE NA ŻYWO</span></div><div className="metric-grid">{cards.map(card => <article className="metric-card" key={card.label}><div className="metric-top"><span>{card.label}</span><i>{card.icon}</i></div><b>{money.format(Number(card.value))}{typeof card.value === 'string' && card.value.includes('%') ? '' : ''}</b><small>{card.note}</small></article>)}</div><div className="admin-panels"><section className="admin-panel"><div className="panel-heading"><div><span className="eyebrow">TOP WYDARZENIA</span><h2>Najpopularniejsze</h2></div><span className="panel-caption">wg rezerwacji</span></div>{data.popularEvents.length ? <div className="chart-list">{data.popularEvents.map((event, index) => <div className="chart-item" key={event.id}><span className="chart-rank">0{index + 1}</span><div className="chart-main"><div><b>{event.title}</b><span>{event.reserved} z {event.capacity} miejsc</span></div><div className="bar-track"><i style={{ width: `${Math.max(2, event.capacity ? event.reserved / event.capacity * 100 : 0)}%` }}/></div></div><b>{event.reserved}</b></div>)}</div> : <div className="empty-inline">Brak rezerwacji do pokazania.</div>}</section><section className="admin-panel status-panel"><div className="panel-heading"><div><span className="eyebrow">REZERWACJE</span><h2>Statusy</h2></div><span className="panel-caption">łącznie {data.totalReservations}</span></div><div className="status-stat"><span className="status-icon confirmed-icon">✓</span><div><small>Potwierdzone</small><b>{data.confirmedReservations}</b></div><i>{data.totalReservations ? Math.round(data.confirmedReservations / data.totalReservations * 100) : 0}%</i></div><div className="status-stat"><span className="status-icon cancelled-icon">×</span><div><small>Anulowane</small><b>{data.cancelledReservations}</b></div><i>{data.totalReservations ? Math.round(data.cancelledReservations / data.totalReservations * 100) : 0}%</i></div><div className="status-stat"><span className="status-icon pending-icon">◷</span><div><small>Oczekujące</small><b>{Math.max(0, data.totalReservations - data.confirmedReservations - data.cancelledReservations)}</b></div></div></section></div><section className="admin-panel event-stats-panel"><div className="panel-heading"><div><span className="eyebrow">INWENTARZ</span><h2>Statystyki wydarzeń</h2></div><span className="panel-caption">pierwsze {data.eventStats.length} wydarzeń</span></div><div className="table-wrap"><table><thead><tr><th>Wydarzenie</th><th>Pojemność</th><th>Rezerwacje</th><th>Dostępne</th><th>Zajętość</th></tr></thead><tbody>{data.eventStats.map(event => <tr key={event.id}><td>{event.title}</td><td>{money.format(event.capacity)}</td><td>{money.format(event.reserved)}</td><td>{money.format(event.available)}</td><td><span className="table-meter"><i style={{ width: `${Math.min(100, event.capacity ? event.reserved / event.capacity * 100 : 0)}%` }}/></span>{event.capacity ? Math.round(event.reserved / event.capacity * 100) : 0}%</td></tr>)}</tbody></table></div></section></main>;
}

function NoAccess() { return <main className="page-shell empty-state"><div className="empty-symbol">⌁</div><h1>Tu jeszcze nie masz wejścia.</h1><p>To miejsce jest dostępne dla organizatorów lub administratorów.</p><Link className="button button-outline" to="/">Wróć na stronę główną</Link></main>; }
function NotFound() { return <main className="page-shell empty-state"><div className="error-code">404</div><h1>Ta strona zeszła ze sceny.</h1><p>Sprawdź adres albo wróć do odkrywania wydarzeń.</p><Link className="button button-primary" to="/wydarzenia">Wydarzenia <span>↗</span></Link></main>; }

export function App() {
  return <><Header/><Routes><Route path="/" element={<Landing/>}/><Route path="/wydarzenia" element={<Catalog/>}/><Route path="/wydarzenia/:id" element={<EventDetail/>}/><Route path="/login" element={<AuthPage mode="login"/>}/><Route path="/rejestracja" element={<AuthPage mode="register"/>}/><Route path="/moje-rezerwacje" element={<Guard><Reservations/></Guard>}/><Route path="/rezerwacja/:id" element={<Guard><Checkout/></Guard>}/><Route path="/potwierdzenie/:id" element={<Guard><Confirmation/></Guard>}/><Route path="/organizator" element={<Guard roles={['MANAGER', 'ADMIN']}><Manager/></Guard>}/><Route path="/admin" element={<Guard roles={['ADMIN']}><Admin/></Guard>}/><Route path="/brak-dostepu" element={<NoAccess/>}/><Route path="*" element={<NotFound/>}/></Routes><footer className="site-footer"><Link className="brand" to="/"><span className="brand-mark">T</span><span>ticket<span className="brand-accent">maestro</span></span></Link><span>Wydarzenia, które zostają. © 2026</span><span>Projekt akademicki · Politechnika Poznańska</span></footer></>;
}
