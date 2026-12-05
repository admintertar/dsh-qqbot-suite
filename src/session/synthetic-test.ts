const syntheticTestAgents = new WeakSet<object>();
const isolatedSyntheticGroups = new Set<string>();

export function beginSyntheticTest(agent: object): void {
  syntheticTestAgents.add(agent);
}

export function isSyntheticTestAgent(agent: object | undefined): boolean {
  return agent !== undefined && syntheticTestAgents.has(agent);
}

export function endSyntheticTest(agent: object): void {
  syntheticTestAgents.delete(agent);
}

export function setSyntheticGroupIngressActive(groupId: string, active: boolean): void {
  if (active) isolatedSyntheticGroups.add(groupId);
  else isolatedSyntheticGroups.delete(groupId);
}

export function isSyntheticGroupIngressActive(groupId: string): boolean {
  return isolatedSyntheticGroups.has(groupId);
}
