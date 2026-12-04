import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { PortalSalaAnnouncementDto } from '@athleta/api-client';
import { PortalAnnouncementsCarousel } from './portal-announcements-carousel';

const notices: PortalSalaAnnouncementDto[] = ['Primera', 'Segunda', 'Tercera'].map((title, index) => ({
  id: String(index), title, description: '<b>Información</b>\nOtra línea.',
  eventDate: null, eventTime: null, expiresOn: '2099-12-19',
  requiresParticipation: index === 0, participates: null,
}));
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const title = () => screen.getByRole('heading', { level: 3 }).textContent;
const next = () => screen.getByRole('button', { name: 'Publicación siguiente' });
const region = () => screen.getByRole('region', { name: 'Eventos y anuncios' });

const mousePointer = (target: HTMLElement, type: 'pointerover' | 'pointerout') => {
  const event = new MouseEvent(type, { bubbles: true });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  fireEvent(target, event);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('renders no empty section and keeps a single informative card fixed without timers or controls', () => {
  const props = { canRespond: true, onRespond: vi.fn() };
  const { rerender } = render(<PortalAnnouncementsCarousel {...props} announcements={[]} />);
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
  rerender(<PortalAnnouncementsCarousel {...props} announcements={[notices[1]!]} />);
  expect(title()).toBe('Segunda');
  expect(screen.getByText('AVISO')).toBeVisible();
  expect(screen.getByText(/<b>Información<\/b>/)).toHaveClass('whitespace-pre-wrap');
  expect(within(region()).queryByRole('button')).not.toBeInTheDocument();
  expect(vi.getTimerCount()).toBe(0);
});

it('uses a single 3500 ms timer, wraps, and cleans up on unmount', () => {
  const { unmount } = render(<PortalAnnouncementsCarousel announcements={notices} canRespond onRespond={vi.fn()} />);
  expect(vi.getTimerCount()).toBe(1);
  expect(title()).toBe('Primera');
  advance(3499);
  expect(title()).toBe('Primera');
  advance(1);
  expect(title()).toBe('Segunda');
  advance(3500);
  expect(title()).toBe('Tercera');
  advance(3500);
  expect(title()).toBe('Primera');
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('handles arrows, indicators and swipes with a full interval following manual navigation', () => {
  render(<PortalAnnouncementsCarousel announcements={notices} canRespond onRespond={vi.fn()} />);
  advance(2500);
  fireEvent.click(next());
  expect(title()).toBe('Segunda');
  advance(3499);
  expect(title()).toBe('Segunda');
  advance(1);
  expect(title()).toBe('Tercera');
  fireEvent.click(screen.getByRole('button', { name: 'Publicación anterior' }));
  expect(title()).toBe('Segunda');
  fireEvent.click(screen.getByRole('button', { name: 'Ir a la publicación 1' }));
  const slide = screen.getByRole('article');
  fireEvent.touchStart(slide, { touches: [{ clientX: 180, clientY: 20 }] });
  advance(7000);
  expect(title()).toBe('Primera');
  fireEvent.touchEnd(slide, { touches: [], changedTouches: [{ clientX: 130, clientY: 120 }] });
  expect(title()).toBe('Primera');
  fireEvent.touchStart(slide, { touches: [{ clientX: 180, clientY: 20 }] });
  fireEvent.touchEnd(slide, { touches: [], changedTouches: [{ clientX: 90, clientY: 24 }] });
  expect(title()).toBe('Segunda');
});

it('pauses while hovered, focused, manually paused, or hidden', () => {
  render(<PortalAnnouncementsCarousel announcements={notices} canRespond onRespond={vi.fn()} />);
  mousePointer(region(), 'pointerover');
  advance(3500);
  expect(title()).toBe('Primera');
  const button = next();
  const matches = button.matches.bind(button);
  // jsdom does not track the browser's keyboard focus modality.
  vi.spyOn(button, 'matches').mockImplementation(selector => selector === ':focus-visible' || matches(selector));
  act(() => button.focus());
  mousePointer(region(), 'pointerout');
  advance(3500);
  expect(title()).toBe('Primera');
  act(() => next().blur());
  fireEvent.click(screen.getByRole('button', { name: 'Pausar avance automático' }));
  advance(3500);
  expect(title()).toBe('Primera');
  fireEvent.click(screen.getByRole('button', { name: 'Reanudar avance automático' }));
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  advance(3500);
  expect(title()).toBe('Primera');
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange'));
  advance(3499);
  expect(title()).toBe('Primera');
  advance(1);
  expect(title()).toBe('Segunda');
});

it('starts paused for reduced motion and accepts explicit playback', () => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  render(<PortalAnnouncementsCarousel announcements={notices} canRespond onRespond={vi.fn()} />);
  advance(7000);
  expect(title()).toBe('Primera');
  fireEvent.click(screen.getByRole('button', { name: 'Reanudar avance automático' }));
  advance(3500);
  expect(title()).toBe('Segunda');
});

it('keeps the selected slide during saving, errors and response updates, then adjusts as slides disappear', () => {
  const onRespond = vi.fn();
  const base = { canRespond: true, onRespond };
  const ordered = [notices[1]!, notices[0]!, notices[2]!];
  const { rerender } = render(<PortalAnnouncementsCarousel {...base} announcements={ordered} />);
  fireEvent.click(next());
  const positive = screen.getByRole('button', { name: 'Sí, voy a participar' });
  expect(positive).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: 'No voy a participar' })).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(positive);
  expect(onRespond).toHaveBeenCalledWith('0', true);
  rerender(<PortalAnnouncementsCarousel {...base} announcements={ordered} savingId="0" />);
  expect(positive).toBeDisabled();
  expect(next()).toBeDisabled();
  advance(7000);
  expect(title()).toBe('Primera');
  rerender(<PortalAnnouncementsCarousel {...base} announcements={ordered} saveError={{ id: '0', message: 'Intentá nuevamente.' }} />);
  expect(screen.getByRole('alert')).toHaveTextContent('Intentá nuevamente.');
  advance(7000);
  expect(title()).toBe('Primera');

  const confirmed = { ...notices[0]!, participates: true };
  rerender(<PortalAnnouncementsCarousel {...base} announcements={[notices[2]!, notices[1]!, confirmed]} />);
  expect(title()).toBe('Primera');
  expect(positive).toHaveAttribute('aria-pressed', 'true');
  rerender(<PortalAnnouncementsCarousel {...base} announcements={[notices[2]!, notices[1]!]} />);
  expect(title()).toBe('Segunda');
  rerender(<PortalAnnouncementsCarousel {...base} announcements={[notices[2]!]} />);
  expect(title()).toBe('Tercera');
  expect(within(region()).queryByRole('button')).not.toBeInTheDocument();
  rerender(<PortalAnnouncementsCarousel {...base} announcements={[]} />);
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
});
