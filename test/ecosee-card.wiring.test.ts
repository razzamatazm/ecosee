// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import type { LitElement } from 'lit';
// Side-effect import: registers <ecosee-card> and every overlay via @customElement.
// Imported for effect (not just the type) so esbuild can't elide it under
// isolatedModules — otherwise the elements never register and createElement is bare.
import '../src/ecosee-card';
import type { EcoseeCard } from '../src/ecosee-card';
import type { HomeAssistant } from '../src/types/hass';
import { PICKER_CONFIRM_MS } from '../src/overlays/overlay-dismiss';
import { fakeHass, climateEntity } from './helpers/fake-hass';

// Wiring tests: these mount the real <ecosee-card> and drive it through the
// documented events, then assert what reaches `hass.callService`. They cover the
// seam the pure model tests can't — the overlay → card event wiring, the nav
// stack, and the apply path — which only became reachable once the card routes
// every Overlay through one descriptor table and one `ecosee-service-call` event.

async function mountCard(hass: HomeAssistant, entity = 'climate.t'): Promise<EcoseeCard> {
  const card = document.createElement('ecosee-card') as EcoseeCard;
  card.setConfig({ type: 'custom:ecosee-card', entity });
  card.hass = hass;
  document.body.appendChild(card);
  await card.updateComplete;
  return card;
}

/** Dispatch a Home Screen action the way <ecosee-home-screen> does. A `setpoint`
 *  rides along the way a setpoint-oval tap does (issue #42); omit it for the
 *  current-temperature number tap. */
function fireAction(card: EcoseeCard, action: string, setpoint?: 'heat' | 'cool'): void {
  card.shadowRoot!.querySelector('ecosee-home-screen')!.dispatchEvent(
    new CustomEvent('ecosee-action', {
      detail: { action, setpoint },
      bubbles: true,
      composed: true,
    }),
  );
}

/** Dispatch a bottom tab-bar tap the way <ecosee-overlay> does (a section target, or
 *  `thermostat` for the temp badge that returns Home). */
function fireTabSelect(card: EcoseeCard, target: string): void {
  card
    .shadowRoot!.querySelector('ecosee-overlay')!
    .dispatchEvent(
      new CustomEvent('ecosee-tab-select', { detail: { target }, bubbles: true, composed: true }),
    );
}

/** Dispatch a System sub-screen selection the way <ecosee-system-overlay> does. */
function fireSystemSelect(card: EcoseeCard, target: string): void {
  card.shadowRoot!.querySelector('ecosee-system-overlay')!.dispatchEvent(
    new CustomEvent('ecosee-system-select', {
      detail: { target },
      bubbles: true,
      composed: true,
    }),
  );
}

/** Dispatch the shell's dismiss the way <ecosee-overlay>'s ✕ / backdrop does. */
function fireDismiss(card: EcoseeCard): void {
  card
    .shadowRoot!.querySelector('ecosee-overlay')!
    .dispatchEvent(new CustomEvent('ecosee-overlay-dismiss', { bubbles: true, composed: true }));
}

function overlayPresent(card: EcoseeCard, tag: string): boolean {
  return card.shadowRoot!.querySelector(tag) !== null;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('ecosee-card wiring — thermostat name (issue #120)', () => {
  it('passes the configured name to the overlay shell so every sub-screen can label it', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('heat', { temperature: 70 })] });
    const card = document.createElement('ecosee-card') as EcoseeCard;
    card.setConfig({ type: 'custom:ecosee-card', entity: 'climate.t', name: 'Upstairs' });
    card.hass = hass;
    document.body.appendChild(card);
    await card.updateComplete;

    fireAction(card, 'temperature');
    await card.updateComplete;

    const shell = card.shadowRoot!.querySelector('ecosee-overlay') as LitElement & {
      name?: string;
    };
    expect(shell.name).toBe('Upstairs');
  });

  it('passes no name to the overlay shell when hide_name is set', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('heat', { temperature: 70 })] });
    const card = document.createElement('ecosee-card') as EcoseeCard;
    card.setConfig({
      type: 'custom:ecosee-card',
      entity: 'climate.t',
      name: 'Upstairs',
      hide_name: true,
    });
    card.hass = hass;
    document.body.appendChild(card);
    await card.updateComplete;

    fireAction(card, 'temperature');
    await card.updateComplete;

    const shell = card.shadowRoot!.querySelector('ecosee-overlay') as LitElement & {
      name?: string;
    };
    expect(shell.name).toBeUndefined();
    expect(shell.shadowRoot!.querySelector('.overlay-name')).toBeNull();
  });
});

describe('ecosee-card wiring — apply path', () => {
  it('forwards a temperature change from the overlay to hass.callService via the one ecosee-service-call event', async () => {
    const { hass, calls } = fakeHass({
      entities: [
        climateEntity('heat', { temperature: 70, min_temp: 60, max_temp: 80, target_temp_step: 1 }),
      ],
    });
    const card = await mountCard(hass);

    fireAction(card, 'temperature');
    await card.updateComplete;

    const overlay = card.shadowRoot!.querySelector('ecosee-temperature-overlay') as LitElement;
    expect(overlay).toBeTruthy();
    await overlay.updateComplete;

    // Nudge the setpoint up: the overlay emits `ecosee-service-call`, which the card
    // must catch on the shell and forward to Home Assistant. (Proves the listener
    // moved onto <ecosee-overlay> actually receives the unified event.)
    const increase = overlay.shadowRoot!.querySelector(
      'button[aria-label="Increase"]',
    ) as HTMLButtonElement;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    increase.click();
    vi.advanceTimersByTime(650); // the overlay debounces the write

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      domain: 'climate',
      service: 'set_temperature',
      data: { entity_id: 'climate.t', temperature: 71 },
    });
  });

  it('foregrounds the tapped setpoint oval when opening Temperature Adjust (issue #42)', async () => {
    const { hass, calls } = fakeHass({
      entities: [
        climateEntity('heat_cool', {
          target_temp_low: 68,
          target_temp_high: 76,
          min_temp: 60,
          max_temp: 85,
          target_temp_step: 1,
        }),
      ],
    });
    const card = await mountCard(hass);

    // Tapping the heat oval carries `setpoint: 'heat'`, so a nudge must move the
    // *heat* setpoint (target_temp_low), not the cool default the overlay would
    // otherwise foreground in Heat / Cool (Auto).
    fireAction(card, 'temperature', 'heat');
    await card.updateComplete;
    const overlay = card.shadowRoot!.querySelector('ecosee-temperature-overlay') as LitElement;
    await overlay.updateComplete;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    (
      overlay.shadowRoot!.querySelector('button[aria-label="Increase"]') as HTMLButtonElement
    ).click();
    vi.advanceTimersByTime(650); // the overlay debounces the write

    expect(calls[0]).toMatchObject({
      domain: 'climate',
      service: 'set_temperature',
      data: { entity_id: 'climate.t', target_temp_low: 69, target_temp_high: 76 },
    });
  });

  it('defaults to the cool setpoint when the current-temperature number is tapped', async () => {
    const { hass, calls } = fakeHass({
      entities: [
        climateEntity('heat_cool', {
          target_temp_low: 68,
          target_temp_high: 76,
          min_temp: 60,
          max_temp: 85,
          target_temp_step: 1,
        }),
      ],
    });
    const card = await mountCard(hass);

    // No setpoint rides the number tap, so the overlay keeps its own default (cool)
    // — a nudge moves target_temp_high.
    fireAction(card, 'temperature');
    await card.updateComplete;
    const overlay = card.shadowRoot!.querySelector('ecosee-temperature-overlay') as LitElement;
    await overlay.updateComplete;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    (
      overlay.shadowRoot!.querySelector('button[aria-label="Increase"]') as HTMLButtonElement
    ).click();
    vi.advanceTimersByTime(650); // the overlay debounces the write

    expect(calls[0]).toMatchObject({
      domain: 'climate',
      service: 'set_temperature',
      data: { entity_id: 'climate.t', target_temp_low: 68, target_temp_high: 77 },
    });
  });
});

describe('ecosee-card wiring — navigation (tab bar)', () => {
  it('the gear opens a Main Menu section directly; a tab switch replaces it; dismiss returns Home', async () => {
    const { hass } = fakeHass({
      entities: [
        climateEntity('heat', {
          hvac_modes: ['off', 'heat', 'cool'],
          fan_modes: ['on', 'auto'],
          fan_mode: 'auto',
        }),
      ],
    });
    const card = await mountCard(hass);

    // The gear lands directly on the first reachable section (System) — no
    // drill-down list in between.
    fireAction(card, 'menu');
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-system-overlay')).toBe(true);

    // A tab tap replaces the section (a flat switch, not a push).
    fireTabSelect(card, 'fan');
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-fan-overlay')).toBe(true);
    expect(overlayPresent(card, 'ecosee-system-overlay')).toBe(false);

    // Dismissing a section returns Home (there is no menu to fall back to).
    fireDismiss(card);
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-fan-overlay')).toBe(false);
  });

  it('the tab bar temp badge returns to Home from a section', async () => {
    const { hass } = fakeHass({
      entities: [climateEntity('heat', { hvac_modes: ['off', 'heat', 'cool'] })],
    });
    const card = await mountCard(hass);

    fireAction(card, 'menu');
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-system-overlay')).toBe(true);

    fireTabSelect(card, 'thermostat');
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-system-overlay')).toBe(false);
  });

  it('opens the Fan sub-screen from the Home top-row shortcut, dismissing back to Home (issue #45)', async () => {
    const { hass } = fakeHass({
      entities: [
        climateEntity('cool', {
          fan_modes: ['auto', 'on', 'low', 'medium', 'high'],
          fan_mode: 'auto',
        }),
      ],
    });
    const card = await mountCard(hass);

    // The Home shortcut fires a bare `fan` action (no setpoint); it opens the Fan
    // overlay straight from Home.
    fireAction(card, 'fan');
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-fan-overlay')).toBe(true);

    // Opened from Home, so a single dismiss lands back on the bare Home Screen.
    fireDismiss(card);
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-overlay')).toBe(false);
  });

  it('does not open the Fan shortcut when the entity exposes no fan control (availability gate)', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('cool', {})] });
    const card = await mountCard(hass);

    fireAction(card, 'fan');
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-fan-overlay')).toBe(false);
    expect(overlayPresent(card, 'ecosee-overlay')).toBe(false);
  });

  it('does not open an Overlay whose backing data is absent (availability gate)', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('off', {})] });
    const card = await mountCard(hass);

    // 'off' entity exposes no hvac_modes, so the System Mode picker has nothing to
    // show: the gate in `_open` keeps it closed.
    fireAction(card, 'system-mode');
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-system-mode-overlay')).toBe(false);
    expect(overlayPresent(card, 'ecosee-overlay')).toBe(false);
  });
});

describe('ecosee-card wiring — pickers close on selection (issues #38/#39)', () => {
  // Only setTimeout/clearTimeout are faked so Lit's microtask-based render still runs.
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());

  it('applies the mode and then auto-closes a Home-opened System Mode picker back to Home', async () => {
    const { hass, calls } = fakeHass({
      entities: [climateEntity('cool', { hvac_modes: ['off', 'heat', 'cool'] })],
    });
    const card = await mountCard(hass);

    fireAction(card, 'system-mode');
    await card.updateComplete;
    const overlay = card.shadowRoot!.querySelector('ecosee-system-mode-overlay') as LitElement;
    await overlay.updateComplete;

    const heat = [...overlay.shadowRoot!.querySelectorAll('.option')].find(
      (o) => o.textContent?.trim() === 'Heat',
    ) as HTMLButtonElement;
    heat.click();

    // The write goes out immediately…
    expect(calls).toEqual([
      {
        domain: 'climate',
        service: 'set_hvac_mode',
        data: { entity_id: 'climate.t', hvac_mode: 'heat' },
        returnResponse: undefined,
      },
    ]);
    // …the picker is still up during the confirm beat…
    expect(overlayPresent(card, 'ecosee-system-mode-overlay')).toBe(true);

    // …then it auto-closes all the way back to the bare Home Screen.
    vi.advanceTimersByTime(PICKER_CONFIRM_MS);
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-overlay')).toBe(false);
  });

  it('a picker opened from a section returns to that section (System), not Home', async () => {
    const { hass } = fakeHass({
      entities: [climateEntity('cool', { hvac_modes: ['off', 'heat', 'cool'] })],
    });
    const card = await mountCard(hass);

    // The gear lands on the System section; its selectors push focused pickers.
    fireAction(card, 'menu');
    await card.updateComplete;
    expect(overlayPresent(card, 'ecosee-system-overlay')).toBe(true);

    fireSystemSelect(card, 'system-mode');
    await card.updateComplete;
    const overlay = card.shadowRoot!.querySelector('ecosee-system-mode-overlay') as LitElement;
    await overlay.updateComplete;

    (
      [...overlay.shadowRoot!.querySelectorAll('.option')].find(
        (o) => o.textContent?.trim() === 'Heat',
      ) as HTMLButtonElement
    ).click();
    vi.advanceTimersByTime(PICKER_CONFIRM_MS);
    await card.updateComplete;

    // One level popped: back to the System sub-screen, not all the way Home.
    expect(overlayPresent(card, 'ecosee-system-overlay')).toBe(true);
    expect(overlayPresent(card, 'ecosee-system-mode-overlay')).toBe(false);
  });
});

// The `compact` key's whole job is to hand `resolveDeviceSize` a lower ceiling.
// `resolveDeviceSize` itself is unit-tested in device-size.test.ts; what these
// cover is the seam between the two - that the config key actually reaches the
// clamp, that it composes with a `--ecosee-max-size` override rather than
// replacing it, and that toggling it re-scales without waiting for a resize
// (the ResizeObserver only fires on a slot-width change, which a GUI edit is not).
describe('ecosee-card wiring — compact', () => {
  /** happy-dom lays nothing out and resolves no custom properties, so both inputs
   *  to the size sync have to be supplied: a definite slot width on the host, and
   *  the three size tokens. Returns the token map so a test can override one. */
  function stubSizing(card: EcoseeCard, slotWidth: number): Record<string, string> {
    const tokenValues: Record<string, string> = {
      '--ecosee-base-size': '460px',
      '--ecosee-min-size': '220px',
      '--ecosee-max-size': '460px',
    };
    Object.defineProperty(card, 'clientWidth', { value: slotWidth, configurable: true });
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (element: Element) =>
        ({
          getPropertyValue: (property: string) =>
            element === card ? (tokenValues[property] ?? '') : '',
        }) as unknown as CSSStyleDeclaration,
    );
    return tokenValues;
  }

  /** The on-screen edge length the Card published for its slot, in px. */
  function renderedSize(card: EcoseeCard): number {
    return parseFloat(card.style.getPropertyValue('--ecosee-rendered-size'));
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('caps a compact Card at the compact ceiling in a slot wider than it', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('heat', { temperature: 70 })] });
    const card = await mountCard(hass);
    stubSizing(card, 900);

    card.setConfig({ type: 'custom:ecosee-card', entity: 'climate.t', compact: true });
    await card.updateComplete;

    expect(renderedSize(card)).toBe(320);
    // The canvas is unchanged at 460, so only the scale ratio moved.
    expect(Number(card.style.getPropertyValue('--ecosee-scale'))).toBeCloseTo(320 / 460, 5);
  });

  it('renders at full size without the key, in the same slot', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('heat', { temperature: 70 })] });
    const card = await mountCard(hass);
    stubSizing(card, 900);

    card.setConfig({ type: 'custom:ecosee-card', entity: 'climate.t' });
    await card.updateComplete;

    expect(renderedSize(card)).toBe(460);
  });

  it('re-scales when the key is toggled, without a slot-width change', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('heat', { temperature: 70 })] });
    const card = await mountCard(hass);
    stubSizing(card, 900);

    card.setConfig({ type: 'custom:ecosee-card', entity: 'climate.t', compact: true });
    await card.updateComplete;
    expect(renderedSize(card)).toBe(320);

    // The GUI editor clearing the toggle drops the key entirely (ADR-0001).
    card.setConfig({ type: 'custom:ecosee-card', entity: 'climate.t' });
    await card.updateComplete;
    expect(renderedSize(card)).toBe(460);
  });

  it('keeps a smaller --ecosee-max-size override instead of widening to the compact ceiling', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('heat', { temperature: 70 })] });
    const card = await mountCard(hass);
    const tokenValues = stubSizing(card, 900);
    // A dashboard that already narrows the Card through card_mod / a theme.
    tokenValues['--ecosee-max-size'] = '280px';

    card.setConfig({ type: 'custom:ecosee-card', entity: 'climate.t', compact: true });
    await card.updateComplete;

    // The smaller of the two caps wins; compact never widens a Card.
    expect(renderedSize(card)).toBe(280);
  });

  it('still tracks a slot narrower than the compact ceiling, down to the legible floor', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('heat', { temperature: 70 })] });
    const card = await mountCard(hass);
    stubSizing(card, 260);

    card.setConfig({ type: 'custom:ecosee-card', entity: 'climate.t', compact: true });
    await card.updateComplete;

    expect(renderedSize(card)).toBe(260);
  });
});

describe('ecosee-card wiring — appearance', () => {
  it('publishes hide_glow and background_color on the host, and clears them when removed', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('heat', { temperature: 70 })] });
    const card = await mountCard(hass);

    card.setConfig({
      type: 'custom:ecosee-card',
      entity: 'climate.t',
      hide_glow: true,
      background_color: 'transparent',
    });
    await card.updateComplete;
    expect(card.style.getPropertyValue('--ecosee-glow-visibility')).toBe('hidden');
    expect(card.style.getPropertyValue('--ecosee-surface')).toBe('transparent');

    card.setConfig({ type: 'custom:ecosee-card', entity: 'climate.t' });
    await card.updateComplete;
    expect(card.style.getPropertyValue('--ecosee-glow-visibility')).toBe('');
    expect(card.style.getPropertyValue('--ecosee-surface')).toBe('');
  });

  it('replaces the Home Screen while an Overlay is open, and restores it on dismiss', async () => {
    const { hass } = fakeHass({ entities: [climateEntity('heat', { temperature: 70 })] });
    const card = await mountCard(hass);
    expect(card.shadowRoot!.querySelector('ecosee-home-screen')).not.toBeNull();

    fireAction(card, 'temperature');
    await card.updateComplete;
    expect(card.shadowRoot!.querySelector('ecosee-overlay')).not.toBeNull();
    expect(card.shadowRoot!.querySelector('ecosee-home-screen')).toBeNull();

    fireDismiss(card);
    await card.updateComplete;
    expect(card.shadowRoot!.querySelector('ecosee-home-screen')).not.toBeNull();
  });
});

describe('ecosee-card wiring — Hold banner optimistic clear (ADR-0012)', () => {
  const GRACE = 30_000;

  /** A HomeKit-style held thermostat: its device's current-mode select reads
   *  `unknown`. Ids are test fixtures only — the card reads them from config. */
  async function mountHeld(failCall = false) {
    const { hass, calls } = fakeHass({
      entities: [
        climateEntity('heat_cool', { target_temp_low: 63, target_temp_high: 76, current_temperature: 68 }),
        { entity_id: 'button.t_clear_hold', state: 'unknown', attributes: {} },
        { entity_id: 'select.t_current_mode', state: 'unknown', attributes: {} },
      ],
    });
    hass.entities = {
      'climate.t': { entity_id: 'climate.t', device_id: 'd1' },
      'select.t_current_mode': { entity_id: 'select.t_current_mode', device_id: 'd1' },
    };
    if (failCall) hass.callService = async () => Promise.reject(new Error('nope'));
    const card = document.createElement('ecosee-card') as EcoseeCard;
    card.setConfig({ type: 'custom:ecosee-card', entity: 'climate.t', clear_hold_entity: 'button.t_clear_hold' });
    card.hass = hass;
    document.body.appendChild(card);
    await card.updateComplete;
    return { card, hass, calls };
  }
  const banner = (card: EcoseeCard) =>
    card.shadowRoot!.querySelector('ecosee-home-screen')!.shadowRoot!.querySelector('.hold');
  /** The normal (clearable) banner: shown, not pending, with its ✕. */
  const bannerShown = (card: EcoseeCard) => {
    const b = banner(card);
    return b !== null && !b.classList.contains('pending') && b.querySelector('.clear') !== null;
  };
  const bannerPending = (card: EcoseeCard) => banner(card)?.classList.contains('pending') === true;

  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));

  it('switches the banner to "Pending update" on ✕ and presses the clear-hold entity', async () => {
    const { card, calls } = await mountHeld();
    expect(bannerShown(card)).toBe(true);
    fireAction(card, 'clear-hold');
    await card.updateComplete;
    expect(calls).toEqual([
      { domain: 'button', service: 'press', data: { entity_id: 'button.t_clear_hold' }, returnResponse: undefined },
    ]);
    expect(bannerPending(card)).toBe(true);
    expect(banner(card)!.textContent).toContain('Pending update');
    expect(banner(card)!.querySelector('.clear')).toBeNull();
    // Still pending on a hass push where the thermostat hasn't caught up yet.
    card.hass = { ...card.hass! };
    await card.updateComplete;
    expect(bannerPending(card)).toBe(true);
  });

  it('brings the banner back if the hold is still reported after the grace period', async () => {
    const { card } = await mountHeld();
    fireAction(card, 'clear-hold');
    await card.updateComplete;
    vi.advanceTimersByTime(GRACE);
    await card.updateComplete;
    expect(bannerShown(card)).toBe(true);
  });

  it('shows a new hold straight away once the old one has cleared', async () => {
    const { card, hass } = await mountHeld();
    fireAction(card, 'clear-hold');
    await card.updateComplete;
    const mode = (state: string) => ({ entity_id: 'select.t_current_mode', state, attributes: {} });
    card.hass = { ...hass, states: { ...hass.states, 'select.t_current_mode': mode('home') } };
    await card.updateComplete;
    expect(banner(card)).toBeNull(); // hold gone ⇒ ovals back
    card.hass = { ...hass, states: { ...hass.states, 'select.t_current_mode': mode('unknown') } };
    await card.updateComplete;
    expect(bannerShown(card)).toBe(true);
  });

  it('brings the banner back if the clear call fails', async () => {
    const { card } = await mountHeld(true);
    fireAction(card, 'clear-hold');
    await card.updateComplete;
    await Promise.resolve();
    await Promise.resolve();
    await card.updateComplete;
    expect(bannerShown(card)).toBe(true);
  });
});
