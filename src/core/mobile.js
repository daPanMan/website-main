import { MOBILE_BREAKPOINT } from './constants.js';

export const mobile = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
