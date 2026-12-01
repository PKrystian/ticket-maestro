import type { ReactNode } from 'react';
import type { EventRecord } from '@ticket-maestro/shared';

/** Deterministic pseudo-random numbers from the event id, so each poster is unique but stable. */
function seeded(id: string) {
  let hash = 2166136261;
  for (const char of id) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619); }
  return () => { hash = Math.imul(hash ^ (hash >>> 15), 2246822507); hash = Math.imul(hash ^ (hash >>> 13), 3266489909); return ((hash ^= hash >>> 16) >>> 0) / 4294967296; };
}

interface Palette { from: string; to: string; ink: string; accent: string }
const palettes: Record<string, Palette> = {
  Muzyka: { from: '#1f3f35', to: '#3d6b5a', ink: '#f4efe0', accent: '#e56e4b' },
  Technologia: { from: '#2c3340', to: '#4f5b70', ink: '#eef1f6', accent: '#d9e994' },
  Kultura: { from: '#8f4a39', to: '#c67b5c', ink: '#fbf1e6', accent: '#f1d48c' },
  Sport: { from: '#4f5e33', to: '#86995a', ink: '#f6f6e8', accent: '#f1d48c' },
  Biznes: { from: '#5e5644', to: '#8f8466', ink: '#faf6ea', accent: '#e56e4b' },
  Warsztaty: { from: '#585d82', to: '#8d91b5', ink: '#f4f3fb', accent: '#f1d48c' },
  Festiwal: { from: '#7d3a35', to: '#c25e45', ink: '#fff3e6', accent: '#d9e994' }
};
const fallback: Palette = { from: '#23483d', to: '#3f6c5d', ink: '#f6f2e6', accent: '#e56e4b' };

/** Category motif drawn on a 400x300 canvas. */
function motif(category: string, random: () => number, palette: Palette): ReactNode {
  const r = (min: number, max: number) => min + random() * (max - min);
  const cx = r(230, 330); const cy = r(70, 150);
  switch (category) {
    case 'Muzyka': return <>{Array.from({ length: 7 }, (_, i) => <circle key={i} cx={cx} cy={cy} r={30 + i * 26} fill="none" stroke={palette.ink} strokeOpacity={0.22 - i * 0.025} strokeWidth={i % 2 ? 1 : 2.5}/>)}<circle cx={cx} cy={cy} r={22} fill={palette.accent}/></>;
    case 'Technologia': return <>{Array.from({ length: 12 }, (_, x) => Array.from({ length: 9 }, (_, y) => <circle key={`${x}-${y}`} cx={170 + x * 20} cy={15 + y * 20} r={random() > 0.82 ? 3.2 : 1.3} fill={random() > 0.9 ? palette.accent : palette.ink} fillOpacity={0.5}/>))}<path d={`M170 ${r(60, 140)} H${r(260, 330)} V${r(150, 200)} H400`} stroke={palette.accent} strokeWidth={2} fill="none"/></>;
    case 'Kultura': return <>{Array.from({ length: 4 }, (_, i) => <path key={i} d={`M${200 + i * 50} 300 V${180 - i * 18} a24 24 0 0 1 48 0 V300`} fill={i === 1 ? palette.accent : palette.ink} fillOpacity={i === 1 ? 0.85 : 0.14}/>)}<circle cx={r(300, 360)} cy={r(50, 80)} r={26} fill={palette.ink} fillOpacity={0.3}/></>;
    case 'Sport': return <>{Array.from({ length: 9 }, (_, i) => <path key={i} d={`M${140 + i * 34} 300 L${260 + i * 34} 0`} stroke={i === 4 ? palette.accent : palette.ink} strokeOpacity={i === 4 ? 0.9 : 0.15} strokeWidth={i === 4 ? 10 : 4}/>)}</>;
    case 'Biznes': return <>{Array.from({ length: 7 }, (_, i) => { const height = 40 + i * r(14, 26); return <rect key={i} x={190 + i * 28} y={260 - height} width={16} height={height} fill={i === 6 ? palette.accent : palette.ink} fillOpacity={i === 6 ? 0.9 : 0.2}/>; })}</>;
    case 'Warsztaty': return <>{Array.from({ length: 6 }, (_, i) => <rect key={i} x={r(180, 330)} y={r(10, 200)} width={r(30, 70)} height={r(30, 70)} rx={6} transform={`rotate(${r(-25, 25)} 300 120)`} fill={i === 0 ? palette.accent : palette.ink} fillOpacity={i === 0 ? 0.85 : 0.13}/>)}</>;
    case 'Festiwal': return <>{Array.from({ length: 18 }, (_, i) => { const angle = (i / 18) * Math.PI * 2; return <path key={i} d={`M${cx} ${cy} L${cx + Math.cos(angle) * 260} ${cy + Math.sin(angle) * 260} L${cx + Math.cos(angle + 0.12) * 260} ${cy + Math.sin(angle + 0.12) * 260}Z`} fill={palette.ink} fillOpacity={0.1}/>; })}<circle cx={cx} cy={cy} r={34} fill={palette.accent}/></>;
    default: return <circle cx={cx} cy={cy} r={60} fill={palette.accent} fillOpacity={0.6}/>;
  }
}

const dayFormat = new Intl.DateTimeFormat('pl-PL', { day: '2-digit' });
const monthFormat = new Intl.DateTimeFormat('pl-PL', { month: 'short' });

/** Generated event poster used when an event has no image. */
export function EventPoster({ event, large = false }: { event: EventRecord; large?: boolean }) {
  const palette = palettes[event.category] ?? fallback;
  const random = seeded(event.id);
  const date = new Date(event.date);
  return <div className="poster" aria-hidden="true" style={{ background: `linear-gradient(${Math.round(random() * 60 + 120)}deg, ${palette.from}, ${palette.to})`, color: palette.ink }}>
    <svg className="poster-art" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice">{motif(event.category, random, palette)}</svg>
    <span className="poster-category">{event.category.toUpperCase()}</span>
    <span className="poster-date"><b>{dayFormat.format(date)}</b>{monthFormat.format(date).replace('.', '').toUpperCase()}</span>
    <span className={`poster-title ${large ? 'poster-title-large' : ''}`}>{event.title}</span>
    <span className="poster-place">{event.location.split(',').at(-1)?.trim().toUpperCase()}</span>
  </div>;
}
