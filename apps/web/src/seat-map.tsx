import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatPrice, seatId, seatPrice, type SeatMap, type SeatSection } from '@ticket-maestro/shared';

export { seatCountLabel } from '@ticket-maestro/shared';

export type SeatState = 'free' | 'taken' | 'selected' | 'held' | 'sold';
const stateLabel: Record<SeatState, string> = { free: 'wolne', taken: 'zajęte', selected: 'wybrane', held: 'czeka na zakup', sold: 'sprzedane' };
/** pick: buyer chooses seats; preview: organizer sees the layout; occupancy: organizer sees sold/held seats. */
export type SeatPickerMode = 'pick' | 'preview' | 'occupancy';

/** Groups sections by tier (closest to the stage first); sections in one tier sit side by side. */
function tiersOf(map: SeatMap): SeatSection[][] {
  const tiers = new Map<number, SeatSection[]>();
  for (const section of map.sections) tiers.set(section.tier ?? 0, [...(tiers.get(section.tier ?? 0) ?? []), section]);
  return [...tiers.entries()].sort(([a], [b]) => a - b).map(([, sections]) => sections);
}
/** Width of a section in seat units: seats, aisle gaps and the row labels on both sides. */
const sectionUnits = (section: SeatSection) => section.seatsPerRow + (section.aisles?.length ?? 0) * 0.7 + 3.2;

/** Distinct prices, most expensive first; each gets a colour tier (max 4). */
export function priceTiers(map: SeatMap, eventPrice = 0): number[] {
  return [...new Set(map.sections.map(section => section.price ?? eventPrice))].sort((a, b) => b - a);
}

/**
 * "Best available": `count` adjacent free seats in one row (an aisle breaks adjacency), preferring
 * sections closer to the stage, rows closer to the front and blocks closer to the middle of the row.
 * Optionally limited to one price. Returns null when no such block exists.
 */
export function bestAvailable(map: SeatMap, taken: ReadonlySet<string>, count: number, price?: number, eventPrice = 0): string[] | null {
  let best: { seats: string[]; score: number } | null = null;
  for (const section of map.sections) {
    if (price !== undefined && (section.price ?? eventPrice) !== price) continue;
    const aisles = new Set(section.aisles ?? []);
    const middle = (section.seatsPerRow + 1) / 2;
    for (let row = 1; row <= section.rows; row++) {
      for (let start = 1; start + count - 1 <= section.seatsPerRow; start++) {
        const block: string[] = [];
        for (let seat = start; seat < start + count; seat++) {
          if (taken.has(seatId(section.id, row, seat)) || (seat > start && aisles.has(seat - 1))) break;
          block.push(seatId(section.id, row, seat));
        }
        if (block.length !== count) continue;
        const centre = start + (count - 1) / 2;
        const score = (section.tier ?? 0) * 1000 + row * 10 + Math.abs(centre - middle) / section.seatsPerRow * 30;
        if (!best || score < best.score) best = { seats: block, score };
      }
    }
  }
  return best?.seats ?? null;
}

const ZOOM_LEVELS = [1, 1.35, 1.75];

interface SeatPickerProps {
  seatMap: SeatMap;
  eventPrice?: number;
  mode?: SeatPickerMode;
  /** pick mode: seats sold or held by others. */
  taken?: readonly string[];
  /** occupancy mode. */
  sold?: readonly string[];
  held?: readonly string[];
  selected?: readonly string[];
  /** Seats that just lost a race; drawn with a short highlight. */
  conflicted?: readonly string[];
  onToggle?: (id: string) => void;
  heading?: React.ReactNode;
}

const empty: readonly string[] = [];
export function SeatPicker({ seatMap, eventPrice = 0, mode = 'pick', taken = empty, sold = empty, held = empty, selected = empty, conflicted = empty, onToggle, heading }: SeatPickerProps) {
  const takenSet = useMemo(() => new Set(taken), [taken]);
  const soldSet = useMemo(() => new Set(sold), [sold]);
  const heldSet = useMemo(() => new Set(held), [held]);
  const chosen = useMemo(() => new Set(selected), [selected]);
  const lost = useMemo(() => new Set(conflicted), [conflicted]);
  const tiers = useMemo(() => tiersOf(seatMap), [seatMap]);
  const prices = useMemo(() => priceTiers(seatMap, eventPrice), [seatMap, eventPrice]);
  const widestTier = useMemo(() => Math.max(...tiers.map(sections => sections.reduce((sum, section) => sum + sectionUnits(section), 0) + (sections.length - 1) * 2)), [tiers]);

  // Fit the widest tier to the container, then let the user zoom in (the plan scrolls horizontally).
  const viewport = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [zoom, setZoom] = useState(0);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => setWidth(entries[0]?.contentRect.width ?? 640));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const fitted = Math.floor((width - 24) / widestTier / 1.2);
  const seatSize = Math.max(mode === 'pick' ? 9 : 6, Math.min(26, fitted)) * ZOOM_LEVELS[zoom]!;

  // Wide halls scroll horizontally; start centred on the stage like a real venue plan.
  useLayoutEffect(() => {
    const element = viewport.current;
    if (element && element.scrollWidth > element.clientWidth) element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2;
  }, [seatSize, seatMap]);

  const stateOf = (id: string): SeatState => {
    if (mode === 'occupancy') return soldSet.has(id) ? 'sold' : heldSet.has(id) ? 'held' : 'free';
    if (mode === 'preview') return 'free';
    return chosen.has(id) ? 'selected' : takenSet.has(id) ? 'taken' : 'free';
  };
  const tierOf = (section: SeatSection) => Math.min(3, prices.indexOf(section.price ?? eventPrice));
  const showPrices = prices.length > 1 || prices[0] !== 0;

  return <section className={`seat-picker seat-picker-${mode}`} aria-label="Plan sali">
    <div className="seat-picker-head">
      {heading ?? <div><div className="eyebrow">PLAN SALI</div><h2>Wybierz <em>miejsca.</em></h2></div>}
      <div className="seat-zoom" role="group" aria-label="Powiększenie planu">
        <button type="button" onClick={() => setZoom(level => Math.max(0, level - 1))} disabled={zoom === 0} aria-label="Pomniejsz plan">−</button>
        <button type="button" onClick={() => setZoom(level => Math.min(ZOOM_LEVELS.length - 1, level + 1))} disabled={zoom === ZOOM_LEVELS.length - 1} aria-label="Powiększ plan">+</button>
      </div>
    </div>
    <ul className="seat-legend" aria-label="Legenda">
      {mode === 'occupancy'
        ? <><li><i className="seat seat-free price-tier-0"/>Wolne</li><li><i className="seat seat-held"/>Czeka na zakup</li><li><i className="seat seat-sold"/>Sprzedane</li></>
        : <>{prices.slice(0, 4).map((price, index) => <li key={price}><i className={`seat seat-free price-tier-${index}`}/>{showPrices ? formatPrice(price) : 'Wolne'}</li>)}
          {mode === 'pick' && <><li><i className="seat seat-selected"/>Twój wybór</li><li><i className="seat seat-taken"/>Zajęte</li></>}</>}
    </ul>
    <div className="seat-viewport" ref={viewport}>
      <div className="seat-canvas" style={{ ['--seat' as string]: `${seatSize}px` }}>
        <div className="seat-stage"><span>{seatMap.stageLabel ?? 'SCENA'}</span></div>
        {tiers.map((sections, index) => <div className="seat-tier" key={index}>
          {sections.map(section => <SeatSectionView key={section.id} section={section} interactive={mode === 'pick'} priceText={showPrices ? formatPrice(section.price ?? eventPrice) : ''} priceTier={tierOf(section)} stateOf={stateOf} lost={lost} onToggle={onToggle}/>)}
        </div>)}
      </div>
    </div>
  </section>;
}

interface SectionProps { section: SeatSection; interactive: boolean; priceText: string; priceTier: number; stateOf: (id: string) => SeatState; lost: ReadonlySet<string>; onToggle: ((id: string) => void) | undefined }
function SeatSectionView({ section, interactive, priceText, priceTier, stateOf, lost, onToggle }: SectionProps) {
  const aisles = new Set(section.aisles ?? []);
  return <div className="seat-section" role="group" aria-label={section.name}>
    <div className="seat-section-name">{section.name}{priceText && <small> · {priceText}</small>}</div>
    {Array.from({ length: section.rows }, (_, rowIndex) => {
      const row = rowIndex + 1;
      return <div className="seat-row" key={row}>
        <span className="seat-row-label" aria-hidden="true">{row}</span>
        {Array.from({ length: section.seatsPerRow }, (_, seatIndex) => {
          const number = seatIndex + 1;
          const id = seatId(section.id, row, number);
          const state = stateOf(id);
          const className = `seat seat-${state}${state === 'free' ? ` price-tier-${priceTier}` : ''}${lost.has(id) ? ' seat-lost' : ''}`;
          const label = `${section.name}, rząd ${row}, miejsce ${number}${priceText ? ` · ${priceText}` : ''} — ${stateLabel[state]}`;
          return <span className="seat-slot" key={number}>
            {interactive
              ? <button type="button" className={className} aria-label={label} title={label} aria-pressed={state === 'selected'} disabled={state === 'taken'} onClick={() => onToggle?.(id)}/>
              : <i className={className} title={label}/>}
            {aisles.has(number) && <span className="seat-aisle" aria-hidden="true"/>}
          </span>;
        })}
        <span className="seat-row-label" aria-hidden="true">{row}</span>
      </div>;
    })}
  </div>;
}

/** Price of a set of seats in grosze. */
export function seatsTotal(map: SeatMap, seats: readonly string[], eventPrice = 0): number {
  return seats.reduce((sum, id) => sum + seatPrice(map, id, eventPrice), 0);
}
