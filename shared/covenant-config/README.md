# Shared covenant config

The schema and the TypeScript the site and a terminal can share when a page hands a covenant config to Studio.

| File | Role |
|---|---|
| `covenant-config.schema.json` | JSON Schema. |
| `covenant-config.ts` | The TypeScript types and helpers. |
| `useCovenantConfig.ts` | React hook that loads a config. |
| `OpenInStudioButton.tsx` | Example button that hands the config to Studio. |

Version 1.0. Import `CovenantConfig` and `useCovenantConfig` from this folder. The hook's `loadFromJson` checks a JSON value against the schema.
