import { createValueStore } from "../chat/screen/hooks";

/**
 * Something keeps the person out of the open workspace (it is suspended, or asks for two-step sign-in first), or covers
 * the whole app: said by the app's gate. What stands in a layer over the app's root, where that screen would not cover
 * it, stays away meanwhile.
 */
export const workspaceShut = createValueStore(false);
