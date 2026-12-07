import type { HomeAssistant } from '../types/hass';
import type { EcoseeCardConfig } from '../config';
import type { ServiceCall } from './service-call';
import type { Setpoints, SystemMode } from './home-view';
import { num } from './parse';

// The opt-in Hold banner (ADR-0012). ADR-0004 dropped Hold / Resume because Home
// Assistant has no portable resume control. Here the user *names* the control —
// `clear_hold_entity`, e.g. the HomeKit ecobee `button.<name>_clear_hold` — so the
// Card never fakes one: without that key the banner never shows.

/** The Hold banner's data: the held setpoints it shows. `null` ⇒ no banner. */
export interface HoldView {
  heat: number | null;
  cool: number | null;
  /** The ✕ was pressed and the Card is waiting for the thermostat to report the
   *  hold gone: the banner reads "Pending update" and has no ✕. */
  pending?: boolean;
}

/** How long the banner stays hidden after its ✕ is pressed while waiting for the
 *  thermostat to report the hold gone (HomeKit ecobees take ~5–10 s). If the hold
 *  is still reported after this, the banner comes back. */
export const HOLD_CLEAR_GRACE_MS = 30_000;

/** States of an explicit `hold_entity` that mean "a hold is active". */
const ON_STATES = new Set(['on', 'true', 'active', 'hold', 'yes']);
const UNUSABLE = new Set(['unavailable', 'unknown', 'none', '']);

/** Setpoints differing by less than this are treated as equal (float noise and
 *  °C/°F rounding between the program numbers and the climate entity). */
const TOLERANCE = 0.5;

/** Whether a hold is active on the bound thermostat, or `null` when the Card can't
 *  tell. Tried in order:
 *  1. `hold_entity` — an explicit indicator (binary_sensor / input_boolean /
 *     template) the user controls; `on` ⇒ hold.
 *  2. The native ecobee integration's `preset_mode: temp` (a manual temperature hold).
 *  3. A HomeKit-paired ecobee: the device's `select.*current_mode` names the active
 *     Comfort Setting (home / sleep / away); it reads `unknown` while a hold is
 *     active. When the device also exposes `number.*<mode>*heat*` /
 *     `number.*<mode>*cool*` program setpoints, a hold is also the live setpoints
 *     differing from the program's. */
export function isHoldActive(
  hass: HomeAssistant,
  config: EcoseeCardConfig,
  mode: SystemMode,
  setpoints: Setpoints | null,
): boolean | null {
  if (config.hold_entity) {
    const state = hass.states[config.hold_entity]?.state;
    if (state === undefined || UNUSABLE.has(state)) return null;
    return ON_STATES.has(state.toLowerCase());
  }

  const preset = hass.states[config.entity]?.attributes.preset_mode;
  if (typeof preset === 'string' && preset.toLowerCase() === 'temp') return true;

  return programMismatch(hass, config.entity, mode, setpoints);
}

/** HomeKit ecobee detection (step 3 of `isHoldActive`). `null` when the device's
 *  current-mode select or the matching program numbers can't be found. */
function programMismatch(
  hass: HomeAssistant,
  climateId: string,
  mode: SystemMode,
  setpoints: Setpoints | null,
): boolean | null {
  if (!setpoints) return null;
  const registry = hass.entities;
  const deviceId = registry?.[climateId]?.device_id;
  if (!registry || !deviceId) return null;

  const siblings = Object.values(registry)
    .filter((entry) => entry.device_id === deviceId)
    .map((entry) => entry.entity_id);

  const modeSelect = siblings.find((id) => id.startsWith('select.') && id.includes('current_mode'));
  const program = modeSelect ? hass.states[modeSelect]?.state?.toLowerCase() : undefined;
  // During a hold the ecobee reports a mode outside its Home/Sleep/Away options,
  // which Home Assistant shows as `unknown` (confirmed on a live HomeKit ecobee:
  // `unknown` while held, back to `home` once the hold is cleared). Only trusted
  // while the thermostat itself is reachable.
  const climateState = hass.states[climateId]?.state;
  if (program === 'unknown' && climateState !== undefined && !UNUSABLE.has(climateState)) {
    return true;
  }
  if (!program || UNUSABLE.has(program)) return null;

  const programNumber = (kind: 'heat' | 'cool'): number | null => {
    const id = siblings.find(
      (s) => s.startsWith('number.') && s.includes(program) && s.includes(kind),
    );
    const entity = id ? hass.states[id] : undefined;
    return entity && !UNUSABLE.has(entity.state) ? num(entity.state) : null;
  };
  const differs = (live: number | null, target: number | null): boolean | null =>
    live === null || target === null ? null : Math.abs(live - target) >= TOLERANCE;

  const heat = mode === 'cool' ? null : differs(setpoints.heat, programNumber('heat'));
  const cool = mode === 'heat' ? null : differs(setpoints.cool, programNumber('cool'));
  // A named program with no comparable program setpoints (HomeKit often doesn't
  // expose them) means the thermostat is following its schedule: no hold.
  if (heat === null && cool === null) return false;
  return heat === true || cool === true;
}

/** The Hold banner for the Home Screen, or `null` (banner hidden) when no
 *  `clear_hold_entity` is configured / usable, there are no setpoints, or no hold
 *  is detected. */
export function toHoldView(
  hass: HomeAssistant,
  config: EcoseeCardConfig,
  mode: SystemMode,
  setpoints: Setpoints | null,
): HoldView | null {
  const clearId = config.clear_hold_entity;
  if (!clearId || !setpoints) return null;
  const clear = hass.states[clearId];
  if (!clear || clear.state === 'unavailable') return null;
  if (isHoldActive(hass, config, mode, setpoints) !== true) return null;
  return { heat: setpoints.heat, cool: setpoints.cool };
}

/** The service call that "presses" the configured clear-hold entity, chosen by its
 *  domain: a `button` / `input_button` is pressed, a `script` / `scene` /
 *  `automation` is run, anything else gets `homeassistant.turn_on`. */
export function clearHoldCall(entityId: string): ServiceCall {
  const domain = entityId.split('.')[0];
  const data = { entity_id: entityId };
  switch (domain) {
    case 'button':
    case 'input_button':
      return { domain, service: 'press', data };
    case 'script':
    case 'scene':
      return { domain, service: 'turn_on', data };
    case 'automation':
      return { domain, service: 'trigger', data };
    default:
      return { domain: 'homeassistant', service: 'turn_on', data };
  }
}
