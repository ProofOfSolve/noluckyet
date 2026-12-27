// Every /api/... request goes to the coordinator.
import { handle } from '../../coordinator/core.js';
export const onRequest = (context) => handle(context.request, context.env, { waitUntil: context.waitUntil.bind(context) });
