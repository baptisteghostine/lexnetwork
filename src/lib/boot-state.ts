// What happened when this server started, for the health address
// (/api/health). Kept on globalThis: the startup hook and a route handler
// are bundled separately and do not share module state.

type BootState = { migrated: boolean; failed: boolean };

const holder = globalThis as unknown as { __roloBoot?: BootState };

export function recordBoot(state: BootState): void {
  holder.__roloBoot = state;
}

export function bootState(): BootState | undefined {
  return holder.__roloBoot;
}
