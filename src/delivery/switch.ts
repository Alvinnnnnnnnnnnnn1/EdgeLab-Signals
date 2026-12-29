/** The live-alerts switch: set only on the live-alerts service (owner decision of 29 Dec 2026). Off everywhere else. */
export const LIVE_SWITCH_VARIABLE = 'EDGELAB_LIVE_ALERTS';
export const liveSwitchOn = (env: NodeJS.ProcessEnv = process.env) => env[LIVE_SWITCH_VARIABLE] === 'on';
