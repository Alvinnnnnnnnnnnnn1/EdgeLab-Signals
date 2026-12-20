// Forecast evaluation library (Phase 3, P1). Pure functions with no I/O and no
// market code: proper scores for count forecasts, date-clustered summaries, the
// frozen-model registry and the forecast / selection gates. Nothing here
// promotes a model; gate decisions always require owner sign-off.
// The selection gate (market-based profitability criterion) is deliberately not
// re-exported: import the selection-gate module explicitly.
export * from './scoring';
export * from './cluster';
export * from './registry';
export * from './gate';
