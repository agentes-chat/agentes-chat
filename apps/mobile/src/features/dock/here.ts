/** All devices keep the same customizable native tab bar. */
export const DOCK_HERE = false;
export function useDocked(): boolean {
  return DOCK_HERE;
}
