'use client';

import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock, Megaphone, Pause, Play } from 'lucide-react';
import { Button } from '@athleta/ui';
import type { PortalSalaAnnouncementDto } from '@athleta/api-client';
import { formatOperationalDate } from '../../lib/operational-date';
import styles from './portal-announcements-carousel.module.css';

type Props = {
  announcements: PortalSalaAnnouncementDto[];
  canRespond: boolean;
  savingId?: string | undefined;
  saveError?: { id: string; message: string } | undefined;
  onRespond: (id: string, participates: boolean) => void;
};

const reducedMotionQuery = '(prefers-reduced-motion: reduce)';

export function PortalAnnouncementsCarousel({ announcements, canRespond, savingId, saveError, onRespond }: Props) {
  const heading = useId();
  const [selection, setSelection] = useState({ id: announcements[0]?.id, index: 0 });
  const [transition, setTransition] = useState<{ from: string; to: string; direction: 'next' | 'previous' }>();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [touching, setTouching] = useState(false);
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  const [paused, setPaused] = useState(() => typeof window !== 'undefined' && (window.matchMedia?.(reducedMotionQuery).matches ?? false));
  const container = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const activeSlide = useRef<HTMLElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const count = announcements.length;
  const currentIndex = announcements.findIndex(item => item.id === selection.id);
  const index = currentIndex < 0 ? Math.min(selection.index, Math.max(0, count - 1)) : currentIndex;
  const currentId = announcements[index]?.id;
  if (selection.id !== currentId || selection.index !== index) {
    setSelection({ id: currentId, index });
    if (selection.id !== currentId) setTransition(undefined);
  }

  const blocked = Boolean(savingId && announcements.some(item => item.id === savingId));
  const playing = count > 1 && !paused && !hover && !focus && !touching && visible && !blocked && saveError?.id !== currentId;

  useEffect(() => {
    const onVisibility = () => setVisible(!document.hidden);
    const motion = window.matchMedia?.(reducedMotionQuery);
    const onMotion = (event: MediaQueryListEvent) => { if (event.matches) setPaused(true); };
    document.addEventListener('visibilitychange', onVisibility);
    motion?.addEventListener('change', onMotion);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      motion?.removeEventListener('change', onMotion);
    };
  }, []);

  useLayoutEffect(() => {
    const frame = viewport.current;
    const slide = activeSlide.current;
    if (!frame || !slide || typeof ResizeObserver === 'undefined') return;
    // Measure the active card so short announcements don't inherit the height of long ones.
    const resize = () => { frame.style.height = `${slide.getBoundingClientRect().height}px`; };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(slide);
    return () => observer.disconnect();
  }, [currentId]);

  const nextId = announcements[(index + 1) % count]?.id;
  useEffect(() => {
    // Removing or disabling the focused element may leave the page without a blur event.
    if (!container.current?.contains(document.activeElement)) setFocus(false);
  }, [currentId, count, blocked]);

  useEffect(() => {
    if (!playing || !currentId || !nextId) return;
    const timer = window.setTimeout(() => {
      const nextIndex = (index + 1) % count;
      setTransition({ from: currentId, to: nextId, direction: 'next' });
      setSelection({ id: nextId, index: nextIndex });
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [playing, currentId, nextId, index, count]);

  function goTo(target: number, direction: 'next' | 'previous') {
    const nextIndex = (target + count) % count;
    const next = announcements[nextIndex];
    if (blocked || !currentId || !next || next.id === currentId) return;
    setTransition({ from: currentId, to: next.id, direction });
    setSelection({ id: next.id, index: nextIndex });
  }

  if (!count) return null;

  return <section
    ref={container}
    aria-labelledby={heading}
    aria-roledescription="carrusel"
    className="min-w-0 rounded-2xl border border-border bg-surface"
    onPointerEnter={event => { if (event.pointerType === 'mouse') setHover(true); }}
    onPointerLeave={event => { if (event.pointerType === 'mouse') setHover(false); }}
    onFocusCapture={event => setFocus(event.target.matches(':focus-visible'))}
    onKeyDownCapture={() => setFocus(true)}
    onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false); }}
    onTouchStart={event => {
      const first = event.touches[0];
      touch.current = event.touches.length === 1 && first && viewport.current?.contains(event.target as Node) ? { x: first.clientX, y: first.clientY } : null;
      setTouching(true);
    }}
    onTouchEnd={event => {
      const origin = touch.current;
      const end = event.changedTouches[0];
      if (event.touches.length) return;
      touch.current = null;
      setTouching(false);
      if (!origin || !end || count < 2) return;
      const dx = end.clientX - origin.x;
      const dy = end.clientY - origin.y;
      if (Math.abs(dx) >= 45 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
        goTo(index + (dx < 0 ? 1 : -1), dx < 0 ? 'next' : 'previous');
      }
    }}
    onTouchCancel={() => { touch.current = null; setTouching(false); }}
  >
    <div className="flex min-h-14 items-center justify-between gap-2 rounded-t-[inherit] bg-sidebar px-3 py-2.5 text-sidebar-foreground min-[360px]:px-4 sm:px-5">
      <h2 id={heading} className="text-sm leading-tight font-semibold min-[360px]:text-base sm:text-lg">Eventos y anuncios</h2>
      {count > 1 && <div className="flex shrink-0 items-center gap-2">
        <span className="rounded-lg bg-white/10 px-2 py-1 text-sm font-semibold whitespace-nowrap tabular-nums">{index + 1} de {count}</span>
        <Button variant="ghost" className={styles.playback} aria-label={paused ? 'Reanudar avance automático' : 'Pausar avance automático'} onClick={() => setPaused(value => !value)}>
          {paused ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}
        </Button>
      </div>}
    </div>
    <div
      ref={viewport}
      className="relative isolate touch-pan-y overflow-clip transition-[height] duration-300 ease-out motion-reduce:transition-none"
      aria-live={playing ? 'off' : 'polite'}
    >
      {announcements.map(item => {
        const active = item.id === currentId;
        const moving = transition?.to === currentId ? transition : undefined;
        const entering = active && moving;
        const leaving = !active && moving?.from === item.id;
        const Icon = item.requiresParticipation ? CalendarDays : Megaphone;
        const expiration = <p className="flex items-start gap-2 text-sm leading-relaxed text-muted-foreground">
          <Clock size={16} className="mt-0.5 shrink-0 text-[var(--accent-text)]" aria-hidden="true" />
          <span>{item.requiresParticipation ? 'Podés responder hasta el' : 'Aviso vigente hasta el'} {formatOperationalDate(item.expiresOn)}.</span>
        </p>;
        return <article key={item.id} ref={active ? activeSlide : undefined} inert={!active} aria-hidden={!active}
          className={`${styles.slide} min-w-0 space-y-4 p-4 sm:p-5 ${active ? 'relative z-10' : 'absolute inset-x-0 top-0'} ${!active && !leaving ? 'invisible' : ''}`}
          data-slide-motion={entering ? `enter-${moving.direction}` : leaving ? `exit-${moving.direction}` : undefined}
          onAnimationEnd={leaving ? event => { if (event.target === event.currentTarget) setTransition(undefined); } : undefined}
        >
          <div className="flex items-start gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[color-mix(in_srgb,var(--primary)_35%,var(--surface))] sm:size-12">
              <Icon size={21} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="mb-1 text-xs font-bold tracking-wider text-[var(--accent-text)]">{item.requiresParticipation ? 'EVENTO' : 'AVISO'}</p>
              <h3 className="text-xl leading-tight font-semibold [overflow-wrap:anywhere] sm:text-2xl">{item.title}</h3>
              {item.eventDate && <p className="mt-1 text-sm text-muted-foreground sm:text-base">
                {formatOperationalDate(item.eventDate)}{item.eventTime && ` · ${item.eventTime} hs`}
              </p>}
            </div>
          </div>
          <p className="text-base leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{item.description}</p>
          {item.requiresParticipation ? <div className={`${styles.notice} space-y-2.5`}>
            <p className="text-base font-semibold">¿Vas a participar?</p>
            <div role="group" aria-label="Confirmación de participación" className="flex flex-col gap-2.5">
              {[true, false].map(value => <Button key={String(value)}
                className={styles.response}
                aria-pressed={item.participates === value}
                disabled={!canRespond || blocked}
                variant={item.participates === value ? 'primary' : 'secondary'}
                onClick={() => onRespond(item.id, value)}>
                {item.participates === value && <Check size={16} aria-hidden="true" />}
                {value ? 'Sí, voy a participar' : 'No voy a participar'}
              </Button>)}
            </div>
            {savingId === item.id ? <p role="status" className="text-sm text-muted-foreground">Guardando respuesta…</p>
              : item.participates !== null && <p role="status" className="text-sm text-muted-foreground">
                {item.participates ? 'Participación confirmada.' : 'Registraste que no participarás.'}
              </p>}
            {saveError?.id === item.id && <p role="alert" className="text-sm text-[var(--error-text)]">{saveError.message}</p>}
            {expiration}
          </div> : <div className={styles.notice}>{expiration}</div>}
        </article>;
      })}
    </div>
    {count > 1 && <div className="flex min-w-0 items-center justify-between gap-1 rounded-b-[inherit] bg-surface-muted px-2 py-1 sm:px-4">
      <Button variant="ghost" className={styles.arrow} aria-label="Publicación anterior" disabled={blocked} onClick={() => goTo(index - 1, 'previous')}><ChevronLeft size={20} aria-hidden="true" /></Button>
      <div className="flex min-w-0 flex-1 flex-wrap justify-center" role="group" aria-label="Elegir publicación">
        {announcements.map((item, position) => <Button key={item.id} variant="ghost" className={styles.position}
          aria-label={`Ir a la publicación ${position + 1}`} aria-current={position === index ? 'true' : undefined}
          disabled={blocked} onClick={() => goTo(position, position < index ? 'previous' : 'next')}>
          <span className={styles.indicator} aria-hidden="true" />
        </Button>)}
      </div>
      <Button variant="ghost" className={styles.arrow} aria-label="Publicación siguiente" disabled={blocked} onClick={() => goTo(index + 1, 'next')}><ChevronRight size={20} aria-hidden="true" /></Button>
    </div>}
  </section>;
}
