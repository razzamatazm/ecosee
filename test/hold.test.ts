import { describe, it, expect } from 'vitest';
import { toHoldView, clearHoldCall } from '../src/climate/hold';
import { toHomeView } from '../src/climate/home-view';
import type { EcoseeCardConfig } from '../src/config';
import type { HassEntityBase, HomeAssistant } from '../src/types/hass';

const st = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) =>
  ({ entity_id, state, attributes }) as HassEntityBase;

function hass(states: HassEntityBase[], device = false): HomeAssistant {
  return {
    states: Object.fromEntries(states.map((s) => [s.entity_id, s])),
    entities: device
      ? Object.fromEntries(
          states.map((s) => [s.entity_id, { entity_id: s.entity_id, device_id: 'd1' }]),
        )
      : undefined,
    config: { unit_system: { temperature: '°F' } },
    callService: async () => undefined,
  };
}

const climate = (low = 66, high = 76, extra: Record<string, unknown> = {}) =>
  st('climate.up', 'heat_cool', {
    current_temperature: 68,
    target_temp_low: low,
    target_temp_high: high,
    ...extra,
  });
const clear = st('button.up_clear_hold', 'unknown');
const config = (o: Partial<EcoseeCardConfig> = {}): EcoseeCardConfig => ({
  type: 'custom:ecosee-card',
  entity: 'climate.up',
  clear_hold_entity: 'button.up_clear_hold',
  ...o,
});
const homekit = (heat: string, cool: string) => [
  st('select.up_current_mode', 'Home'),
  st('number.up_home_target_heat', heat),
  st('number.up_home_target_cool', cool),
  st('number.up_sleep_target_heat', '60'),
  st('number.up_sleep_target_cool', '80'),
];

describe('Hold banner (ADR-0012)', () => {
  it('never shows without clear_hold_entity', () => {
    const h = hass([climate(66, 76, { preset_mode: 'temp' }), clear]);
    expect(toHomeView(h, config({ clear_hold_entity: undefined })).hold).toBeNull();
  });

  it('shows for a native ecobee temperature hold (preset_mode temp)', () => {
    const h = hass([climate(66, 76, { preset_mode: 'temp' }), clear]);
    expect(toHomeView(h, config()).hold).toEqual({ heat: 66, cool: 76 });
  });

  it('shows on a HomeKit ecobee when setpoints differ from the program', () => {
    const h = hass([climate(66, 76), clear, ...homekit('68', '76')], true);
    expect(toHomeView(h, config()).hold).toEqual({ heat: 66, cool: 76 });
  });

  it('hides on a HomeKit ecobee when setpoints match the program', () => {
    const h = hass([climate(66, 76), clear, ...homekit('66', '76')], true);
    expect(toHomeView(h, config()).hold).toBeNull();
  });

  it('only compares the active side in a single-setpoint mode', () => {
    const c = st('climate.up', 'heat', { temperature: 66 });
    const h = hass([c, clear, ...homekit('66', '70')], true);
    expect(toHoldView(h, config(), 'heat', { heat: 66, cool: null })).toBeNull();
  });

  it('an explicit hold_entity wins', () => {
    const h = hass([
      climate(66, 76, { preset_mode: 'temp' }),
      clear,
      st('binary_sensor.hold', 'off'),
    ]);
    expect(toHomeView(h, config({ hold_entity: 'binary_sensor.hold' })).hold).toBeNull();
    h.states['binary_sensor.hold'] = st('binary_sensor.hold', 'on');
    expect(toHomeView(h, config({ hold_entity: 'binary_sensor.hold' })).hold).not.toBeNull();
  });

  it('shows on a HomeKit ecobee whose current mode reads unknown (held)', () => {
    const h = hass([climate(63, 76), clear, st('select.up_current_mode', 'unknown')], true);
    expect(toHomeView(h, config()).hold).toEqual({ heat: 63, cool: 76 });
  });

  it('hides on a HomeKit ecobee following a named program with no program numbers', () => {
    const h = hass([climate(63, 76), clear, st('select.up_current_mode', 'home')], true);
    expect(toHomeView(h, config()).hold).toBeNull();
  });

  it('does not trust an unknown mode while the thermostat is unavailable', () => {
    const c = st('climate.up', 'unavailable', {});
    const h = hass([c, clear, st('select.up_current_mode', 'unknown')], true);
    expect(toHoldView(h, config(), 'heat_cool', { heat: 63, cool: 76 })).toBeNull();
  });

  it('stays hidden when it cannot tell', () => {
    expect(toHomeView(hass([climate(), clear]), config()).hold).toBeNull();
  });
});

describe('clearHoldCall', () => {
  it('presses a button, runs a script', () => {
    expect(clearHoldCall('button.x')).toEqual({
      domain: 'button',
      service: 'press',
      data: { entity_id: 'button.x' },
    });
    expect(clearHoldCall('script.x').service).toBe('turn_on');
  });
});
