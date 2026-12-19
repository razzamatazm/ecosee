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

describe('ecosee-card wiring — Temperature Adjust follows entity state', () => {
  const increase = (overlay: LitElement) =>
    (
      overlay.shadowRoot!.querySelector('button[aria-label="Increase"]') as HTMLButtonElement
    ).click();

  /** Push a new `hass` the way Home Assistant does on a state change: a fresh
   *  object, same recording `callService`. */
  async function pushState(
    card: EcoseeCard,
    hass: HomeAssistant,
    state: string,
    attributes: Record<string, unknown>,
  ): Promise<void> {
    card.hass = { ...hass, states: { 'climate.t': climateEntity(state, attributes) } };
    await card.updateComplete;
  }

  it('a second nudge after the reconcile window starts from the confirmed setpoint, not the open-time one', async () => {
    const attrs = { min_temp: 60, max_temp: 80, target_temp_step: 1 };
    const { hass, calls } = fakeHass({
      entities: [climateEntity('heat', { ...attrs, temperature: 70 })],
    });
    const card = await mountCard(hass);
    fireAction(card, 'temperature');
    await card.updateComplete;
    const overlay = card.shadowRoot!.querySelector('ecosee-temperature-overlay') as LitElement;
    await overlay.updateComplete;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    increase(overlay);
    vi.advanceTimersByTime(650);
    expect(calls[0]).toMatchObject({ data: { temperature: 71 } });

    // The device confirms 71; then the reconcile window passes.
    await pushState(card, hass, 'heat', { ...attrs, temperature: 71 });
    await overlay.updateComplete;
    vi.advanceTimersByTime(4100);
    await overlay.updateComplete;

    increase(overlay);
    vi.advanceTimersByTime(650);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ data: { temperature: 72 } });
  });

  it('keeps the chip the user picked when the entity echoes a write', async () => {
    const attrs = { min_temp: 60, max_temp: 85, target_temp_step: 1 };
    const { hass, calls } = fakeHass({
      entities: [
        climateEntity('heat_cool', { ...attrs, target_temp_low: 68, target_temp_high: 76 }),
      ],
    });
    const card = await mountCard(hass);
    // Opened from the number tap: Cool is foregrounded by default.
    fireAction(card, 'temperature');
    await card.updateComplete;
    const overlay = card.shadowRoot!.querySelector('ecosee-temperature-overlay') as LitElement;
    await overlay.updateComplete;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    // Switch to the Heat chip, nudge, and let the device confirm.
    (overlay.shadowRoot!.querySelector('button.chip.heat') as HTMLButtonElement).click();
    await overlay.updateComplete;
    increase(overlay);
    vi.advanceTimersByTime(650);
    expect(calls[0]).toMatchObject({ data: { target_temp_low: 69, target_temp_high: 76 } });
    await pushState(card, hass, 'heat_cool', {
      ...attrs,
      target_temp_low: 69,
      target_temp_high: 76,
    });
    await overlay.updateComplete;

    // The next nudge still edits Heat.
    increase(overlay);
    vi.advanceTimersByTime(650);
    expect(calls[1]).toMatchObject({ data: { target_temp_low: 70, target_temp_high: 76 } });
  });

  // --- gap tests (codex-test-gaps 12-18) ---------------------------------------

  type Seeded = { _tempSeed?: unknown };
  const HC = { min_temp: 60, max_temp: 85, target_temp_step: 1 };
  const HEAT = { min_temp: 60, max_temp: 80, target_temp_step: 1 };

  /** Mount, open Temperature Adjust (optionally from a setpoint oval), fake timers. */
  async function open(
    state: string,
    attributes: Record<string, unknown>,
    setpoint?: 'heat' | 'cool',
  ) {
    const fh = fakeHass({ entities: [climateEntity(state, attributes)] });
    const card = await mountCard(fh.hass);
    fireAction(card, 'temperature', setpoint);
    await card.updateComplete;
    const overlay = card.shadowRoot!.querySelector('ecosee-temperature-overlay') as LitElement;
    await overlay.updateComplete;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const push = async (st: string, attrs: Record<string, unknown>) => {
      await pushState(card, fh.hass, st, attrs);
      await overlay.updateComplete;
    };
    const bubble = () => overlay.shadowRoot!.querySelector('.bubble')!.textContent!.trim();
    const pressed = (sp: 'heat' | 'cool') =>
      overlay.shadowRoot!.querySelector(`button.chip.${sp}`)?.getAttribute('aria-pressed');
    return { ...fh, card, overlay, push, bubble, pressed };
  }

  it('an unrelated hass push keeps the same seed and overlay model', async () => {
    const t = await open('heat', { ...HEAT, temperature: 70, current_temperature: 71 });
    const seed = (t.card as unknown as Seeded)._tempSeed;
    const model = (t.overlay as unknown as { model: unknown }).model;
    await t.push('heat', { ...HEAT, temperature: 70, current_temperature: 72, humidity: 40 });
    expect((t.card as unknown as Seeded)._tempSeed).toBe(seed);
    expect((t.overlay as unknown as { model: unknown }).model).toBe(model);
  });

  it('follows an external setpoint change while idle (no write pending)', async () => {
    const t = await open('heat', { ...HEAT, temperature: 70 });
    await t.push('heat', { ...HEAT, temperature: 73 });
    expect(t.bubble()).toContain('73');
    increase(t.overlay);
    vi.advanceTimersByTime(650);
    expect(t.calls[0]).toMatchObject({ data: { temperature: 74 } });
  });

  it('a Cool-only setpoint change refreshes the seed', async () => {
    const t = await open('heat_cool', { ...HC, target_temp_low: 68, target_temp_high: 76 });
    await t.push('heat_cool', { ...HC, target_temp_low: 68, target_temp_high: 78 });
    increase(t.overlay); // Cool is foregrounded by default
    vi.advanceTimersByTime(650);
    expect(t.calls[0]).toMatchObject({ data: { target_temp_low: 68, target_temp_high: 79 } });
  });

  it('a change to the editing limits refreshes the seed even with the same setpoints', async () => {
    const t = await open('heat', { ...HEAT, temperature: 70 });
    const seed = (t.card as unknown as Seeded)._tempSeed;
    await t.push('heat', { ...HEAT, max_temp: 70, temperature: 70 });
    expect((t.card as unknown as Seeded)._tempSeed).not.toBe(seed);
    increase(t.overlay); // clamped to the new max (the stale seed would allow 71)
    vi.advanceTimersByTime(650);
    expect(t.calls[0]).toMatchObject({ data: { temperature: 70 } });
  });

  it('follows a mode change, foregrounding the remaining setpoint', async () => {
    const t = await open('heat_cool', { ...HC, target_temp_low: 68, target_temp_high: 76 });
    expect(t.pressed('cool')).toBe('true');
    await t.push('heat', { ...HC, temperature: 70 });
    increase(t.overlay);
    vi.advanceTimersByTime(650);
    expect(t.calls[0]).toMatchObject({ data: { temperature: 71 } });
  });

  it('a refreshed seed keeps the setpoint the overlay was opened on', async () => {
    const t = await open('heat_cool', { ...HC, target_temp_low: 68, target_temp_high: 76 }, 'heat');
    await t.push('heat_cool', { ...HC, target_temp_low: 70, target_temp_high: 76 });
    expect(t.pressed('heat')).toBe('true');
    increase(t.overlay);
    vi.advanceTimersByTime(650);
    expect(t.calls[0]).toMatchObject({ data: { target_temp_low: 71, target_temp_high: 76 } });
  });

  it('a matching echo releases the optimistic hold at once', async () => {
    const t = await open('heat', { ...HEAT, temperature: 70 });
    increase(t.overlay);
    vi.advanceTimersByTime(650);
    await t.push('heat', { ...HEAT, temperature: 71 }); // the device confirms
    await t.push('heat', { ...HEAT, temperature: 74 }); // then someone else changes it
    expect(t.bubble()).toContain('74'); // no longer held at 71
  });

  it('after an unconfirmed write, the reconcile timeout defers to the latest reported setpoint', async () => {
    const t = await open('heat', { ...HEAT, temperature: 70 });
    increase(t.overlay);
    vi.advanceTimersByTime(650); // wrote 71
    await t.push('heat', { ...HEAT, temperature: 72 }); // non-matching report: held
    expect(t.bubble()).toContain('71');
    vi.advanceTimersByTime(4100);
    await t.overlay.updateComplete;
    expect(t.bubble()).toContain('72');
    increase(t.overlay);
    vi.advanceTimersByTime(650);
    expect(t.calls[1]).toMatchObject({ data: { temperature: 73 } });
  });

  it('the picked chip survives the reconcile timeout', async () => {
    const t = await open('heat_cool', { ...HC, target_temp_low: 68, target_temp_high: 76 });
    (t.overlay.shadowRoot!.querySelector('button.chip.heat') as HTMLButtonElement).click();
    await t.overlay.updateComplete;
    increase(t.overlay);
    vi.advanceTimersByTime(650); // wrote 69/76; the device never echoes
    vi.advanceTimersByTime(4100);
    await t.overlay.updateComplete;
    expect(t.pressed('heat')).toBe('true');
  });

  it("a mode change under a queued write drops it instead of sending the new mode's value", async () => {
    const t = await open('heat', { ...HEAT, temperature: 68 });
    increase(t.overlay); // Heat 69 queued
    await t.push('cool', { ...HEAT, temperature: 76 });
    vi.advanceTimersByTime(650);
    expect(t.calls).toEqual([]);
  });

  // class: a queued write sends an adopted model's values instead of the user's edit
  it("a matching report then a different one before the flush sends neither as the user's edit", async () => {
    const t = await open('heat', { ...HEAT, temperature: 70 });
    increase(t.overlay); // 71 queued
    await t.push('heat', { ...HEAT, temperature: 71 }); // already there: nothing to send
    await t.push('heat', { ...HEAT, temperature: 75 }); // someone else moves it
    vi.advanceTimersByTime(650);
    expect(t.calls).toEqual([]);
    expect(t.bubble()).toContain('75');
  });

  it('late reports of earlier writes do not cancel the latest queued edit', async () => {
    const t = await open('heat', { ...HEAT, temperature: 70 });
    const press = async (label: string) => {
      (
        t.overlay.shadowRoot!.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement
      ).click();
      await t.overlay.updateComplete;
    };
    await press('Increase');
    vi.advanceTimersByTime(650); // sent 71
    await press('Increase');
    vi.advanceTimersByTime(650); // sent 72
    await press('Decrease'); // 71 queued
    await t.push('heat', { ...HEAT, temperature: 71 }); // write 1's late report
    await t.push('heat', { ...HEAT, temperature: 72 }); // write 2's late report
    vi.advanceTimersByTime(650);
    expect(t.calls.map((c) => c.data?.temperature)).toEqual([71, 72, 71]);
    expect(t.bubble()).toContain('71');
  });

  it('an entity going unavailable leaves the open editor in place', async () => {
    const t = await open('heat', { ...HEAT, temperature: 68 });
    const seed = (t.card as unknown as Seeded)._tempSeed;
    await t.push('unavailable', {});
    expect((t.card as unknown as Seeded)._tempSeed).toBe(seed);
    expect(t.bubble()).toContain('68');
  });

  it('an older reconcile timer does not replace a newer queued edit', async () => {
    const t = await open('heat', { ...HEAT, temperature: 70 });
    increase(t.overlay);
    vi.advanceTimersByTime(650); // wrote 71; its reconcile hold runs ~4 s
    await t.push('heat', { ...HEAT, temperature: 74 }); // non-matching report: held
    vi.advanceTimersByTime(3900); // just before the old deadline
    increase(t.overlay); // 71 -> 72, queued
    vi.advanceTimersByTime(650); // the old deadline passes inside this debounce
    expect(t.calls[t.calls.length - 1]).toMatchObject({ data: { temperature: 72 } });
  });

  // class: an older reconcile timer replaces a newer user edit (nudge or scrub)
  it('an older reconcile timer does not replace a scrub in progress', async () => {
    const t = await open('heat', { ...HEAT, temperature: 70 });
    increase(t.overlay);
    vi.advanceTimersByTime(650); // wrote 71; its reconcile hold runs ~4 s
    await t.push('heat', { ...HEAT, temperature: 74 }); // non-matching report: held
    const scrubber = t.overlay.shadowRoot!.querySelector('.scrubber') as HTMLElement;
    const ptr = (type: string, y: number) =>
      scrubber.dispatchEvent(
        new PointerEvent(type, { clientY: y, pointerId: 1, bubbles: true, composed: true }),
      );
    ptr('pointerdown', 100);
    ptr('pointermove', 144); // 71 -> 73
    vi.advanceTimersByTime(4100); // the old deadline passes mid-scrub
    await t.overlay.updateComplete;
    expect(t.bubble()).toContain('73');
    ptr('pointerup', 144);
    vi.advanceTimersByTime(650);
    expect(t.calls[t.calls.length - 1]).toMatchObject({ data: { temperature: 73 } });
  });

  it('a scrub that commits nothing resumes the superseded hold', async () => {
    const t = await open('heat', { ...HEAT, temperature: 70 });
    increase(t.overlay);
    vi.advanceTimersByTime(650); // wrote 71
    await t.push('heat', { ...HEAT, temperature: 74 }); // held at 71
    const scrubber = t.overlay.shadowRoot!.querySelector('.scrubber') as HTMLElement;
    const ptr = (type: string, y: number) =>
      scrubber.dispatchEvent(
        new PointerEvent(type, { clientY: y, pointerId: 1, bubbles: true, composed: true }),
      );
    ptr('pointerdown', 100);
    ptr('pointermove', 122);
    ptr('pointermove', 100); // back to 71: nothing to commit
    ptr('pointerup', 100);
    expect(t.bubble()).toContain('71');
    vi.advanceTimersByTime(4100); // the resumed hold expires
    await t.overlay.updateComplete;
    expect(t.bubble()).toContain('74');
    expect(t.calls).toHaveLength(1);
  });

  it('a live update mid-scrub leaves the in-progress edit alone', async () => {
    const t = await open('heat', { ...HEAT, temperature: 70 });
    const scrubber = t.overlay.shadowRoot!.querySelector('.scrubber') as HTMLElement;
    const ptr = (type: string, y: number) =>
      scrubber.dispatchEvent(
        new PointerEvent(type, { clientY: y, pointerId: 1, bubbles: true, composed: true }),
      );
    ptr('pointerdown', 100);
    ptr('pointermove', 144); // 70 -> 72
    await t.push('heat', { ...HEAT, temperature: 75 });
    expect(t.bubble()).toContain('72');
    ptr('pointerup', 144);
    vi.advanceTimersByTime(650);
    expect(t.calls[0]).toMatchObject({ data: { temperature: 72 } });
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
