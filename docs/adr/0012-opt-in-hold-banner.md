# Opt-in Hold banner

**Status: Amends [ADR-0004](./0004-no-hold-or-resume-schedule.md)** for users who opt in.

ADR-0004 dropped Hold / Resume Schedule because the Card could not reliably back a
resume control across integrations. Some integrations do expose one as an ordinary
entity — a HomeKit-paired ecobee has `button.<name>_clear_hold` — and any user can
wrap `ecobee.resume_program` in a `script`.

So the banner is **opt-in by naming the control**: `clear_hold_entity`. Without it
nothing changes and ADR-0004 stands. With it, the Home Screen replaces the setpoint
ovals with a device-style banner (`66 - 76  Hold  ✕`) while a hold is detected; the ✕
presses that entity (`button.press`, `script.turn_on`, …).

Hold detection, first match wins:

1. `hold_entity` — an explicit on/off indicator the user supplies.
2. Native ecobee integration: `preset_mode: temp`.
3. HomeKit ecobee: the device's `select.*current_mode` names the active Comfort
   Setting. While a hold is active the ecobee reports a mode outside Home/Sleep/Away,
   which Home Assistant shows as `unknown` — that alone (with the thermostat itself
   available) means a hold; it was confirmed on a live device to return to `home`
   once the hold was cleared. When the device also exposes
   `number.*<mode>*heat|cool*` program setpoints, setpoints differing from them by
   ≥ 0.5° also mean a hold; a named program without them means no hold.

If none can decide, the banner stays hidden — the Card never claims a hold it can't
see. There is no "until <time>" text: Home Assistant exposes no next-transition time.

Pressing ✕ switches the banner to "Pending update" (no ✕, slow pulse): a HomeKit ecobee takes ~5–10 s to report
the program back, so the Card shows that at once and keeps it until the
hold is reported gone, the clear call fails, or 30 s pass with the hold still
reported (then the normal banner returns).
