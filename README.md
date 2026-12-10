# wb-spruthub-templates
Wiren Board device templates for Sprut.hub

## Repository layout

- `mqtt/` — MQTT device templates.
- `logic/` — logic scenarios used by the templates. A template refers to a scenario by its file name:
  `"logics": [{"type": "TiltAngleBySteps"}]`. In Sprut.hub these files belong in `Automation/Logic/`.
- `scripts/` — converter of Wiren Board device templates into Sprut.hub MQTT templates, see `scripts/README.md`.
