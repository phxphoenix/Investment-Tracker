import { AsyncLocalStorage } from "node:async_hooks";

export interface InviteGateContext {
  inviteId: string;
}

const inviteGateStorage = new AsyncLocalStorage<InviteGateContext>();

export function runWithClaimedInvite<T>(
  inviteId: string,
  fn: () => Promise<T>,
): Promise<T> {
  return inviteGateStorage.run({ inviteId }, fn);
}

export function getClaimedInviteContext(): InviteGateContext | undefined {
  return inviteGateStorage.getStore();
}
